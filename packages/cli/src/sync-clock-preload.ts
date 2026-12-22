// The compiled core's preload (scripts/build-daemon.ts `distExecArgv`, the compile scripts' `--compile-exec-argv`): an
// entry of its own, run before main.ts's modules load, so the sync-call clock times every sync call, a function imported
// by name included. It shares its state with the engine's copy through `globalThis` (packages/core/src/sync-clock.ts).
import { preloadSyncClock } from "../../core/src/sync-clock";

preloadSyncClock();
