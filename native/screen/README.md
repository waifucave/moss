# screen

The built-in remote-control host. The engine (or the app) runs one native helper per OS; this folder holds the macOS one. On macOS the helper is the executable of its own app, "MOSS Screen.app" (the same folder in both profiles; the dev build's display name is "MOSS Screen Dev"; identifiers `com.waifucave.moss.screen` and `com.waifucave.moss.screen.dev`; no Dock icon, `LSUIElement`), and holds the two macOS grants, Screen Recording and Accessibility, alone: the engine and the apps hold neither. The engine starts it through its spawn trampoline (below), so the process becomes `Contents/MacOS/moss-screen` in place and macOS judges it as MOSS Screen. It captures a display, encodes it, takes the viewer's acknowledgements, injects the viewer's input, and nothing else. It makes no network connection: the engine forwards its video onto a link stream unchanged. On Windows and Linux (`moss-screen.exe` and `moss-screen`, beside the engine) there are no grants to hold, so the engine starts the helper directly as its own child with only SystemRoot (Windows) or the desktop session's seven variables (Linux), the same wire on stdin and stdout; the macOS start stays the trampoline only (spec §10).

## macos/

A Swift package (`native/screen/macos/`):

- `moss-screen`: the helper process (target `MossScreen`).
- `ScreenCore`: capture (ScreenCaptureKit), the H.264 and HEVC encoder (VideoToolbox, low-latency rate control), the decoder, Annex B framing, the pacer, input injection, the wire.
- `screen-harness`: runs only on a CI runner. It draws a time code on the screen, captures, encodes and decodes it in-process (`inproc`), or drives `moss-screen` as a child process the way the engine would (`child`), and prints `[screen] <runner> <row>=<value>` rows. `.github/workflows/spike-screen.yml` runs it on macos-15 and macos-26.

```sh
swift build -c release --package-path native/screen/macos
swift test --package-path native/screen/macos
```

### The app, and how the engine starts it

The helper is only ever started as the executable of the app (`Contents/MacOS/moss-screen`), through the engine's spawn trampoline (`SPAWN_TRAMPOLINE_SOURCE`, the run file `spawn.mjs`, on the plugin Bun): `posix_spawn` with `POSIX_SPAWN_SETEXEC` and the responsibility disclaimed, with an empty environment (`MOSS_SPAWN_ENV` is `{}`) and the wire's three descriptors (`MOSS_SPAWN_FDS` is `0,1,2`). The pid stays the engine's child's, so the engine's stop and kill reach it, and the video wire stays on stdin and stdout. The engine does not use Launch Services or a socket for it, and never starts the program directly: a direct start would hand the grants to the engine. Where the app sits is one lookup in the engine (`packages/core/src/screen/binary.ts`), and nothing else assumes the folder.

`ready` says whether the process is its own responsible process (`responsible`). Where the system does not have the lookup it answers false.

On a Mac the same program has more ways to start, each a process of its own:

- `--grants` prints one `permissions` event as a line of JSON and ends. It never prompts. A process that was already running when Screen Recording was switched on goes on reading it as off, so the engine asks a new one.
- `--ask screen` and `--ask control` ask macOS for the one permission and end; macOS's question stays by itself. Only the permission window starts them.
- `Contents/Helpers/moss-guide` is that window, a program of its own with its own identifier: the small window beside System Settings that the person's own press on Allow… opens. The engine starts it and reads its lines (what macOS gives, what it did). Screen Recording first, control only once that is on, then one picture, so that macOS's last question comes while they are there. It starts `--grants` every three seconds, never within a second of a click elsewhere, and while it is open the engine runs no copy of MOSS Screen: when the switch is turned on, macOS asks to quit and reopen a program that is running. Should it ask all the same, only MOSS Screen quits; the copy macOS opens again has no pipe on its input, tells the window to go on and ends. An entry macOS keeps of a copy signed differently (its log says so) is taken out with `tccutil reset`, for MOSS Screen's identifier alone, and macOS is asked afresh. The window flips no switch and closes itself. From macOS 27.3 control has a page of its own (System & App Protection Override) with +, and nothing can be dragged into the lists.
- `--copy text|png` puts what comes on its input on this computer's clipboard: what the person copied on the one he controls. On X11, which keeps no copy of its own, it leaves a process behind that gives it to who pastes, until someone else copies.
- `--awake` keeps the display on while a bot or an agent uses an app or the screen here, until its input ends: it wakes the display, and only once that is on says whether the screen is locked, in one line of JSON at its start and for each line it reads. A locked screen isn't held on; it says so once more when the person has unlocked it. It needs neither permission, so the engine starts it directly. The Windows and Linux programs have the same (on Wayland only the word about the lock).
- `--unlock` (macOS) opens this Mac's lock screen with the person's password, on their yes for that time or their "Always allow", and locks it again after (`UnlockPart.swift`, `ScreenCore/Unlock.swift`). It types, so it is started like the helper itself, and it is the only thing that reads the password it keeps: a login Keychain item of this program's own, which later builds signed alike read without a question. It keeps what was typed only when the engine says with the unlocking that "Always allow" was the answer. One thing a line comes in (`state`, `enter`, `unlock`, `lock`, `forget`), one word goes out, never a password. A runner shows it up to the last key: `screen-harness unlock` in `screen-unlock.yml`, with an account made for the run.
- `--picture` takes one small picture and keeps nothing: the guide's last step.

`Beta/level1.sh` is the check for a real Mac: it builds the helper, lays out its own dev copy of the app for the check (the same shape the release makes), starts it through the real trampoline in the person's logged-in session and prints the rows, never asking for a grant.

## core/

`core/`: `moss-screen-core`, a Rust crate (`native/screen/core/`) with the logic the Windows and Linux helpers share: the wire, the pacer, the stills planner, scaling, Annex B, input state, key maps and picture encoding, ported from `ScreenCore` with its tests as the oracle. See `core/README.md`.

## The wire

Frames go both ways on stdin and stdout: a big-endian u32 length, then that many bytes. The first byte is the type:

- `0`: a JSON control message.
  - From the engine: `{"op": …}`.
  - From the helper: `{"ev": …}`.
- `1`: video, from the helper only. The payload is exactly one frame of the browser stream (`packages/core/src/browser/stream.ts`): a 16-byte header (version 1, kind, flags, reserved 0, a signed 64-bit timestamp in microseconds, a u32 payload length, all big-endian), then the payload. Kind 1 is a config (`{"codec":"h264","width":W,"height":H,"codecString":"avc1.…"}`), kind 2 a frame (H.264 Annex B, SPS and PPS in band before each keyframe, flag bit 0 = keyframe; on macOS, for viewers that named it, `"codec":"hevc"` with `hev1.…`, Annex B with VPS, SPS and PPS), kind 3 an ended (`{"reason":"stopped"|"closed"|"failed"}`). The engine writes these bytes onto the link stream as they are. A length of 0 or above 16 MiB + 17 breaks the stream.

A stream starts with a config, then a keyframe. Timestamps count microseconds from the moment the stream started. Coordinates everywhere are global display points, top-left origin.

### Control (engine to helper)

| op | fields | meaning |
|---|---|---|
| `displays` | | list the displays |
| `encoders` | | list the H.264 encoders VideoToolbox offers |
| `start` | `display`, `maxKbps` (6000), `fps` (60), `window` (2, 1 to 8), `encoderId` (optional); `codec` (`h264`, or `jpeg` for stills), `codecs` (macOS: what every viewer can decode beyond Baseline, the best first: `hevc`, `h264-high`), `scale` (0.25 to 1), `maxWidth` (pixels), `quality` (0.05 to 1, stills, default 0.6) | start a stream of a display; a running one is replaced, without an `ended` frame (the viewers go on from the new stream's config) |
| `stop` | | stop the stream |
| `keyframe` | | the next frame is a keyframe; on a still screen the last picture is encoded again |
| `bitrate` | `kbps` | a new ceiling for the bitrate |
| `ack` | `timestamp`, `needKeyframe` | the viewer decoded, or dropped, the frame with this timestamp |
| `input` | see below | inject input |
| `stats` | | send a `stats` event now |
| `permissions` | | answer with a `permissions` event; reads only, never raises a macOS prompt or a desktop's dialog |
| `ask` | | Linux on Wayland: raise the desktop's own dialog, then answer with a `permissions` event. The engine sends it only for a person's own press. On a Mac the guide asks (below) |
| `clipboard` | `type` (`text`, `png`), `data` (base64) | Put it on the clipboard, before the next input (macOS, Windows, X11; a helper that does it says `clipboard: true` in its `ready`) |
| `sound` | `on`, `kbps` (16 to 192, 96) | what this Mac plays goes with the video, or no longer (a helper that does it says `sound: true` in its `ready`) |
| `sounds` | `list`: `n` (0 to 255), `kbps`, `from` (`all`, `front` or `app`), `app` (a bundle identifier) | every sound wanted now, each of its own source, in place of what was wanted before (a helper that does it says `soundApps: true` in its `ready`). An entry that isn't understood is silent |
| `clipboardRead` | | Read the clipboard: answered with a `clipboard` event (`type` and `data`, or `none` with why). The engine sends it only when the clipboard changed (`clipboardChanged`) right after a viewer's own press |
| `shutdown` | | stop and exit (closing stdin does the same) |

On a Linux computer on Wayland, `start`, `ask` and `permissions` may carry `restoreToken` (printable ASCII, at most 4096 bytes), the token the engine kept from an earlier `restoreToken` event; another helper ignores the field.

`input` kinds:

- `{"kind":"move","x","y"}`: a drag when a button is held.
- `{"kind":"down"|"up","button":"left"|"right"|"middle","x","y","clicks"}`.
- `{"kind":"wheel","dx","dy"}`: pixels.
- `{"kind":"keyDown"|"keyUp","code","flags":["shift","control","option","command"]}`: a virtual key code.
- `{"kind":"text","text"}`: Unicode typing, any characters.

### Events (helper to engine)

| ev | fields |
|---|---|
| `ready` | `version`, `pid`, `responsible` (whether the process is its own TCC-responsible process); optional `video` (`encoder`: `h264-mf`, `openh264` or `stills`; `vaapiH264`; `note`, a plain sentence set only when stills are sent for lack of an encoder); the first thing sent |
| `permissions` | `screenRecording`, `accessibility` (booleans); macOS 27.3 on: `limited`, control may be given for chosen apps only |
| `displays` | `displays`: `id`, `x`, `y`, `width`, `height` (points), `pixelWidth`, `pixelHeight`, `scale`, `main` |
| `encoders` | `encoders`: `id`, `name`, `codec`, `hardware`; `hardwareId` (empty when none) |
| `started` | `display`, `width`, `height` (pixels, of the picture sent: the display's own, or less when `scale` or `maxWidth` asked), `scale` (the display's), `outputScale` (picture width over display pixel width), `fps`, `maxKbps`, `window`, `codec` (on macOS also `h264-high` and `hevc`), `encoder`, `hardware` |
| `codecFailed` | `codec`, `status`: macOS; the encoder of a better video failed three pictures in a row. The helper doesn't try it again, and the engine starts the capture anew |
| `stopped` | `reason`: `requested`, `restarted`, `shutdown`, `failed`, `permission` |
| `waiting` | `text`: the Linux helper on Wayland, while a `start` waits on the desktop's own dialog (someone at that computer has to allow it); a fixed sentence of at most 200 UTF-16 units. `started`, or `error` and `stopped`, follow |
| `restoreToken` | `token`: the Linux helper on Wayland, after the desktop's portal started a session and kept the person's choice. The engine keeps it in its home (one per computer, mode 0600) and sends it back; never logged, never sent to a viewer |
| `cursor` | `x`, `y`, `shapeId`; only when the position or the shape changed |
| `cursorShape` | `shapeId`, `png` (base64) at the pointer's own size, one pixel a point of the display, `hotspot` in points, and where the display has more pixels `sharp` (`png`, `scale`: its pixels to a point); once per shape. The cursor is never in the video |
| `stats` | once a second while a stream runs: `kbps`, `maxKbps`, `sent`, `bytes`, `keyframes`, `dropped`, `lowered`, `raised`, `rttMs`, `outstanding`, `busy`, `captured`, `skippedEmpty`; on macOS `encodeMs`, the mean from the screen's change to the encoded picture since the last `stats`, `coderMs`, the encoder's own part of it, and `keysLeftOut`, how often the encoder left out a picture that was to be a keyframe |
| (in `stats`, macOS) | `soundApps` (`app`, `name`: the apps that play something now), `soundGone` (the `n` of each sound whose app isn't open), `refilters` (how often the picture's filter was made again) |
| `error` | `message` |
| `notice` | `text`: a line for the person, sent when a condition starts (the Windows helper: a locked screen or security prompt, no H.264 encoder, an encoder that cannot follow a display change, input Windows refuses). `brief: true`: shown for a moment, about what the person just did (refused input), or because a condition said before is over ("the view is back"; `over` is the line that stands no longer). Only the helper's own fixed sentences, no path, window title, process or user name, nothing read from the screen, at most 200 UTF-16 units (the engine drops a longer one); the macOS helper does not send it |

## Sound

One packet is a video message whose frame is kind 7: 20 ms of Opus, stamped by the pictures' clock, never acknowledged. In the place of its flags it has the `n` of the sound it is; the engine takes that out, so a viewer gets a 0.

Everything is a capture of the display; one app's sound, and that of the app in front, is a ScreenCaptureKit filter that includes that app and its helper programs alone. A capture hears the processes of the app there were when it began, so a new one takes its place when the app has a new process that has to do with sound, when one begins to play, and once more a second later. The app is looked at once a second and when macOS says that another came to the front, opened or ended, or that a process began with sound. While it isn't open, or macOS doesn't offer it, no capture runs: it is silent, and never everything. Helpers are found by the bundle they lie in, WebKit's by the name macOS gives them, and a command by the app it was started from (`SoundApps.swift`). Who plays something now is macOS's own list of sound clients (14.2 and later), which needs no permission. No process tap is used: that would be one more permission.

## MOSS's own windows that stay out of the picture

A window of a `com.waifucave.moss…` program that asked to be left out (`NSWindow.SharingType.none`) is in none of the pictures (`LeftOut.swift`, `Capture.swift`). The list of windows decides, once a second and at once when MOSS's app gives the word (the distributed notification `com.waifucave.moss.windows`, from `apps/desktop/src/main/left-out.ts`: made, shown, hidden, closed, or its mind changed). One that is made and shown later is left out before it is seen. Moving one makes no new filter. `screen-harness leftout` counts the pictures such a window is in, `screen-harness sound` says which apps are heard; both run in `spike-screen.yml` (`only=apps`).

## Rate control

The helper paces against the viewer's acks, as the browser stream's sender does. Until the first ack arrives the whole window may go out. After that:

- A picture is held back **before** it is encoded while as many are out as the link takes; when an ack makes room, the newest one is encoded. Nothing encoded is thrown away, so no keyframe is needed to go on.
- How many may be out starts at 2 and never passes `window`. It grows by one with an ack that comes as quickly as the quickest of the last 10 to 20 s while pictures were held back, up to what the way there and back holds at 60 a second and two more. When two acks in a row come more than 50 ms (or half the quickest, when that is more) later, the way is let run empty and one picture is sent alone. Its ack is quick: pictures were queueing, so half as many go out, and the bitrate falls to 85% of what the link was seen to carry (the time between the acks of pictures that were behind one another), when the pictures are as big as the bitrate lets them be. Its ack is late too: the way is longer now, and that is the new measure. With nothing back for 500 ms (or four round trips, when that is more) the bitrate falls to 70%. Never below 300 kbps.
- The bitrate starts at 6000 kbps (or `maxKbps`, when that is less). After 3 s without trouble it rises by 15% at most once a second, up to `maxKbps`, while the pictures are at least half as big as it lets them be at 60 a second.
- The old rule stays behind the gate: a frame that does come with `window` out is dropped, with the deltas after it, until a keyframe.
- Acks that stop for 5 s clear the window and the stream goes on from a keyframe.
- **Stills, for a link too narrow for video** (a relayed one, about 92 KB/s): `start` with `codec: "jpeg"` sends no H.264. Each picture is one stream frame of the browser stream's `jpeg` codec (the config says `"codec":"jpeg"`, and every frame is a whole JPEG picture and a keyframe), encoded with ImageIO at `quality` and at the size `scale` or `maxWidth` ask for. `fps` is 0.2 to 2 pictures a second (default 1). A picture goes when the screen changed since the last one and an interval has passed, and one goes every 5 s with no change so a stale view is refreshed. Acks and the window are as above: with the window full the next picture waits (the plan stays due and asks again 100 ms later), so a slow viewer sees the newest picture, never a growing queue. A keyframe request sends the next picture at the next tick. The bitrate, its floor and its raising play no part.
- A screen that stands still for 0.2 s has its last picture encoded again, only while nothing else is on its way, until about a quarter of a byte a pixel has gone out or nothing more is gained, and never above the bitrate on average: a page of text that came in at 600 kbit/s becomes readable, and a picture the encoder left out is made up for. The next change ends it.
- Frames whose screen did not change are not captured (ScreenCaptureKit sends none, and frames with no dirty rectangles are skipped), so a still screen costs nothing.

A `start` without Screen Recording starts nothing (ScreenCaptureKit's first call would raise macOS's prompt) and answers `stopped` with `permission`. A capture the system ends because the person's permission was declined or is still pending (ScreenCaptureKit's user-declined stream error) also stops with `permission`, not `failed`, and with no `ended` video frame after it: the `stopped` event comes first and the engine ends the viewers with its own words. macOS asks again about once a month whether to keep allowing screen viewing; until someone clicks Allow on that Mac the stream stays stopped.

## Better video (macOS)

Without `codecs` in `start` the stream is H.264 Baseline, as on every system. With them the helper takes the first it can make, then Baseline; the config says which it became. All three run in the same low-latency session, with the same pacing, acks, limits, stills and sharpening. At the same quality High needs about 12 to 41% fewer bits and HEVC 38 to 65%, and HEVC takes 2 to 3 ms longer to encode (made-up screen content on GitHub's Macs, `spikes/screen/codec` on the branch `lane/screen-codec`).

HEVC is made in hardware or not at all. The session's own encoder (`com.apple.videotoolbox.videoencoder.hevc.rtvc`) doesn't say what it runs on, so three things have to hold: an Apple chip whose list of encoders has a hardware HEVC one, a session that macOS made although hardware was required of it, and an encoder that isn't one of the software ones. An Intel Mac stays with H.264.

The encoder may leave out any picture to stay within the bitrate, a keyframe that was asked for too. That one is asked for again with the next picture, then after twice as long each time, up to 100 ms, until one has come.

Who names what: an iPhone or iPad HEVC and High, MOSS's windows and Android High, each where its own system says it can decode them.

`screen-harness codecs` has the rows; it runs in `spike-screen.yml` (`only=codecs`, with an older MOSS on either side).

## What it may touch

The screen (Screen Recording), input injection (Accessibility), its stdin and stdout. It opens no socket and no file. It reads its two grants (`permissions`), and never raises a macOS prompt while it speaks the wire: nothing prompts by itself, and a `start` made without the grant does not touch the capture.
