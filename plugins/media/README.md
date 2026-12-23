# Media

Two panels beside a session in MOSS Code: Video, for video projects (.fcproj), and Motion, for motion graphics projects (.ecproj).

Video runs MOSS's own build of FilmCraft by the ArtCraft team (MIT or Apache-2.0), from its pinned source with MOSS's changes, downloaded from the moss-craft releases. Motion runs MOSS's own build of EffectCraft by the ArtCraft team (MIT or Apache-2.0), made and downloaded the same way. Both licences and notice texts are in `LICENSES/`, one folder each.

Both panels:

- The editor is downloaded once, when the person presses "Get the editor" in the panel (the manifest's `downloads`, pinned by URL, size and SHA-256; the engine fetches and checks it). A panel's first state is "Checking…" until it has asked the engine whether the editor is there.
- A project opens from the Files panel ("Open in Video" or "Open in Motion"), from Open…, or by a bot (`MediaOpen`), and saves through MOSS's files: never the browser's picker or a download. A project is saved in place; the one exception is a Motion project that records footage (below).
- Ctrl/Cmd+S over the editor (with Shift: Save as) is the panel's own Save (`vendor/craft/save-key.ts`), taken before the editor sees it. What a save did not write to a file, one that failed or one only the editor made, stays unsaved and says why.
- Media files (video, audio, stills) are read-only: neither panel ever writes one.
- Bots use the `media` tools (`host/instructions.md`): MediaStatus, MediaOpen, MediaCommands, MediaInspect, MediaExecute, MediaSave, MediaScreenshot, MediaExport. Each takes `app` (`video` or `motion`), which may be left out while only one of the panels is open; every answer names its panel.
- Exports offer only the formats that produced a file on CI. H.264 export isn't available in either editor: the upstream web builds have no wasm threads. HEVC and AV1 aren't offered either, and an image sequence is never offered (each export writes one file).

Video:

- A project's media are loaded only from files in the project's own folder or below it, matched by the relative name the project records and read through the plugin's normal file reading. A path with `..`, an absolute path or a file that isn't there stays missing, and the panel offers Import….
- Exports: sixteen formats: GIF, ProRes, DNxHR, APV and Motion JPEG (.mov), MXF (OP1a and OP-Atom), WAV, AIFF, AAC (.m4a), MP3, FLAC, and the interchange files EDL, OTIO, FCP7 XML and AAF.

Motion:

- The editor has no ready event: the panel builds its API from the download's glue, calls `start()` and treats the editor as running once `start()` has settled and a `ui.inspect` is answered. It starts on a blank project (the editor's own `?empty` flag), so no earlier session is restored.
- Its workers, audio worklet and relative fetches are moved to the download's address, its file pickers are refused, and a render, which the editor hands over as a download of a blob, is caught as bytes only and written through MOSS's files (the browser downloads nothing).
- Renders: GIF and WebM, one file each. A PNG sequence reaches the panel as one download per frame, so it isn't offered.
- Footage is never relinked in the editor's browser build: a project that records footage opens with it missing. Judged from the project's own item list, such a project is never saved in place, only as a copy at another path; a project with no footage is saved in place.
