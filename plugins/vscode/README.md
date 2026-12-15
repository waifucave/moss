# MOSS Editor (plugin `vscode`)

MOSS Editor is a build of Code - OSS (the open-source editor behind VS Code) in a panel beside a code session, open on the
session's folder. Turn on the panel from the session's right-hand buttons; the first time, MOSS fetches the editor
(about 90 MB, pinned by hash in `moss.json`; the linux-x64 archive unpacks to 3,874 files, 285.5 MB, well under the engine's unpack caps).

Unsaved text and the editor's own settings, keybindings, snippets and layout are kept in the editor's data folder (`plugin-data/vscode/server` in MOSS's home), so they come back after you quit and reopen MOSS.

## How it works

- The editor is a small web server that runs on this computer, as you. The plugin declares one server for each system
  (`host.outside.servers`: macOS on Apple silicon, Linux on x64 and arm64, Windows on x64), each a file of its own download
  (`downloads`), and MOSS's engine runs the one for this computer. A Mac with an Intel chip has no build.
- The server starts when the first panel opens and is shared by every MOSS Editor panel of this computer. It stops 15
  minutes after the last panel closed. The engine starts it again if it exits on its own, and the panel shows a Reload bar. If this plugin's host half stops while a
  panel is open (that ends its servers), the panel's next beat, every 30 seconds, serves the editor again and the panel frames
  the new page.
- The panel frames `http://127.0.0.1:<port>/?tkn=<token>&folder=<the session's folder>`. The token is a fresh random one
  for each start, kept in a file only you can read; the server answers nothing without it.
- A session on another computer shows "MOSS Editor runs on the computer the session is on; open it on <that computer>"
  instead of a frame: the editor works on the files of the computer it runs on.
- The editor's own state (settings, extensions, history) lives in this plugin's data folder, under `server/`.
- The editor sends no telemetry (`--telemetry-level off`). It fetches extensions and the list of blocked extensions from
  the Open VSX gallery.

## The editor

MOSS Editor is the MOSS project's fork of Code - OSS, built by [waifucave/moss-editor](https://github.com/waifucave/moss-editor),
release `v1.150.0-moss.2`. Code - OSS is MIT licensed; the license of the fork is in `LICENSES/moss-editor-LICENSE.txt`, and
each archive carries the project's own notices. The pins (address, SHA-256, size, platform) are in `editor-lock.json`; the
manifest's `downloads` are the same figures, and `test/manifest.test.ts` keeps the two equal.

The archives are named `moss-editor-server-<platform>-<arch>-web` by the fork; MOSS's platform id for Windows is
`windows-x64` where the archive says `win32-x64`.

This plugin's own code is Apache-2.0 (the repository's LICENSE).

## Files

| File | What it is |
|---|---|
| `moss.json` | The manifest: the panel, the four servers, the four downloads. |
| `host/index.ts` | The host half: opens the server, answers the page to frame, counts the panels. |
| `host/idle.ts` | The 15-minute stop (leases and a clock the tests replace). |
| `client/index.tsx` | The panel: the frame, the Reload bar, the line for another computer. |
| `shared/plan.ts` | The entry for each system, the server's arguments, the session's folder, the page's address. |
| `editor-lock.json` | The pins of the release, as published. |
