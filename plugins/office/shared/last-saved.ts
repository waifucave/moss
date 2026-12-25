// Whether a document's own file still holds what was opened from it, or last saved to it, here: the person's work in another program, a sync
// or another session's save is never written over unasked. Told by content, so a file that was only touched is the same file. Host halves only
// (a panel keeps the `was` it is given with the open, and hands it back with its save).
import { createHash } from "node:crypto";

export const hashOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** A save made from a panel, as the one who saved. */
export const IN_A_PANEL = "";
/** Who saved what a file holds now: a session's id, `IN_A_PANEL`, or nobody here (another program). */
export interface Changed { by?: string }

export class LastSaved {
  readonly #by = new Map<string, { hash: string; by: string }>();
  constructor(private readonly keyOf: (path: string) => string) {}

  saved(path: string, bytes: Uint8Array, by: string): void {
    this.savedAs(path, hashOf(bytes), by);
  }
  /** The same for a file whose content is known by its hash only (a large one, written past this half). */
  savedAs(path: string, hash: string, by: string): void {
    this.#by.set(this.keyOf(path), { hash, by });
  }

  /** What `path` holds now against `was`: undefined while it is the same, the file is gone, or it can't be read (the save then says so itself). */
  since(read: (path: string) => Promise<Uint8Array>, path: string, was: string | undefined): Promise<Changed | undefined> {
    return this.sinceHash((p) => read(p).then(hashOf), path, was);
  }
  async sinceHash(hash: (path: string) => Promise<string>, path: string, was: string | undefined): Promise<Changed | undefined> {
    if (was === undefined) return undefined;
    const now = await hash(path).catch(() => undefined);
    if (now === undefined || now === was) return undefined;
    const w = this.#by.get(this.keyOf(path));
    return w?.hash === now ? { by: w.by } : {};
  }
}

/** The refusal, for a bot: what happened to the file, and the three ways on. `me`: the calling session. */
export function changedText(o: { name: string; changed: Changed; me?: string; plugin: string; open: string }): string {
  const { by } = o.changed;
  const what = by === undefined ? `changed on disk by something other than ${o.plugin}` : `saved ${by === IN_A_PANEL ? "in a panel" : by === o.me ? "by this session" : `by session ${by}`}`;
  return `Not saved: ${o.name} was ${what} after it was opened or last saved here, and this save would undo that. ${o.open} it with discard: true to start from the file as it is now, save at a path of its own, or pass replace: true to write over it.`;
}
