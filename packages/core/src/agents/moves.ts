// Moving a coding session to another of the person's environments (the owner's rulings, 2026-12-23): its agent gets it ready in a
// turn of its own, the person chooses what goes along, the folder is copied, and only when everything is there and proven does
// the session's agent run there. This is the keeper's side: it keeps the session and its conversation throughout, and drives the
// two halves (`move-halves.ts`), each on its own computer.
//
// Then the session itself is handed over, so it works on there when this computer is off: its conversation and what MOSS keeps with
// it are the other computer's from then on, and here is its copy, which follows and sends messages on. One computer keeps it, always:
//
// * This one lets go first (`setHanding`): nothing runs or is written here any more. Then the other takes it, and says so.
// * When it says no, everything is as before. When it can't be heard, nobody guesses: the session waits here, and is asked about
//   again when the other is back (`settle`), whose answer is the truth.
// * The person needn't wait for that: `copy` makes a session of its own from what is here. Whatever the other did, each has one
//   keeper. If it never took it, the one that waited is put away here, and its copy is the one that goes on.
//
// * Until the switch nothing of the session changes: any failure ends in one sentence, the copy there is taken back, and the
//   session goes on where it was. The old folder is never written or deleted.
// * A session that does anything while it is copied (a message came, a command ended) isn't moved: what was copied would be old.
// * Now only MOSS's own agent: another's memory lies in its own program's folders.
//
// A session kept here whose agent runs on another computer already is handed over to that one quietly (`settleIn`): its folder and
// its agent's memory are there, so nothing is copied but what MOSS keeps beside it, and its agent hears nothing. Only at rest,
// the latest used first, one after another, never while the person or an agent uses the link; an archived one when it is opened; and
// what the person sends in that moment waits for it (`settled`).
import { chatWordsAlone } from "./chat";
import { wordsOf } from "./beside";
import type { z } from "zod";
import { SESSIONS_METHODS, type AgentPlaceCall, type MoveState, type MoveThing, type SessionView } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { DeliveredInput, SessionRecord } from "../contracts/session-host";
import type { HandedMeta, SessionHanding } from "../sessions/durable-host";
import type { Lies, Looked, MoveHalves, Packed as PackedHalf, Piece } from "./move-halves";
import { OlderPlace } from "./older-place";
import type { Moved } from "../sessions/named-files";
import type { HandedRecord } from "./records";
import { NAMED_MAX, PACKING_LABEL, packedOf, packingWords, recordOf, together, type MoveItem, type NamedBy, type Packed } from "./move-list";

const M = SESSIONS_METHODS;
/** How long the agent has to get ready. */
export const PACKING_MS = 10 * 60_000;
const LATER_MS = 15 * 60_000;
const BETWEEN_MS = 1_000;
/** The link counts as unused after this. */
const CALM_MS = 2_000;
/** The records of one message on the link. */
const PAGE_BYTES = 2 * 1024 * 1024;
const refuse = (why: string) => new ContractError("refused", why);

export interface MovesHost {
  get(id: string): SessionView | undefined;
  length(id: string): number;
  history(id: string, o?: { afterSeq?: number; limit?: number }): readonly SessionRecord[];
  deliver(id: string, input: DeliveredInput): Promise<unknown>;
  stop(id: string, reason?: string): Promise<void>;
  list(): readonly SessionView[];
  watch?(fn: (v: SessionView) => void): () => void;
  keptHere(id: string): boolean;
  handedMeta(id: string): HandedMeta;
  handing(id: string): SessionHanding | undefined;
  setHanding(id: string, handing: SessionHanding | undefined): void;
  handOver(id: string, root: string): void;
  duplicate(id: string, as: string, title: string, o?: { root?: string; upTo?: number }): void;
  addMoved(id: string, moved: Moved): void;
  organize(id: string, edit: { archived: boolean; why?: string }): void;
  /** The other versions of a chat that this computer has. */
  versionsOf(id: string): string[];
}

export interface MovesOptions {
  host: MovesHost;
  ask<T>(computer: string, call: AgentPlaceCall, params: Record<string, unknown>): Promise<T>;
  /** The agent's own session, and whether this agent can be moved. `folders`: those the person added to it, which stay. */
  agent(id: string): { agentSession?: string; movable: boolean; name: string; folders?: readonly string[] } | undefined;
  /** The switch (`AgentManager.moveSession`): the session's agent runs at `root` on `computer` from now on, or everything is as before. */
  switchTo(id: string, to: { computer: string; root: string; fresh: boolean }): Promise<void>;
  /** This computer's name. */
  self(): string;
  record: {
    handedRecord(id: string): HandedRecord | undefined;
    dropRecord(id: string): void;
    reopen(id: string): boolean;
    copyRecord(id: string, as: string, agentSessionId: string | undefined, o?: { root?: string; first?: string }): void;
    /** A folder of its own for the copy of a chat. */
    chatBeside(root: string, as: string, how: "branch"): Promise<{ root?: string; first?: string; drop(): Promise<void> }>;
    chatOfWords(backend: string, as: string, first: (folder: string) => string): Promise<{ root: string; drop(): Promise<void> }>;
    newSessionId(): string;
  };
  /** A copy of the agent's saved session, under an id of its own. */
  fork(agentSession: string): Promise<string>;
  /** How long ago the person or an agent last used the link to `computer` (`links/use.ts`), in ms. */
  unusedFor?(computer: string): number;
  packingMs?: number;
  /** The pause between two sessions handed over quietly. */
  betweenMs?: number;
  /** After how long a session that couldn't be handed over quietly is tried again. */
  laterMs?: number;
  askAgainMs?: number;
  log?(line: string): void;
}

interface Move {
  from: string; to: string; root: string; state: MoveState; stop: AbortController;
  packed?: Packed; looked?: Looked; length?: number;
  /** Of a chat, whose versions go one after another: what went before, and all of it. */
  whole?: { before: number; all: number };
  chat?: true;
}

const CALLS = {
  [M.sessionMove.name]: { params: M.sessionMove.params, run: (m: SessionMoves, p: z.output<typeof M.sessionMove.params>) => { m.start(p.id, p.computer, p.ask !== false); return { ok: true }; } },
  [M.sessionMoveStatus.name]: { params: M.sessionMoveStatus.params, run: (m: SessionMoves, p: { id: string }) => m.status(p.id) },
  [M.sessionMoveGo.name]: { params: M.sessionMoveGo.params, run: (m: SessionMoves, p: z.output<typeof M.sessionMoveGo.params>) => { m.go(p.id, p.take); return { ok: true }; } },
  [M.sessionMoveStop.name]: { params: M.sessionMoveStop.params, run: (m: SessionMoves, p: { id: string }) => { m.stop(p.id); return { ok: true }; } },
  [M.sessionMoveCopy.name]: { params: M.sessionMoveCopy.params, run: async (m: SessionMoves, p: { id: string }) => ({ id: await m.copy(p.id) }) },
} as unknown as Record<string, { params: z.ZodType; run(m: SessionMoves, p: unknown): unknown }>;
export const isMoveCall = (method: string): boolean => Object.hasOwn(CALLS, method);
/** One of the person's calls about a move, on the moves of the computer that keeps the session. */
export async function moveCall(moves: SessionMoves, method: string, raw: unknown): Promise<unknown> {
  const call = CALLS[method]!;
  const p = call.params.safeParse(raw ?? {});
  if (!p.success) throw new ContractError("invalid", `${method}: ${p.error.issues.map((i) => `${i.path.join(".") || "params"}: ${i.message}`).join("; ")}`);
  return call.run(moves, p.data);
}

export class SessionMoves {
  readonly #moves = new Map<string, Move>();
  constructor(private readonly o: MovesOptions) {
    // A session that was busy when its computer's link came up goes at its next rest.
    this.#unwatch = o.host.watch?.((v) => this.#look(v.id));
  }
  readonly #unwatch: (() => void) | undefined;

  status(id: string): MoveState | null {
    const h = this.o.host.handing(id);
    if (h?.quiet === true) return null;
    if (h !== undefined && this.#moves.get(id)?.state.state !== "moving") return { state: "waiting", computer: h.to, ...(h.copy === undefined ? {} : { copy: h.copy }) };
    return this.#moves.get(id)?.state ?? null;
  }

  stop(id: string): void {
    const m = this.#moves.get(id);
    if (m === undefined || !["packing", "ready", "moving"].includes(m.state.state)) return;
    m.stop.abort();
    if (m.state.state === "ready") m.state = { state: "stopped", computer: m.to };
  }

  /** The sessions kept here that `computer` runs are handed over to it, one after another, the latest used first. An archived one
   *  waits until it is opened. */
  settleIn(computer: string): Promise<void> {
    for (const v of this.o.host.list()) if (v.computer.toLowerCase() === computer.toLowerCase() && !this.#cantYet(v) && this.#atRest(v)) this.#queued.add(v.id);
    return this.#drain();
  }

  /** The person opened a session: an archived one goes now. */
  opened(id: string): void {
    if (this.o.host.get(id)?.archived !== true || this.#opened.has(id)) return;
    this.#opened.add(id);
    this.#look(id);
  }
  readonly #opened = new Set<string>();

  #look(id: string): void {
    const v = this.o.host.get(id);
    if (this.#closed || v === undefined || this.#queued.has(id) || this.#cantYet(v) || !this.#atRest(v)) return;
    this.#queued.add(id);
    void this.#drain();
  }

  #drain(): Promise<void> {
    return (this.#draining ??= (async () => {
      let went = 0;
      const began = Date.now();
      while (this.#queued.size > 0 && !this.#closed) {
        const v = [...this.#queued].map((id) => this.o.host.get(id)).filter((x) => x !== undefined).sort((a, b) => b.updatedAt - a.updatedAt)[0];
        if (v === undefined) { this.#queued.clear(); break; }
        this.#queued.delete(v.id);
        if (this.#cantYet(v) || !this.#atRest(v)) continue;
        const links = this.#links;
        try {
          // A breath between two: nothing here is in a hurry.
          if (went > 0) await new Promise((r) => setTimeout(r, this.o.betweenMs ?? BETWEEN_MS));
          if (await this.#settleIn(v)) went++;
        } catch (err) {
          if (this.#closed) break;
          // It works on as before meanwhile. A computer that is away or too old is so for all its sessions: its next link; one session
          // that can't go doesn't hold the others, and is tried again later.
          const all = err instanceof OlderPlace || (err instanceof ContractError && err.code === "computer_offline");
          // A link came up since this try began: that was the next one, and nothing more is waited for.
          if (all && links !== this.#links) this.#queued.add(v.id);
          else if (all) this.#notYet.set(v.computer.toLowerCase(), undefined);
          else {
            const t = setTimeout(() => { this.#notYet.delete(v.id); this.#look(v.id); }, this.o.laterMs ?? LATER_MS);
            t.unref?.();
            this.#notYet.set(v.id, t);
          }
          this.o.log?.(`moves: ${v.id} stays kept here for now, ${all ? `like all on ${v.computer}` : "tried again later"}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (went > 0) this.o.log?.(`moves: ${went} session${went === 1 ? "" : "s"} handed over to where ${went === 1 ? "it runs" : "they run"}, in ${Math.round((Date.now() - began) / 1000)} s`);
    })().finally(() => { this.#draining = undefined; if (this.#queued.size > 0 && !this.#closed) void this.#drain(); }));
  }
  #draining: Promise<void> | undefined;
  /** How many links came up so far. */
  #links = 0;
  readonly #queued = new Set<string>();
  /** Computers that wait for their next link, and sessions that wait for theirs or for a while. */
  readonly #notYet = new Map<string, ReturnType<typeof setTimeout> | undefined>();
  readonly #letting = new Map<string, Promise<void>>();
  #cantYet(v: SessionView): boolean { return this.#notYet.has(v.id) || this.#notYet.has(v.computer.toLowerCase()); }

  /** Waits while the person or an agent uses the link to `computer`: nobody notices what goes over it by itself. */
  async #calm(computer: string): Promise<void> {
    while (!this.#closed && (this.o.unusedFor?.(computer) ?? Infinity) < CALM_MS) await new Promise((r) => setTimeout(r, 250));
    if (this.#closed) throw new ContractError("closed", "MOSS is closing.");
  }

  /** A link to `computer` is up (again). */
  up(computer: string): void {
    const its = (key: string) => key === computer.toLowerCase() || this.o.host.get(key)?.computer.toLowerCase() === computer.toLowerCase();
    this.#links++;
    for (const [key, t] of [...this.#notYet]) if (its(key)) { clearTimeout(t); this.#notYet.delete(key); }
    this.askAgain(computer);
    void this.settleIn(computer);
  }

  /** The moment in which a session is quietly let go of and taken: what the person does with it waits, and goes to who keeps it then. */
  settled(id: string): Promise<void> { return this.#letting.get(id) ?? Promise.resolve(); }

  /** Kept here, run elsewhere, and nothing going on in it. */
  #atRest(v: SessionView): boolean {
    const { host } = this.o;
    return v.kind === "coding" && v.bot === undefined && v.project === undefined && v.sideOf === undefined && v.root !== undefined && (v.archived !== true || this.#opened.has(v.id)) && v.computer.toLowerCase() !== this.o.self().toLowerCase()
      && host.keptHere(v.id) && host.handing(v.id) === undefined && (v.status === "idle" || v.status === "stopped") && (v.waiting?.tasks ?? 0) + (v.waiting?.children ?? 0) === 0
      && !["packing", "ready", "moving"].includes(this.#moves.get(v.id)?.state.state ?? "") && this.o.agent(v.id) !== undefined;
  }

  /** Whether it went. */
  async #settleIn(v: SessionView): Promise<boolean> {
    const { host } = this.o;
    const m: Move = { from: this.o.self(), to: v.computer, root: v.root!, stop: new AbortController(), state: { state: "moving", computer: v.computer, step: "reading" } };
    const calm = () => this.#calm(m.to);
    const files = await this.o.ask<PackedHalf>(m.from, "move.pack", { stays: true, root: m.root, session: v.id, take: [] });
    let move: string | undefined;
    try {
      await calm();
      ({ move } = await this.o.ask<{ move: string }>(m.to, "move.begin", { session: v.id, stays: m.root, files: files.files }));
      await this.#carry(m, files, move, calm);
      // Its conversation goes ahead, so that only what is new is left for the moment it is let go of.
      const sent = await this.#records(v.id, m.to, move, -1, calm);
      await calm();
      await this.o.ask(m.to, "move.place", { move });
      const now = host.get(v.id);
      // Something was said meanwhile: at its next rest.
      if (now === undefined || host.length(v.id) !== sent + 1 || !this.#atRest(now)) return false;
      const its = move;
      move = undefined;
      const over = this.#handOver(v.id, m, its, undefined, true, sent);
      this.#letting.set(v.id, over.catch(() => {}).finally(() => this.#letting.delete(v.id)));
      await over;
      this.#opened.delete(v.id);
      return host.handing(v.id) === undefined;
    } finally {
      if (move !== undefined) await this.o.ask(m.to, "move.drop", { move }).catch(() => {});
      await this.o.ask(m.from, "move.drop", { move: files.pack }).catch(() => {});
    }
  }

  /** The session's records after `after`, page by page to where they wait for the switch; answers the last one's. */
  async #records(id: string, to: string, move: string, after: number, before?: () => Promise<void>): Promise<number> {
    for (;;) {
      const page: SessionRecord[] = [];
      let bytes = 0;
      for (const r of this.o.host.history(id, { afterSeq: after, limit: 500 })) {
        bytes += JSON.stringify(r).length;
        if (page.length > 0 && bytes > PAGE_BYTES) break;
        page.push(r);
      }
      if (page.length === 0) return after;
      await before?.();
      await this.o.ask(to, "move.session", { move, records: page });
      after = page.at(-1)!.seq;
    }
  }

  close(): void {
    this.#closed = true;
    this.#unwatch?.();
    for (const t of [...this.#later.values(), ...this.#notYet.values()]) clearTimeout(t);
    this.#later.clear();
    for (const id of this.#moves.keys()) this.stop(id);
  }

  /** Why the session can't be moved now; undefined when it can. */
  #cannot(v: SessionView, idle = true): string | undefined {
    const agent = this.o.agent(v.id);
    if (this.o.host.handing(v.id) !== undefined) return "This session is being moved already.";
    if (!this.o.host.keptHere(v.id)) return `This session is on ${v.computer}. Move it there.`;
    if (v.kind !== "coding" || v.bot !== undefined || v.root === undefined || agent === undefined) return "This session can't be moved.";
    if (v.sideOf !== undefined) return "A side chat stays beside its session.";
    if (v.project !== undefined) return "A project's sessions can't be moved yet.";
    if (!agent.movable) return `Only sessions of MOSS's own agent can be moved yet: ${agent.name} keeps its memory in its own program's folders.`;
    // (A chat's agent isn't asked anything, and one that has ended goes over as it is.)
    if (v.chat === undefined && (v.status === "stopped" || v.status === "failed")) return "This session has ended. Send it a message first, then move it.";
    if (idle && v.status !== "idle" && v.status !== "stopped" && v.status !== "failed") return "This session is working. Move it when it is done, or stop it first.";
    if (idle && (v.waiting?.tasks ?? 0) + (v.waiting?.children ?? 0) > 0) return "Something still runs in this session. Stop it first, then move it.";
    return undefined;
  }

  /** A chat's versions that are kept here, the shown one last: they go together. */
  #versions(id: string): string[] { return [...this.o.host.versionsOf(id).filter((v) => this.o.host.keptHere(v)), id]; }
  #cannotAny(id: string): string | undefined {
    for (const v of this.#versions(id)) { const why = this.#cannot(this.o.host.get(v)!); if (why !== undefined) return v === id ? why : "Another version of this chat is still at work. Move it when that is done."; }
    return undefined;
  }

  start(id: string, to: string, ask: boolean): void {
    const v = this.o.host.get(id);
    if (v === undefined) throw new ContractError("not_found", "That session isn't here.");
    // A chat's agent isn't asked: its folder goes whole.
    if (v.chat !== undefined) ask = false;
    const why = (v.chat !== undefined ? this.#cannotAny(id) : undefined) ?? this.#cannot(v, !ask) ?? (v.status !== "idle" && v.chat === undefined ? "This session is working. Move it when it is done, or stop it first." : undefined);
    if (why !== undefined) throw refuse(why);
    if (v.computer.toLowerCase() === to.toLowerCase()) throw refuse(`This session is on ${v.computer} already.`);
    const running = this.#moves.get(id)?.state.state;
    if (running === "packing" || running === "moving") throw refuse("This session is being moved already.");
    const m: Move = { ...(v.chat === undefined ? {} : { chat: true as const }), from: v.computer, to, root: v.root!, stop: new AbortController(), state: { state: "packing", computer: to, asking: ask } };
    this.#moves.set(id, m);
    void this.#prepare(id, m, ask).catch((err: unknown) => this.#failed(m, err));
  }

  go(id: string, take: readonly string[]): void {
    const m = this.#moves.get(id);
    if (m?.state.state !== "ready" || m.looked === undefined) throw refuse("Get this session ready to move first.");
    const offered = new Set(m.state.things.map((t) => t.id));
    if (take.some((t) => !offered.has(t))) throw refuse("One of these wasn't offered.");
    m.state = { state: "moving", computer: m.to, step: "reading" };
    void (this.o.host.get(id)?.chat === undefined ? this.#move(id, m, take) : this.#moveChat(id, m)).catch((err: unknown) => this.#failed(m, err));
  }

  /** All versions of a chat, the shown one last. One that broke off leaves those that went where they are: asked again, the rest follow. */
  async #moveChat(id: string, m: Move): Promise<void> {
    const why = this.#cannotAny(id);
    if (why !== undefined) throw refuse(why);
    m.whole = { before: 0, all: m.looked!.size };
    for (const v of this.#versions(id)) {
      await this.#move(v, { ...m, root: this.o.host.get(v)!.root!, get state() { return m.state; }, set state(s) { m.state = s; } }, []);
      if (v !== id && this.o.host.handing(v) !== undefined) throw refuse(`${m.to} can't be reached now.`);
    }
  }

  #failed(m: Move, err: unknown): void {
    if (m.stop.signal.aborted) { m.state = { state: "stopped", computer: m.to }; return; }
    const why = err instanceof ContractError ? err.message : "Something went wrong.";
    if (!(err instanceof ContractError)) this.o.log?.(`moves: ${err instanceof Error ? err.message : String(err)}`);
    m.state = { state: "failed", computer: m.to, why: `${why.slice(0, 380)} ${m.chat === true ? "The chat" : "The session"} wasn't moved; it goes on on ${m.from}.` };
  }

  async #prepareChat(id: string, m: Move): Promise<void> {
    const at = await this.o.ask<{ place: string; free: number; chat?: true }>(m.to, "move.plan", { name: id, chat: true });
    if (at.chat !== true) throw refuse(`MOSS on ${m.to} is too old to take a chat. Update it there first.`);
    let size = 0;
    for (const v of this.#versions(id)) size += (await this.o.ask<Looked>(m.from, "move.look", { chat: true, session: v })).size;
    m.stop.signal.throwIfAborted();
    m.looked = { items: [], ignored: [], name: id, size };
    m.state = { state: "ready", computer: m.to, agent: "unasked", place: at.place, worktree: false, size, free: at.free, things: [] };
  }

  async #prepare(id: string, m: Move, ask: boolean): Promise<void> {
    if (this.o.host.get(id)?.chat !== undefined) return this.#prepareChat(id, m);
    const agent = this.o.agent(id)!;
    const where = { root: m.root, session: id, ...(agent.agentSession === undefined ? {} : { agentSession: agent.agentSession }) };
    // Both are asked first: an environment that is off, or too old for this, is said before the agent is put to work.
    let looked = await this.o.ask<Looked>(m.from, "move.look", { ...where, named: [] });
    const plan = () => this.o.ask<{ place: string; worktree: boolean; free: number }>(m.to, "move.plan", { name: looked.name, ...(looked.repository === undefined ? {} : { repository: looked.repository }) });
    await plan();
    m.stop.signal.throwIfAborted();
    // A session whose agent was never spoken to has nothing to get ready.
    const spoke = this.o.host.history(id).some((r) => r.type === "turn_ended");
    if (ask && spoke) m.packed = await this.#ask(id, m, looked.scratch);
    m.stop.signal.throwIfAborted();
    const why = this.#cannot(this.o.host.get(id)!);
    if (why !== undefined) throw refuse(why);
    looked = await this.o.ask<Looked>(m.from, "move.look", { ...where, named: together(m.packed, recordOf(this.o.host.history(id))) });
    const at = await plan();
    m.stop.signal.throwIfAborted();
    m.looked = looked;
    const by: Record<NamedBy, MoveThing["by"]> = { agent: "agent", person: "attached", wrote: "wrote", read: "read", words: "guess", command: "guess" };
    const thing = (i: MoveItem, as: MoveThing["by"] = by[i.by]): MoveThing => ({ id: i.path, name: i.name.slice(0, 255), kind: i.kind, size: i.size, by: as, ...(i.where === "" ? {} : { where: i.where }), ...(i.why === undefined ? {} : { why: i.why }), ticked: i.ticked });
    m.state = {
      state: "ready", computer: m.to, agent: m.packed !== undefined ? "answered" : ask && spoke ? "silent" : "unasked", ...(m.packed?.note ? { note: m.packed.note } : {}),
      place: at.place, worktree: at.worktree, size: looked.size, free: at.free, things: [...looked.items.map((i) => thing(i)), ...(looked.large ?? []).map((i) => thing(i, "scratch")), ...looked.ignored.map((i) => thing(i, "ignored"))].slice(0, 1_000),
    };
  }

  /** The agent's own turn; undefined when it couldn't answer in time, or wrote no list. */
  async #ask(id: string, m: Move, scratch: string | undefined): Promise<Packed | undefined> {
    const { host } = this.o;
    const from = host.length(id);
    await host.deliver(id, { from: "notice", label: `${PACKING_LABEL} to ${m.to}`, text: packingWords(m.to, scratch) });
    const until = Date.now() + (this.o.packingMs ?? PACKING_MS);
    while (Date.now() < until) {
      m.stop.signal.throwIfAborted();
      const said = host.history(id, { afterSeq: from - 1 });
      const end = said.find((r) => r.type === "turn_ended");
      if (end?.type === "turn_ended") {
        if (m.state.state === "packing") m.state = { ...m.state, asking: false };
        const answer = said.map((r) => (r.type === "driver" && (r.event.type === "agent_text_end" || (r.event.type === "agent_text" && !r.event["reply"])) && typeof r.event["text"] === "string" ? r.event["text"] : "")).join("");
        return packedOf(answer);
      }
      const st = host.get(id)?.status;
      if (st === undefined || st === "stopped" || st === "failed") return undefined;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw refuse("Its agent is still getting ready. Wait for it, or move it without asking.");
  }

  async #move(id: string, m: Move, take: readonly string[]): Promise<void> {
    const { host } = this.o;
    const agent = this.o.agent(id);
    const v = host.get(id);
    const why = v === undefined || agent === undefined ? "That session isn't here." : this.#cannot(v);
    if (why !== undefined) throw refuse(why);
    if (v!.computer !== m.from || v!.root !== m.root) throw refuse("The session was changed meanwhile.");
    const length = host.length(id);
    const sid = agent!.agentSession;
    let pack: PackedHalf | undefined;
    let move: string | undefined;
    const signal = m.stop.signal;
    try {
      const scratch = m.looked!.scratch;
      // Of its scratch, what its agent doesn't need and what is large and wasn't ticked stay.
      const left = [...(scratch === undefined ? [] : (m.packed?.leave ?? []).filter((p) => p.startsWith(scratch))), ...(m.looked!.large ?? []).map((i) => i.path).filter((p) => !take.includes(p))].slice(0, NAMED_MAX);
      const chat = v!.chat !== undefined;
      pack = await this.o.ask<PackedHalf>(m.from, "move.pack", chat ? { chat: true, session: id, ...(sid === undefined ? {} : { agentSession: sid }) } : { root: m.root, session: id, ...(sid === undefined ? {} : { agentSession: sid }), take, scratchLeft: left });
      if (!pack.spoke && this.#hasMemory(id)) throw refuse("Its agent's memory wasn't found.");
      signal.throwIfAborted();
      ({ move } = await this.o.ask<{ move: string }>(m.to, "move.begin", { session: id, ...(chat ? { chat: true } : { carried: pack.carried }), files: pack.files, ...(m.looked!.repository === undefined ? {} : { repository: m.looked!.repository }), ...(pack.spoke && sid !== undefined ? { agentSession: sid } : {}) }));
      await this.#carry(m, pack, move);
      m.state = { state: "moving", computer: m.to, step: "placing" };
      const there = await this.o.ask<Awaited<ReturnType<MoveHalves["place"]>>>(m.to, "move.place", { move });
      const { same } = await this.o.ask<{ same: boolean }>(m.from, "move.same", { pack: pack.pack });
      if (!same) throw refuse("Files in its folder changed while they were copied.");
      signal.throwIfAborted();
      const now = host.get(id);
      if (now === undefined || host.length(id) !== length || this.#cannot(now) !== undefined) throw refuse("It went on working while it was copied.");
      const heard = { label: `Moved to ${m.to}`, ...(chat ? { text: chatArrivedWords(m, there, agent!.folders ?? []), later: true as const } : { text: arrivedWords(m, pack, there, take) }) };
      if (m.to.toLowerCase() !== this.o.self().toLowerCase()) {
        const its = move;
        move = undefined;
        await this.#handOver(id, m, its, heard, pack.spoke, -1, movedOf(m, pack, there, host.length(id)));
        return;
      }
      // Kept here all along, its agent comes home.
      const came = movedOf(m, pack, there, host.length(id));
      await this.o.switchTo(id, { computer: m.to, root: there.root, fresh: !pack.spoke });
      if (came !== undefined) host.addMoved(id, came);
      const kept = move;
      move = undefined;
      m.state = { state: "done", computer: m.to, root: there.root };
      await this.o.ask(m.to, "move.keep", { move: kept }).catch(() => {});
      await host.deliver(id, { from: "notice", ...heard }).catch(() => {});
    } finally {
      if (move !== undefined) await this.o.ask(m.to, "move.drop", { move }).catch(() => {});
      if (pack !== undefined) await this.o.ask(m.from, "move.drop", { move: pack.pack }).catch(() => {});
    }
  }

  /** The files packed on `m.from`, piece by piece to `m.to`. */
  async #carry(m: Move, pack: Pick<PackedHalf, "pack" | "files" | "total">, move: string, before?: () => Promise<void>): Promise<void> {
    let next: { file: number; at: number } | undefined = pack.files.length === 0 ? undefined : { file: 0, at: 0 };
    let sent = 0;
    const { before: gone, all } = m.whole ?? { before: 0, all: pack.total };
    const share = (n: number) => (all <= 0 ? 0 : Math.min(100, Math.floor(((gone + n) / all) * 100)));
    while (next !== undefined) {
      await before?.();
      m.state = { state: "moving", computer: m.to, step: "copying", percent: share(sent) };
      const got: { pieces: Piece[]; next?: { file: number; at: number } } = await this.o.ask(m.from, "move.read", { pack: pack.pack, ...next });
      await this.o.ask(m.to, "move.write", { move, pieces: got.pieces });
      sent += got.pieces.reduce((n, p) => n + Buffer.byteLength(p.data, "base64"), 0);
      next = got.next;
      m.stop.signal.throwIfAborted();
    }
    if (m.whole !== undefined) m.whole.before += pack.total;
  }

  /** `heard`: what its agent is told there first; without it, it is told nothing and rests as it did. */
  async #handOver(id: string, m: Move, move: string, heard: { label: string; text: string; later?: true } | undefined, spoke: boolean, sent = -1, moved?: Moved): Promise<void> {
    const { host, record } = this.o;
    const its = record.handedRecord(id);
    if (its === undefined) { await this.o.ask(m.to, "move.drop", { move }).catch(() => {}); throw refuse("The session's record can't be read."); }
    if (!spoke) delete its.agentSessionId;
    // (A reason a message may start it again after: if it stays, a message reopens it here.)
    const ended = ["stopped", "failed"].includes(host.get(id)?.status ?? "");
    if (!ended) await host.stop(id, "stopped");
    host.setHanding(id, { to: m.to, move, ...(ended ? { ended: true as const } : {}), ...(heard === undefined ? { quiet: true as const } : {}), ...(moved === undefined ? {} : { moved }) });
    let why: unknown;
    try {
      await this.o.ask(m.to, "move.session", { move, handed: { from: this.o.self(), view: host.get(id), meta: host.handedMeta(id), record: its }, records: [], after: sent });
      await this.#records(id, m.to, move, sent);
      m.stop.signal.throwIfAborted();
      await this.o.ask(m.to, "move.take", { move, ...(heard === undefined ? {} : { heard }) });
    } catch (err) { why = err; }
    const now = await this.settle(id);
    if (now === "here") throw why ?? refuse(`${m.to} didn't take it.`);
  }

  /** Who has the session that was let go of here: the other computer's answer. `waiting` when it can't be heard. */
  settle(id: string): Promise<"there" | "here" | "waiting"> {
    const going = this.#settling.get(id);
    if (going !== undefined) return going;
    const p = this.#settle(id).finally(() => this.#settling.delete(id));
    this.#settling.set(id, p);
    return p;
  }
  readonly #later = new Map<string, ReturnType<typeof setTimeout>>();
  #closed = false;
  readonly #settling = new Map<string, Promise<"there" | "here" | "waiting">>();

  async #settle(id: string): Promise<"there" | "here" | "waiting"> {
    const { host, record } = this.o;
    const h = host.handing(id);
    if (h === undefined) return host.keptHere(id) ? "here" : "there";
    const m = this.#moves.get(id);
    let root: string | undefined;
    try {
      ({ root } = await this.o.ask<{ root?: string }>(h.to, "move.settle", { move: h.move, session: id }));
    } catch (err) {
      this.o.log?.(`moves: ${id} waits for ${h.to}: ${err instanceof Error ? err.message : String(err)}`);
      if (m !== undefined) m.state = { state: "waiting", computer: h.to };
      // A link that comes back asks at once (`askAgain`); this is for one that was up before that computer could answer.
      if (!this.#closed && !this.#later.has(id)) {
        const t = setTimeout(() => { this.#later.delete(id); void this.settle(id); }, this.o.askAgainMs ?? 60_000);
        t.unref?.();
        this.#later.set(id, t);
      }
      return "waiting";
    }
    if (root !== undefined) {
      host.handOver(id, root);
      record.dropRecord(id);
      if (h.quiet === true && h.ended !== true) await this.o.ask(h.to, "move.keep", { move: h.move, session: id }).catch(() => {});
      if (m !== undefined) m.state = { state: "done", computer: h.to, root };
      return "there";
    }
    // Kept here again. The person may have gone on with a copy: then that is the one, and this is put away.
    const { copy, ended } = host.handing(id) ?? {};
    host.setHanding(id, undefined);
    if (copy !== undefined) { host.organize(id, { archived: true, why: `${h.to} never took it, and you went on with its copy.` }); this.#moves.delete(id); }
    else {
      // (While it is still being moved, the move itself says why.)
      if (m !== undefined && m.state.state !== "moving") m.state = { state: "failed", computer: h.to, why: `${h.to} doesn't have it. The session wasn't moved; it goes on on ${this.o.self()}.` };
      if (ended !== true) record.reopen(id);
    }
    return "here";
  }

  /** A computer is there (again), or this engine started: what waited for its answer is asked. */
  askAgain(computer?: string): void {
    for (const v of this.o.host.list()) {
      const h = this.o.host.handing(v.id);
      if (h !== undefined && (computer === undefined || h.to.toLowerCase() === computer.toLowerCase())) void this.settle(v.id);
    }
  }

  /** The person doesn't wait: a session of its own here, from the state this computer has. */
  async copy(id: string): Promise<string> {
    const { host, record } = this.o;
    if (host.get(id)?.chat !== undefined && !host.keptHere(id) && host.handing(id) === undefined) return this.#copyOfWords(id);
    const quiet = host.handing(id)?.quiet === true;
    if ((await this.settle(id)) !== "waiting") throw refuse(host.keptHere(id) ? "This session is here. Go on with it." : `${host.get(id)?.computer ?? "The other environment"} has it. Go on there.`);
    const h = host.handing(id)!;
    if (quiet) throw refuse(`Its folder and its agent are on ${h.to}. It goes on when ${h.to} is back.`);
    if (h.copy !== undefined) return h.copy;
    const its = record.handedRecord(id);
    const as = record.newSessionId();
    const { title, chat, root } = host.get(id)!;
    // A chat has a folder of its own, so its copy gets one too.
    const own = chat === undefined ? undefined : await record.chatBeside(root!, as, "branch");
    try {
      record.copyRecord(id, as, its?.agentSessionId === undefined || !this.#hasMemory(id) ? undefined : await this.o.fork(its.agentSessionId), { ...(own?.root === undefined ? {} : { root: own.root }), ...(own?.first === undefined ? {} : { first: own.first }) });
      host.duplicate(id, as, `${title === undefined ? (chat === undefined ? "Session" : "Chat") : title.slice(0, 150)} (copy on ${this.o.self()})`, { ...(own?.root === undefined ? {} : { root: own.root }) });
    } catch (err) { await own?.drop().catch(() => {}); throw err; }
    host.setHanding(id, { ...h, copy: as });
    return as;
  }

  /** A chat whose environment is away: what was said, where that is here, in a chat of its own. Its files aren't, and its agent hears so. */
  async #copyOfWords(id: string): Promise<string> {
    const { host, record } = this.o;
    const v = host.get(id)!;
    if (v.listed === true) throw refuse(`${v.computer} can't be reached now, and this chat's conversation isn't here.`);
    if (v.sideOf !== undefined || v.backend === undefined) throw refuse("This chat can't be copied.");
    const said = host.history(id).flatMap((r) => {
      const text = r.type === "input" && r.input.from === "user" && r.requeues === undefined ? r.input.text : wordsOf(r);
      return text === undefined || text === "" ? [] : [{ by: r.type === "input" ? "user" as const : "agent" as const, text }];
    });
    const as = record.newSessionId();
    const own = await record.chatOfWords(v.backend, as, (folder) => chatWordsAlone({ from: v.computer, folder, said }));
    try { host.duplicate(id, as, `${v.title === undefined ? "Chat" : v.title.slice(0, 150)} (copy on ${this.o.self()})`, { root: own.root, upTo: host.length(id) }); }
    catch (err) { await own.drop().catch(() => {}); throw err; }
    return as;
  }

  /** Whether the agent has said or done anything: then it has a memory to take along. */
  #hasMemory(id: string): boolean { return this.o.host.history(id).some((r) => r.type === "driver" && (r.event.type === "agent_text" || r.event.type === "agent_tool_call")); }
}

/** What a move leaves in the session's record: a path from before leads to where it is now, or to the computer it stayed on. */
function movedOf(m: { from: string; to: string }, pack: Pick<PackedHalf, "outside" | "lies">, there: { files?: string; lies?: Lies }, at: number): Moved | undefined {
  const was = pack.lies, now = there.lies;
  if (was === undefined || now === undefined) return undefined;
  const sep = now.root.includes("\\") ? "\\" : "/";
  return {
    from: m.from, to: m.to, at, root: { was: was.root, now: now.root }, home: { was: was.home, now: now.home },
    places: [
      { was: was.top, now: now.top }, { was: was.beside.received, now: now.beside.received }, { was: was.beside.outputs, now: now.beside.outputs },
      ...(was.scratch === undefined || now.scratch === undefined ? [] : [{ was: was.scratch, now: now.scratch }]),
      ...(there.files === undefined ? [] : pack.outside.slice(0, 1_000).map((f) => ({ was: f.path, now: [there.files, ...f.rel.split("/")].join(sep) }))),
    ],
  };
}

/** What a chat's agent is told with the person's next message there. */
export function chatArrivedWords(m: { from: string; to: string }, there: { path: string; scratch?: string }, added: readonly string[]): string {
  return [
    `[The user moved this chat from ${m.from} to ${m.to}. You run on ${m.to} now, and paths from before are ${m.from}'s. Your folder is now ${there.path}, with everything that was in it at the same place inside.`,
    ...(there.scratch === undefined ? [] : [`Your scratch folder is now ${there.scratch}.`]),
    ...(added.length === 0 ? [] : [`The folders the user had added stayed on ${m.from}, and you can't reach them from here: ${added.slice(0, 20).join(", ")}.`]),
  ].join(" ") + "]";
}

/** What the agent reads first on the other side: where each thing lies now, what stayed, and its own note. */
export function arrivedWords(m: { from: string; to: string; root: string; packed?: Packed; looked?: Looked }, pack: Pick<PackedHalf, "outside">, there: { path: string; branch?: string; files?: string; scratch?: string; sent?: string }, take: readonly string[]): string {
  const sep = there.path.includes("\\") ? "\\" : "/";
  const stayed = (m.looked?.items ?? []).concat(m.looked?.large ?? [], m.looked?.ignored ?? []).filter((i) => !take.includes(i.path));
  const lines = [
    `This session moved from ${m.from} to ${m.to}. You run on ${m.to} now, and paths from before are ${m.from}'s.`,
    `Its folder is now ${there.path}${there.branch === undefined ? "" : `, on the branch ${there.branch}`}. Everything that was in it is at the same place inside it, except what is named below.`,
    ...(there.scratch === undefined ? [] : [`Your scratch folder is now ${there.scratch}.`]),
    ...(there.sent === undefined ? [] : [`The files and pictures the user sent you are in ${there.sent} now, under the same names.`]),
    ...(pack.outside.length === 0 ? [] : ["Files from elsewhere lie here now:", ...pack.outside.slice(0, 200).map((f) => `- ${f.path} -> ${[there.files, ...f.rel.split("/")].join(sep)}`)]),
    ...(stayed.length === 0 ? [] : [`These stayed on ${m.from}:`, ...stayed.slice(0, 50).map((i) => `- ${i.path}`), ...(stayed.length > 50 ? [`- and ${stayed.length - 50} more`] : [])]),
    ...(m.packed?.note ? ["Your note to yourself:", m.packed.note] : []),
    `Check quickly now that what you need is here, change nothing, and tell the user in a sentence or two. If something you need stayed on ${m.from}, name it.`,
  ];
  return lines.join("\n");
}
