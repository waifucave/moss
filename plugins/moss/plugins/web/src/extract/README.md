# Video resolve and download (WebFetch's video half)

The resolve-and-download engine of [`yanlingLabs/video-extract-mcp`](https://github.com/yanlingLabs/video-extract-mcp)
(MIT, copyright yanlingLabs 2026; the licence is `LICENSE` in this folder, and each ported file carries a header line),
brought in behind `WebFetch`. A bot that WebFetches a video page gets the video saved, at the best quality the site
has unless it asks for less.

## What is here

| Path | What |
|---|---|
| `resolve/ytdlp.ts` | the yt-dlp run: arguments, the size check between two runs, the error classifier (ported) |
| `resolve/wechat.ts` | WeChat Channels resolution (ported, clean-room, see below) |
| `resolve/index.ts` | the known video hosts, the WeChat hosts, what on a page counts as a video hint |
| `util/{partials,range,run,download}.ts` | ported helpers (`run` kills only the child it started; `download` takes the plugin API's fetch) |
| `media/ffmpeg.ts` | `probe` only |
| `programs.ts` | the ONE seam to the helper programs: `programs()` |
| `seam.ts` | the sign-in seam: every question about the person's sign-in answers "not available yet" |
| `signin/**` | the cookie export, browser detection, sign-in page and WeChat session (ported); nothing at run time imports this folder |

Dropped: analysis, transcript, vision, the MCP server, status, the CLI, and the captions code that served the transcript.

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
