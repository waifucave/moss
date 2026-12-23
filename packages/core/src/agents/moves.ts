// Moving a coding session to another of the person's environments (the owner's rulings, 2026-12-23): its agent gets it ready in a
// turn of its own, the person chooses what goes along, the folder is copied, and only when everything is there and proven does
// the session's agent run there. This is the keeper's side: it keeps the session and its conversation throughout, and drives the
// two halves (`move-halves.ts`), each on its own computer.
//
// * Until the switch nothing of the session changes: any failure ends in one sentence, the copy there is taken back, and the
//   session goes on where it was. The old folder is never written or deleted.
// * A session that does anything while it is copied (a message came, a command ended) isn't moved: what was copied would be old.
// * Now only MOSS's own agent: another's memory lies in its own program's folders.
import type { AgentPlaceCall, MoveState, MoveThing, SessionView } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { DeliveredInput, SessionRecord } from "../contracts/session-host";
import type { Looked, MoveHalves, Packed as PackedHalf, Piece } from "./move-halves";
import { PACKING_LABEL, packedOf, packingWords, recordOf, together, type MoveItem, type NamedBy, type Packed } from "./move-list";

/** How long the agent has to get ready. */
export const PACKING_MS = 10 * 60_000;
const refuse = (why: string) => new ContractError("refused", why);

export interface MovesHost {
  get(id: string): SessionView | undefined;
  length(id: string): number;
  history(id: string, o?: { afterSeq?: number; limit?: number }): readonly SessionRecord[];
  deliver(id: string, input: DeliveredInput): Promise<unknown>;
}

export interface MovesOptions {
  host: MovesHost;
  ask<T>(computer: string, call: AgentPlaceCall, params: Record<string, unknown>): Promise<T>;
  /** The agent's own session, and whether this agent can be moved. */
  agent(id: string): { agentSession?: string; movable: boolean; name: string } | undefined;
  /** The switch (`AgentManager.moveSession`): the session's agent runs at `root` on `computer` from now on, or everything is as before. */
  switchTo(id: string, to: { computer: string; root: string; fresh: boolean }): Promise<void>;
  packingMs?: number;
  log?(line: string): void;
}

interface Move {
  from: string; to: string; root: string; state: MoveState; stop: AbortController;
  packed?: Packed; looked?: Looked; length?: number;
}

export class SessionMoves {
  readonly #moves = new Map<string, Move>();
  constructor(private readonly o: MovesOptions) {}

  status(id: string): MoveState | null { return this.#moves.get(id)?.state ?? null; }

  stop(id: string): void {
    const m = this.#moves.get(id);
    if (m === undefined || !["packing", "ready", "moving"].includes(m.state.state)) return;
    m.stop.abort();
    if (m.state.state === "ready") m.state = { state: "stopped", computer: m.to };
  }

  close(): void { for (const id of this.#moves.keys()) this.stop(id); }

  /** Why the session can't be moved now; undefined when it can. */
  #cannot(v: SessionView, idle = true): string | undefined {
    const agent = this.o.agent(v.id);
    if (v.kind !== "coding" || v.bot !== undefined || v.root === undefined || agent === undefined) return "This session can't be moved.";
    if (v.project !== undefined) return "A project's sessions can't be moved yet.";
    if (!agent.movable) return `Only sessions of MOSS's own agent can be moved yet: ${agent.name} keeps its memory in its own program's folders.`;
    if (v.status === "stopped" || v.status === "failed") return "This session has ended. Send it a message first, then move it.";
    if (idle && v.status !== "idle") return "This session is working. Move it when it is done, or stop it first.";
    if (idle && (v.waiting?.tasks ?? 0) + (v.waiting?.children ?? 0) > 0) return "Something still runs in this session. Stop it first, then move it.";
    return undefined;
  }

  start(id: string, to: string, ask: boolean): void {
    const v = this.o.host.get(id);
    if (v === undefined) throw new ContractError("not_found", "That session isn't here.");
    const why = this.#cannot(v, !ask) ?? (v.status !== "idle" ? "This session is working. Move it when it is done, or stop it first." : undefined);
    if (why !== undefined) throw refuse(why);
    if (v.computer.toLowerCase() === to.toLowerCase()) throw refuse(`This session is on ${v.computer} already.`);
    const running = this.#moves.get(id)?.state.state;
    if (running === "packing" || running === "moving") throw refuse("This session is being moved already.");
    const m: Move = { from: v.computer, to, root: v.root!, stop: new AbortController(), state: { state: "packing", computer: to, asking: ask } };
    this.#moves.set(id, m);
    void this.#prepare(id, m, ask).catch((err: unknown) => this.#failed(m, err));
  }

  go(id: string, take: readonly string[]): void {
    const m = this.#moves.get(id);
    if (m?.state.state !== "ready" || m.looked === undefined) throw refuse("Get this session ready to move first.");
    const offered = new Set(m.state.things.map((t) => t.id));
    if (take.some((t) => !offered.has(t))) throw refuse("One of these wasn't offered.");
    m.state = { state: "moving", computer: m.to, step: "reading" };
    void this.#move(id, m, take).catch((err: unknown) => this.#failed(m, err));
  }

  #failed(m: Move, err: unknown): void {
    if (m.stop.signal.aborted) { m.state = { state: "stopped", computer: m.to }; return; }
    const why = err instanceof ContractError ? err.message : "Something went wrong.";
    if (!(err instanceof ContractError)) this.o.log?.(`moves: ${err instanceof Error ? err.message : String(err)}`);
    m.state = { state: "failed", computer: m.to, why: `${why.slice(0, 380)} The session wasn't moved; it goes on on ${m.from}.` };
  }

  async #prepare(id: string, m: Move, ask: boolean): Promise<void> {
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
    const thing = (i: MoveItem, ignored: boolean): MoveThing => ({ id: i.path, name: i.name.slice(0, 255), kind: i.kind, size: i.size, by: ignored ? "ignored" : by[i.by], where: i.where, ...(i.why === undefined ? {} : { why: i.why }), ticked: i.ticked });
    m.state = {
      state: "ready", computer: m.to, agent: m.packed !== undefined ? "answered" : ask && spoke ? "silent" : "unasked", ...(m.packed?.note ? { note: m.packed.note } : {}),
      place: at.place, worktree: at.worktree, size: looked.size, free: at.free, things: [...looked.items.map((i) => thing(i, false)), ...looked.ignored.map((i) => thing(i, true))].slice(0, 1_000),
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
      const left = scratch === undefined ? [] : (m.packed?.leave ?? []).filter((p) => p.startsWith(scratch));
      pack = await this.o.ask<PackedHalf>(m.from, "move.pack", { root: m.root, session: id, ...(sid === undefined ? {} : { agentSession: sid }), take, scratchLeft: left });
      if (!pack.spoke && this.#hasMemory(id)) throw refuse("Its agent's memory wasn't found.");
      signal.throwIfAborted();
      ({ move } = await this.o.ask<{ move: string }>(m.to, "move.begin", { carried: pack.carried, files: pack.files, ...(m.looked!.repository === undefined ? {} : { repository: m.looked!.repository }), ...(pack.spoke && sid !== undefined ? { agentSession: sid } : {}) }));
      let next: { file: number; at: number } | undefined = { file: 0, at: 0 };
      let sent = 0;
      while (next !== undefined) {
        m.state = { state: "moving", computer: m.to, step: "copying", percent: pack.total === 0 ? 0 : Math.min(100, Math.floor((sent / pack.total) * 100)) };
        const got: { pieces: Piece[]; next?: { file: number; at: number } } = await this.o.ask(m.from, "move.read", { pack: pack.pack, ...next });
        await this.o.ask(m.to, "move.write", { move, pieces: got.pieces });
        sent += got.pieces.reduce((n, p) => n + Buffer.byteLength(p.data, "base64"), 0);
        next = got.next;
        signal.throwIfAborted();
      }
      m.state = { state: "moving", computer: m.to, step: "placing" };
      const there = await this.o.ask<Awaited<ReturnType<MoveHalves["place"]>>>(m.to, "move.place", { move });
      const { same } = await this.o.ask<{ same: boolean }>(m.from, "move.same", { pack: pack.pack });
      if (!same) throw refuse("Files in its folder changed while they were copied.");
      signal.throwIfAborted();
      const now = host.get(id);
      if (now === undefined || host.length(id) !== length || this.#cannot(now) !== undefined) throw refuse("It went on working while it was copied.");
      await this.o.switchTo(id, { computer: m.to, root: there.root, fresh: !pack.spoke });
      const kept = move;
      move = undefined;
      m.state = { state: "done", computer: m.to, root: there.root };
      await this.o.ask(m.to, "move.keep", { move: kept }).catch(() => {});
      await host.deliver(id, { from: "notice", label: `Moved to ${m.to}`, text: arrivedWords(m, pack, there, take) }).catch(() => {});
    } finally {
      if (move !== undefined) await this.o.ask(m.to, "move.drop", { move }).catch(() => {});
      if (pack !== undefined) await this.o.ask(m.from, "move.drop", { move: pack.pack }).catch(() => {});
    }
  }

  /** Whether the agent has said or done anything: then it has a memory to take along. */
  #hasMemory(id: string): boolean { return this.o.host.history(id).some((r) => r.type === "driver" && (r.event.type === "agent_text" || r.event.type === "agent_tool_call")); }
}

/** What the agent reads first on the other side: where each thing lies now, what stayed, and its own note. */
export function arrivedWords(m: { from: string; to: string; root: string; packed?: Packed; looked?: Looked }, pack: Pick<PackedHalf, "outside">, there: { path: string; branch?: string; files?: string; scratch?: string }, take: readonly string[]): string {
  const sep = there.path.includes("\\") ? "\\" : "/";
  const stayed = (m.looked?.items ?? []).concat(m.looked?.ignored ?? []).filter((i) => !take.includes(i.path));
  const lines = [
    `This session moved from ${m.from} to ${m.to}. You run on ${m.to} now, and paths from before are ${m.from}'s.`,
    `Its folder is now ${there.path}${there.branch === undefined ? "" : `, on the branch ${there.branch}`}. Everything that was in it is at the same place inside it, except what is named below.`,
    ...(there.scratch === undefined ? [] : [`Your scratch folder is now ${there.scratch}.`]),
    ...(pack.outside.length === 0 ? [] : ["Files from elsewhere lie here now:", ...pack.outside.slice(0, 200).map((f) => `- ${f.path} -> ${[there.files, ...f.rel.split("/")].join(sep)}`)]),
    ...(stayed.length === 0 ? [] : [`These stayed on ${m.from}:`, ...stayed.slice(0, 50).map((i) => `- ${i.path}`), ...(stayed.length > 50 ? [`- and ${stayed.length - 50} more`] : [])]),
    ...(m.packed?.note ? ["Your note to yourself:", m.packed.note] : []),
    `Check quickly now that what you need is here, change nothing, and tell the user in a sentence or two. If something you need stayed on ${m.from}, name it.`,
  ];
  return lines.join("\n");
}
