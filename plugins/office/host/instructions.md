# Office

The Documents, Sheets and Slides panels beside a session run real editors (.docx/.odt, .xlsx, .pptx). These tools reach the one the person has open, live.

- Start with `OfficeStatus`: which panels are open and showing, and which file each holds.
- Open a file with `OfficeOpen {path}`. If its panel isn't open, ask the person to open it (its button in the session's bar); the file waits there.
- If the open document has unsaved changes, `OfficeOpen` refuses. Save it first, or ask the person; only once they agree to lose the changes, call `OfficeOpen {path, discard: true}`.
- `OfficeOpen` answers Opened only once the editor itself shows the file as a document of its own. If it says the file wasn't opened, the panel's open document and where it saves are unchanged: nothing was written, so look (`OfficeStatus`, `OfficeInspect`) before you edit or save.
- In Documents a file is opened in the place of the one shown (the editor takes a file only into an empty editor): that document is closed first, and unsaved changes in it are lost only with `discard: true`. A big file can take a minute or two to show.
- Look before you change: `OfficeInspect {app}` for the document, `OfficeScreenshot {app}` for what it looks like.
- Find commands with `OfficeCommands {app, search}` (each lists its parameters), then run one with `OfficeExecute {app, command, params}`. `OfficeRequest {app, method, params}` reaches any control method (Sheets: `sheet.read`, `cell.get`; Documents: `ui.render`).
- Save with `OfficeSave {app}`: it writes the document's own file in its own format. A new document, or one opened from a format the editor only reads (.doc, .xls, .ppt), needs `OfficeSave {app, path}`; a path also makes a copy (e.g. `report.pdf` from Documents, `data.csv` from Sheets).
- A save is written only when the editor shows the document Office opened. If the editor shows another document (one made or opened in the editor itself), `OfficeSave` writes nothing and says so.
- If a save is refused with "This document has content the editor can't keep: use Save as", the file on disk is unchanged and the answer says what is missing ("pictures (2), comments"). Save a copy with `OfficeSave {app, path}` at a path of its own, or tell the person to use Save as. The same line is said when `OfficeOpen` finds such content. A save that would remove content the original has, when the editor's check of the open document couldn't be made, is refused too, naming what it would remove: a deliberate removal goes through a copy at a path of its own.
- Don't use the editor's own save or export commands to save: what they hand over waits for the person's Save as…, and never replaces the open file.
- The editors answer only while their panel shows. A call that timed out may still apply later: inspect before you repeat it.
- `app` is `documents`, `sheets` or `slides`.
