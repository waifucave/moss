// What the panel and the host half say to each other (`host.call`, `host.on`), and the numbers both read.

/** The event the engine tells a plugin's components when it started one of the plugin's servers again after an exit nobody
 *  asked for (`OUTSIDE_SERVER_RESTARTED_EVENT` in the plugin SDK; a test keeps the two equal): `{ name, url }`. */
export const RESTARTED_EVENT = "moss.outside.server-restarted";

/** The server stops this long after the last panel closed (15 minutes). */
export const IDLE_STOP_MS = 15 * 60_000;
/** A panel says it is open this often, and the host half takes one it has not heard from in this long as closed (a window
 *  that went away without its panel unmounting). */
export const BEAT_MS = 30_000;
export const LEASE_MS = 3 * BEAT_MS;
/** A shown panel asks whether the editor holds unsaved work this often. */
export const DIRTY_MS = 1_000;

/** What the host half answers a panel's `open`. */
export type OpenAnswer =
  /** `src`: the server's address with the connection token and the session's folder, which the server answers by setting its token cookie and sending
   *  the person on; `page`: where it sends them, the page to frame once that cookie is set (the app's frames can't follow the redirect). */
  | { kind: "ready"; src: string; page: string; server: string }
  /** The session is on another computer: its panel shows a line, never a frame. */
  | { kind: "elsewhere"; computer: string }
  /** No editor server is built for this computer's system. */
  | { kind: "unsupported"; system: string }
  /** The server did not start, in the engine's words. */
  | { kind: "failed"; message: string };

export interface OpenArgs {
  /** This panel's own name for itself, kept while it beats. */
  lease: string;
  /** The session's computer and its folder as the tree names it (`home/<computer>/…`). */
  computer?: string;
  root?: string;
  /** The editor's settings in MOSS's look (`shared/look.ts`), kept as the server's machine settings before it is served. */
  look?: Record<string, unknown>;
}

/** The line a session on another computer shows in place of a frame. */
export const elsewhereLine = (computer: string): string => `MOSS Editor runs in the same environment as the session. Open it on ${computer}`;
