// content.js — Google Classroom Bulk Downloader (v2.6 — Scroll Bug Fix + Refresh Button)
//
// New in v2.6:
//  1. Scroll Bug Fix: Replaced getBoundingClientRect() visibility check with a
//     DOM-state check (offsetParent / computed display+visibility). The old check
//     incorrectly treated elements scrolled out of the viewport as invisible,
//     causing checkboxes on cards above the scroll position to disappear.
//  2. Refresh Button: Added a refresh button to the toolbar header. One click wipes
//     all injected checkboxes and re-runs full injection — useful when Classroom's
//     lazy renderer mutates the DOM after initial load.
//
// Retained from v2.5: Theme system, format hint, integrated URL observer.
// Retained from v2.4: authuser fix, Drive file extension fix, cleanAriaLabel.

(function () {
  "use strict";

  const TOOLBAR_ID           = "cbd-toolbar";
  const CHECKBOX_CLASS       = "cbd-checkbox";
  const OBSERVER_DEBOUNCE_MS = 700;
  const THEME_KEY            = "cbd-theme"; // "light" | "dark"
  const SAVE_MODE_KEY        = "cbd-save-mode";   // "downloads" | "folder" | "ask"
  const SAVE_FOLDER_KEY      = "cbd-save-folder"; // subfolder inside Downloads
  const SAVE_AS_KEY          = "cbd-save-as";     // legacy key (migrated to mode)
  const SAVE_MODES           = ["downloads", "folder", "ask"];
  const HINT_KEY             = "cbd-format-hint-dismissed";

  // ── Drive / Docs URL regexes ───────────────────────────────────
  const DRIVE_FILE_VIEW_RE = /drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/;
  const DRIVE_ID_PARAM_RE  = /[?&]id=([a-zA-Z0-9_-]+)/;
  const DRIVE_UC_RE        = /drive\.google\.com\/uc[?]/;
  const DOCS_RE            = /docs\.google\.com\/(document|spreadsheets|presentation|forms)\/d\/([a-zA-Z0-9_-]+)/;

  // ── Links to ALWAYS exclude ────────────────────────────────────
  const EXCLUDE_HREF_RE = [
    /accounts\.google\.com/,
    /support\.google\.com/,
    /policies\.google\.com/,
    /drive\.google\.com\/#/,
    /drive\.google\.com\/drive\/folders/,
    /docs\.google\.com\/?$/,
    /classroom\.google\.com\/(u\/\d+\/?)?$/,
  ];

  // ── Ancestor elements that are never attachment containers ─────
  const EXCLUDE_ANCESTOR = [
    "header", "nav",
    '[role="navigation"]',
    '[role="banner"]',
    '[role="menubar"]',
    '[aria-label="Main menu"]',
    '[aria-label="User menu"]',
    ".gb_Na",
  ];

  // ── File-type label strings Classroom appends inside card text ─
  const FILE_TYPE_SUFFIXES = [
    "Microsoft PowerPoint","Microsoft Word","Microsoft Excel",
    "PDF","Google Slides","Google Docs","Google Sheets","Google Forms",
    "Image","Video","Audio","ZIP","Text","Folder",
  ];

  // ── Export format options ──────────────────────────────────────
  const FORMAT_OPTIONS = [
    { value: "original", label: "Original" },
    { value: "pdf",      label: "PDF"      },
    { value: "docx",     label: "DOCX"     },
    { value: "pptx",     label: "PPTX"     },
  ];

  // ── Valid export formats per docType ──────────────────────────
  const VALID_FORMATS = {
    doc:   ["pdf", "docx"],
    sheet: ["pdf", "xlsx"],
    slide: ["pdf", "pptx"],
    form:  ["pdf"],
    drive: [],    // binary blob — always "original"
  };

  // ── Native extensions for "original" export ───────────────────
  const ORIGINAL_EXT = {
    doc:   ".docx",
    sheet: ".xlsx",
    slide: ".pptx",
    form:  ".pdf",   // forms export as PDF
    drive: "",       // unknown; keep as-is
  };

  // ── State ───────────────────────────────────────────────────────
  let mutationObserver = null;
  let debounceTimer    = null;
  let isDownloading    = false;
  let selectedFormat   = "original";
  let dragActive       = false;
  let dragOffsetX      = 0, dragOffsetY = 0;
  let dragStartClientX = 0, dragStartClientY = 0;
  let dragMoved        = false;  // moved far enough to count as a drag
  let dragFromMini     = false;  // drag started on the collapsed icon
  let suppressMiniClick = false; // don't expand after dragging the icon
  let panelLeft        = null, panelTop = null;
  let panelWidth       = null, panelHeight = null;
  let currentTheme     = null; // "light" | "dark" (resolved at init)
  let manualTheme      = false; // true once the user has manually toggled the theme
  let resizeActive     = false;
  let resizeDir        = "se"; // "nw" | "ne" | "sw" | "se"
  let resizeStartX     = 0, resizeStartY = 0;
  let resizeStartWidth = 0, resizeStartHeight = 0;
  let resizeStartLeft  = 0, resizeStartTop = 0;
  let shortcutsHintVisible = false;
  let lastUrl          = location.href;
  // True when the user explicitly closed the panel (X button / Escape).
  // While true, DOM mutations must NOT bring the panel back.
  let panelClosed      = false;
  // True when the body is collapsed to just the header.
  let collapsed        = false;
  // Save-location preferences.
  let saveFolder       = "";         // subfolder relative to Downloads
  let saveMode         = "downloads"; // "downloads" | "folder" | "ask"
  let hintDismissed    = false;       // hide the format note once dismissed

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "BULK_DOWNLOAD_PROGRESS" && isDownloading) {
      showProgress(message.completed, message.total);
    }
  });

  // ── Bound drag handlers ─────────────────────────────────────────
  let _onMouseMove = null;
  let _onMouseUp   = null;

  // ══════════════════════════════════════════════════════════════
  //  THEME
  // ══════════════════════════════════════════════════════════════

  function detectSystemTheme() {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark" : "light";
  }

  function applyTheme(theme) {
    currentTheme = theme;
    document.documentElement.setAttribute("data-cbd-theme", theme);
    const btn = document.getElementById("cbd-theme-btn");
    if (btn) {
      btn.textContent = theme === "dark" ? "☀" : "☾";
      btn.title = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
    }
  }

  function loadThemePref(cb) {
    try {
      chrome.storage.local.get([THEME_KEY], (res) => {
        const stored = res && res[THEME_KEY];
        if (stored === "light" || stored === "dark") {
          manualTheme = true;
          cb(stored);
        } else {
          manualTheme = false;
          cb(detectSystemTheme());
        }
      });
    } catch (_) {
      manualTheme = false;
      cb(detectSystemTheme());
    }
  }

  function saveThemePref(theme) {
    try { chrome.storage.local.set({ [THEME_KEY]: theme }); } catch (_) {}
  }

  function toggleTheme() {
    manualTheme = true;
    const next = currentTheme === "dark" ? "light" : "dark";
    applyTheme(next);
    saveThemePref(next);
  }

  // ══════════════════════════════════════════════════════════════
  //  SAVE LOCATION PREFERENCES
  // ══════════════════════════════════════════════════════════════

  // Chrome only lets an extension place files inside the Downloads folder
  // (plus subfolders) without asking. Absolute paths are not allowed for
  // security reasons; "Ask where to save" hands full control to the user.
  function sanitizeFolderPref(value) {
    if (!value || typeof value !== "string") return "";
    return value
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

  function loadSavePrefs(cb) {
    try {
      chrome.storage.local.get([SAVE_MODE_KEY, SAVE_FOLDER_KEY, SAVE_AS_KEY], (res) => {
        saveFolder = sanitizeFolderPref(res && res[SAVE_FOLDER_KEY]);

        const storedMode = res && res[SAVE_MODE_KEY];
        if (SAVE_MODES.includes(storedMode)) {
          saveMode = storedMode;
        } else if (res && res[SAVE_AS_KEY] === true) {
          // Migrate the old "ask each file" checkbox.
          saveMode = "ask";
        } else {
          saveMode = "downloads";
        }

        if (typeof cb === "function") cb();
      });
    } catch (_) {
      if (typeof cb === "function") cb();
    }
  }

  function saveSavePrefs() {
    try {
      chrome.storage.local.set({
        [SAVE_MODE_KEY]:   saveMode,
        [SAVE_FOLDER_KEY]: saveFolder,
      });
    } catch (_) {}
  }

  function updateSavePreview() {
    const el   = document.getElementById("cbd-save-preview");
    const wrap = document.getElementById("cbd-subfolder-wrap");
    if (wrap) wrap.style.display = saveMode === "downloads" ? "" : "none";
    if (!el) return;

    if (saveMode === "folder") {
      el.textContent = "Pick once per batch";
      el.title = "Choose a folder once, then every selected file is saved there.";
    } else if (saveMode === "ask") {
      el.textContent = "Ask each file";
      el.title = "A Save As dialog opens for every download.";
    } else {
      const folder = sanitizeFolderPref(saveFolder);
      el.textContent = folder ? `Downloads/${folder}` : "Downloads";
      el.title = "Files are saved inside this folder under your Downloads.";
    }
  }

  // Apply loaded preferences to the controls if the toolbar already exists.
  function syncSaveControls() {
    const modeSelect  = document.getElementById("cbd-save-mode");
    const folderInput = document.getElementById("cbd-save-folder");
    if (modeSelect)  modeSelect.value  = saveMode;
    if (folderInput) folderInput.value = saveFolder;
    updateSavePreview();
  }

  // ══════════════════════════════════════════════════════════════
  //  DISMISSIBLE FORMAT HINT
  // ══════════════════════════════════════════════════════════════

  function applyHintVisibility() {
    const hint = document.getElementById("cbd-format-hint");
    if (hint) hint.style.display = hintDismissed ? "none" : "";
  }

  function loadHintPref(cb) {
    try {
      chrome.storage.local.get([HINT_KEY], (res) => {
        hintDismissed = !!(res && res[HINT_KEY]);
        if (typeof cb === "function") cb();
      });
    } catch (_) {
      if (typeof cb === "function") cb();
    }
  }

  function dismissHint() {
    hintDismissed = true;
    applyHintVisibility();
    try { chrome.storage.local.set({ [HINT_KEY]: true }); } catch (_) {}
  }

  // ═══════════════════════════════════════════════════════════════
  //  KEYBOARD SHORTCUTS
  // ═══════════════════════════════════════════════════════════════

  // Returns true if the event target is an editable field where shortcuts
  // should be suppressed (so Ctrl+A doesn't select page text while typing).
  function isEditableTarget(e) {
    const t = e.target;
    if (!t) return false;
    const tag = t.tagName && t.tagName.toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return true;
    if (t.isContentEditable) return true;
    return false;
  }

  function isCmdCtrl(e) {
    return e.metaKey || e.ctrlKey;
  }

  function toggleShortcutsHint() {
    shortcutsHintVisible = !shortcutsHintVisible;
    const hint = document.getElementById("cbd-shortcuts-hint");
    if (!hint) return;
    hint.style.display = shortcutsHintVisible ? "" : "none";
    if (shortcutsHintVisible) {
      setTimeout(() => { shortcutsHintVisible = false; hint.style.display = "none"; }, 6000);
    }
  }

  function initKeyboardShortcuts() {
    if (window.__cbdShortcutsBound) return;
    window.__cbdShortcutsBound = true;

    document.addEventListener("keydown", (e) => {
      // Always allow Escape to close the panel
      if (e.key === "Escape") {
        const toolbar = document.getElementById(TOOLBAR_ID);
        if (toolbar && !panelClosed && toolbar.style.display !== "none") {
          e.preventDefault();
          closePanel();
        }
        return;
      }

      // Suppress shortcuts when user is typing in an editable field
      if (isEditableTarget(e)) return;

      if (e.key === "?") {
        e.preventDefault();
        toggleShortcutsHint();
        return;
      }

      if (!isCmdCtrl(e)) return;

      if (e.key === "a" || e.key === "A") {
        e.preventDefault();
        const sa = document.getElementById("cbd-select-all");
        if (sa) {
          sa.checked = !sa.checked;
          sa.dispatchEvent(new Event("change", { bubbles: true }));
        }
        return;
      }

      if (e.key === "d" || e.key === "D") {
        e.preventDefault();
        const btn = document.getElementById("cbd-download-btn");
        if (btn && !btn.disabled) btn.click();
        return;
      }
    }, true); // capture phase so we can intercept before page handlers
  }

  // ══════════════════════════════════════════════════════════════
  //  INIT — with retries for Classroom's late-rendered React DOM
  // ══════════════════════════════════════════════════════════════

  function init() {
    runInjection();
    observeDOM();
    initKeyboardShortcuts();
  }

  function scheduleInit(baseDelay) {
    setTimeout(() => {
      init();
      setTimeout(runInjection, baseDelay + 1200);
      setTimeout(runInjection, baseDelay + 2800);
    }, baseDelay);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => scheduleInit(500));
  } else {
    scheduleInit(500);
  }

  loadThemePref((t) => applyTheme(t));
  loadSavePrefs(() => syncSaveControls());
  loadHintPref(() => applyHintVisibility());

  // Follow system theme changes unless the user has made a manual choice.
  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
      if (!manualTheme) {
        applyTheme(e.matches ? "dark" : "light");
      }
    });
  }

  // ── DOM-state visibility — TRUE if element is rendered in the document,
  //    regardless of scroll position. getBoundingClientRect() must NOT be
  //    used here because it returns zero dimensions for elements scrolled
  //    out of view in Classroom's virtual-scroll layout, which was the
  //    root cause of checkboxes disappearing after scrolling down.
  //    We instead check CSS display/visibility and whether the element is
  //    attached to the live document tree.
  function isElementInDOM(el) {
    if (!el || !document.contains(el)) return false;
    // Walk up the tree checking that no ancestor hides the element
    let node = el;
    while (node && node !== document.documentElement) {
      const s = getComputedStyle(node);
      if (s.display === "none" || s.visibility === "hidden") return false;
      node = node.parentElement;
    }
    return true;
  }

  // ══════════════════════════════════════════════════════════════
  //  DOM OBSERVATION (Integrated URL tracking)
  // ══════════════════════════════════════════════════════════════

  function observeDOM() {
    if (mutationObserver) mutationObserver.disconnect();
    mutationObserver = new MutationObserver(() => {
      // Catch SPA URL changes instantly and wipe the slate clean
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        cleanup();
        scheduleInit(200);
        return;
      }

      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(runInjection, OBSERVER_DEBOUNCE_MS);
    });
    mutationObserver.observe(document.body, {
      childList:  true,
      subtree:    true,
      attributes: true,
      attributeFilter: ["class", "data-item-id"],
    });
  }

  // ══════════════════════════════════════════════════════════════
  //  MAIN INJECTION ORCHESTRATOR
  // ══════════════════════════════════════════════════════════════

  function runInjection() {
    const cards = findAttachmentCards();

    if (cards.length === 0) {
      const existing = document.getElementById(TOOLBAR_ID);
      if (existing) existing.style.display = "none";
      hideRestoreButton();
      return;
    }

    injectCheckboxes(cards);
    injectOrUpdateToolbar();

    // Respect an explicit close: DOM mutations (including the page's own
    // re-renders) alongside status updates repeatedly fire runInjection and
    // used to force the panel back into view a few seconds after closing.
    const toolbar = document.getElementById(TOOLBAR_ID);
    if (toolbar) toolbar.style.display = panelClosed ? "none" : "";
    if (panelClosed) showRestoreButton();
    else hideRestoreButton();
  }

  // ══════════════════════════════════════════════════════════════
  //  ATTACHMENT DETECTION
  // ══════════════════════════════════════════════════════════════

  function findAttachmentCards() {
    const cards  = [];
    const seenId = new Set();

    const allAnchors = Array.from(document.querySelectorAll(
      'a[href*="drive.google.com"], a[href*="docs.google.com"]'
    ));

    for (const anchor of allAnchors) {
      // Skip elements that are hidden by CSS (e.g. cached SPA pages),
      // but do NOT filter by viewport position — scroll must not matter.
      if (!isElementInDOM(anchor)) continue;

      const url = anchor.href;
      if (!url) continue;
      if (!isDownloadableLink(url)) continue;
      if (isExcludedHref(url)) continue;
      if (isInsideExcludedAncestor(anchor)) continue;

      const fileId = extractFileId(url);
      if (!fileId) continue;
      if (seenId.has(fileId)) continue;
      seenId.add(fileId);

      const card = getCardContainer(anchor);
      if (!card) continue;
      
      cards.push({ anchor, card, url, fileId });
    }

    return cards;
  }

  function isDownloadableLink(url) {
    return (
      url.includes("drive.google.com/file/d/")          ||
      url.includes("drive.google.com/open")             ||
      url.includes("drive.google.com/uc")               ||
      url.includes("docs.google.com/document/d/")       ||
      url.includes("docs.google.com/spreadsheets/d/")   ||
      url.includes("docs.google.com/presentation/d/")   ||
      url.includes("docs.google.com/forms/d/")
    );
  }

  function isExcludedHref(url) {
    return EXCLUDE_HREF_RE.some((re) => re.test(url));
  }

  function isInsideExcludedAncestor(el) {
    for (const sel of EXCLUDE_ANCESTOR) {
      try { if (el.closest(sel)) return true; } catch (_) {}
    }
    return false;
  }

  function getCardContainer(anchor) {
    const candidates = [
      anchor.closest('[class*="uDqtEb"]'),
      anchor.closest('[class*="aJGgoc"]'),
      anchor.closest('[class*="YVvGBb"]'),
      anchor.closest('[class*="vwNuXb"]'),
      anchor.closest('[class*="MRmBne"]'),
      anchor.closest('[class*="yO6bme"]'),
      anchor.closest('[class*="vv5LJb"]'),
      anchor.closest("li"),
      anchor.closest('[role="listitem"]'),
      anchor.closest('[class*="card"]'),
      anchor.closest('[class*="attachment"]'),
      anchor.closest('[class*="material"]'),
      anchor.closest("div[data-item-id]"),
      anchor.parentElement,
    ];
    for (const el of candidates) {
      if (el && el !== document.body && el !== document.documentElement) return el;
    }
    return null;
  }

  // ══════════════════════════════════════════════════════════════
  //  CHECKBOX INJECTION
  // ══════════════════════════════════════════════════════════════

  function injectCheckboxes(attachmentCards) {
    attachmentCards.forEach(({ card, url, fileId, anchor }) => {
      if (card.dataset.cbdInjected) return;
      card.dataset.cbdInjected = "true";

      const computed = getComputedStyle(card);
      if (computed.position === "static") {
        card.dataset.cbdPreviousPosition = card.style.position;
        card.style.position = "relative";
      }

      const wrapper       = document.createElement("label");
      wrapper.className   = "cbd-checkbox-label";
      wrapper.title       = "Select for download";

      const checkbox               = document.createElement("input");
      checkbox.type                = "checkbox";
      checkbox.className           = CHECKBOX_CLASS;
      checkbox.dataset.url         = url;
      checkbox.dataset.fileId      = fileId;
      checkbox.dataset.docType     = getDocType(url);
      checkbox.dataset.filename    = deriveFilename(anchor, url);

      checkbox.addEventListener("click",  (e) => e.stopPropagation());
      checkbox.addEventListener("change", updateToolbarState);

      const checkmark     = document.createElement("span");
      checkmark.className = "cbd-checkmark";

      wrapper.appendChild(checkbox);
      wrapper.appendChild(checkmark);
      card.appendChild(wrapper);
    });
  }

  // ══════════════════════════════════════════════════════════════
  //  FILE ID EXTRACTION
  // ══════════════════════════════════════════════════════════════

  function extractFileId(url) {
    if (!url) return null;
    let m = url.match(DRIVE_FILE_VIEW_RE);
    if (m) return m[1];
    m = url.match(DOCS_RE);
    if (m) return m[2];
    m = url.match(DRIVE_ID_PARAM_RE);
    if (m) return m[1];
    if (DRIVE_UC_RE.test(url)) {
      m = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
      if (m) return m[1];
    }
    return null;
  }

  function getDocType(url) {
    if (!url) return "drive";
    if (url.includes("docs.google.com/document"))     return "doc";
    if (url.includes("docs.google.com/spreadsheets")) return "sheet";
    if (url.includes("docs.google.com/presentation")) return "slide";
    if (url.includes("docs.google.com/forms"))        return "form";
    return "drive";
  }

  // ══════════════════════════════════════════════════════════════
  //  EXPORT URL BUILDER (WITH AUTHUSER FIX)
  // ══════════════════════════════════════════════════════════════

  // Returns the numeric account index from the Classroom URL (/u/N/) or "0"
  function getAuthIndex() {
    const m = location.pathname.match(/^\/u\/(\d+)/);
    return m ? m[1] : "0";
  }

  function buildDownloadUrl(fileId, docType, format, _originalUrl) {
    const authIndex = getAuthIndex();

    if (docType === "drive") {
      // drive.usercontent.google.com is Google's current download domain.
      // The old drive.google.com/uc endpoint returns 403 for Classroom-shared files.
      return `https://drive.usercontent.google.com/download?id=${fileId}&export=download&authuser=${authIndex}&confirm=t`;
    }

    const appPath = {
      doc:   "document",
      sheet: "spreadsheets",
      slide: "presentation",
      form:  "forms",
    }[docType];

    let exportFormat = format;
    if (format === "original") {
      exportFormat = { doc: "docx", sheet: "xlsx", slide: "pptx", form: "pdf" }[docType];
    } else {
      const valid = VALID_FORMATS[docType] || [];
      if (!valid.includes(format)) exportFormat = "pdf";
    }

    // /u/{authIndex}/ ensures the export is served under the correct Google session
    const base = `https://docs.google.com/u/${authIndex}/${appPath}/d/${fileId}`;
    if (docType === "slide") return `${base}/export/${exportFormat}`;
    return `${base}/export?format=${exportFormat}`;
  }

  // ══════════════════════════════════════════════════════════════
  //  FILENAME BUILDER — CORRUPT/UNREADABLE FILE FIX
  // ══════════════════════════════════════════════════════════════

  function buildFilename(rawName, docType, format) {
    if (!rawName) return "";

    // Standard Drive files (PDFs, PPTXs, zips, images) are binary blobs.
    // They cannot be converted by the export endpoint, so we must NEVER
    // alter, strip, or force a new extension on them.
    if (docType === "drive") {
      const name = rawName.replace(/[.:]+$/, "").trim();
      // Without a known extension let Chrome infer the server's suggested
      // filename/MIME type, so a PDF is not saved as an extensionless file.
      return /\.[a-zA-Z0-9]{1,10}$/.test(name) ? name : "";
    }

    // For Google Docs/Sheets/Slides, strip any accidental extension
    // and apply the correct conversion extension based on the dropdown.
    const base = rawName.replace(/\.[a-zA-Z0-9]{1,5}$/, "").trim();
    if (!base) return "";

    let ext;
    if (format === "original") {
      ext = ORIGINAL_EXT[docType] || "";
    } else {
      const valid = VALID_FORMATS[docType] || [];
      const resolvedFormat = valid.includes(format) ? format : "pdf";
      ext = ({
        pdf:  ".pdf",
        docx: ".docx",
        pptx: ".pptx",
        xlsx: ".xlsx",
      })[resolvedFormat] || "";
    }

    return base + ext;
  }

  // ══════════════════════════════════════════════════════════════
  //  TOOLBAR
  // ══════════════════════════════════════════════════════════════

  function injectOrUpdateToolbar() {
    let toolbar = document.getElementById(TOOLBAR_ID);
    if (!toolbar) {
      toolbar = buildToolbar();
      document.body.appendChild(toolbar);
      // Re-apply theme so the new button picks up the correct icon/title
      if (currentTheme) applyTheme(currentTheme);
    }
    updateToolbarState();
    syncSaveControls();
    applyHintVisibility();
  }

  function buildToolbar() {
    const toolbar = document.createElement("div");
    toolbar.id = TOOLBAR_ID;

    const fmtOptions = FORMAT_OPTIONS
      .map((f) => `<option value="${f.value}"${f.value === selectedFormat ? " selected" : ""}>${f.label}</option>`)
      .join("");

    toolbar.innerHTML = `
      <div class="cbd-drag-handle" id="cbd-drag-handle">
        <span class="cbd-drag-dots" aria-hidden="true">⠿</span>
        <span class="cbd-panel-title">Bulk Download</span>
        <button class="cbd-icon-btn cbd-mini-btn" id="cbd-mini-btn" title="Expand panel" aria-label="Expand panel">⬇</button>
        <button class="cbd-icon-btn" id="cbd-refresh-btn" title="Refresh checkboxes" aria-label="Refresh checkboxes">↺</button>
        <button class="cbd-icon-btn" id="cbd-theme-btn" title="Toggle theme" aria-label="Toggle theme">☾</button>
        <button class="cbd-icon-btn" id="cbd-collapse-btn" title="Collapse" aria-label="Collapse">−</button>
        <button class="cbd-icon-btn" id="cbd-close-btn" title="Close panel" aria-label="Close panel">✕</button>
      </div>
      <div class="cbd-panel-body" id="cbd-panel-body">
        <label class="cbd-select-all-label">
          <input type="checkbox" id="cbd-select-all" class="${CHECKBOX_CLASS}" />
          <span class="cbd-checkmark"></span>
          <span class="cbd-label-text">Select All</span>
        </label>
        <span class="cbd-count-badge" id="cbd-count">0 of 0 files</span>
        <div class="cbd-format-row">
          <label class="cbd-format-label" for="cbd-format-select">Format</label>
          <select class="cbd-format-select" id="cbd-format-select">${fmtOptions}</select>
        </div>
        <div class="cbd-format-hint" id="cbd-format-hint">
          <span class="cbd-format-hint-text">
            Native Google Docs, Sheets &amp; Slides convert perfectly. Files the teacher uploaded (PDF, PPTX, etc.) keep their original format. Uploaded .pptx files are already editable in PowerPoint; Google has no legacy .ppt export.
          </span>
          <button class="cbd-hint-dismiss" id="cbd-hint-dismiss" type="button"
                  title="Dismiss this note" aria-label="Dismiss this note">✕</button>
        </div>
        <div class="cbd-save-block">
          <div class="cbd-save-head">
            <label class="cbd-format-label" for="cbd-save-mode">Save to</label>
            <span class="cbd-save-preview" id="cbd-save-preview">Downloads</span>
          </div>
          <select class="cbd-save-select" id="cbd-save-mode">
            <option value="downloads">Downloads (default)</option>
            <option value="folder">Choose folder for this batch</option>
            <option value="ask">Ask for each file</option>
          </select>
          <div class="cbd-subfolder-wrap" id="cbd-subfolder-wrap">
            <input class="cbd-save-folder" id="cbd-save-folder" type="text"
                   placeholder="Subfolder (optional), e.g. Classroom/CSE"
                   title="A subfolder inside your Downloads folder."
                   spellcheck="false" autocomplete="off" />
          </div>
        </div>
        <div class="cbd-btn-row">
          <button class="cbd-btn cbd-btn-secondary" id="cbd-clear-btn">Clear</button>
          <button class="cbd-btn cbd-btn-primary" id="cbd-download-btn" disabled>⬇ Download</button>
        </div>
        <div class="cbd-progress-bar" id="cbd-progress-bar">
          <div class="cbd-progress-fill" id="cbd-progress-fill"></div>
        </div>
        <span class="cbd-status" id="cbd-status"></span>
        <div class="cbd-shortcuts-hint" id="cbd-shortcuts-hint" style="display:none;">
          <strong>Shortcuts:</strong>
          <span class="cbd-kbd">⌘/Ctrl</span>+<span class="cbd-kbd">A</span> Select All ·
          <span class="cbd-kbd">⌘/Ctrl</span>+<span class="cbd-kbd">D</span> Download ·
          <span class="cbd-kbd">Esc</span> Close ·
          <span class="cbd-kbd">?</span> Help
        </div>
      </div>
      <div class="cbd-resize-handle cbd-resize-nw" data-resize="nw" aria-hidden="true"></div>
      <div class="cbd-resize-handle cbd-resize-ne" data-resize="ne" aria-hidden="true"></div>
      <div class="cbd-resize-handle cbd-resize-sw" data-resize="sw" aria-hidden="true"></div>
      <div class="cbd-resize-handle cbd-resize-se" data-resize="se" aria-hidden="true"></div>
    `;

    toolbar.querySelector("#cbd-collapse-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      setCollapsed(!collapsed);
    });
    toolbar.querySelector("#cbd-collapse-btn").addEventListener("mousedown", (e) => e.stopPropagation());

    toolbar.querySelector("#cbd-mini-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      // The icon also acts as a drag handle while collapsed: if the pointer
      // moved, this click ends a drag and must not expand the panel.
      if (suppressMiniClick) {
        suppressMiniClick = false;
        return;
      }
      setCollapsed(false);
    });
    // No mousedown stopPropagation here — the drag handler needs the event so
    // the minimized icon can be repositioned.

    toolbar.querySelector("#cbd-close-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      closePanel();
    });
    toolbar.querySelector("#cbd-close-btn").addEventListener("mousedown", (e) => e.stopPropagation());

    toolbar.querySelector("#cbd-refresh-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      refreshCheckboxes();
    });
    toolbar.querySelector("#cbd-refresh-btn").addEventListener("mousedown", (e) => e.stopPropagation());

    toolbar.querySelector("#cbd-theme-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      toggleTheme();
    });
    // Prevent drag from starting when clicking the theme button
    toolbar.querySelector("#cbd-theme-btn").addEventListener("mousedown", (e) => e.stopPropagation());

    toolbar.querySelector("#cbd-select-all").addEventListener("change", (e) =>
      toggleSelectAll(e.target.checked)
    );
    toolbar.querySelector("#cbd-download-btn").addEventListener("click", startDownload);
    toolbar.querySelector("#cbd-clear-btn").addEventListener("click", clearSelection);
    toolbar.querySelector("#cbd-format-select").addEventListener("change", (e) => {
      selectedFormat = e.target.value;
    });

    const modeSelect = toolbar.querySelector("#cbd-save-mode");
    modeSelect.value = saveMode;
    modeSelect.addEventListener("change", (e) => {
      saveMode = SAVE_MODES.includes(e.target.value) ? e.target.value : "downloads";
      saveSavePrefs();
      updateSavePreview();
    });

    const folderInput = toolbar.querySelector("#cbd-save-folder");
    folderInput.value = saveFolder;
    folderInput.addEventListener("input", (e) => {
      saveFolder = e.target.value;
      saveSavePrefs();
      updateSavePreview();
    });
    folderInput.addEventListener("blur", () => {
      saveFolder = sanitizeFolderPref(folderInput.value);
      folderInput.value = saveFolder;
      saveSavePrefs();
      updateSavePreview();
    });

    updateSavePreview();

    const hintDismiss = toolbar.querySelector("#cbd-hint-dismiss");
    hintDismiss.addEventListener("click", (e) => {
      e.stopPropagation();
      dismissHint();
    });
    hintDismiss.addEventListener("mousedown", (e) => e.stopPropagation());
    applyHintVisibility();

    attachDragHandlers(toolbar);
    attachResizeHandlers(toolbar);

    if (panelLeft !== null && panelTop !== null) {
      toolbar.style.right = "auto";
      toolbar.style.left  = `${panelLeft}px`;
      toolbar.style.top   = `${panelTop}px`;
    }

    if (panelWidth !== null)  toolbar.style.width  = `${panelWidth}px`;
    if (panelHeight !== null) toolbar.style.height = `${panelHeight}px`;

    return toolbar;
  }

  // ── Open / close / collapse ───────────────────────────────────

  // Collapse shrinks the panel down to a single circular icon. Clicking that
  // icon (or the collapse button again) restores the previous size.
  function setCollapsed(next) {
    const toolbar = document.getElementById(TOOLBAR_ID);
    collapsed = next;
    if (!toolbar) return;

    const body = toolbar.querySelector("#cbd-panel-body");
    const btn  = toolbar.querySelector("#cbd-collapse-btn");

    toolbar.classList.toggle("cbd-collapsed", collapsed);
    if (body) body.style.display = collapsed ? "none" : "";

    if (btn) {
      btn.textContent = collapsed ? "+" : "−";
      btn.title       = collapsed ? "Expand" : "Collapse";
      btn.setAttribute("aria-label", collapsed ? "Expand" : "Collapse");
    }
  }

  function closePanel() {
    panelClosed = true;
    const toolbar = document.getElementById(TOOLBAR_ID);
    if (toolbar) toolbar.style.display = "none";
    showRestoreButton();
  }

  function openPanel() {
    panelClosed = false;
    // Re-sync in case the page changed while the panel was closed.
    runInjection();
    hideRestoreButton();
    setCollapsed(false);
    const toolbar = document.getElementById(TOOLBAR_ID);
    if (toolbar) toolbar.style.display = "";
  }

  // Small floating pill so the panel can be reopened after closing it.
  // Previously the status told users to "click Refresh", but Refresh lives
  // inside the panel they had just hidden, so there was no way back.
  function ensureRestoreButton() {
    let btn = document.getElementById("cbd-restore-btn");
    if (btn) return btn;

    btn = document.createElement("button");
    btn.id = "cbd-restore-btn";
    btn.type = "button";
    btn.title = "Open Bulk Download panel";
    btn.innerHTML = '<span aria-hidden="true">⬇</span><span>Bulk Download</span>';
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openPanel();
    });
    document.body.appendChild(btn);
    return btn;
  }

  function showRestoreButton() {
    ensureRestoreButton().style.display = "inline-flex";
  }

  function hideRestoreButton() {
    const btn = document.getElementById("cbd-restore-btn");
    if (btn) btn.style.display = "none";
  }

  // ── Drag ──────────────────────────────────────────────────────

  function attachDragHandlers(toolbar) {
    const handle = toolbar.querySelector("#cbd-drag-handle");
    if (!handle) return;

    if (_onMouseMove) document.removeEventListener("mousemove", _onMouseMove);
    if (_onMouseUp)   document.removeEventListener("mouseup",   _onMouseUp);

    handle.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;

      const onMini = !!e.target.closest("#cbd-mini-btn");
      // Don't start a drag when clicking on the regular header buttons. The
      // mini (collapsed) icon is the exception: it doubles as a drag handle.
      if (e.target.closest(".cbd-icon-btn") && !onMini) return;

      e.preventDefault();
      const rect  = toolbar.getBoundingClientRect();
      dragOffsetX = e.clientX - rect.left;
      dragOffsetY = e.clientY - rect.top;
      dragStartClientX = e.clientX;
      dragStartClientY = e.clientY;
      dragMoved = false;
      dragFromMini = onMini;
      suppressMiniClick = false;
      toolbar.style.right  = "auto";
      toolbar.style.bottom = "auto";
      toolbar.style.left   = `${rect.left}px`;
      toolbar.style.top    = `${rect.top}px`;
      dragActive = true;
      toolbar.classList.add("cbd-dragging");
    });

    _onMouseMove = (e) => {
      if (dragActive) {
        const t = document.getElementById(TOOLBAR_ID);
        if (!t) return;
        if (!dragMoved &&
            Math.abs(e.clientX - dragStartClientX) + Math.abs(e.clientY - dragStartClientY) > 3) {
          dragMoved = true;
        }
        const l  = Math.max(0, Math.min(e.clientX - dragOffsetX, window.innerWidth  - t.offsetWidth));
        const tp = Math.max(0, Math.min(e.clientY - dragOffsetY, window.innerHeight - t.offsetHeight));
        t.style.left = `${l}px`;
        t.style.top  = `${tp}px`;
        panelLeft = l; panelTop = tp;
        return;
      }
      if (resizeActive) {
        const t = document.getElementById(TOOLBAR_ID);
        if (!t || collapsed) return;

        const dx = e.clientX - resizeStartX;
        const dy = e.clientY - resizeStartY;
        const pad = 8;
        const maxW = Math.min(640, window.innerWidth  - pad);
        const maxH = Math.min(720, window.innerHeight - pad);

        let nw = resizeStartWidth, nh = resizeStartHeight;
        let nl = resizeStartLeft,  nt = resizeStartTop;

        if (resizeDir.includes("e")) {
          const limit = Math.min(maxW, window.innerWidth - pad - resizeStartLeft);
          nw = Math.max(210, Math.min(resizeStartWidth + dx, limit));
        } else if (resizeDir.includes("w")) {
          const limit = Math.min(maxW, resizeStartLeft + resizeStartWidth);
          nw = Math.max(210, Math.min(resizeStartWidth - dx, limit));
          nl = resizeStartLeft + (resizeStartWidth - nw);
        }

        if (resizeDir.includes("s")) {
          const limit = Math.min(maxH, window.innerHeight - pad - resizeStartTop);
          nh = Math.max(260, Math.min(resizeStartHeight + dy, limit));
        } else if (resizeDir.includes("n")) {
          const limit = Math.min(maxH, resizeStartTop + resizeStartHeight);
          nh = Math.max(260, Math.min(resizeStartHeight - dy, limit));
          nt = resizeStartTop + (resizeStartHeight - nh);
        }

        t.style.width  = `${nw}px`;
        t.style.height = `${nh}px`;
        t.style.left   = `${nl}px`;
        t.style.top    = `${nt}px`;
        panelWidth  = nw;
        panelHeight = nh;
        panelLeft   = nl;
        panelTop    = nt;
        return;
      }
    };

    _onMouseUp = () => {
      if (dragActive) {
        dragActive = false;
        if (dragFromMini && dragMoved) suppressMiniClick = true;
        dragFromMini = false;
        dragMoved = false;
        const t = document.getElementById(TOOLBAR_ID);
        if (t) t.classList.remove("cbd-dragging");
        return;
      }
      if (resizeActive) {
        resizeActive = false;
        const t = document.getElementById(TOOLBAR_ID);
        if (t) t.classList.remove("cbd-resizing");
        return;
      }
    };

    document.addEventListener("mousemove", _onMouseMove);
    document.addEventListener("mouseup",   _onMouseUp);
  }

  // ── Resize ───────────────────────────────────────────────────────

  function attachResizeHandlers(toolbar) {
    toolbar.querySelectorAll(".cbd-resize-handle").forEach((handle) => {
      handle.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || collapsed) return;
        e.preventDefault();
        e.stopPropagation();

        const rect = toolbar.getBoundingClientRect();
        resizeDir         = handle.dataset.resize || "se";
        resizeStartX      = e.clientX;
        resizeStartY      = e.clientY;
        resizeStartWidth  = rect.width;
        resizeStartHeight = rect.height;
        resizeStartLeft   = rect.left;
        resizeStartTop    = rect.top;

        // Anchor the panel with left/top so west/north corners can move it.
        toolbar.style.right  = "auto";
        toolbar.style.bottom = "auto";
        toolbar.style.left   = `${rect.left}px`;
        toolbar.style.top    = `${rect.top}px`;

        resizeActive = true;
        toolbar.classList.add("cbd-resizing");
      });

      handle.addEventListener("click", (e) => e.stopPropagation());
    });
  }

  // ══════════════════════════════════════════════════════════════
  //  TOOLBAR STATE
  // ══════════════════════════════════════════════════════════════

  function updateToolbarState() {
    const toolbar = document.getElementById(TOOLBAR_ID);
    if (!toolbar) return;

    const all      = getFileCheckboxes();
    const selected = all.filter((cb) => cb.checked);

    toolbar.querySelector("#cbd-count").textContent =
      `${selected.length} of ${all.length} file${all.length !== 1 ? "s" : ""}`;
    toolbar.querySelector("#cbd-download-btn").disabled =
      selected.length === 0 || isDownloading;

    const sa = toolbar.querySelector("#cbd-select-all");
    if      (selected.length === 0)          { sa.checked = false; sa.indeterminate = false; }
    else if (selected.length === all.length) { sa.checked = true;  sa.indeterminate = false; }
    else                                     { sa.checked = false; sa.indeterminate = true;  }
  }

  function toggleSelectAll(checked) {
    getFileCheckboxes().forEach((cb) => (cb.checked = checked));
    updateToolbarState();
  }

  function clearSelection() {
    getFileCheckboxes().forEach((cb) => (cb.checked = false));
    updateToolbarState();
    setStatus("");
  }

  function getFileCheckboxes() {
    return Array.from(
      document.querySelectorAll(`.${CHECKBOX_CLASS}:not(#cbd-select-all)`)
    // Filter out checkboxes whose cards are hidden by CSS (cached SPA pages),
    // but never filter by scroll position.
    ).filter((cb) => isElementInDOM(cb));
  }

  // ══════════════════════════════════════════════════════════════
  //  DOWNLOAD
  // ══════════════════════════════════════════════════════════════

  async function startDownload() {
    if (isDownloading) return;
    const selected = getFileCheckboxes().filter((cb) => cb.checked);
    if (selected.length === 0) return;

    isDownloading = true;
    updateToolbarState();

    const files = selected.map((cb) => ({
      // THE FIX: We pass cb.dataset.url as the 4th argument to capture authuser
      url:      buildDownloadUrl(cb.dataset.fileId, cb.dataset.docType, selectedFormat, cb.dataset.url),
      filename: buildFilename(cb.dataset.filename || "", cb.dataset.docType, selectedFormat),
    }));

    showProgress(0, files.length);

    // "Choose folder for this batch": one directory picker, then every file
    // is written there by the companion page (no repeated Save As dialogs).
    if (saveMode === "folder") {
      setStatus(`Opening folder picker for ${files.length} file${files.length !== 1 ? "s" : ""}…`);
      try {
        const response = await chrome.runtime.sendMessage({ type: "OPEN_BATCH_SAVE", files });
        if (response && response.ok) {
          setStatus(`Pick a folder in the new tab — all ${files.length} files go there.`, "success");
          showProgress(files.length, files.length);
        } else {
          setStatus("❌ Could not open the folder picker.", "error");
        }
      } catch (err) {
        setStatus(`❌ ${err.message}`, "error");
      } finally {
        isDownloading = false;
        updateToolbarState();
        setTimeout(hideProgress, 3000);
      }
      return;
    }

    setStatus(`Preparing ${files.length} file${files.length !== 1 ? "s" : ""}…`);

    try {
      const response = await chrome.runtime.sendMessage({
        type: "BULK_DOWNLOAD", files, format: selectedFormat,
        saveFolder: saveMode === "downloads" ? sanitizeFolderPref(saveFolder) : "",
        askEachTime: saveMode === "ask",
      });

      if (response?.results) {
        const ok      = response.results.filter((r) =>  r.success).length;
        const failed  = response.results.filter((r) => !r.success);
        showProgress(files.length, files.length);
        if (failed.length === 0) {
          setStatus(
            saveMode === "ask"
              ? `✅ ${ok} Save dialog${ok !== 1 ? "s" : ""} opened.`
              : `✅ ${ok} sent to Downloads!`,
            "success"
          );
        } else {
          // Show first failure reason so user knows what went wrong
          const firstErr = failed[0].error || "unknown error";
          const msg = `⚠️ ${ok} ok, ${failed.length} failed — ${firstErr}`;
          setStatus(msg, "warning");
          console.error("[CBD] Failed downloads:", failed.map(f => `${f.filename}: ${f.error}`));
        }
      } else {
        setStatus("❌ No response from background. Try reloading the page.", "error");
      }
    } catch (err) {
      setStatus(`❌ ${err.message}`, "error");
    } finally {
      isDownloading = false;
      updateToolbarState();
      setTimeout(hideProgress, 3000);
    }
  }

  // ══════════════════════════════════════════════════════════════
  //  FILENAME DERIVATION
  // ══════════════════════════════════════════════════════════════

  // Classroom aria-labels: "Attachment: PDF: Software Testing."
  // Strip prefix like "Attachment: PDF:" and trailing dots/colons.
  function cleanAriaLabel(raw) {
    return raw
      .replace(/^Attachment\s*:\s*/i, "")  // remove "Attachment: "
      .replace(/^[^:]+:\s*/, "")            // remove "PDF: " / type prefix
      .replace(/[.:]+$/, "")               // remove trailing dots or colons
      .trim();
  }

  function deriveFilename(anchor, url) {
    const aria = anchor.getAttribute("aria-label");
    if (aria) { const c = stripFiletypeSuffix(cleanAriaLabel(aria)); if (c) return c; }

    for (const sel of ['[class*="title"]','[class*="name"]','span:first-child','div:first-child']) {
      const el = anchor.querySelector(sel);
      if (!el) continue;
      const t = getOwnText(el).trim();
      if (t.length > 1) { const c = stripFiletypeSuffix(t); if (c) return c; }
    }

    const titleAttr = anchor.getAttribute("title") || anchor.getAttribute("data-tooltip");
    if (titleAttr) { const c = stripFiletypeSuffix(titleAttr.trim()); if (c) return c; }

    for (const n of anchor.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) {
        const t = n.textContent.trim();
        if (t.length > 1 && !isFiletypeSuffix(t)) return t;
      }
    }

    try {
      const parts = new URL(url).pathname.split("/").filter(Boolean);
      const last  = parts[parts.length - 1];
      if (last && last.length > 3 && last !== "view" && last !== "edit")
        return decodeURIComponent(last);
    } catch (_) {}

    return "";
  }

  function getOwnText(el) {
    let t = "";
    for (const n of el.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) t += n.textContent;
    }
    return t;
  }

  function stripFiletypeSuffix(name) {
    let r = name;
    for (const s of FILE_TYPE_SUFFIXES)
      r = r.replace(new RegExp(`\\s*${escapeRe(s)}\\s*$`, "i"), "").trim();
    return r;
  }

  function isFiletypeSuffix(text) {
    return FILE_TYPE_SUFFIXES.some((s) => s.toLowerCase() === text.toLowerCase());
  }

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // ══════════════════════════════════════════════════════════════
  //  PROGRESS & STATUS
  // ══════════════════════════════════════════════════════════════

  function showProgress(current, total) {
    const bar  = document.getElementById("cbd-progress-bar");
    const fill = document.getElementById("cbd-progress-fill");
    if (!bar || !fill) return;
    bar.style.display = "block";
    fill.style.width  = total > 0 ? `${Math.round((current / total) * 100)}%` : "0%";
  }

  function hideProgress() {
    const el = document.getElementById("cbd-progress-bar");
    if (el) el.style.display = "none";
  }

  function setStatus(msg, type = "") {
    const el = document.getElementById("cbd-status");
    if (!el) return;
    el.textContent = msg;
    el.className   = `cbd-status${type ? ` cbd-status--${type}` : ""}`;
  }

  // ══════════════════════════════════════════════════════════════
  //  REFRESH (toolbar button)
  // ══════════════════════════════════════════════════════════════

  function refreshCheckboxes() {
    const btn = document.getElementById("cbd-refresh-btn");

    // Visual spinning feedback
    if (btn) {
      btn.classList.add("cbd-spinning");
      btn.disabled = true;
    }

    // Strip all existing checkboxes and their injected markers so
    // injectCheckboxes() can re-inject them all from scratch.
    document.querySelectorAll(".cbd-checkbox-label").forEach((el) => el.remove());
    restoreInjectedCards();

    // Small delay so the spin animation is visible even on fast pages
    setTimeout(() => {
      runInjection();
      if (btn) {
        btn.classList.remove("cbd-spinning");
        btn.disabled = false;
      }
      setStatus("✔ Refreshed", "success");
      setTimeout(() => setStatus(""), 2000);
    }, 350);
  }

  // ══════════════════════════════════════════════════════════════
  //  CLEANUP
  // ══════════════════════════════════════════════════════════════

  function cleanup() {
    if (mutationObserver) { mutationObserver.disconnect(); mutationObserver = null; }
    clearTimeout(debounceTimer);

    if (_onMouseMove) { document.removeEventListener("mousemove", _onMouseMove); _onMouseMove = null; }
    if (_onMouseUp)   { document.removeEventListener("mouseup",   _onMouseUp);   _onMouseUp   = null; }

    document.getElementById(TOOLBAR_ID)?.remove();
    document.getElementById("cbd-restore-btn")?.remove();
    restoreInjectedCards();
    document.querySelectorAll(".cbd-checkbox-label").forEach((el) => el.remove());
    isDownloading = false;
    resizeActive = false;
    panelClosed = false;
    collapsed = false;
  }

  function restoreInjectedCards() {
    document.querySelectorAll("[data-cbd-injected]").forEach((el) => {
      if (el.hasAttribute("data-cbd-previous-position")) {
        el.style.position = el.dataset.cbdPreviousPosition;
        delete el.dataset.cbdPreviousPosition;
      }
      delete el.dataset.cbdInjected;
    });
  }

})();
