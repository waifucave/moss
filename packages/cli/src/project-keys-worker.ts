// The compiled daemon's project-keys thread (core's runtime-sdk/project-keys-worker.ts): a FIFTH `compile:core` entrypoint
// (beside src/main.ts, src/embedded-worker.ts, src/fd-receiver-worker.ts and src/linux-supervisor-worker.ts), reached by the
// plain string `./project-keys-worker.ts` (core's COMPILED_PROJECT_KEYS_WORKER_ENTRY). Same contract and same reason as
// linux-supervisor-worker.ts: the name and the directory ARE the contract, and the worker graph is PRE-BUNDLED alone
// (`src/project-keys-worker.source.ts` -> `.build/project-keys-worker.bundle.js`). Without this file a compiled engine works a
// session's project keys out on its own thread (one error line says so) instead of off it.
import "../.build/project-keys-worker.bundle.js";
