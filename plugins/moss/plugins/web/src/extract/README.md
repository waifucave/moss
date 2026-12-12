# Video resolve and download (WebFetch's video half)

The resolve-and-download engine of [`yanlingLabs/video-extract-mcp`](https://github.com/yanlingLabs/video-extract-mcp)
(MIT, copyright yanlingLabs 2026; the licence is `LICENSE` in this folder, and each ported file carries a header line),
brought in behind `WebFetch`. A bot that WebFetches a video page gets the video saved, at the best quality the site
has unless it asks for less.

## What is here

| Path | What |
|---|---|
| `resolve/ytdlp.ts` | the yt-dlp run: arguments (`--continue`, a progress line per file written), the size check between its two runs, the error classifier (ported) |
| `resolve/wechat.ts` | WeChat Channels resolution (ported, clean-room, see below) |
| `resolve/index.ts` | the known video hosts, the WeChat hosts, what on a page counts as a video hint |
| `util/{partials,range,run,download}.ts` | ported helpers (`run` kills only the child it started; `download` takes the plugin API's fetch) |
| `media/ffmpeg.ts` | `probe` only |
| `programs.ts` | the ONE seam to the helper programs: `programs()` |
| `seam.ts` | the sign-in seam: every question about the person's sign-in answers "not available yet" |
| `signin/**` | the cookie export, browser detection, sign-in page and WeChat session (ported); nothing at run time imports this folder |

Dropped: analysis, transcript, vision, the MCP server, status, the CLI, and the captions code that served the transcript.

## Download jobs (`src/jobs.ts`, `src/direct.ts`)

A video can take longer than a tool call may, so a download is a **job**, one per address and normalized options (the
picture options are left out of the key for audio only). The first WebFetch starts yt-dlp in the background (a direct
video or audio link is fetched in back-to-back Range requests, each under the core's 2 GiB and nine minutes, so the whole
file has no size limit) and waits up to about eight minutes. Done in time, the file is handed back as usual. Not done, the
answer opens with "Download started: 1.2 GB of 3.4 GB (35%), 4.2 MB/s, about 9 minutes left" (a second call that attaches
says "Still downloading: ..."), and says to call WebFetch again with the same URL and options to keep waiting: it never
restarts or lowers the quality. The program is not tied to the call: a cancelled call leaves it running.

* **Where files live.** In a folder of the job's own under the host process's `TMPDIR` (`job-<hash of the key>`), never a
  path taken from a call. A restart of this host half finds the folder and continues the partial file (yt-dlp's
  `--continue`; the next Range request starts at the `.part`'s size). **A download in progress continues after the plugin
  restarts, but not after MOSS restarts:** the engine clears every plugin's `TMPDIR` at its start by design
  (`clearPluginTemp`), so the next call finds nothing and starts again from zero, and its answer says "Download started".
* **Clean-up.** After the hand-back, and after an hour with no call for the key, exactly the paths the job recorded are
  unlinked (every path yt-dlp reports writing, the final path, each with its `.part`, `.ytdl` and merge-temp siblings built
  from the recorded path; the recorded list is also kept in a small file inside the job's own folder, so a restarted host
  half knows it), each after an `lstat` and never through a link; then the folder is removed. If something unrecorded is
  left, the removal fails, the folder stays, and a log line says so. Never a glob, a pattern, a recursive removal.
* **Stall.** No new byte in the job's folder for ten minutes ends the job, with yt-dlp's own last words in the answer. A job
  that ends without a file but holds a partial (a stall, a full disk, a refusal that comes back later) keeps it until the
  idle hour, and the next call for the key continues it; one that ends with nothing worth continuing is cleaned at once.
* **Keyed on the address the bot passed**, not on where a page redirects to, so "call again with the same URL" attaches
  even when a redirect lands on a different signed address each time.
* **Free space** is checked before a byte is fetched (yt-dlp's reported size of the chosen streams, a merge counted twice;
  a direct link's Content-Length or Content-Range total), against the job folder's disk, and refuses only what can't fit,
  naming both sizes. With no size reported the download starts, and a disk that fills says how far it got. Never a quiet
  lower quality.

## Clean room (a legal rule, not a style)

**WeChat Channels resolution was clean-room derived** from Tencent's own served frontend and authenticated probes. The
well-known reference implementation is MIT with a **Commons Clause**, which restricts commercial use. **Never consult it**
when extending this code, and do not open it. Say so in your PR if you touch `resolve/wechat.ts`.

## The helpers

`programs()` answers `{ ytDlp, jsRuntime: { kind: "deno", path }, ffmpegDir }`, or `undefined` unless every helper exists
under the plugin's own `bin/` folder (the host builds the paths; there is no run-time path field; `.exe` on Windows):
yt-dlp at `bin/yt-dlp/yt-dlp_macos` on macOS (the onedir build) and `bin/yt-dlp` elsewhere, deno at `bin/deno`, and
`bin/ffmpeg/` holding `ffmpeg` and `ffprobe` (moss-ffmpeg's flat archive). The installer stages them (lead L6's general
staging; the build file comes in a later slice), so until a build carries them `programs()` answers `undefined`, and
WebFetch says plainly that the video tools aren't installed in this build yet and falls back to the page path. A test
can hand it paths (`setProgramsForTest`). Each helper is a separate program started by command line; none is linked
into MOSS. `THIRD-PARTY.md` says what each is licensed under.

yt-dlp runs only where the pure-TypeScript paths (a direct video, image, audio or HLS address; a page's own media tags)
can't help: a known video host, or a page that shows a video the page path did not find. Never on a plain article.

## Design for the next slice (not built)

The cookie export and the sign-in page run as the person, so they need a core change and a ruling, and live in their
own small child of MOSS's tree (so WebFetch and WebSearch are never the tools of a plugin that runs outside its
sandbox). WebFetch reaches that child through a cross-plugin call when a site refuses. The approved conditions:

1. A Keychain prompt only lazily, after a real refusal, with a plain line first. Never Safari Full Disk Access.
2. The cookie jar lives only in the plugin's own `run/` temp folder, is deleted after the download, is never logged and
   never handed to the model.
3. Windows app-bound encryption failures are said plainly, with the sign-in page suggested instead.
4. `signin/**` is the ported code for it; `seam.ts` is where it plugs in.

## Not supported yet

DASH (`.mpd`) manifests: WebFetch says "DASH isn't supported yet" when yt-dlp can't take one. Cut ranges
(`--download-sections`) are ported as `util/range.ts` but no field exposes them, because cutting at keyframes re-encodes.
