// The terminals of a session, on every environment of the person's: those that hold one command (its agent's, and those the person ran from its replies,
// `agent-terminals.ts`) are on the environment that keeps the session, and are seen, typed into and closed from any other as they are there.
//
// Two ways carry them, both there already: what the person does goes to the keeper as any act of theirs on its session (`KeptThere.act`), and the keeper
// tells the others of its sessions by the place door (`session.terminals`, as `session.told`): which terminals there are, whenever that changes, and what
// one says, to those that look at it. What is said goes on with each answer, so a slow link gets fewer and larger pieces; one that falls behind gets all
// that stands there anew, never a gap. A link that is lost is said at once (`away`), and once it is back all is told again.
import { SessionId, SessionView, type SessionView as View } from "@waifucave/moss-protocol";
import { z } from "zod";
import type { KeptAct } from "../sessions/kept-there";
import type { TerminalOutput } from "../tree/terminals";
import { TAB_KEPT_CHARS } from "./terminal-tabs";

type Tabs = NonNullable<View["terminals"]>;
const TabId = z.string().min(1).max(128);
/** What stands on it is said anew after this. */
export const ANEW = "\u001b[H\u001b[2J";

/** What the keeper of a session tells of its terminals. */
export const ToldTerminals = z.object({
  session: SessionId,
  terminals: SessionView.shape.terminals.optional(),
  said: z.object({ id: TabId, data: z.string().max(1_000_000), exited: z.object({ code: z.number().int().nullable() }).optional(), pipes: z.literal(true).optional() }).optional(),
});
export type ToldTerminals = z.infer<typeof ToldTerminals>;
type Said = NonNullable<ToldTerminals["said"]>;
type Kept = { data: string; exited?: { code: number | null } };

export interface SharedTerminalsOptions {
  /** The environment that keeps a session, when it is another one (`KeptThere.acts`). */
  keeper(session: string): string | undefined;
  /** Whether this one keeps it. */
  keeps(session: string): boolean;
  act(computer: string, act: KeptAct): Promise<unknown>;
  /** The person's other environments whose link is up, and what one of them is told; it answers `gone` when nobody there looks at that terminal. */
  up(): readonly string[];
  tell(computer: string, told: ToldTerminals): Promise<unknown>;
  /** What a session kept elsewhere shows here. */
  show(session: string, tabs: Tabs): void;
  againMs?: number;
  /** All that stands on a terminal here. */
  kept(session: string, id: string): Kept | undefined;
}

const low = (s: string): string => s.toLowerCase();

export class SharedTerminals {
  readonly #o: SharedTerminalsOptions;
  // ---- where the session is ----
  /** The terminals here, by session, as they were last told. */
  readonly #mine = new Map<string, Tabs>();
  /** Who looks at one from elsewhere, and what waits to be told there. */
  readonly #looks = new Map<string, { session: string; at: Map<string, { computer: string; waits: Said | undefined; going: boolean }> }>();
  // ---- where the person sits ----
  readonly #theirs = new Map<string, { computer: string; tabs: Tabs }>();
  /** The terminals elsewhere that a window here looks at, and the last thing typed, so the keys arrive in order. */
  readonly #seen = new Map<string, { session: string; typed: Promise<unknown> }>();
  readonly #listeners = new Set<(o: TerminalOutput) => void>();

  constructor(o: SharedTerminalsOptions) { this.#o = o; }

  /** What terminals elsewhere say, to those that look at them here. */
  onOutput(fn: (o: TerminalOutput) => void): () => void { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }

  // ---- where the session is ----

  /** The terminals of a session here changed. */
  changed(session: string, tabs: Tabs): void {
    if (tabs.length === 0) this.#mine.delete(session); else this.#mine.set(session, tabs);
    for (const id of [...this.#looks.keys()]) if (this.#looks.get(id)!.session === session && !tabs.some((t) => t.id === id)) this.#looks.delete(id);
    if (this.#o.keeps(session)) for (const computer of this.#o.up()) this.#tell(computer, { session, terminals: tabs });
  }

  /** A terminal here is looked at from `computer`. */
  looked(computer: string, session: string, id: string): void {
    const look = this.#looks.get(id) ?? { session, at: new Map() };
    this.#looks.set(id, look);
    // (Asked anew, it has all of it from its answer.)
    look.at.set(low(computer), { computer, waits: undefined, going: false });
  }

  /** What a terminal here says. */
  said(o: TerminalOutput): void {
    const look = this.#looks.get(o.terminalId);
    if (look === undefined) return;
    for (const at of look.at.values()) {
      const was = at.waits;
      at.waits = { id: o.terminalId, data: (was?.data ?? "") + o.data, ...(o.exited ?? was?.exited ? { exited: o.exited ?? was!.exited! } : {}), ...(o.pipes || was?.pipes ? { pipes: true as const } : {}) };
      // One that speaks again after its end runs its next command.
      if (o.exited === undefined && o.data !== "") delete at.waits.exited;
      if (at.waits.data.length > TAB_KEPT_CHARS) at.waits.data = `${ANEW}${this.#o.kept(look.session, o.terminalId)?.data ?? ""}`;
      if (!at.going) void this.#go(o.terminalId, look.session, at);
    }
  }

  async #go(id: string, session: string, at: { computer: string; waits: Said | undefined; going: boolean }): Promise<void> {
    at.going = true;
    const looks = () => this.#looks.get(id)?.at.get(low(at.computer)) === at;
    try {
      while (at.waits !== undefined && looks()) {
        const said = at.waits;
        at.waits = undefined;
        const answer = await this.#o.tell(at.computer, { session, said });
        if ((answer as { gone?: unknown } | undefined)?.gone === true && looks()) this.#looks.get(id)!.at.delete(low(at.computer));
      }
    } catch {
      // Its link went, or it is stopping: it asks for all of it when it is back.
      if (looks()) this.#looks.get(id)!.at.delete(low(at.computer));
    } finally { at.going = false; }
  }

  #tell(computer: string, told: { session: string; terminals: Tabs }, again = 5): void {
    // (One that is away hears all of it when its link is up; an older MOSS shows none.)
    void this.#o.tell(computer, told).then((answer) => {
      // A session that has just begun isn't listed there yet.
      if ((answer as { gone?: unknown } | undefined)?.gone !== true || again === 0 || told.terminals.length === 0) return;
      const t = setTimeout(() => { if (this.#mine.get(told.session) === told.terminals && this.#o.keeps(told.session)) this.#tell(computer, told, again - 1); }, this.#o.againMs ?? 1_000);
      (t as { unref?: () => void }).unref?.();
    }, () => undefined);
  }

  // ---- where the person sits ----

  /** What `computer` tells of a session it keeps. */
  hear(computer: string, raw: unknown): { ok: true; gone?: true } {
    const told = ToldTerminals.parse(raw), { session, terminals, said } = told;
    if (low(this.#o.keeper(session) ?? "") !== low(computer)) return { ok: true, gone: true };
    if (terminals !== undefined) {
      const back = this.#theirs.get(session)?.tabs.some((t) => t.away === true) === true;
      if (terminals.length === 0) this.#theirs.delete(session); else this.#theirs.set(session, { computer, tabs: terminals });
      this.#o.show(session, terminals);
      for (const [id, s] of [...this.#seen]) if (s.session === session) { if (!terminals.some((t) => t.id === id)) this.#seen.delete(id); else if (back) void this.#again(session, id); }
    }
    if (said === undefined) return { ok: true };
    if (!this.#seen.has(said.id)) return { ok: true, gone: true };
    this.#emit({ terminalId: said.id, data: said.data, ...(said.exited === undefined ? {} : { exited: said.exited }), ...(said.pipes === undefined ? {} : { pipes: true }) });
    return { ok: true };
  }

  /** All that stands there, after a time in which it wasn't told. */
  async #again(session: string, id: string): Promise<void> {
    const was = await this.join(session, id).catch(() => undefined);
    if (was !== undefined && this.#seen.has(id)) this.#emit({ terminalId: id, data: `${ANEW}${was.data}`, ...(was.exited === undefined ? {} : { exited: was.exited }) });
  }

  /** The link to `computer` is up: it is told of the terminals here. */
  linked(computer: string): void {
    for (const [session, terminals] of this.#mine) if (this.#o.keeps(session)) this.#tell(computer, { session, terminals });
  }

  /** The link to `computer` is gone: nothing it holds is shown as if it could be reached. */
  lost(computer: string): void {
    for (const look of this.#looks.values()) look.at.delete(low(computer));
    for (const [session, t] of this.#theirs) {
      if (low(t.computer) !== low(computer)) continue;
      t.tabs = t.tabs.map((x) => ({ ...x, away: true as const }));
      this.#o.show(session, t.tabs);
    }
  }

  /** A window here looks at a terminal of a session kept elsewhere: all that stands there; what comes after goes to `onOutput`. */
  async join(session: string, id: string): Promise<Kept> {
    const computer = this.#there(session);
    // (Before it is asked: what it says meanwhile is heard.)
    if (!this.#seen.has(id)) this.#seen.set(id, { session, typed: Promise.resolve() });
    try { return await this.#o.act(computer, { method: "terminal.join", params: { session, terminalId: id } }) as Kept; } catch (err) {
      if (this.#theirs.get(session)?.tabs.some((t) => t.id === id) !== true) this.#seen.delete(id);
      throw err;
    }
  }

  /** Nobody looks at it here any more; its environment hears that with the next thing it says. */
  leave(id: string): void { this.#seen.delete(id); }

  /** The person's keys or paste, one after another. */
  write(session: string, id: string, data: string, paste: boolean): Promise<unknown> {
    const computer = this.#there(session), s = this.#seen.get(id);
    const go = () => this.#o.act(computer, { method: "terminal.write", params: { session, terminalId: id, data, ...(paste ? { paste: true } : {}) } });
    const typed = (s?.typed ?? Promise.resolve()).then(go, go);
    if (s !== undefined) s.typed = typed;
    return typed;
  }

  close(session: string, id: string): Promise<unknown> { return this.#o.act(this.#there(session), { method: "terminal.close", params: { session, terminalId: id } }); }

  /** Whether a session's terminals are on another environment. */
  elsewhere(session: string): boolean { return this.#o.keeper(session) !== undefined; }

  #there(session: string): string {
    const computer = this.#o.keeper(session);
    if (computer === undefined) throw new Error(`session ${session} is kept here`);
    return computer;
  }

  #emit(o: TerminalOutput): void { for (const fn of [...this.#listeners]) fn(o); }
}
