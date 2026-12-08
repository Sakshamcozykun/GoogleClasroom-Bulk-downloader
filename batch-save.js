// batch-save.js — picks one folder for a whole Classroom download batch and
// writes every file into it with the File System Access API. Using one
// directory handle avoids a Save As dialog per file.
(function () {
  "use strict";

  const params    = new URLSearchParams(location.search);
  const jobId     = params.get("job");
  const jobKey    = jobId ? `cbd-job-${jobId}` : "";
  const ALLOWED_RE = /^https:\/\/(drive\.usercontent\.google\.com|docs\.google\.com)\//;

  const els = {
    subtitle:   document.getElementById("subtitle"),
    list:       document.getElementById("file-list"),
    progress:   document.getElementById("progress-wrap"),
    fill:       document.getElementById("progress-fill"),
    progressTx: document.getElementById("progress-text"),
    message:    document.getElementById("message"),
    pick:       document.getElementById("pick-btn"),
    fallback:   document.getElementById("fallback-btn"),
    close:      document.getElementById("close-btn"),
  };

  let files   = [];
  let queue   = [];
  let rowEls  = [];
  let busy    = false;
  let savedAll = false;

  function setMessage(text, type) {
    els.message.textContent = text;
    els.message.className = `message${type ? ` ${type}` : ""}`;
  }

  function storageGet(key) {
    return new Promise((resolve) => {
      chrome.storage.session.get(key, (res) => resolve(res ? res[key] : null));
    });
  }

  function storageRemove(key) {
    try { chrome.storage.session.remove(key); } catch (_) {}
  }

  function renderFiles() {
    els.list.textContent = "";
    rowEls = files.map((file, index) => {
      const li = document.createElement("li");

      const icon = document.createElement("span");
      icon.className = "file-icon";
      icon.textContent = "📄";

      const name = document.createElement("span");
      name.className = "file-name";
      name.textContent = file.filename || `File ${index + 1}`;
      name.title = name.textContent;

      const status = document.createElement("span");
      status.className = "file-status";
      status.textContent = "Waiting";

      li.append(icon, name, status);
      els.list.appendChild(li);
      return { li, name, status };
    });
  }

  function setRow(index, statusText, cls) {
    const row = rowEls[index];
    if (!row) return;
    row.status.textContent = statusText;
    row.status.className = `file-status${cls ? ` ${cls}` : ""}`;
  }

  function updateProgress(done, total) {
    els.progress.hidden = false;
    els.fill.style.width = total > 0 ? `${Math.round((done / total) * 100)}%` : "0%";
    els.progressTx.textContent = `${done} of ${total} file${total !== 1 ? "s" : ""}`;
  }

  // ── Filenames ──────────────────────────────────────────────────────────

  function sanitizeName(name, fallback) {
    let out = String(name || "")
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[. ]+$/, "");
    if (!out) out = fallback;
    return out.slice(0, 180);
  }

  function extensionForType(type) {
    const t = String(type || "").toLowerCase();
    if (t.includes("presentationml")) return ".pptx";
    if (t.includes("wordprocessingml")) return ".docx";
    if (t.includes("spreadsheetml")) return ".xlsx";
    if (t.includes("pdf")) return ".pdf";
    if (t.includes("zip")) return ".zip";
    if (t.includes("png")) return ".png";
    if (t.includes("jpeg")) return ".jpg";
    if (t.includes("text/plain")) return ".txt";
    return "";
  }

  function filenameFromResponse(res, provided, index) {
    const cd = res.headers.get("content-disposition") || "";
    let name = "";

    const starred = cd.match(/filename\*\s*=\s*([^']*)''([^;]+)/i);
    if (starred) {
      try { name = decodeURIComponent(starred[2].trim().replace(/^"|"$/g, "")); } catch (_) {}
    }
    if (!name) {
      const plain = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
      if (plain) name = plain[1].trim();
    }
    if (!name) name = provided;
    if (!name) {
      name = `download-${index + 1}${extensionForType(res.headers.get("content-type"))}`;
    }
    return sanitizeName(name, `download-${index + 1}`);
  }

  async function uniqueName(dir, name) {
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext  = dot > 0 ? name.slice(dot) : "";
    let candidate = name;
    let n = 1;

    // Directory handles can list files, so detecting a clash is cheap.
    for (;;) {
      try {
        await dir.getFileHandle(candidate);
      } catch (err) {
        if (err && err.name === "NotFoundError") return candidate;
        throw err;
      }
      candidate = `${base} (${n++})${ext}`;
    }
  }

  // ── Saving ─────────────────────────────────────────────────────────────

  async function saveFile(file, dir, index) {
    let res;
    try {
      res = await fetch(file.url, {
        credentials: "include",
        redirect: "follow",
        cache: "no-store",
      });
    } catch (err) {
      throw new Error(`Network error: ${err.message}`);
    }

    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText || ""}`.trim());

    const type = res.headers.get("content-type") || "";
    if (/text\/html/i.test(type)) {
      throw new Error("Google returned a sign-in page. Sign in, then reload this page.");
    }

    const name = await uniqueName(dir, filenameFromResponse(res, file.filename, index));
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();

    try {
      if (res.body && typeof res.body.pipeTo === "function") {
        await res.body.pipeTo(writable);
      } else {
        const blob = await res.blob();
        await writable.write(blob);
        await writable.close();
      }
    } catch (err) {
      try { await writable.abort(); } catch (_) {}
      throw err;
    }

    return name;
  }

  async function chooseFolderAndSave() {
    if (busy || savedAll) return;
    if (typeof window.showDirectoryPicker !== "function") {
      setMessage("This browser does not support choosing a folder. Use Chrome or Edge, or switch the save mode to Downloads.", "err");
      return;
    }

    busy = true;
    els.pick.disabled = true;
    els.close.hidden = true;
    els.fallback.hidden = true;

    let dir;
    try {
      setMessage("Pick a folder in the dialog — all selected files will go there.");
      dir = await window.showDirectoryPicker({
        id: "cbd-batch",
        mode: "readwrite",
        startIn: "downloads",
      });
    } catch (err) {
      if (err && err.name === "AbortError") {
        setMessage("Folder selection cancelled.", "");
      } else {
        setMessage(`Could not open the folder: ${err.message}`, "err");
      }
      busy = false;
      els.pick.disabled = false;
      return;
    }

    // Make sure read/write access is really granted for this folder.
    try {
      if (typeof dir.queryPermission === "function") {
        const state = await dir.queryPermission({ mode: "readwrite" });
        if (state !== "granted" && typeof dir.requestPermission === "function") {
          const next = await dir.requestPermission({ mode: "readwrite" });
          if (next !== "granted") throw new Error("Folder permission was not granted.");
        }
      }
    } catch (err) {
      setMessage(`Folder permission denied: ${err.message}`, "err");
      busy = false;
      els.pick.disabled = false;
      return;
    }

    const total = queue.length;
    const failed = [];
    let done = 0;

    updateProgress(0, total);
    els.progressTx.textContent = `0 of ${total} files`;

    for (const index of queue) {
      const file = files[index];
      setRow(index, "Saving…", "pending");
      setMessage(`Saving ${done + 1} of ${total}…`);

      try {
        const savedName = await saveFile(file, dir, index);
        if (rowEls[index]) {
          rowEls[index].name.textContent = savedName;
          rowEls[index].name.title = savedName;
        }
        setRow(index, "Saved", "ok");
      } catch (err) {
        setRow(index, "Failed", "err");
        if (rowEls[index]) {
          rowEls[index].li.title = err.message || String(err);
        }
        failed.push(index);
      }

      done++;
      updateProgress(done, total);
    }

    queue = failed;
    const okCount = total - failed.length;

    if (failed.length === 0) {
      savedAll = true;
      els.pick.disabled = true;
      els.close.hidden = false;
      setMessage(`✅ Saved ${okCount} file${okCount !== 1 ? "s" : ""} to the selected folder.`, "ok");
      els.subtitle.textContent = "All files saved.";
      storageRemove(jobKey);
    } else {
      els.pick.disabled = false;
      els.pick.textContent = `Retry ${failed.length} failed file${failed.length !== 1 ? "s" : ""}`;
      els.close.hidden = false;
      els.fallback.hidden = false;
      setMessage(
        `Saved ${okCount} of ${total}. ${failed.length} failed — hover a failed file for details.`,
        "err"
      );
    }

    busy = false;
  }

  // Escape hatch for files Google refuses to hand to fetch() (for example an
  // expired session): hand the remaining files back to the downloads API.
  async function fallbackToDownloads() {
    if (busy) return;
    const items = queue.map((index) => files[index]);
    if (items.length === 0) return;
    if (!chrome.downloads || typeof chrome.downloads.download !== "function") {
      setMessage("The downloads API is unavailable. Reload the extension.", "err");
      return;
    }

    busy = true;
    els.pick.disabled = true;
    els.fallback.disabled = true;

    let ok = 0;
    for (const file of items) {
      const filename = sanitizeName(file.filename, "");
      await new Promise((resolve) => {
        const options = { url: file.url, conflictAction: "uniquify" };
        if (filename) options.filename = filename;
        chrome.downloads.download(options, (id) => {
          if (!chrome.runtime.lastError && id !== undefined) ok++;
          resolve();
        });
      });
    }

    els.fallback.hidden = true;
    els.close.hidden = false;
    setMessage(`Sent ${ok} of ${items.length} file${items.length !== 1 ? "s" : ""} to Downloads.`, ok === items.length ? "ok" : "err");
    busy = false;
  }

  // ── Init ───────────────────────────────────────────────────────────────

  async function init() {
    if (!jobKey) {
      setMessage("No batch information was provided. Reopen the panel and try again.", "err");
      return;
    }
    if (!chrome || !chrome.storage || !chrome.storage.session) {
      setMessage("The storage API is unavailable. Reload the extension.", "err");
      return;
    }

    const job = await storageGet(jobKey);
    if (!job || !Array.isArray(job.files) || job.files.length === 0) {
      els.subtitle.textContent = "Batch unavailable";
      setMessage("This batch has expired. Return to Classroom and click Download again.", "err");
      return;
    }

    files = job.files.filter((f) => f && typeof f.url === "string" && ALLOWED_RE.test(f.url));
    if (files.length === 0) {
      els.subtitle.textContent = "Batch unavailable";
      setMessage("No valid download links were found in this batch.", "err");
      return;
    }

    queue = files.map((_, index) => index);
    els.subtitle.textContent = `${files.length} file${files.length !== 1 ? "s" : ""} ready to save into one folder.`;
    renderFiles();
    els.pick.disabled = false;
  }

  els.pick.addEventListener("click", chooseFolderAndSave);
  els.fallback.addEventListener("click", fallbackToDownloads);
  els.close.addEventListener("click", () => window.close());

  init();
})();
