# Office

The Documents, Sheets and Slides panels beside a session run real editors (.docx/.odt, .xlsx, .pptx). These tools reach the one the person has open, live; without a panel they work on a copy.

- `app` is `documents`, `sheets` or `slides`. Start with `OfficeStatus`: which panels are open and showing, and which file each holds.
- An answer starts with the document it is about ("In Budget.xlsx (the Sheets panel):"), and names the session when the panel isn't this session's own.
- `path` means that file and no other: while the panel shows another one, a call with it is refused and says which is open.
- `OfficeOpen {path}` opens a file: in this session's own panel, or, when it has none, on a copy of its own. To let the person see it in the panel they have in view, pass `show: true` (it takes the place of what is open there). The answer says where it is.
- `OfficeOpen` answers Opened only once the editor shows the file; if it says the file wasn't opened, nothing changed. A big file can take a minute or two.
- If the open document has unsaved changes, `OfficeOpen` refuses. Save it first, or ask the person; only once they agree to lose the changes, pass `discard: true`.
- Look before you change: `OfficeInspect {app}` for the document, `OfficeInspect {app: "sheets", what: "cells", params: {range: "A1:D20"}}` for cells (no panel needed), `OfficeScreenshot {app}` for what it looks like.
- Find commands with `OfficeCommands {app, search}` (each lists its parameters), then run one with `OfficeExecute {app, command, params}`. `OfficeRequest {app, method, params}` reaches any control method (Documents: `ui.render`) and may ask the person; cells are read with OfficeInspect.
- `OfficeSave {app}` writes the document's own file in its own format. A new document, or one from a format the editor only reads (.doc, .xls, .ppt), needs a path; a path also makes a copy (`report.pdf`, `data.csv`). A file that is already there is only replaced with `replace: true`: ask the person unless they wanted it. A file open in a panel is never written over by a copy.
- If a save is refused because the document has content the editor can't keep, the file is unchanged and the answer says what is missing. Save a copy at a path of its own, or tell the person to use Save as. A deliberate removal goes through a copy too.
- If the file was changed after you opened or last saved it (another program, a sync, another session), the save is refused and says so: open it again with `discard: true`, save at a path of its own, or, when the person wants that, pass `replace: true`.
- If the editor shows a document Office didn't open, `OfficeSave` writes nothing and says so. Don't use the editor's own save or export commands: what they hand over waits for the person's Save as….
- The editors answer only while their panel shows. A call that timed out may still apply later: inspect before you repeat it.

## Without the panel

- With no panel of its own in view, a session's OfficeOpen, OfficeCommands, OfficeInspect, OfficeExecute and OfficeSave run its command-line program on a copy of the file, with no window. The first call that reads or edits a document asks the person to download the program. If they say no, say so, and don't ask again unless they want it.
- Each session has its own copy of each file. Without `path` a call means the one used last; `path` also opens a file. Only OfficeSave writes: with no path the one used last, with a file's own path that one.
- A file open in a panel that isn't showing is refused: ask the person to show the panel or close the file.
- OfficeScreenshot, OfficeRequest and OfficeInspect {what: "ui"} need the panel showing.
