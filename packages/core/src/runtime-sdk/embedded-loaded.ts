/** What an embedded session's thread says once it has loaded (the runtime's own bridge knows no such kind and passes over it). */
export const EMBEDDED_LOADED = { kind: "moss-loaded" } as const;
/** A thread that hasn't loaded in this long is replaced (`loaded-thread.ts`): it holds the whole runtime, so it has longer than the small ones. */
export const EMBEDDED_SILENT_MS = 20_000;
/** What a session's thread is asked while it begins, and what it answers (`embedded-worker-entry.ts`; the runtime's own bridge knows neither and passes over them). */
export const EMBEDDED_THERE = { kind: "moss-there" } as const;
export const EMBEDDED_HERE = { kind: "moss-here" } as const;
/** What sets a session's thread to work, and its first word: its handshake, the first line it writes on stdout, before it reads a message, runs a hook or asks a
 *  model. A thread that never wrote it answered nobody, and a fresh one is sent the same (`loaded-thread.ts`).
 *
 *  What the runtime does before that line (clover-sdk, `runEmbeddedSession`): it reads the settings, the instructions and, for a conversation that goes on, its
 *  whole record, which may take long and does no harm done twice; takes the conversation's lease, which this process may take again; and starts its MCP servers,
 *  without waiting for them and in one go with the line (`runEngine` awaits nothing in between), so a thread that stands still before the line has started none
 *  unless it stands still inside that go. The hooks of a session's start and a compaction come after the line. */
export const EMBEDDED_BEGINS = {
  asked: (m: unknown): boolean => (m as { kind?: unknown } | null)?.kind === "start",
  heard: (m: unknown): boolean => { const kind = (m as { kind?: unknown } | null)?.kind; return kind === "stdout" || kind === "exit"; },
  there: EMBEDDED_THERE,
  silentMs: 30_000,
} as const;
