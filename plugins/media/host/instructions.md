# Media

The Video panel beside a session runs a real video editor for projects (.fcproj). These tools reach the project the person has open, live.

- Start with `MediaStatus`: whether the panel is open and showing, which project it holds, and which media files the last open read or refused.
- Open a project with `MediaOpen {path}`. If the panel isn't open, ask the person to open it (its button in the session's bar); the file waits there. A project with unsaved changes isn't replaced: save it first, or ask the person; only once they agree to lose the changes, call `MediaOpen {path, discard: true}`.
- A project records its media by path. They are loaded only from files in the project's own folder or below it, by the relative name the project records. A path with `..`, an absolute path, or a file that isn't there stays missing: `MediaInspect` says which and why, and the person can use Import… in the panel. Nothing outside the project's own folder is ever read.
- Media files are read-only: video, audio and stills are only read (`MediaOpen {path}` of one imports it into the open project). Video never writes one: a save or an export to the path of a media file the project loaded is refused.
- `MediaInspect` shows the project (its name, unsaved state, tree) and each media file's status; `MediaCommands {search}` finds commands and `MediaExecute {command, params}` runs one. `MediaScreenshot` shows the editor.
- `MediaSave` with no path writes the project's own .fcproj in place. With a path ending .fcproj it writes a copy there (a new project then takes that file as its own). Media recorded inside the project's folder are written back by their names beside it.
- `MediaExport {format, path}` writes one file of an offered format (see `MediaStatus`): GIF, ProRes, DNxHR, APV and Motion JPEG (.mov), MXF (OP1a and OP-Atom), WAV, AIFF, AAC (.m4a), MP3, FLAC, and the interchange files EDL, OTIO, FCP7 XML and AAF. MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are (H.264 can't be encoded in this build; HEVC and AV1 aren't offered either). Each export is one output file; image sequences are not offered.
- Don't use the editor's own save or export commands to write files: what they hand over is never written.
- The editor answers only while its panel shows. A call that timed out may still apply later: inspect before you repeat it.
- `app` is `video`; it may be left out.
