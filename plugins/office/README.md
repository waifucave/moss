# Office

Documents, Sheets and Slides: three panels beside a session in MOSS Code, for .docx, .xlsx and .pptx files.

Documents and Slides run MOSS's own builds of WordCraft and DeckCraft by the ArtCraft team (MIT or Apache-2.0), from their pinned source with MOSS's changes. Sheets runs MOSS's own build of GridCraft by the ArtCraft team (MIT or Apache-2.0), from its pinned source with MOSS's changes (`vendor/craft/README.md` lists them), in MOSS's look. All three come with MOSS in `editors/<editor>-web/`, staged by the plugin's build file from the moss-craft releases (pinned by SHA-256), each with its licence and notice files; nothing downloads at first open. Their licence and notice texts are in `LICENSES/`.

An editor in MOSS's Quiet style (`vendor/craft/quiet/editors.json`) fills its panel: a strip with the file's name and its menu, undo, all options and one button (`client/quiet-bar.tsx`), and over the work the editor's own bar of tools, whose More has everything its ribbon had. `vendor/craft/README.md` lists where each command is.

- The three command-line programs, for a bot that works on a file while its panel is closed, are MOSS's own builds too and come with it, in `editors/<editor>-cli/` (the build file, one per system). Nothing is downloaded and nobody is asked. The engine checks a program against what the build measured before the host runs it; one that is missing or changed is a damaged install, and the tool says to install MOSS again.
- Files open from the Files panel's preview ("Open in Sheets"), from Open…, or by a bot (`OfficeOpen`), and save through MOSS's files: never the browser's picker or a download.
- An open counts only when the editor's own list of documents shows the file as a new document it shows (the panel's name and save target move then, not before); one it doesn't show answers "wasn't opened". A Save is written only while the editor shows the document Office opened, and a file the editor hands over under another name is never written.
- WordCraft takes a file handed to it only where nothing is open, so Documents closes the document Office opened (the editor's own close, which refuses unsaved work unless the open says discard) before it hands the new file over. The wait for the editor to show a file grows with its size (up to two minutes), and the host half's relay waits longer.
- Save writes the document's own file in its own format. A new document, a file opened with Open… (read-only), or one in a format the editor only reads (.doc, .xls, .ppt) goes to Save as…. An editor's own export or Save As is held for the person's Save as… and never replaces the open file.
- Ctrl/Cmd+S over the editor (with Shift: Save as) is the panel's own Save (`vendor/craft/save-key.ts`), taken before the editor sees it. What a save did not write to a file, one that failed or one only the editor made, stays unsaved and says why.
- Bots use the `office` tools (`host/instructions.md`): OfficeStatus, OfficeOpen, OfficeCommands, OfficeInspect, OfficeExecute, OfficeRequest, OfficeScreenshot, OfficeSave.

In Office settings, **Your name in Documents** signs new comments and tracked changes when an editor starts.
With that field empty, Documents keeps its own name setting. In Documents and Sheets a bot signs each new comment or reply with its current
display name, including when it works on a copy. Renaming a bot leaves its earlier signatures alone.
If the core supplies no name, Office uses the bot id. A coding session signs as MOSS Code.
The document's option to remove personal information on save still applies.
