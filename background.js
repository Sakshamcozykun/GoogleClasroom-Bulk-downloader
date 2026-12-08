// MV3 service worker for starting Classroom attachment downloads.

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "BULK_DOWNLOAD") {
    handleBulkDownload(message.files, sender, sendResponse, {
      saveFolder:  message.saveFolder,
      askEachTime: message.askEachTime,
    });
    return true;
  }

  if (message.type === "OPEN_BATCH_SAVE") {
    openBatchSave(message.files, sendResponse);
    return true;
  }

  if (message.type === "PING") {
    sendResponse({ status: "ok" });
  }
});

function isAllowedDownloadUrl(url) {
  return typeof url === "string" &&
    /^https:\/\/(drive\.usercontent\.google\.com|docs\.google\.com)\//.test(url);
}

// Opens the extension page that lets the user pick one folder and write the
// whole batch into it via the File System Access API.
function openBatchSave(files, sendResponse) {
  if (!Array.isArray(files) || files.length === 0) {
    sendResponse({ ok: false, error: "No files selected." });
    return;
  }

  const safeFiles = files
    .filter((file) => file && isAllowedDownloadUrl(file.url))
    .map((file) => ({
      url: file.url,
      filename: typeof file.filename === "string" ? file.filename : "",
    }));

  if (safeFiles.length === 0) {
    sendResponse({ ok: false, error: "No valid download URLs." });
    return;
  }

  const jobId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const key = `cbd-job-${jobId}`;

  try {
    chrome.storage.session.set({
      [key]: { files: safeFiles, createdAt: Date.now() },
    }, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      chrome.tabs.create({
        url: chrome.runtime.getURL(`batch-save.html?job=${encodeURIComponent(jobId)}`),
      }, () => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        sendResponse({ ok: true, jobId, count: safeFiles.length });
      });
    });
  } catch (err) {
    sendResponse({ ok: false, error: err.message });
  }
}

function handleBulkDownload(files, sender, sendResponse, options = {}) {
  if (!Array.isArray(files)) {
    sendResponse({ results: [], error: "Invalid download list." });
    return;
  }

  const saveFolder  = sanitizeFolderPath(options.saveFolder);
  const askEachTime = options.askEachTime === true;

  const results = new Array(files.length);
  let completed = 0;
  if (files.length === 0) {
    sendResponse({ results });
    return;
  }

  // Avoid HEAD probes: Google may reject HEAD even when a real download is
  // allowed. Starting each download immediately also avoids a long-lived
  // sequential loop being suspended with the MV3 service worker.
  files.forEach((file, index) => {
    if (!file || typeof file.url !== "string" ||
        !/^https:\/\/(drive\.usercontent\.google\.com|docs\.google\.com)\//.test(file.url)) {
      results[index] = { success: false, filename: file?.filename || "", error: "Unsupported download URL." };
      reportProgress();
      return;
    }

    triggerDownload(file.url, file.filename, saveFolder, askEachTime)
      .then((downloadId) => {
        results[index] = { success: true, filename: file.filename || "", downloadId };
      })
      .catch((err) => {
        results[index] = { success: false, filename: file.filename || "", error: err.message };
      })
      .finally(reportProgress);
  });

  function reportProgress() {
    completed++;
    if (sender.tab?.id !== undefined) {
      chrome.tabs.sendMessage(sender.tab.id, {
        type: "BULK_DOWNLOAD_PROGRESS",
        completed,
        total: files.length,
      }, () => void chrome.runtime.lastError);
    }
    if (completed === files.length) sendResponse({ results });
  }
}

function triggerDownload(url, filename, saveFolder, askEachTime) {
  return new Promise((resolve, reject) => {
    const options = { url, conflictAction: "uniquify" };
    const safeFilename = sanitizeFilename(filename);
    // With no trustworthy name/extension, let Chrome use the server's
    // Content-Disposition or MIME type (important for extensionless PDFs).
    if (safeFilename) {
      // A subfolder is only meaningful together with a known filename.
      const folder = saveFolder ? `${saveFolder}/` : "";
      options.filename = folder + safeFilename;
    }
    // "Save As" lets the user pick any absolute location for each file.
    if (askEachTime) options.saveAs = true;

    chrome.downloads.download(options, (downloadId) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(downloadId);
    });
  });
}

function sanitizeFolderPath(path) {
  if (!path || typeof path !== "string") return "";
  return path
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .map((segment) =>
      segment
        .replace(/[?%*:|"<>\u0000-\u001f]/g, "-")
        .replace(/^\.+$/, "")
        .trim()
    )
    .filter((segment) => segment.length > 0)
    .join("/")
    .substring(0, 180);
}

function sanitizeFilename(name) {
  if (!name || typeof name !== "string") return "";
  return name
    .replace(/[\/\\?%*:|"<>\u0000-\u001f]/g, "-")
    .replace(/\s+/g, "_")
    .replace(/__+/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/^[_\-.]+|[_\-.]+$/g, "")
    .substring(0, 240);
}
