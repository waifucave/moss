# Creative

Vector, PDF and Design: three panels beside a session in MOSS Code, for .svg, .ai, .eps, .pdf and .vectorcraft drawings (Vector), .pdf files (PDF) and .figcraft designs (Design).

Vector, PDF and Design run VectorCraft, PdfCraft and FigCraft by the ArtCraft team (MIT or Apache-2.0), downloaded unmodified from their GitHub releases. Their licence and notice texts are in `LICENSES/`.

- Each editor is downloaded once, when the person presses "Get the editor" in its panel (the manifest's `downloads`, pinned by URL, size and SHA-256; the engine fetches and checks it).
- Files open from the Files panel's preview ("Open in PDF"), from Open…, or by a bot (`CreativeOpen`), and save through MOSS's files: never the browser's picker or a download.
- An open counts only when the editor's own report of its documents (Vector's `document.inspect`, PDF's `ui.state`) shows the file as a new document it shows; the panel's name and save target move then, not before. One it doesn't show answers "wasn't opened". A save is written only while the editor shows the document Creative opened. The document an open replaces is closed in the editor first (forced only when the open says discard); a document with unsaved changes is never replaced without that.
- Vector never saves a file in place. An .svg, .ai, .eps, .pdf or .vectorcraft is saved with Save as… to .svg (the editor's own .vectorcraft write has no known key here); a Save as… may name the file that was opened, and for an .svg the sheet says: "The artwork is kept; the file's markup is rewritten: shapes, transforms, layers and ids may change". PDF saves the .pdf it opened in place.
- Design saves a .figcraft in place (`file.saveAs { data: true }` hands the file over as data; a path fails in a browser) and runs with `?save=managed`: the person's own Ctrl/Cmd+S in the editor keeps the document unsaved until the panel has written the file through MOSS and answered `figcraft:saved`. A .fig is opened as a copy and a REST .json read-only: neither is written in place (a save says "a .fig is opened as a copy; save as .figcraft, or export a .fig under another name"); their Save as… goes to .figcraft. A .fig, .png, .jpg, .webp, .svg or .pdf is an export under another name, never the document's own file.
- No OCR: PdfCraft's text-recognition models are never used.
- Vector starts in up to about a minute (its API appearing is its start); PDF's and Design's frame loops draw only on input, so the panel sends pointer movement to its canvas while a request waits. Vector's relative `fonts/` URLs are resolved against the download in the plugin's own code.
- Bots use the `creative` tools (`host/instructions.md`): CreativeStatus, CreativeOpen, CreativeCommands, CreativeInspect, CreativeExecute, CreativeRequest, CreativeScreenshot, CreativeSave.

## Photo (no panel)

The Photo tools (`PhotoOpen`, `PhotoExecute`, `PhotoSave` and the read-only `PhotoStatus`, `PhotoCommands`, `PhotoInspect`) edit pictures with PhotoCraft's command-line program by the ArtCraft team (MIT or Apache-2.0), downloaded unmodified from its GitHub release when a bot first edits one, after the person says yes on a card. It works on a copy in the plugin's own temp folder, one process per call, and never opens a window; the licences and notices are in `LICENSES/photocraft`.
