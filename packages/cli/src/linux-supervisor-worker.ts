// The compiled daemon's supervisor thread for the Linux fence's shim: a FOURTH `compile:core` entrypoint (beside src/main.ts, src/embedded-worker.ts and
// src/fd-receiver-worker.ts), reached by the plain string `./linux-supervisor-worker.ts` (core's COMPILED_SUPERVISOR_WORKER_ENTRY). Same contract and
// same reason as fd-receiver-worker.ts: the name and the directory ARE the contract (a `new URL(..., import.meta.url).href` hangs silently in a compiled
// binary), and the worker graph is PRE-BUNDLED alone (`src/linux-supervisor-worker.source.ts` -> `.build/linux-supervisor-worker.bundle.js`).
// Without this file a compiled engine could not install the sandbox's syscall filter, and no fenced command would run on Linux.
import "../.build/linux-supervisor-worker.bundle.js";
