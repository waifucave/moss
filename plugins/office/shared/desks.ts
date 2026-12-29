// The working copies a command-line program edits when no panel does: each belongs to one session and one file, so what one session edits,
// another never sees, saves or loses. A session's path names the file it means; without one it means the copy it used last. Host halves only.
import { rmSync } from "node:fs";
import { baseName, samePath } from "./apps";

export interface CopyBase {
  /** The copy's own folder, removed with it. */
  dir: string;
  /** The tree path of the document it is. */
  from: string;
  dirty: boolean;
  /** When it was used last. */
  used: number;
}

/** One session's copies for one app; `current` is what a call without a path means. */
interface Desk<C> { app: string; session: string; copies: C[]; current?: C }

/** A copy with nothing unsaved is let go after this long without a use. */
export const COPY_IDLE_MS = 60 * 60_000;

const whose = (sessions: readonly string[]): string => (sessions.length === 1 ? `Session ${sessions[0]} has` : `Sessions ${sessions.join(", ")} have`);

export class Desks<C extends CopyBase> {
  readonly #desks = new Map<string, Desk<C>>();
  readonly #turns = new Map<string, Promise<unknown>>();
  /** `same`: whether two tree paths name one file. */
  constructor(private readonly same: (a: string, b: string) => Promise<boolean>, private readonly clock: () => number = Date.now) {}

  /** Session `by`'s calls for one app, one after another: each run reads its copy and writes it again, so two at once would lose one's edit. */
  protected inTurn<T>(app: string, by: string, job: () => Promise<T>): Promise<T> {
    const key = `${app}\n${by}`;
    const run = (this.#turns.get(key) ?? Promise.resolve()).then(job, job);
    const settled = run.catch(() => undefined).then(() => { if (this.#turns.get(key) === settled) this.#turns.delete(key); });
    this.#turns.set(key, settled);
    return run;
  }

  protected desk(app: string, by: string): Desk<C> {
    const key = `${app}\n${by}`;
    let desk = this.#desks.get(key);
    if (desk === undefined) this.#desks.set(key, desk = { app, session: by, copies: [] });
    return desk;
  }

  /** Session `by`'s copy a call means: the one of `path`, or the one it used last. */
  protected async taken(app: string, by: string, path?: string): Promise<C | undefined> {
    const desk = this.desk(app, by);
    if (path !== undefined) desk.current = (await this.copyAt(app, by, path)) ?? desk.current;
    if (desk.current !== undefined) desk.current.used = this.clock();
    return desk.current;
  }

  /** A copy just made, in place of `old`; the clean ones of this session, and those nobody has used for long, go. */
  protected put(app: string, by: string, c: C, old?: C): void {
    if (old !== undefined) this.drop(app, by, old);
    this.leave(app, by);
    const idle = this.clock() - COPY_IDLE_MS;
    for (const d of this.#desks.values()) for (const x of d.copies.filter((y) => !y.dirty && y.used < idle)) this.drop(d.app, d.session, x);
    const desk = this.desk(app, by);
    desk.copies.push(desk.current = c);
  }

  /** The copy session `by` used last. */
  copyOf(app: string, by = ""): C | undefined {
    return this.#desks.get(`${app}\n${by}`)?.current;
  }

  /** Session `by`'s copy of the file at `path`. */
  async copyAt(app: string, by: string, path: string): Promise<C | undefined> {
    for (const c of this.#desks.get(`${app}\n${by}`)?.copies ?? []) if (samePath(c.from, path) || (await this.same(c.from, path))) return c;
    return undefined;
  }

  /** The other sessions that have unsaved edits to the file at `path`. */
  async editing(app: string, by: string, path: string): Promise<string[]> {
    const out: string[] = [];
    for (const d of this.#desks.values()) if (d.app === app && d.session !== by && (await this.copyAt(app, d.session, path))?.dirty === true) out.push(d.session);
    return out;
  }

  /** Lets go of one copy (the panel has its file now, or its edits were discarded). */
  drop(app: string, by: string, c: C): void {
    const desk = this.desk(app, by);
    desk.copies = desk.copies.filter((x) => x !== c);
    if (desk.current === c) desk.current = undefined;
    rmSync(c.dir, { recursive: true, force: true });
  }

  /** The session turned to the panel: a call without a path means the panel from now on. Copies with unsaved edits stay, by their path. */
  leave(app: string, by: string): void {
    const desk = this.desk(app, by);
    desk.current = undefined;
    for (const c of desk.copies.filter((x) => !x.dirty)) this.drop(app, by, c);
  }

  /** Lets go of every copy (the plugin's host stops): no copy folder is left on disk. */
  forgetAll(): void {
    for (const d of this.#desks.values()) for (const c of [...d.copies]) this.drop(d.app, d.session, c);
    this.#desks.clear();
  }

  /** What an open says of the edits that aren't in what it opened: another session's to the same file, and this one's to others. */
  protected async notes(app: string, by: string, path: string, saveTool: string): Promise<string> {
    const theirs = await this.editing(app, by, path);
    const mine = this.desk(app, by).copies.filter((c) => c.dirty && !samePath(c.from, path)).map((c) => baseName(c.from));
    return `${theirs.length > 0 ? ` ${whose(theirs)} unsaved changes to this file, made on a copy of ${theirs.length === 1 ? "its" : "their"} own: they aren't in it.` : ""}${mine.length > 0 ? ` Your unsaved changes to ${mine.join(", ")} are kept: ${saveTool} with that file's path writes them.` : ""}`;
  }

  /** What else has unsaved edits, for a status: this session's other copies, and the other sessions'. */
  protected unsaved(app: string, by: string): { alsoUnsaved?: string[]; unsavedInOtherSessions?: { session: string; file: string }[] } {
    const also = this.desk(app, by).copies.filter((x) => x !== this.copyOf(app, by) && x.dirty).map((x) => x.from);
    const others = [...this.#desks.values()].filter((d) => d.app === app && d.session !== by).flatMap((d) => d.copies.filter((x) => x.dirty).map((x) => ({ session: d.session, file: x.from })));
    return { ...(also.length > 0 ? { alsoUnsaved: also } : {}), ...(others.length > 0 ? { unsavedInOtherSessions: others } : {}) };
  }
}
