# Device preview (plugin `preview`)

You and your agents can start an iOS Simulator, see its screen beside a coding session, and tap and type in it. It needs Xcode on this Mac.

The screen is in a panel, drawn at its own size in points, scaled down uniformly to fit. A click is a tap, a drag a swipe, and
typing on the screen is sent to the device. Boot, install and launch go through `xcrun simctl`. The picture turns with the screen, and an agent's touch is
marked where it is.

- The tool is baguette 0.5.9 (Apache-2.0, https://github.com/tddworks/baguette), a plugin download pinned by SHA-256 in `moss.json`.
  MOSS Code on Apple silicon carries the pinned release archive in Contents/Resources/preview. The engine
  verifies its size and SHA-256 before unpacking it through the ordinary plugin download store. When the archive
  is absent the panel offers the same checked download on supported Macs. The pin is arm64 only.
- The host half (`host/index.ts`) runs `xcrun` through `outside.run` and keeps one `baguette input` process per picture, and pumps baguette's
  `stream` (AVCC) to the panel over the `frames` stream, one chunk at a time (backpressure).
- `host/stream-source.ts` is the one file that knows how the stream's bytes arrive: it calls the engine's `outside.spawn` (asking for a fresh
  run every time, `restart: true`) and `outside.stop`, and hands the host half the program's output, its input and how it ended
  (`exited`: its code and signal, or why the engine cut it short). The program is the manifest's `host.outside.spawns` entry, the same
  baguette file the one-shot commands run through `outside.programs`, so the OK card names it in both places. A spawn the engine refuses
  is shown to the person in its own words.
- The panel requests native resolution (`--scale 1`, an integer divisor). It decodes H.264 with WebCodecs and draws nothing until a key frame has arrived.
- The tests use a fake tool of ours (`test/fake-tool.ts`); nothing starts a Simulator or baguette. The real check is
  `scripts/acceptance/simulator-real.ts`, on CI's Mac only.

## Latency budget (a tap to a visible change)

A tap on the picture is seen on screen after, in order: the host half's call to the panel's command, sending a line to the running input process, the simulator reacting, up to one frame interval before the next frame is taken (about 56 ms at 18 fps; baguette is asked for
30), the frame crossing the pipe, and decoding it.

| Part | Figure | Source |
|---|---|---|
| The pipe from the tool to the host half | a 225 KB key frame arrives whole in 44-47 ms (44-64 ms inside the stream); a steady frame gains about 2 ms (95th percentile 3 ms, worst 6-17 ms) at 18 fps; 2 MB/s sustained, 5 MB/s unpaced | measured by lead L8 across the real process boundary, on Beta, 3 runs |
| Input | the earlier trial saw about one second of process startup | paid once per connection, with one-shot commands as fallback |

The [input wire protocol](https://github.com/tddworks/baguette/blob/v0.5.9/docs/wire.md) acknowledges each
JSON line. Press, drag and release send touch1-down, touch1-move and touch1-up. Keys and text use the same pipe.
A positive acknowledgement confirms dispatch, not a visible response from the app.

Allow 10 seconds for a first picture before suggesting a reconnect. This leaves ample room above the observed
one-second startup and 64 ms key-frame transfer. A stopped stream prompts a new device check after 2.5 seconds,
above the two-second exit-status wait. A stopped device returns to the start button.

The panel gives devices it started 30 seconds after close before shutdown. Reopening cancels this timer.
A device already running is left alone unless the person presses Shut down. A second panel cannot take over a live stream.

## What agents get

One tool, `Simulator`, on demand, with its verb in `do` (`host/tools.ts` has the fields, `host/simulator.ts` what they do):

- **The screen as text.** `read` gives a line an element: kind, name, value, place and states, from baguette's `describe_ui`. What is hidden, off the
  screen or said twice is left out. Places are points of the screen as it is seen, turned with it; the way back to the panel's own points is
  `host/screen.ts`'s.
- **Taps by name.** The name has to fit exactly one element, in our own search; else the answer says which there are. baguette would also take a part of a
  name, and press without a finger. A tap is always a touch, so the panel can show where it was (`preview.agent`).
- **At rest.** With `then`, the answer carries the screen once two equal readings lie 0.6 s apart: a page that slides in looks finished before it is.
- **One press is one press.** iOS repeats a shortcut, Backspace, an arrow, a space or a full stop that stays down, and on a Mac that stalls a key's release
  arrives late: one Cmd+V then pasted twice. The simulator's Key Repeat (Accessibility, Keyboards) is off while MOSS presses such keys and for 30 seconds
  after, then as it was; what couldn't be put back is put back when the simulator runs again (`host/key-repeat.ts`). The person's keys in the panel too.
- **Known effects are waited for.** The focus, the text, a switch, Home, a turn and what a link brings are looked for by themselves, for up to 8 seconds.
  Where a reading takes seconds, or the simulator was late just before, it is longer, half a minute at most.
- **Whose simulator.** A session keeps the one it uses for 10 minutes after its last call. Another session is told so and may take it on purpose.
- **One lasting `baguette input` for each simulator in use,** two at a time (a manifest may name four processes; the panel has the other two). It ends with
  its session, or 5 minutes after its last use.
- **Pictures** are one pixel to a point and turned as the screen is (`sips`), so a place in the picture is a place the tool takes.

With Xcode 27, Apple's Device Hub can take a simulator's input over: touches are then reported as sent and never arrive. baguette's repair restarts the
home screen and ends every app, so it runs only right after a start of our own; on a simulator that ran before, the answer says it.

The session that starts a simulator owns it until it ends or is archived. The real simulator's check is `scripts/acceptance/simulator-real.ts`, on
GitHub's Macs only (`only=preview-device`).
