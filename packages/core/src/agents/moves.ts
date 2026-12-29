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
// * Another program's agent (Claude Code, Codex) goes the same way with the conversation it keeps itself, where its plugin says how
//   (`saved-sessions.ts`). Before it is put to work it is asked for at the other computer: one that isn't there, or isn't signed in, is said
//   and nothing moves. Its conversation stays here too, and one that is open outside MOSS at that moment isn't moved.
//
// **A project** (its main session is the one that is moved) goes with every session of its own that is kept and runs here, one after another,
// the main one last. Everything is copied and in its place before the first of them is let go of. Sessions that share a folder come into one
// copy of it, which the first of them brings; that one is handed over first, so what the others work in is never taken back. Nobody's agent
// is asked or starts a turn: each hears with its next message. One that breaks off halfway leaves each session whole on one side, still in the
// project, and the same press takes the rest: into the same folder while the one here is as it was and this engine still knows it, else into a
// copy of its own, which the page says before the press.
//
// A session kept here whose agent runs on another computer already is handed over to that one quietly (`settleIn`): its folder and
// its agent's memory are there, so nothing is copied but what MOSS keeps beside it, and its agent hears nothing. Only at rest,
// the latest used first, one after another, never while the person or an agent uses the link; an archived one when it is opened; and
// what the person sends in that moment waits for it (`settled`).
import { missing, type TellsMissing } from "../sessions/missing";
import { chatWordsAlone } from "./chat";
import { basename, relative, sep } from "node:path";
import { wordsOf } from "./beside";
import type { z } from "zod";
import { SESSIONS_METHODS, type AgentPlaceCall, type MoveState, type MoveThing, type SessionView } from "@waifucave/moss-protocol";
import { outWords, type OutOf } from "../links/away";
import { ContractError } from "../contracts/common";
import type { DeliveredInput, SessionRecord } from "../contracts/session-host";
import type { HandedMeta, SessionHanding } from "../sessions/durable-host";
import type { Lies, Looked, MoveHalves, Packed as PackedHalf, Piece } from "./move-halves";
import { OlderPlace } from "./older-place";
import { openElsewhere } from "./saved-sessions";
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
  /** Once the drive holds the session's log (`DurableSessionHost.settled`). */
  settled?(id: string): Promise<boolean>;
  history(id: string, o?: { afterSeq?: number; limit?: number }): readonly SessionRecord[];
  deliver(id: string, input: DeliveredInput): Promise<unknown>;
  /** Its agent ends without anybody being told; the notes that waited for its next turn. */
  letGo(id: string): Promise<DeliveredInput[]>;
  list(): readonly SessionView[];
  watch?(fn: (v: SessionView) => void): () => void;
  keptHere(id: string): boolean;
  handedMeta(id: string): HandedMeta;
  handing(id: string): SessionHanding | undefined;
  setHanding(id: string, handing: SessionHanding | undefined): void;
  handOver(id: string, root: string): void;
  duplicate(id: string, as: string, title: string, o?: { root?: string; upTo?: number }): void;
  addMoved(id: string, moved: Moved): void;
  movedOf(id: string): readonly Moved[] | undefined;
  organize(id: string, edit: { archived: boolean; why?: string }): void;
  projects?: { get(id: string): { folders?: readonly string[] | undefined } | undefined };
  /** The other versions of a chat that this computer has. */
  versionsOf(id: string): string[];
}

export interface MovesOptions {
  host: MovesHost & TellsMissing;
  ask<T>(computer: string, call: AgentPlaceCall, params: Record<string, unknown>): Promise<T>;
  /** The agent's own session, and whether this agent can be moved. `folders`: those the person added to it, which stay. */
  agent(id: string): { agentSession?: string; movable: boolean; name: string; /** Another program's agent, by its id: it keeps the conversation itself. */ saved?: string; commands?: boolean; /** Held to some tools (held-tools.ts): it stays where it is. */ held?: true; folders?: readonly string[] } | undefined;
  /** The switch (`AgentManager.moveSession`): the session's agent runs at `root` on `computer` from now on, or everything is as before. */
  switchTo(id: string, to: { computer: string; root: string; fresh: boolean }): Promise<void>;
  /** This computer's name. */
  self(): string;
  record: {
    handedRecord(id: string): HandedRecord | undefined;
    dropRecord(id: string): void;
    reopen(id: string): boolean;
    copyRecord(id: string, as: string, agentSessionId: string | undefined, o?: { root?: string; first?: string; fork?: { from: string } }): void;
    /** A folder of its own for the copy of a chat. */
    chatBeside(root: string, as: string, how: "branch"): Promise<{ root?: string; first?: string; drop(): Promise<void> }>;
    chatOfWords(backend: string, as: string, first: (folder: string) => string): Promise<{ root: string; drop(): Promise<void> }>;
    newSessionId(): string;
  };
  /** A copy of the agent's saved session, under an id of its own. */
  fork(agentSession: string): Promise<string>;
  /** How long ago the person or an agent last used the link to `computer` (`links/use.ts`), in ms. */
  unusedFor?(computer: string): number;
  /** Whether `computer` isn't one of the person's environments any more (it left or was removed, or this one was): nothing waits for it. */
  out?: OutOf;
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
  /** Of a project's main session, and once it is known what goes. */
  lead?: true; project?: Group;
}

/** One session of a project on its way, and where its folder lies here (of a chat, whose folder is its own and goes whole, none). */
interface Part { /** How long its record was when it was looked at. */ said?: number; chat?: true; id: string; title: string; root: string; looked: Looked; at: { path: string; top: string } }
/** A project on its way: its sessions, the main one last, and what stays. `goes`: with those whose folder is gone. `joins`: the folders whose copy there
 *  still holds, into which the rest go; `apart`: those that come there once more. */
interface Group { parts: Part[]; goes: string[]; stays: Stays[]; joins: ReadonlySet<string>; apart: string[] }
type Stays = NonNullable<Extract<MoveState, { state: "ready" }>["project"]>["stays"][number];
/** Some of a project's sessions are there, and the rest here. */
class Halfway extends ContractError {}
/** A folder one of a project's sessions brought: its pack here, which knows whether the folder is still as it was, and where it lies there. */
interface Brought { pack: string; now: { tree: string; path: string }; /** The session it came with is there to stay. */ stands?: true }

const CALLS = {
  [M.sessionMove.name]: { params: M.sessionMove.params, run: (m: SessionMoves, p: z.output<typeof M.sessionMove.params>) => { m.start(p.id, p.computer, p.ask !== false); return { ok: true }; } },
  [M.sessionMoveStatus.name]: { params: M.sessionMoveStatus.params, run: (m: SessionMoves, p: { id: string }) => m.status(p.id) },
  [M.sessionMoveGo.name]: { params: M.sessionMoveGo.params, run: (m: SessionMoves, p: z.output<typeof M.sessionMoveGo.params>) => { m.go(p.id, p.take); return { ok: true }; } },
  [M.sessionMoveStop.name]: { params: M.sessionMoveStop.params, run: (m: SessionMoves, p: { id: string }) => { m.stop(p.id); return { ok: true }; } },
  [M.sessionMoveCopy.name]: { params: M.sessionMoveCopy.params, run: async (m: SessionMoves, p: { id: string }) => ({ id: await m.copy(p.id) }) },
} as unknown as Record<string, { params: z.ZodType; run(m: SessionMoves, p: unknown): unknown }>;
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
    return v.kind === "coding" && v.bot === undefined && v.project?.id !== v.id && v.sideOf === undefined && v.root !== undefined && (v.archived !== true || this.#opened.has(v.id)) && v.computer.toLowerCase() !== this.o.self().toLowerCase()
      && host.keptHere(v.id) && host.handing(v.id) === undefined && (v.status === "idle" || v.status === "stopped") && (v.waiting?.tasks ?? 0) + (v.waiting?.children ?? 0) === 0
      && !["packing", "ready", "moving"].includes(this.#moves.get(v.id)?.state.state ?? "") && this.o.agent(v.id) !== undefined;
  }

  /** Whether it went. */
  async #settleIn(v: SessionView): Promise<boolean> {
    const { host } = this.o;
    const m: Move = { from: this.o.self(), to: v.computer, root: v.root!, stop: new AbortController(), state: { state: "moving", computer: v.computer, step: "reading" } };
    const calm = () => this.#calm(m.to);
    if (v.project !== undefined && (await this.o.ask<{ project?: true }>(m.to, "move.plan", { name: v.id, project: true })).project !== true) throw new OlderPlace("refused", `MOSS on ${m.to} is too old to keep a project's session.`);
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
  #cannot(v: SessionView, idle = true, whole = false): string | undefined {
    const agent = this.o.agent(v.id);
    if (this.o.host.handing(v.id) !== undefined) return "This session is being moved already.";
    if (!this.o.host.keptHere(v.id)) return `This session is on ${v.computer}. Move it there.`;
    if (v.kind !== "coding" || v.bot !== undefined || v.root === undefined || agent === undefined) return "This session can't be moved.";
    if (v.private === true) return "A private chat stays here until you close it.";
    if (v.sideOf !== undefined) return "A side chat stays beside its session.";
    if (v.project !== undefined && !whole && v.project.id !== v.id) return "This session belongs to a project. Move the project, or take the session out of it first.";
    if (agent.held === true) return "The agent of this session is held to some tools, which another environment doesn't keep to yet. It can't be moved.";
    if (!agent.movable) return `Sessions of ${agent.name} can't be moved yet: MOSS doesn't know how it keeps its conversations.`;
    // (A chat's agent isn't asked anything, nor a project's, and one that has ended goes over as it is.)
    if (v.chat === undefined && v.project === undefined && (v.status === "stopped" || v.status === "failed")) return "This session has ended. Send it a message first, then move it.";
    // (`ready`: nobody has said anything to it yet.)
    if (idle && !["ready", "idle", "stopped", "failed"].includes(v.status)) return "This session is working. Move it when it is done, or stop it first.";
    if (idle && (v.waiting?.tasks ?? 0) + (v.waiting?.children ?? 0) > 0) return "Something still runs in this session. Stop it first, then move it.";
    return undefined;
  }

  /** A chat's versions that are kept here, the shown one last: they go together. */
  #versions(id: string): string[] { return [...this.o.host.versionsOf(id).filter((v) => this.o.host.keptHere(v)), id]; }
  #cannotAny(id: string): string | undefined {
    for (const v of this.#versions(id)) { const why = this.#cannot(this.o.host.get(v)!); if (why !== undefined) return v === id ? why : "Another version of this chat is still at work. Move it when that is done."; }
    return undefined;
  }

  /** A project's sessions that go, the main one last, and those that stay (`to`: what runs there already is neither). */
  #members(id: string, to: string): { goes: SessionView[]; stays: (Stays & { v: SessionView })[] } {
    const goes: SessionView[] = [], stays: (Stays & { v: SessionView })[] = [], self = this.o.self().toLowerCase();
    for (const v of this.o.host.list()) {
      if (v.id === id || v.project?.id !== id || v.kind !== "coding" || v.sideOf !== undefined || v.computer.toLowerCase() === to.toLowerCase()) continue;
      const agent = this.o.agent(v.id), own = this.o.host.keptHere(v.id) || this.o.host.handing(v.id) !== undefined;
      if (v.computer.toLowerCase() !== self || !own) stays.push({ v, ...staysOf(v, "elsewhere") });
      else if (agent === undefined || !agent.movable) stays.push({ v, ...staysOf(v, "program", agent?.name ?? v.backend) });
      else if (agent.held === true) stays.push({ v, ...staysOf(v, "program", `${agent.name}, which is held to some tools`) });
      else goes.push(...(v.chat === undefined ? [] : this.#versions(v.id).slice(0, -1).flatMap((x) => this.o.host.get(x) ?? [])), v);
    }
    return { goes: [...goes, this.o.host.get(id)!], stays };
  }
  #cannotProject(id: string, to: string): string | undefined {
    for (const v of this.#members(id, to).goes) {
      const why = this.#cannot(v, true, true);
      if (why === undefined) continue;
      if (v.id === id) return why;
      const name = JSON.stringify((v.title ?? "A session").slice(0, 120));
      return this.o.host.handing(v.id) !== undefined ? `${name} of this project is on its way already. Try again when it is there.` : `${name} of this project is still at work. Move the project when that is done, or stop it first.`;
    }
    return undefined;
  }

  start(id: string, to: string, ask: boolean): void {
    const v = this.o.host.get(id);
    if (v === undefined) throw missing(this.o.host, id, "That session isn't here.");
    // A chat's agent isn't asked: its folder goes whole.
    // (Nor a project's: each of their answers would be a turn, and a report to its main agent.)
    if (v.chat !== undefined || v.project !== undefined) ask = false;
    const why = (v.chat !== undefined ? this.#cannotAny(id) : v.project?.id === id ? this.#cannotProject(id, to) : undefined) ?? this.#cannot(v, !ask) ?? (v.status !== "idle" && v.status !== "ready" && v.chat === undefined && v.project === undefined ? "This session is working. Move it when it is done, or stop it first." : undefined);
    if (why !== undefined) throw refuse(why);
    if (v.computer.toLowerCase() === to.toLowerCase()) throw refuse(`This session is on ${v.computer} already.`);
    const running = this.#moves.get(id)?.state.state;
    if (running === "packing" || running === "moving") throw refuse("This session is being moved already.");
    const m: Move = { ...(v.chat === undefined ? {} : { chat: true as const }), ...(v.project === undefined ? {} : { lead: true as const }), from: v.computer, to, root: v.root!, stop: new AbortController(), state: { state: "packing", computer: to, asking: ask } };
    this.#moves.set(id, m);
    void this.#prepare(id, m, ask).catch((err: unknown) => this.#failed(m, err));
  }

  go(id: string, take: readonly string[]): void {
    const m = this.#moves.get(id);
    if (m?.state.state !== "ready" || m.looked === undefined) throw refuse("Get this session ready to move first.");
    const offered = new Set(m.state.things.map((t) => t.id));
    if (take.some((t) => !offered.has(t))) throw refuse("One of these wasn't offered.");
    m.state = { state: "moving", computer: m.to, step: "reading" };
    void (m.project !== undefined ? this.#moveProject(id, m, m.project, take) : this.o.host.get(id)?.chat === undefined ? this.#move(id, m, take) : this.#moveChat(id, m)).catch((err: unknown) => this.#failed(m, err));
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

  #out(computer: string): boolean { return this.o.out?.(computer) === true; }
  /** What is said of a project of which some sessions went. */
  #half(m: Move, why: string, went: number): string { const out = this.#out(m.to); return halfWords(m, out ? outWords(m.to) : why, went, out); }

  #failed(m: Move, err: unknown): void {
    if (m.stop.signal.aborted) { m.state = { state: "stopped", computer: m.to }; return; }
    const why = this.#out(m.to) ? outWords(m.to) : err instanceof ContractError ? err.message : "Something went wrong.";
    if (!(err instanceof ContractError)) this.o.log?.(`moves: ${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof Halfway) { m.state = { state: "failed", computer: m.to, why: err.message.slice(0, 500) }; return; }
    m.state = { state: "failed", computer: m.to, why: `${why.slice(0, 380)} ${m.chat === true ? "The chat" : m.lead === true ? "The project" : "The session"} wasn't moved; it is still on ${m.from}.` };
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
    if (this.o.host.get(id)?.project !== undefined) return this.#prepareProject(id, m);
    const agent = this.o.agent(id)!;
    const where = { root: m.root, session: id, ...whose(agent) };
    if (agent.saved !== undefined) {
      const why = await this.#agentMissing(m, agent.saved, agent.name);
      if (why !== undefined) throw refuse(why.why);
      m.stop.signal.throwIfAborted();
    }
    // Both are asked first: an environment that is off, or too old for this, is said before the agent is put to work.
    let looked = await this.o.ask<Looked>(m.from, "move.look", { ...where, named: [] });
    const cant = () => this.#recordCant(id, m.from, looked);
    let no = cant();
    if (no !== undefined) throw refuse(no);
    const plan = () => this.o.ask<{ place: string; worktree: boolean; free: number }>(m.to, "move.plan", { name: looked.name, ...(looked.repository === undefined ? {} : { repository: looked.repository }) });
    await plan();
    m.stop.signal.throwIfAborted();
    // A session whose agent was never spoken to has nothing to get ready.
    const spoke = this.o.host.history(id).some((r) => r.type === "turn_ended");
    if (ask && spoke) m.packed = await this.#ask(id, m, looked.scratch);
    m.stop.signal.throwIfAborted();
    const why = this.#cannot(this.o.host.get(id)!);
    if (why !== undefined) throw refuse(why);
    const said = this.o.host.length(id);
    looked = await this.o.ask<Looked>(m.from, "move.look", { ...where, named: together(m.packed, recordOf(this.o.host.history(id))) });
    no = cant();
    if (no !== undefined) throw refuse(no);
    const at = await plan();
    m.stop.signal.throwIfAborted();
    m.looked = looked;
    m.length = said;
    m.state = {
      state: "ready", computer: m.to, ...leftOf(m.to, [{ name: agent.name, looked }]), agent: m.packed !== undefined ? "answered" : ask && spoke ? "silent" : "unasked", ...(m.packed?.note ? { note: m.packed.note } : {}),
      place: at.place, worktree: at.worktree, size: looked.size, free: at.free, things: thingsOf(looked),
    };
  }

  /** Why the conversation that another program's agent keeps can't go along, at that look; undefined when it can. */
  #recordCant(id: string, from: string, looked: Looked): string | undefined {
    const agent = this.o.agent(id);
    if (agent?.saved === undefined) return undefined;
    return looked.cant ?? (looked.stamp === undefined && this.#hasMemory(id) ? `${agent.name}'s record of this session isn't on ${from} any more.` : undefined);
  }

  /** Why a session of another program's agent can't run at the other computer, as a sentence and beside that agent's name; undefined when it can. */
  async #agentMissing(m: Move, agent: string, name: string): Promise<{ why: string; which: string } | undefined> {
    const at = async (computer: string) => (await this.o.ask<{ agent?: { here: boolean; signedIn?: boolean } }>(computer, "move.plan", { name: "session", agent })).agent;
    const there = await at(m.to);
    if (there === undefined) return { why: `MOSS on ${m.to} is too old to take a session of ${name}. Update it there first.`, which: `which MOSS on ${m.to} is too old for` };
    if (!there.here) return { why: `${name} isn't on ${m.to}. Set it up there first.`, which: `which isn't on ${m.to}` };
    // (Where it works here without a sign-in it can say, a key of the person's own for one, its word there says nothing either.)
    return there.signedIn === false && (await at(m.from))?.signedIn !== false ? { why: `${name} isn't signed in on ${m.to}. Sign in there first.`, which: `which isn't signed in on ${m.to}` } : undefined;
  }

  async #prepareProject(id: string, m: Move): Promise<void> {
    const { host } = this.o;
    const look = async (v: SessionView): Promise<Part> => {
      if (v.chat !== undefined) return { id: v.id, title: v.title ?? "", root: v.root!, chat: true, looked: await this.o.ask<Looked>(m.from, "move.look", { chat: true, session: v.id }), at: { path: v.id, top: v.id } };
      const said = host.length(v.id), agent = this.o.agent(v.id);
      const looked = await this.o.ask<Looked>(m.from, "move.look", { root: v.root!, session: v.id, ...whose(agent), named: together(undefined, recordOf(host.history(v.id))) });
      if (looked.at === undefined) throw refuse("Its folder couldn't be read.");
      return { id: v.id, title: v.title ?? "", root: v.root!, said, looked, at: looked.at };
    };
    const { goes, stays } = this.#members(id, m.to);
    const main = this.o.agent(id), missing = new Map<string, { why: string; which: string } | undefined>();
    for (const a of goes.map((v) => this.o.agent(v.id))) if (a?.saved !== undefined && !missing.has(a.saved)) missing.set(a.saved, await this.#agentMissing(m, a.saved, a.name));
    const cant = main?.saved === undefined ? undefined : missing.get(main.saved);
    if (cant !== undefined) throw refuse(cant.why);
    const all = goes.map((v) => v.id), lead = await look(goes.pop()!), parts: Part[] = [];
    const its = this.#recordCant(id, m.from, lead.looked);
    if (its !== undefined) throw refuse(its);
    const at = await this.o.ask<{ place: string; worktree: boolean; free: number; project?: true }>(m.to, "move.plan", { name: lead.looked.name, project: true, ...(lead.looked.repository === undefined ? {} : { repository: lead.looked.repository }) });
    if (at.project !== true) throw refuse(`MOSS on ${m.to} is too old to take a project. Update it there first.`);
    for (const v of goes) {
      m.stop.signal.throwIfAborted();
      // (Nor does one whose agent isn't there.)
      const its = this.o.agent(v.id), why = its?.saved === undefined ? undefined : missing.get(its.saved);
      if (why !== undefined) { stays.push({ v, ...staysOf(v, "program", `${its!.name}, ${why.which}`) }); continue; }
      // One whose folder is gone holds nobody back.
      const part = await look(v).catch((err: unknown) => { if (!(err instanceof ContractError)) throw err; return undefined; });
      const cant = part === undefined ? undefined : this.#recordCant(v.id, m.from, part.looked);
      if (part === undefined) stays.push({ v, ...staysOf(v, "folder") });
      else if (cant !== undefined) stays.push({ v, ...staysOf(v, "program", `${this.o.agent(v.id)!.name}. ${cant}`) });
      else parts.push(part);
    }
    parts.push(lead);
    m.stop.signal.throwIfAborted();
    const tops = new Map(parts.map((p) => [p.at.top, p] as const));
    const goAlong = parts.filter((p) => p.id !== id && host.get(p.id)?.project !== undefined).length;
    // (What one of them named in a folder that goes along needs no line.)
    const inFolder = (path: string) => [...tops.keys()].some((t) => path === t || path.startsWith(t + sep));
    const looked: Looked = { ...lead.looked, items: [], ignored: [], large: [] };
    const items = new Map<string, MoveItem>();
    for (const i of parts.flatMap((p) => p.looked.items)) if (!inFolder(i.path) && (!items.has(i.path) || i.ticked)) items.set(i.path, i);
    looked.items = [...items.values()];
    looked.large = parts.flatMap((p) => p.looked.large ?? []);
    looked.ignored = [...tops.values()].flatMap((p) => p.looked.ignored);
    looked.size = [...tops.values()].reduce((n, p) => n + p.looked.size, 0);
    m.looked = looked;
    const stay = stays.map(({ v: _v, ...x }) => x);
    const joins = new Set<string>(), apart: string[] = [], left = this.#brought.get(id);
    let { place } = at;
    for (const [top, p] of tops) {
      if (p.chat === true) continue;
      const b = left?.to.toLowerCase() === m.to.toLowerCase() ? left.tops.get(top) : undefined;
      if (b !== undefined && await this.#same(m.from, b)) {
        joins.add(top);
        if (top === lead.at.top) place = inTree(b.now.tree, lead);
      } else if (this.#copyThere(id, m.to, top)) apart.push(basename(top).slice(0, 255) || top.slice(0, 255));
    }
    m.stop.signal.throwIfAborted();
    m.project = { parts, goes: all, stays: stay, joins, apart };
    m.state = {
      state: "ready", computer: m.to, ...leftOf(m.to, parts.map((p) => ({ name: this.o.agent(p.id)?.name ?? "", looked: p.looked }))), agent: "unasked", place, worktree: at.worktree, size: looked.size, free: at.free, things: thingsOf(looked),
      project: { sessions: goAlong, stays: stay.slice(0, 1_000), folders: [...(host.projects?.get(id)?.folders ?? [])].slice(0, 20), ...(apart.length === 0 ? {} : { apart: apart.slice(0, 20) }) },
    };
  }

  async #same(from: string, b: Pick<Brought, "pack">): Promise<boolean> { return (await this.o.ask<{ same: boolean }>(from, "move.same", { pack: b.pack })).same; }

  /** Another program's conversation is as it was packed, or nothing goes on. */
  async #atRestThere(from: string, pack: string, name: string): Promise<void> {
    if ((await this.o.ask<{ open?: true }>(from, "move.same", { pack })).open === true) throw refuse(openElsewhere(name));
  }

  /** Whether a session of the project that is on `to` came there with a copy of the folder at `top` (its own record says so, over any restart). */
  #copyThere(id: string, to: string, top: string): boolean {
    return this.o.host.list().some((v) => {
      if (v.project?.id !== id || v.computer.toLowerCase() !== to.toLowerCase()) return false;
      const last = this.o.host.movedOf(v.id)?.at(-1);
      return last?.to.toLowerCase() === to.toLowerCase() && last.from.toLowerCase() === this.o.self().toLowerCase() && last.places.some((x) => x.was === top);
    });
  }

  /** What a broken-off move of a project left there, by its main session: the folders, into which the rest go. */
  readonly #brought = new Map<string, { to: string; tops: Map<string, Brought> }>();

  async #moveProject(id: string, m: Move, group: Group, take: readonly string[]): Promise<void> {
    const { host } = this.o;
    const lengths = new Map(group.parts.map((p) => [p.id, host.length(p.id)] as const));
    const check = (): void => {
      const why = this.#cannotProject(id, m.to);
      if (why !== undefined) throw refuse(why);
      const now = this.#members(id, m.to).goes.map((v) => v.id).sort().join();
      if (now !== [...group.goes].sort().join() || group.parts.some((p) => host.get(p.id)?.root !== p.root)) throw refuse("The project was changed meanwhile.");
      if (group.parts.some((p) => host.length(p.id) !== lengths.get(p.id))) throw refuse("It went on working while it was copied.");
    };
    check();
    const signal = m.stop.signal, same = (b: Pick<Brought, "pack">) => this.#same(m.from, b);
    const tops = new Map<string, Brought>(), had = this.#brought.get(id);
    this.#brought.delete(id);
    for (const [top, b] of had?.tops ?? []) if (group.joins.has(top) && await same(b)) tops.set(top, b); else await this.o.ask(m.from, "move.drop", { move: b.pack }).catch(() => {});
    // (The page said into which folder they go. Asked again, it says what holds now.)
    if ([...group.joins].some((top) => !tops.has(top))) {
      if (tops.size > 0) this.#brought.set(id, { to: m.to, tops });
      throw refuse("Files in its folders changed meanwhile.");
    }
    // The one a folder comes with goes before those that come into it, and the main session last.
    const first = new Map<string, Part>();
    for (const p of group.parts) if (!first.has(p.at.top)) first.set(p.at.top, p);
    const rank = (p: Part) => (p.id === id ? 2 : first.get(p.at.top) === p && p.chat === undefined ? 0 : 1);
    const order = [...group.parts].sort((a, b) => rank(a) - rank(b)), carrier = order.find((p) => p.chat === undefined)!;
    const large = (p: Part) => (p.looked.large ?? []).map((i) => i.path), ignored = (p: Part) => (first.get(p.at.top) === p ? p.looked.ignored.map((i) => i.path) : []);
    const inOne = new Set(order.flatMap((p) => [...large(p), ...ignored(p)]));
    const going: { part: Part; pack: PackedHalf; move?: string; there?: Awaited<ReturnType<MoveHalves["place"]>> }[] = [];
    let went = 0, whole = false;
    m.whole = { before: 0, all: m.looked!.size };
    try {
      for (const part of order) {
        const with_ = whose(this.o.agent(part.id)), own = [...large(part), ...ignored(part)], brought = tops.get(part.at.top);
        const pack = await this.o.ask<PackedHalf>(m.from, "move.pack", part.chat === true ? { chat: true, session: part.id, ...with_ } : {
          root: part.root, session: part.id, ...with_, ...(part.looked.stamp === undefined || part.said !== lengths.get(part.id) ? {} : { stamp: part.looked.stamp }), scratchLeft: large(part).filter((p) => !take.includes(p)).slice(0, NAMED_MAX), ...(brought === undefined ? {} : { joins: true }),
          // What lies elsewhere comes with the first of them, for all.
          take: take.filter((t) => own.includes(t) || (part === carrier && !inOne.has(t))),
        });
        const go: (typeof going)[number] = { part, pack };
        going.push(go);
        if (!pack.spoke && this.#hasMemory(part.id)) throw refuse(`The memory of ${named(part)} wasn't found.`);
        signal.throwIfAborted();
        const inside = insideOf(part);
        ({ move: go.move } = await this.o.ask<{ move: string }>(m.to, "move.begin", {
          session: part.id, files: pack.files, ...(pack.spoke ? with_ : {}), ...(part.looked.repository === undefined ? {} : { repository: part.looked.repository }),
          ...(part.chat === true ? { chat: true } : brought === undefined ? { carried: pack.carried } : { joins: brought.now.tree, stays: inTree(brought.now.tree, part) }),
        }));
        await this.#carry(m, pack, go.move);
        m.state = { state: "moving", computer: m.to, step: "placing" };
        go.there = await this.o.ask<Awaited<ReturnType<MoveHalves["place"]>>>(m.to, "move.place", { move: go.move });
        if (brought === undefined && part.chat === undefined) tops.set(part.at.top, { pack: pack.pack, now: { tree: inside === "" ? go.there.root : go.there.root.slice(0, -(inside.length + 1)), path: go.there.lies!.top } });
      }
      for (const b of [...tops.values(), ...going.filter((g) => g.part.chat === true).map((g) => ({ pack: g.pack.pack }))]) if (!await same(b)) throw refuse("Files in its folders changed while they were copied.");
      for (const g of going) if (this.o.agent(g.part.id)?.saved !== undefined) await this.#atRestThere(m.from, g.pack.pack, this.o.agent(g.part.id)!.name);
      signal.throwIfAborted();
      check();
      const bearer = going.find((g) => g.part === carrier)!, outside = { files: bearer.there!.files, list: bearer.pack.outside };
      const folders = [...tops].map(([was, b]) => ({ was, now: b.now.path }));
      // From here on it is a matter of moments, and a Stop between two of them would leave them apart.
      const over: Move = { ...m, stop: new AbortController(), get state() { return m.state; }, set state(s) { m.state = s; } };
      for (const go of going) {
        const { part, pack, there } = go;
        const heard = { label: `Moved to ${m.to}`, text: projectArrivedWords(m, group, part, there!, outside, take, part.id === id), later: true as const, ...(["stopped", "failed"].includes(host.get(part.id)?.status ?? "") ? { rests: true as const } : {}) };
        const came = movedOf(m, { outside: outside.list, ...(pack.lies === undefined ? {} : { lies: pack.lies }) }, { ...(outside.files === undefined ? {} : { files: outside.files }), ...(there!.lies === undefined ? {} : { lies: there!.lies }) }, host.length(part.id), folders);
        // Something came for it while those before it went: it goes on here.
        if (host.length(part.id) !== lengths.get(part.id) || this.#cannot(host.get(part.id)!, true, true) !== undefined) {
          if (went === 0) throw refuse("It went on working while it was copied.");
          throw new Halfway("refused", this.#half(m, `${named(part)} went on working meanwhile.`, went));
        }
        const its = go.move!;
        delete go.move;
        try { await this.#handOver(part.id, over, its, heard, pack.spoke, -1, came, pack.pack); } catch (err) {
          if (went === 0) throw err;
          throw new Halfway("refused", this.#half(m, err instanceof ContractError ? err.message : "Something went wrong.", went));
        }
        if (host.handing(part.id) !== undefined) {
          // (The main session's own page says that it waits.)
          if (part.id === id) return;
          throw new Halfway("computer_offline", this.#half(m, `${m.to} can't be reached now.`, went));
        }
        went++;
        const b = tops.get(part.at.top);
        if (b?.pack === pack.pack) b.stands = true;
      }
      whole = true;
    } finally {
      for (const go of [...going].reverse()) {
        if (go.move !== undefined) await this.o.ask(m.to, "move.drop", { move: go.move }).catch(() => {});
      }
      const stand = whole ? new Map<string, Brought>() : new Map([...tops].filter(([, b]) => b.stands === true)), kept = new Set([...stand.values()].map((b) => b.pack));
      if (stand.size > 0) this.#brought.set(id, { to: m.to, tops: stand });
      for (const pack of new Set([...going.map((g) => g.pack.pack), ...[...tops.values()].map((b) => b.pack)])) if (!kept.has(pack)) await this.o.ask(m.from, "move.drop", { move: pack }).catch(() => {});
    }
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
    const its = whose(agent);
    let pack: PackedHalf | undefined;
    let move: string | undefined;
    const signal = m.stop.signal;
    try {
      const scratch = m.looked!.scratch;
      // Of its scratch, what its agent doesn't need and what is large and wasn't ticked stay.
      const left = [...(scratch === undefined ? [] : (m.packed?.leave ?? []).filter((p) => p.startsWith(scratch))), ...(m.looked!.large ?? []).map((i) => i.path).filter((p) => !take.includes(p))].slice(0, NAMED_MAX);
      const chat = v!.chat !== undefined;
      pack = await this.o.ask<PackedHalf>(m.from, "move.pack", chat ? { chat: true, session: id, ...its } : { root: m.root, session: id, ...its, ...(m.looked!.stamp === undefined || m.length !== length ? {} : { stamp: m.looked!.stamp }), take, scratchLeft: left });
      if (!pack.spoke && this.#hasMemory(id)) throw refuse("Its agent's memory wasn't found.");
      signal.throwIfAborted();
      ({ move } = await this.o.ask<{ move: string }>(m.to, "move.begin", { session: id, ...(chat ? { chat: true } : { carried: pack.carried }), files: pack.files, ...(m.looked!.repository === undefined ? {} : { repository: m.looked!.repository }), ...(pack.spoke ? its : {}) }));
      await this.#carry(m, pack, move);
      m.state = { state: "moving", computer: m.to, step: "placing" };
      const there = await this.o.ask<Awaited<ReturnType<MoveHalves["place"]>>>(m.to, "move.place", { move });
      const { same, open } = await this.o.ask<{ same: boolean; open?: true }>(m.from, "move.same", { pack: pack.pack });
      if (!same) throw refuse("Files in its folder changed while they were copied.");
      if (open === true) throw refuse(openElsewhere(agent!.name));
      signal.throwIfAborted();
      const now = host.get(id);
      if (now === undefined || host.length(id) !== length || this.#cannot(now) !== undefined) throw refuse("It went on working while it was copied.");
      const heard = { label: `Moved to ${m.to}`, ...(chat ? { text: chatArrivedWords(m, there, agent!.folders ?? []), later: true as const } : { text: arrivedWords(m, pack, there, take) }) };
      if (m.to.toLowerCase() !== this.o.self().toLowerCase()) {
        const its = move;
        move = undefined;
        await this.#handOver(id, m, its, heard, pack.spoke, -1, movedOf(m, pack, there, host.length(id)), pack.pack);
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
  async #handOver(id: string, m: Move, move: string, heard: { label: string; text: string; later?: true } | undefined, spoke: boolean, sent = -1, moved?: Moved, pack?: string): Promise<void> {
    const { host, record } = this.o;
    const its = record.handedRecord(id);
    if (its === undefined) { await this.o.ask(m.to, "move.drop", { move }).catch(() => {}); throw refuse("The session's record can't be read."); }
    if (!spoke) delete its.agentSessionId;
    const firstPage = () => this.o.ask(m.to, "move.session", { move, handed: { from: this.o.self(), view: host.get(id), meta: host.handedMeta(id), record: its }, records: [], after: sent });
    // A command import can succeed without leaving a loadable conversation.
    // Keep the source running until the destination has opened this exact id.
    const agent = this.o.agent(id);
    const checkFirst = spoke && pack !== undefined && agent?.commands;
    if (checkFirst) {
      const length = host.length(id);
      try {
        await firstPage();
        const { same, open } = await this.o.ask<{ same: boolean; open?: true }>(m.from, "move.same", { pack });
        if (!same) throw refuse("Files in its folder changed while they were copied.");
        if (open) throw refuse(openElsewhere(agent.name));
        m.stop.signal.throwIfAborted();
        const now = host.get(id);
        if (!now || host.length(id) !== length || this.#cannot(now, true, m.project !== undefined) !== undefined) throw refuse("It went on working while it was copied.");
      } catch (err) {
        await this.o.ask(m.to, "move.drop", { move }).catch(() => {});
        throw err;
      }
    }
    // (A reason a message may start it again after: if it stays, a message reopens it here.)
    const ended = ["stopped", "failed"].includes(host.get(id)?.status ?? "");
    const notes = ended ? [] : await host.letGo(id);
    if (heard !== undefined && notes.length > 0) heard = { ...heard, text: withNotes(heard.text, notes) };
    host.setHanding(id, { to: m.to, move, ...(notes.length === 0 ? {} : { notes }), ...(ended ? { ended: true as const } : {}), ...(heard === undefined ? { quiet: true as const } : {}), ...(moved === undefined ? {} : { moved }) });
    let why: unknown;
    try {
      if (!checkFirst) await firstPage();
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
    let root: string | undefined, out = false;
    try {
      ({ root } = await this.o.ask<{ root?: string }>(h.to, "move.settle", { move: h.move, session: id }));
    } catch (err) {
      out = this.#out(h.to);
      // (Out of the person's environments, it never answers: the session goes on here.)
      if (!out) {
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
    }
    if (root !== undefined) {
      host.handOver(id, root);
      record.dropRecord(id);
      if (h.quiet === true && h.ended !== true) await this.o.ask(h.to, "move.keep", { move: h.move, session: id }).catch(() => {});
      // (The person's move brought them with what its agent hears first.)
      if (h.quiet === true) await this.#again(id, h.notes);
      if (m !== undefined) m.state = { state: "done", computer: h.to, root };
      return "there";
    }
    // Kept here again. The person may have gone on with a copy: then that is the one, and this is put away.
    const { copy, ended } = host.handing(id) ?? {};
    host.setHanding(id, undefined);
    if (copy !== undefined) { host.organize(id, { archived: true, why: `${out ? outWords(h.to).slice(0, -1) : `${h.to} never took it`}, and you went on with its copy.` }); this.#moves.delete(id); }
    else {
      // (While it is still being moved, the move itself says why.)
      if (m !== undefined && m.state.state !== "moving") m.state = { state: "failed", computer: h.to, why: `${out ? outWords(h.to) : `${h.to} doesn't have it.`} The session wasn't moved; it is still on ${this.o.self()}.` };
      if (ended !== true) record.reopen(id);
      await this.#again(id, h.notes);
    }
    return "here";
  }

  /** The notes that waited for a session's next turn wait again, wherever it is. */
  async #again(id: string, notes: readonly DeliveredInput[] | undefined): Promise<void> {
    for (const n of notes ?? []) await this.o.host.deliver(id, n).catch((err: unknown) => this.o.log?.(`moves: a note of ${id} was lost: ${err instanceof Error ? err.message : String(err)}`));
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
      const from = this.#hasMemory(id) ? its?.agentSessionId : undefined, others = this.o.agent(id)?.saved !== undefined;
      // (Another program's agent makes the copy itself, when it starts.)
      record.copyRecord(id, as, from === undefined || others ? undefined : await this.o.fork(from), { ...(from !== undefined && others ? { fork: { from } } : {}), ...(own?.root === undefined ? {} : { root: own.root }), ...(own?.first === undefined ? {} : { first: own.first }) });
      host.duplicate(id, as, `${title === undefined ? (chat === undefined ? "Session" : "Chat") : title.slice(0, 150)} (copy on ${this.o.self()})`, { ...(own?.root === undefined ? {} : { root: own.root }) });
    } catch (err) { await own?.drop().catch(() => {}); throw err; }
    host.setHanding(id, { ...h, copy: as });
    await host.settled?.(as);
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
    await host.settled?.(as);
    return as;
  }

  /** Whether the agent has said or done anything: then it has a memory to take along. */
  #hasMemory(id: string): boolean { return this.o.host.history(id).some((r) => r.type === "driver" && (r.event.type === "agent_text" || r.event.type === "agent_tool_call")); }
}

/** What a move leaves in the session's record: a path from before leads to where it is now, or to the computer it stayed on. */
function movedOf(m: { from: string; to: string }, pack: Pick<PackedHalf, "outside" | "lies">, there: { files?: string; lies?: Lies }, at: number, more: readonly { was: string; now: string }[] = []): Moved | undefined {
  const was = pack.lies, now = there.lies;
  if (was === undefined || now === undefined) return undefined;
  const sep = now.root.includes("\\") ? "\\" : "/";
  return {
    from: m.from, to: m.to, at, root: { was: was.root, now: now.root }, home: { was: was.home, now: now.home },
    places: [
      { was: was.top, now: now.top }, { was: was.beside.received, now: now.beside.received }, { was: was.beside.outputs, now: now.beside.outputs }, ...more.filter((x) => x.was !== was.top),
      ...(was.scratch === undefined || now.scratch === undefined ? [] : [{ was: was.scratch, now: now.scratch }]),
      ...(there.files === undefined ? [] : pack.outside.slice(0, 1_000).map((f) => ({ was: f.path, now: [there.files, ...f.rel.split("/")].join(sep) }))),
    ],
  };
}

/** Whose conversation it is, as both halves are told. */
const whose = (a: { agentSession?: string; saved?: string } | undefined): { agentSession?: string; agent?: string } => (a?.agentSession === undefined ? {} : { agentSession: a.agentSession, ...(a.saved === undefined ? {} : { agent: a.saved }) });
/** What of the agents' own records can't go along, in words. */
function leftOf(to: string, all: readonly { name: string; looked: Looked }[]): { left?: string[] } {
  const left = [...new Set(all.flatMap(({ name, looked }) => (looked.apart === undefined ? [] : [`${name} keeps the ${looked.apart} of this conversation apart from it, so its agent won't see the earlier ones on ${to}.`])))];
  return left.length === 0 ? {} : { left: left.slice(0, 20) };
}
const insideOf = (p: Pick<Part, "at">): string => relative(p.at.top, p.at.path).split(sep).join("/");
const inTree = (tree: string, p: Pick<Part, "at">): string => (insideOf(p) === "" ? tree : `${tree}/${insideOf(p)}`);
const named = (p: { title?: string | undefined }): string => JSON.stringify((p.title || "A session").slice(0, 120));
const staysOf = (v: SessionView, why: Stays["why"], agent?: string): Stays => ({ session: v.id, ...(v.title === undefined ? {} : { title: v.title.slice(0, 400) }), environment: v.computer, why, ...(agent === undefined ? {} : { agent: agent.slice(0, 200) }) });
const halfWords = (m: { from: string; to: string }, why: string, went: number, out = false): string =>
  `${why.slice(0, 280)} ${went === 0 ? "The project" : `${went} of its sessions ${went === 1 ? "is" : "are"} on ${m.to} now, the rest`} is still on ${m.from}.${out ? "" : ` Move it again to take ${went === 0 ? "it" : "the rest"}.`}`;
const BY: Record<NamedBy, MoveThing["by"]> = { agent: "agent", person: "attached", wrote: "wrote", read: "read", words: "guess", command: "guess" };
/** What the page lists to choose from. */
function thingsOf(looked: Looked): MoveThing[] {
  const thing = (i: MoveItem, as: MoveThing["by"] = BY[i.by]): MoveThing => ({ id: i.path, name: i.name.slice(0, 255), kind: i.kind, size: i.size, by: as, ...(i.where === "" ? {} : { where: i.where }), ...(i.why === undefined ? {} : { why: i.why }), ticked: i.ticked });
  return [...looked.items.map((i) => thing(i)), ...(looked.large ?? []).map((i) => thing(i, "scratch")), ...looked.ignored.map((i) => thing(i, "ignored"))].slice(0, 1_000);
}
const withNotes = (text: string, notes: readonly DeliveredInput[]): string =>
  `${text}\n\n[This waited for you:\n${notes.map((n) => `- ${"label" in n && typeof n.label === "string" ? `${n.label}: ` : ""}${"text" in n && typeof n.text === "string" ? n.text : ""}`).join("\n")}]`.slice(0, 60_000);

/** What the agent of one of a project's sessions is told with the next message there. */
export function projectArrivedWords(
  m: { from: string; to: string; looked?: Looked }, group: Pick<Group, "stays" | "apart">, part: Pick<Part, "looked">, there: { path: string; branch?: string; scratch?: string; sent?: string },
  outside: { files?: string | undefined; list: readonly { path: string; rel: string }[] }, take: readonly string[], lead: boolean,
): string {
  const by = there.path.includes("\\") ? "\\" : "/";
  const stayed = [...(m.looked?.items ?? []), ...(part.looked.large ?? []), ...part.looked.ignored].filter((i) => !take.includes(i.path));
  return `[${[
    `The user moved this project from ${m.from} to ${m.to}, and this session with it. You run on ${m.to} now, and paths from before are ${m.from}'s.`,
    `Your folder is now ${there.path}${there.branch === undefined ? "" : `, on the branch ${there.branch}`}. Everything that was in it is at the same place inside it, except what is named below.`,
    ...(there.scratch === undefined ? [] : [`Your scratch folder is now ${there.scratch}.`]),
    ...(there.sent === undefined ? [] : [`The files and pictures the user sent you are in ${there.sent} now, under the same names.`]),
    ...(outside.list.length === 0 ? [] : ["Files from elsewhere lie here now:", ...outside.list.slice(0, 200).map((f) => `- ${f.path} -> ${[outside.files, ...f.rel.split("/")].join(by)}`)]),
    ...(stayed.length === 0 ? [] : [`These stayed on ${m.from}:`, ...stayed.slice(0, 50).map((i) => `- ${i.path}`), ...(stayed.length > 50 ? [`- and ${stayed.length - 50} more`] : [])]),
    ...(!lead ? [] : ["Its sessions moved with you, and the ids are the same.", ...(group.apart.length === 0 ? [] : [`Those that came to ${m.to} before you work in another copy of ${group.apart.join(", ")}: ProjectList names each one's folder.`]), ...(group.stays.length === 0 ? [] : ["These did not. They are still members, and you reach them as before:", ...group.stays.slice(0, 50).map((s) => `- ${named(s)} (${s.session}) on ${s.environment}`)])]),
  ].join("\n")}]`;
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
  const by = there.path.includes("\\") ? "\\" : "/";
  const stayed = (m.looked?.items ?? []).concat(m.looked?.large ?? [], m.looked?.ignored ?? []).filter((i) => !take.includes(i.path));
  const lines = [
    `This session moved from ${m.from} to ${m.to}. You run on ${m.to} now, and paths from before are ${m.from}'s.`,
    `Its folder is now ${there.path}${there.branch === undefined ? "" : `, on the branch ${there.branch}`}. Everything that was in it is at the same place inside it, except what is named below.`,
    ...(there.scratch === undefined ? [] : [`Your scratch folder is now ${there.scratch}.`]),
    ...(there.sent === undefined ? [] : [`The files and pictures the user sent you are in ${there.sent} now, under the same names.`]),
    ...(pack.outside.length === 0 ? [] : ["Files from elsewhere lie here now:", ...pack.outside.slice(0, 200).map((f) => `- ${f.path} -> ${[there.files, ...f.rel.split("/")].join(by)}`)]),
    ...(stayed.length === 0 ? [] : [`These stayed on ${m.from}:`, ...stayed.slice(0, 50).map((i) => `- ${i.path}`), ...(stayed.length > 50 ? [`- and ${stayed.length - 50} more`] : [])]),
    ...(m.packed?.note ? ["Your note to yourself:", m.packed.note] : []),
    `Check quickly now that what you need is here, change nothing, and tell the user in a sentence or two. If something you need stayed on ${m.from}, name it.`,
  ];
  return lines.join("\n");
}
