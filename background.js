// MV3 service worker for starting Classroom attachment downloads.

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "BULK_DOWNLOAD") {
    handleBulkDownload(message.files, sender, sendResponse, {
      saveFolder:  message.saveFolder,
      askEachTime: message.askEachTime,
    });
    return true;
  }

  if (message.type === "PING") {
    sendResponse({ status: "ok" });
  }
});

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
