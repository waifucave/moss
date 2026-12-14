# Media

Two panels beside a session run real editors for the project the person has open: Video (.fcproj, video) and Motion (.ecproj, motion graphics). These tools reach that project, live.

- Start with `MediaStatus`: which panels are open and showing, each one's project, and the media files the last open read or refused.
- Open a project with `MediaOpen {path}`. If the panel isn't open, ask the person to open it (its button in the session's bar); the file waits there. A project with unsaved changes isn't replaced: save it first, or ask the person; only once they agree to lose the changes, call `MediaOpen {path, discard: true}`.
- `app` is `video` or `motion`; it may be left out when only one of the two panels is open. Every answer names its panel.
- Media files are read-only: video, audio and stills are only read (`MediaOpen {path}` of one imports it into the open project). Neither panel writes one: a save or an export to the path of a media file the project loaded is refused.
- `MediaInspect` shows the project and `MediaCommands {search}` finds commands (always search: Motion has hundreds); `MediaExecute {command, params}` runs one; `MediaScreenshot` shows the editor.
- `MediaSave` with no path writes the project's own file in place. With a path ending .fcproj or .ecproj it writes a copy there (the open project keeps its own file).
- Don't use the editor's own save or export commands to write files: what they hand over is never written. The editor answers only while its panel shows; a call that timed out may still apply later: inspect before you repeat it.

Video: the media a project records are loaded only from files in the project's own folder or below it, by the relative name the project records. A path with `..`, an absolute path, or a missing file stays missing (`MediaInspect` says why; the person can use Import…). `MediaExport {format, path}` writes one file: GIF, ProRes, DNxHR, APV and Motion JPEG (.mov), MXF (OP1a, OP-Atom), WAV, AIFF, AAC (.m4a), MP3, FLAC, and EDL, OTIO, FCP7 XML and AAF. MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are (H.264 can't be encoded in this build; HEVC and AV1 aren't offered either). Image sequences are not offered.

Motion: a new panel starts on a blank project. Footage is never relinked in this build, so a project that records footage opens with it missing, and it is never saved in place: `MediaSave` with no path or to its own path is refused; only a copy at another path is written. A project with no footage saves in place. `MediaExport {format, path, resolution}` renders the active composition to one .gif or .webm file (`resolution` full, half, third or quarter; a big composition at full size can run past the time allowed, so use a smaller one). MP4 export isn't available in the panel yet; GIF and WebM are (H.264 can't be encoded in this build; HEVC and AV1 aren't offered either). A PNG sequence is many files, so it isn't offered.
