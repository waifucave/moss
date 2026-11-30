// The internal names the Linux fence's own programs go by in the COMPILED binary (lane MQ, mq-16). From source the engine starts the
// shim and the bus relay as `bun <file>.ts`; a compiled `moss-core` has no such file, so it starts itself with one of these as the
// first argument and `packages/cli/src/main.ts` routes it (`packages/core/test/compiled-entrypoints.test.ts` pins the pairing).
// What they can do: run bubblewrap, or the relay, as the user who started them. Any local program can run bwrap as that user without
// them, so reaching them by hand grants nothing; a bot's command is inside the sandbox and has nothing to gain by them either.
// Kept apart from the programs themselves, which run when they are imported.

/** `<moss-core> __linux-sandbox-shim <bwrap> <bwrap args...>`. */
export const SHIM_ARG = "__linux-sandbox-shim";
/** `<moss-core> __linux-bus-relay <fd in> <fd out> <command...>`. */
export const RELAY_ARG = "__linux-bus-relay";
/** The supervisor thread's entry inside the compiled binary: a PLAIN relative name (a `new URL(..., import.meta.url).href` hangs silently
 *  there, as `cowork/native/fd-channel.ts` documents); the `compile:core` entrypoint `src/linux-supervisor-worker.ts`. */
export const COMPILED_SUPERVISOR_WORKER_ENTRY = "./linux-supervisor-worker.ts";
/** Whether this code runs from a compiled binary's `$bunfs`. */
export const inCompiledBinary = (): boolean => import.meta.url.includes("$bunfs") || (typeof Bun !== "undefined" && typeof Bun.main === "string" && Bun.main.includes("$bunfs"));
