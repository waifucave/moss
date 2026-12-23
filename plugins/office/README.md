# Office

Documents, Sheets and Slides: three panels beside a session in MOSS Code, for .docx, .xlsx and .pptx files.

Documents and Slides run MOSS's own builds of WordCraft and DeckCraft by the ArtCraft team (MIT or Apache-2.0), from their pinned source with MOSS's changes, downloaded from the moss-craft releases. Sheets runs MOSS's own build of GridCraft by the ArtCraft team (MIT or Apache-2.0), from its pinned source with MOSS's changes (`vendor/craft/README.md` lists them), in MOSS's look; it comes with MOSS in `editors/gridcraft-web/`, with its licence and notice files. Their licence and notice texts are in `LICENSES/`.

Sheets is always drawn in MOSS's look (MOSS's tokens become GridCraft's theme). Its command bar is a device setting (`sheetsLook`): MOSS's toolbar (the default), with GridCraft's title row, ribbon and File tab off, or GridCraft's own ribbon. MOSS's toolbar holds the file's actions, undo and redo, font and size, bold, italic, underline, text and fill colour, borders, alignment, wrap, merge, number formats, inserting and deleting rows and columns, and a More menu with the rest of GridCraft's commands from its own command list; each runs one of GridCraft's commands by id.

- Each editor is downloaded once, when the person presses "Get the editor" in its panel (the manifest's `downloads`, pinned by URL, size and SHA-256; the engine fetches and checks it).
- Files open from the Files panel's preview ("Open in Sheets"), from Open…, or by a bot (`OfficeOpen`), and save through MOSS's files: never the browser's picker or a download.
- An open counts only when the editor's own list of documents shows the file as a new document it shows (the panel's name and save target move then, not before); one it doesn't show answers "wasn't opened". A Save is written only while the editor shows the document Office opened, and a file the editor hands over under another name is never written.
- WordCraft takes a file handed to it only where nothing is open, so Documents closes the document Office opened (the editor's own close, which refuses unsaved work unless the open says discard) before it hands the new file over. The wait for the editor to show a file grows with its size (up to two minutes), and the host half's relay waits longer.
- Save writes the document's own file in its own format. A new document, a file opened with Open… (read-only), or one in a format the editor only reads (.doc, .xls, .ppt) goes to Save as…. An editor's own export or Save As is held for the person's Save as… and never replaces the open file.
- Ctrl/Cmd+S over the editor (with Shift: Save as) is the panel's own Save (`vendor/craft/save-key.ts`), taken before the editor sees it. What a save did not write to a file, one that failed or one only the editor made, stays unsaved and says why.
- Bots use the `office` tools (`host/instructions.md`): OfficeStatus, OfficeOpen, OfficeCommands, OfficeInspect, OfficeExecute, OfficeRequest, OfficeScreenshot, OfficeSave.
