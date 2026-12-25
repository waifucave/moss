/** What an embedded session's thread says once it has loaded (the runtime's own bridge knows no such kind and passes over it). */
export const EMBEDDED_LOADED = { kind: "moss-loaded" } as const;
/** A thread that hasn't loaded in this long is replaced (`loaded-thread.ts`): it holds the whole runtime, so it has longer than the small ones. */
export const EMBEDDED_SILENT_MS = 20_000;
/** What sets a session's thread to work, and its first word: the runtime writes its handshake (its first line on stdout) once its session is put together,
 *  before it reads a message or asks a model. So one that never wrote it answered nobody, and a fresh one is sent the same (`loaded-thread.ts`). */
export const EMBEDDED_BEGINS = {
  asked: (m: unknown): boolean => (m as { kind?: unknown } | null)?.kind === "start",
  heard: (m: unknown): boolean => { const kind = (m as { kind?: unknown } | null)?.kind; return kind === "stdout" || kind === "exit"; },
  silentMs: 30_000,
} as const;
