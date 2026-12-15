# Office

Documents, Sheets and Slides: three panels beside a session in MOSS Code, for .docx, .xlsx and .pptx files.

Documents, Sheets and Slides run WordCraft, GridCraft and DeckCraft by the ArtCraft team (MIT or Apache-2.0), shipped unmodified from their GitHub releases (they come with MOSS). Their licence and notice texts are in `LICENSES/`.

- Each editor's web build and command-line program come with MOSS: unmodified upstream release files, pinned by URL and SHA-256 in `moss.build.json`, staged by the release into `editors/<id>-web/` and `bin/<id>-cli/`. Nothing is downloaded and nothing asks the person (the programs run through `outside.run`, named in `host.outside.programs`; a small committed `editors/<id>-boot.js` loads each build's glue).
- Files open from the Files panel's preview ("Open in Sheets"), from Open…, or by a bot (`OfficeOpen`), and save through MOSS's files: never the browser's picker or a download.
- An open counts only when the editor's own list of documents shows the file as a new document it shows (the panel's name and save target move then, not before); one it doesn't show answers "wasn't opened". A Save is written only while the editor shows the document Office opened, and a file the editor hands over under another name is never written.
- WordCraft takes a file handed to it only where nothing is open, so Documents closes the document Office opened (the editor's own close, which refuses unsaved work unless the open says discard) before it hands the new file over. The wait for the editor to show a file grows with its size (up to two minutes), and the host half's relay waits longer.
- Save writes the document's own file in its own format. A new document, a file opened with Open… (read-only), or one in a format the editor only reads (.doc, .xls, .ppt) goes to Save as…. An editor's own export or Save As is held for the person's Save as… and never replaces the open file.
- Bots use the `office` tools (`host/instructions.md`): OfficeStatus, OfficeOpen, OfficeCommands, OfficeInspect, OfficeExecute, OfficeRequest, OfficeScreenshot, OfficeSave.
