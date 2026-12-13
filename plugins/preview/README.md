# Device preview (plugin `preview`)

A booted iOS Simulator's screen in a panel beside a code session, drawn in a device frame. A click is a tap, a drag a swipe, and
typing on the screen is sent to the device. Boot, install and launch go through `xcrun simctl`.

- The tool is baguette 0.5.9 (Apache-2.0, https://github.com/tddworks/baguette), a plugin download pinned by SHA-256 in `moss.json`.
  MOSS fetches it the first time it is used, behind the plugin's OK card; until then the panel says it needs the tool.
- The host half (`host/index.ts`) runs `xcrun` and baguette's `tap`, `swipe` and `type` through `outside.run`, and pumps baguette's
  `stream` (AVCC) to the panel over the `frames` stream, one chunk at a time (backpressure).
- `host/stream-source.ts` is the one file that knows how the stream's bytes arrive: it calls the engine's `outside.spawn` (asking for a fresh
  run every time, `restart: true`) and `outside.stop`, and hands the host half the program's output, its input and how it ended
  (`exited`: its code and signal, or why the engine cut it short). The program is the manifest's `host.outside.spawns` entry, the same
  baguette file the one-shot commands run through `outside.programs`, so the OK card names it in both places. A spawn the engine refuses
  is shown to the person in its own words.
- The panel decodes H.264 with WebCodecs and draws nothing until a key frame has arrived.
- The tests use a fake tool of ours (`test/fake-tool.ts`); nothing starts a Simulator or baguette.

## Latency budget (a tap to a visible change)

A tap on the picture is seen on screen after, in order: the host half's call to the panel's command, baguette's `tap` process starting and
sending the touch, the simulator reacting, up to one frame interval before the next frame is taken (about 56 ms at 18 fps; baguette is asked for
30), the frame crossing the pipe, and decoding it.

| Part | Figure | Source |
|---|---|---|
| The pipe from the tool to the host half | a 225 KB key frame arrives whole in 44-47 ms (44-64 ms inside the stream); a steady frame gains about 2 ms (95th percentile 3 ms, worst 6-17 ms) at 18 fps; 2 MB/s sustained, 5 MB/s unpaced | measured by lead L8 across the real process boundary, on Beta, 3 runs |
| baguette's `tap` process (start and send) | not measured (the trial noted about a second to start one `input` process; `tap` starts one per touch) | no real device run yet |
| The simulator's response, the frame interval, H.264 decode in the panel | not measured | no real device run yet |

Timers: the plugin has one, the 2 s the host half waits for a run's exit status after its output has ended. It is set far above the pipe's figures
(a key frame at 64 ms, a 17 ms spike on a 56 ms frame). It has no stall detector, no "no picture yet" timeout and no reconnect: a stall detector
would have to sit above baguette's start plus the first key frame (64 ms through the pipe, more for the process itself) and above the largest
steady spike, which is why none is guessed before a real device run.
