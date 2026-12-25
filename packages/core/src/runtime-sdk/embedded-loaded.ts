/** What an embedded session's thread says once it has loaded (the runtime's own bridge knows no such kind and passes over it). */
export const EMBEDDED_LOADED = { kind: "moss-loaded" } as const;
/** A thread that hasn't loaded in this long is replaced (`loaded-thread.ts`): it holds the whole runtime, so it has longer than the small ones. */
export const EMBEDDED_SILENT_MS = 20_000;
