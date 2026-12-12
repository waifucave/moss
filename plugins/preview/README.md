# Device preview (plugin `preview`)

A booted iOS Simulator's screen in a panel beside a code session, drawn in a device frame. A click is a tap, a drag a swipe, and
typing on the screen is sent to the device. Boot, install and launch go through `xcrun simctl`.

- The tool is baguette 0.5.9 (Apache-2.0, https://github.com/tddworks/baguette), a plugin download pinned by SHA-256 in `moss.json`.
  MOSS fetches it the first time it is used, behind the plugin's OK card; until then the panel says it needs the tool.
- The host half (`host/index.ts`) runs `xcrun` and baguette's `tap`, `swipe` and `type` through `outside.run`, and pumps baguette's
  `stream` (AVCC) to the panel over the `frames` stream, one chunk at a time (backpressure).
- `host/stream-source.ts` is the one file that knows how the stream's bytes arrive: it uses the engine's `outside.spawn`; a MOSS
  without it shows "this MOSS can't run the stream yet". When `spawn` is in the SDK, add `SPAWNS_ENTRY` to `moss.json` as
  `host.outside.spawns`.
- The panel decodes H.264 with WebCodecs and draws nothing until a key frame has arrived.
- The tests use a fake tool of ours (`test/fake-tool.ts`); nothing starts a Simulator or baguette.
