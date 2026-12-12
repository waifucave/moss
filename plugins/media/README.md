# Media

Video: a panel beside a session in MOSS Code, for video projects (.fcproj).

Video runs FilmCraft by the ArtCraft team (MIT or Apache-2.0), downloaded unmodified from its GitHub release. Its licence and notice texts are in `LICENSES/`.

- The editor is downloaded once, when the person presses "Get the editor" in the panel (the manifest's `downloads`, pinned by URL, size and SHA-256; the engine fetches and checks it).
- A project opens from the Files panel ("Open in Video"), from Open…, or by a bot (`MediaOpen`), and saves through MOSS's files: never the browser's picker or a download. A .fcproj is saved in place.
- A project's media are loaded only from files in the project's own folder or below it, matched by the relative name the project records and read through the plugin's normal file reading. A path with `..`, an absolute path or a file that isn't there stays missing, and the panel offers Import….
- Media files (video, audio, stills) are read-only: Video never writes one.
- Exports offer only the formats that produced a file on CI (GIF). H.264 export isn't available: the upstream web build has no wasm threads.
- Bots use the `media` tools (`host/instructions.md`): MediaStatus, MediaOpen, MediaCommands, MediaInspect, MediaExecute, MediaSave, MediaScreenshot, MediaExport.
