# Google Classroom Bulk Downloader

A Chrome Manifest V3 extension that adds a bulk-download panel to Google Classroom attachment cards. The current build supports exporting Google Workspace files and downloading uploaded Drive files in their original format.

> The PDF and PPTX conversion feature is not currently present in this checkout. The format selector applies to Google Docs, Sheets, Slides, and Forms. Other Drive attachments, including uploaded PDFs and PowerPoint files, download unchanged.

## Features

- Select individual attachment cards or select all detected attachments.
- Export Google Docs as DOCX or PDF, Sheets as XLSX or PDF, Slides as PPTX or PDF, and Forms as PDF.
- Download standard Drive attachments in their original format. If the extension cannot determine a filename extension, Chrome can use the filename suggested by the server.
- Track download requests with a progress indicator and per-file result reporting.
- Three save modes, remembered locally:
  - **Downloads (default)** — straight to Downloads, with an optional subfolder such as `Classroom/CSE`.
  - **Choose folder for this batch** — pick any folder once and all selected files are written there, with no repeated dialogs.
  - **Ask for each file** — the browser's Save As dialog per file.
- Drag the panel, or drag the minimized icon itself to reposition it. A plain click on the icon expands the panel. Resize from any corner, refresh, and theme the panel. Preferences are stored locally.
- The format note can be dismissed (✕) and stays hidden after that.
- Follow Google Classroom single-page navigation and dynamically rendered attachment cards.
- Use the Classroom account index from the page URL when building download links.

## Format behavior

The format selector is shared by all selected files. Google Workspace files export in the selected format when that format is supported for their type. Unsupported combinations fall back to PDF. The `Original` option uses the native downloadable format for each Google Workspace type.

Regular uploaded files are treated as binary Drive attachments. They are downloaded as-is regardless of the selected format; changing a PDF attachment to DOCX or a PPTX attachment to PDF does not convert it in this build.

### Why there is no `.ppt` option

Google Docs, Sheets and Slides only export Office Open XML formats (`.docx`, `.xlsx`, `.pptx`). Google offers no legacy binary `.ppt` export, and an uploaded `.pptx` is already an editable PowerPoint file. Converting to the old `.ppt` format must be done locally (PowerPoint **Save As**, or LibreOffice `--convert-to ppt`). Renaming a `.pptx` to `.ppt` does not produce a valid legacy file.

### Save location

The **Save to** selector has three modes, stored in `chrome.storage.local`:

| Mode | Behavior |
| --- | --- |
| **Downloads (default)** | Saves into Downloads. The optional subfolder field nests files under a path such as `Classroom/CSE`. |
| **Choose folder for this batch** | Opens a companion extension page. Pick a folder once; every selected file in that batch is written directly into it using the File System Access API. No dialog per file. |
| **Ask for each file** | Uses the browser's Save As dialog for every file, allowing any absolute location each time. |

Chrome's downloads API cannot silently write to an arbitrary absolute path. The batch mode gets around this by asking for folder access once (a single permission picker) and then writing the fetched files through that directory handle. It requires Chrome/Edge, an account that can access the files, and stays within the folder you grant. If a batch contains a file Google refuses to serve (for example after a sign-in expiry), that row is marked failed and only the failed files can be retried.

| Classroom attachment | Original | PDF | DOCX | PPTX |
| --- | --- | --- | --- | --- |
| Google Docs | DOCX | PDF | DOCX | PDF fallback |
| Google Sheets | XLSX | PDF | PDF fallback | PDF fallback |
| Google Slides | PPTX | PDF | PDF fallback | PPTX |
| Google Forms | PDF | PDF | PDF fallback | PDF fallback |
| Uploaded Drive file (PDF, PPTX, image, archive, etc.) | Original file | Original file | Original file | Original file |

## Install locally

### Chrome

1. Download or clone this repository.
2. In Chrome, open `chrome://extensions/`.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select this repository folder.
5. Open Google Classroom. The panel appears when supported attachment cards are detected.

### Firefox

This extension is maintained on the `firefox` branch and is compatible with Firefox 109+ (Manifest V3).

1. Switch to the `firefox` branch or download the Firefox build.
2. In Firefox, open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select the `manifest.json` file from this repository.
4. Open Google Classroom. The panel appears when supported attachment cards are detected.

> Temporary add-ons are removed when you restart Firefox. For a permanent install, package the folder as a `.xpi` and load it, or submit to addons.mozilla.org.

The manifest targets Chrome and uses the `chrome.*` extension APIs. The Firefox build is maintained on the separate `firefox` branch.

## Use

1. Open a Classroom assignment or page containing Drive attachments.
2. Select attachment checkboxes, or use **Select All**.
3. Choose an output format for Google Workspace files. Leave **Original** selected to export Workspace files in their normal downloadable format and download Drive uploads unchanged.
4. Optionally change **Save to**: keep **Downloads (default)**, use **Choose folder for this batch** to pick one destination for all selected files, or use **Ask for each file**.
5. Choose **Download** and review the status and progress in the panel. In batch-folder mode a new tab opens for the single folder picker and shows per-file progress.

### Keyboard shortcuts

| Shortcut | Action |
|----------|--------|
| `⌘/Ctrl + A` | Toggle Select All |
| `⌘/Ctrl + D` | Download selected files |
| `Esc` | Close / hide the panel |
| `?` | Show / hide the shortcuts hint |

Shortcuts are suppressed while you're typing in an input field, so they won't interfere with Classroom's own text boxes. Press `?` to toggle an on-screen reminder, which auto-hides after 6 seconds.

Downloads require access to the attached files in the signed-in Google account. Chrome/Firefox may ask for permission to download multiple files.

## Project files

- `manifest.json` - Manifest V3 metadata, permissions, host access, and content-script registration.
- `content.js` - Attachment detection, toolbar UI, format selection, filename handling, and download requests.
- `background.js` - Download request handling through `chrome.downloads`, and batch-job handoff.
- `batch-save.html` / `batch-save.js` / `batch-save.css` - One-time folder picker that writes a whole batch with the File System Access API.
- `styles.css` - Toolbar, checkbox, theme, and progress styling.
- `icons/` - Extension icons.

## Development status

This repository currently has no package manager configuration or automated test suite. Changes can be checked with JavaScript syntax validation and a manual smoke test in Chrome using a Classroom page with Google Workspace and uploaded Drive attachments.

## License and contributions

See [LICENSE](LICENSE). Bug reports and pull requests are welcome. Include the attachment type, selected output format, and any error shown by the panel when reporting a download problem.
