# Creative

The Vector, PDF, Design and Photo panels beside a session run real editors: Vector (.svg, .ai, .eps, .pdf, .vectorcraft), PDF (.pdf), Design (.figcraft, .fig, .json) and Photo (.psd and pictures). These tools reach the one the person has open, live. An answer about a document starts by naming it, and whose panel it is in when that isn't yours.

- Start with `CreativeStatus`: which panels are open and showing, and which file each holds.
- Open a file with `CreativeOpen {path}`. If its panel isn't open, ask the person to open it (its button in the session's bar); the file waits there. When only another session has that panel, it is left alone: a picture opens as a copy of your own (see below), another file is refused. `show: true` opens it there, for the person to see.
- If the open document has unsaved changes, `CreativeOpen` refuses. Save it first, or ask the person; only once they agree to lose the changes, call `CreativeOpen {path, discard: true}`. The replaced document is closed in the editor.
- `CreativeOpen` answers Opened only once the editor itself shows the file as a document of its own. If it says the file wasn't opened, the panel's open document and where it saves are unchanged.
- Vector takes a minute to start the first time. Look before you change: `CreativeInspect {app}` for the document, `CreativeScreenshot {app}` for what it looks like.
- Find commands with `CreativeCommands {app, search}`, then run one with `CreativeExecute {app, command, params}`. `CreativeRequest` reaches the control methods its description names.
- Save with `CreativeSave {app, path}`. PDF: no path writes the document's own .pdf in place. Vector never saves a file in place: always give a path ending .svg (a Save as). An .ai, .eps or .pdf opened in Vector, and a .vectorcraft, are saved as .svg only. A path may be the file that was opened; for an .svg its markup is then rewritten (shapes, transforms, layers and ids may change).
- A save is written only when the editor shows the document Creative opened. A file that is already there and isn't the open document, or that was changed on disk since, is refused; `replace: true` writes over it when that is what is wanted.
- Save with CreativeSave. Don't use the editors' own save or export commands to save: Creative writes nothing they hand over, except the person's own Ctrl/Cmd+S in Design, which the panel writes to the open .figcraft.
- The editors answer only while their panel shows. A call that timed out may still apply later: inspect before you repeat it.
- Design: a .figcraft opens and saves in place (CreativeSave with no path, or with its own path). A .fig is opened as a copy and a REST .json read-only; neither is written in place: save as .figcraft, or export a .fig under another name. A .figcraft Save as makes that file the document's own. A .fig, .png, .jpg, .webp, .svg or .pdf is an export under another name, never the document's file. A Figma-written .fig may lose effects, images and prototype data. Not `file.save` or `file.export`: they take no path here.
- Photo: a .psd saves in place. A picture (.png, .jpg, .webp, .tif, .bmp, .gif) stays as it is: CreativeSave with no path writes a .psd beside it, which is the document from then on; a path ending in a picture format is a copy under another name, never over the picture that was opened. Find commands with CreativeCommands (over a thousand: always give `search`).
- `app` is `vector`, `pdf`, `design` or `photo`.

## Pictures with no panel

- With the Photo panel open, use the Creative tools above: the person sees every change. These tools are for work with no panel, on copies that are this session's own.
- Pictures (.png, .jpg, .webp, .tif, .bmp, .gif, .psd, .pcraft) are edited by PhotoCraft's command-line program, never a window: `PhotoOpen {path}` copies the picture in, `PhotoExecute {command, params, layer}` changes the copy, layers kept from one command to the next, on the top one unless `layer` names another (find ids with `PhotoCommands {search}`; `path` also opens the file), `PhotoInspect` reads it, and only `PhotoSave` writes, by the panel's rule: no path saves a .psd or .pcraft over itself and writes a .psd beside any other picture, which stays as it is; a path makes a copy in the format its extension names.
- The first PhotoOpen or PhotoExecute asks the person to download the program. If they say no, say so and don't ask again unless they want it. PhotoStatus, PhotoCommands and PhotoInspect never ask.

## Photo library (a panel)

- The Photo library panel is a library of photos, not a document. The library is kept inside MOSS and comes back after a restart (a backup is kept in the plugin's own data folder; it is written after about 5 seconds of quiet, so a change made in the last seconds before MOSS quits may not be in it). Its files on disk are never changed: `LibraryAdd {path}` copies a photo in; `LibraryExport {id, path}` writes a NEW file (.jpg, .png, .tif, .webp) and refuses a path that exists, the photo the library took in included.
- `LibraryStatus` first: whether the panel is open and showing, how many photos, and whether the library is backed up or a backup could not be written. `LibraryList {search, after}` goes on after the photo you name; `LibraryInspect {id}` is short. A fresh library starts empty.
- `LibraryExecute {command, params}` runs one of the editor's commands (`LibraryCommands {search}` finds them; an edit: `develop.set {values: {"light.exposure": 0.8}, ids: [id]}`; `develop.controls` names every setting, `develop.get {id}` reads a photo's). `LibraryBackup {path}` writes a .zip to a new file; `LibraryRestore {path}` asks the person first.
- The panel's editor answers only while the panel shows; while it is still starting the tools say so and start nothing. RAW photos are untested.
