// The sync-call clock installed before the program's modules load (`--preload` from source), so a function a module
// imported by name from `node:fs` or `node:child_process` is timed too: Bun binds a named import of a built-in when the
// module graph is linked, so a clock installed later (startDaemon) reaches only `require(...)` and a default import's
// `fs.x`. A compiled core runs packages/cli/src/sync-clock-preload.ts, its own entry, the same way.
import { preloadSyncClock } from "./sync-clock";

preloadSyncClock();
