// Sessions of an environment that isn't one of the person's any more, taken off the lists (the owner's coordinator, 2026-12-24). Nothing of the session
// itself is deleted: it stays where it is. What goes is the copy each of the person's environments has of it, and it stays away although one of the
// others still sends its copy, until that environment is paired again: then it lists its sessions as at any first pairing.
//
// The person says so on one environment; it tells the others, one that is off when its link is back. Kept by the environment's name, as the
// sessions' keeper is (`SessionMeta.kept`).
import { join } from "node:path";
import { SessionId } from "@waifucave/moss-protocol";
import { z } from "zod";
import type { OutOf } from "../links/away";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";

const Entry = z.object({ id: SessionId, computer: z.string().min(1).max(128) });
type Entry = z.infer<typeof Entry>;
const MAX = 20_000;
const Entries = z.array(Entry).max(MAX);
/** How long what another environment said of one that is still among the devices here is held: the word that it is out comes on the same link. */
const HOLD_MS = 60_000;

export interface PutAwayOptions {
  home: string;
  out: OutOf;
  /** Lets go of the copies here (`letGoOfCopies`). */
  remove(ids: readonly string[]): Promise<void>;
  /** The person's other environments whose link is up. */
  up(): readonly string[];
  tell(computer: string, putAway: Entry[]): Promise<unknown>;
  log?(line: string): void;
  holdMs?: number;
}

export class PutAway {
  readonly #kept: Map<string, string>;
  readonly #held = new Map<string, string>();
  #hold: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly o: PutAwayOptions) {
    this.#kept = new Map((Entries.safeParse(readJson(this.#file)).data ?? []).map((e) => [e.id, e.computer]));
  }

  get #file(): string { return join(this.o.home, "settings", "put-away.json"); }

  /** Whether this session isn't shown now. */
  has(id: string): boolean { const c = this.#kept.get(id); return c !== undefined && this.o.out(c); }

  /** The person's yes: gone here, and told to the others. */
  async put(ids: readonly string[], computer: string): Promise<void> {
    await this.#take(ids.map((id) => ({ id, computer })));
    this.#tellAll();
  }

  /** What another environment says was put away. */
  async hear(raw: unknown, from: string): Promise<void> {
    const said = Entries.safeParse((raw as { putAway?: unknown } | null)?.putAway).data?.filter((e) => !this.has(e.id)) ?? [];
    const now = said.filter((e) => this.o.out(e.computer));
    for (const e of said) if (!now.includes(e)) this.#held.set(e.id, e.computer);
    if (this.#held.size > 0) {
      clearTimeout(this.#hold);
      this.#hold = setTimeout(() => this.#held.clear(), this.o.holdMs ?? HOLD_MS);
      this.#hold.unref?.();
    }
    if (now.length === 0) return;
    await this.#take(now);
    this.#tellAll(from);
  }

  /** An environment is out as of now: what was said of it before that was heard here holds. */
  async isOut(computer: string): Promise<void> {
    const its = [...this.#held].filter(([, c]) => c.toLowerCase() === computer.toLowerCase()).map(([id, c]) => ({ id, computer: c }));
    for (const e of its) this.#held.delete(e.id);
    if (its.length > 0) await this.#take(its);
  }

  /** Copies that couldn't be read when they were put away, and can be now. */
  async again(ids: readonly string[]): Promise<void> {
    const its = ids.filter((id) => this.has(id));
    if (its.length > 0) await this.o.remove(its);
  }

  /** A link to `computer` is up. */
  up(computer: string): void {
    const all = this.#now();
    if (all.length > 0) this.#tell(computer, all);
  }

  close(): void { clearTimeout(this.#hold); }

  /** Those that hold: what was said of an environment that is paired again is over. */
  #now(): Entry[] {
    const over = [...this.#kept].filter(([, c]) => !this.o.out(c));
    if (over.length > 0) { for (const [id] of over) this.#kept.delete(id); this.#save(); }
    return [...this.#kept].map(([id, computer]) => ({ id, computer }));
  }

  /** Written down before the copies go, so that none comes back meanwhile. */
  async #take(entries: readonly Entry[]): Promise<void> {
    for (const e of entries) if (this.#kept.size < MAX) this.#kept.set(e.id, e.computer);
    this.#save();
    await this.o.remove(entries.map((e) => e.id));
  }

  #save(): void { writeJsonAtomic(this.#file, [...this.#kept].map(([id, computer]) => ({ id, computer })), { mode: 0o600 }); }

  #tellAll(except?: string): void {
    const all = this.#now();
    for (const c of this.o.up()) if (c.toLowerCase() !== except?.toLowerCase()) this.#tell(c, all);
  }
  #tell(computer: string, all: Entry[]): void {
    this.o.tell(computer, all).catch((err: unknown) => this.o.log?.(`[sessions] ${computer} wasn't told what was taken off the lists yet: ${err instanceof Error ? err.message : String(err)}`));
  }
}
