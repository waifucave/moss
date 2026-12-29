// What a panel and its plugin's half in the engine say of the copies of unsaved work (kept.ts, kept-store.ts). The copy's bytes travel as the
// channel message's own.

/** What a copy is of. */
export interface KeptOf {
  /** The editor. */
  app: string;
  /** The tab whose panel made it: a panel that comes back in it gets its work back by itself. None for a file edited outside a session. */
  tab?: string;
  /** The document's name, with the ending the copy is in. */
  name: string;
  /** The document's own file, or what it was opened from: a tree path or a picked file's token. None: never saved. */
  file?: string;
  /** What that file held when it was opened or last saved here. */
  was?: string;
  /** Where Save writes, as the panel says it; handed back as it was. */
  target?: unknown;
}
export interface KeptFound extends KeptOf { id: string; at: number }

export type KeptToHost =
  /** `disk` false: a private chat, or a tab that isn't known yet. The copy stays in memory and goes a minute after the panel. */
  | { op: "kept-save"; id: string; of: KeptOf; disk: boolean }
  /** The newest copy of this tab (`tab`), of this file (`file`), or of a new document that was edited outside a session (`fresh`). */
  | { op: "kept-find"; app: string; tab?: string; file?: string; fresh?: true }
  | { op: "kept-read"; id: string }
  | { op: "kept-drop"; id: string };

export const isKeptMessage = (m: unknown): m is KeptToHost => typeof (m as { op?: unknown } | null)?.op === "string" && (m as { op: string }).op.startsWith("kept-");

/** The largest copy that is kept. */
export const KEPT_MAX = 64 * 1024 * 1024;
