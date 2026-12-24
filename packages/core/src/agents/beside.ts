// Beside a coding session (the owner, 2026-12-23): a side chat, and going on from an answer in a new session. Both are sessions of
// their own that begin with the first one's conversation; the first one isn't touched, stopped or told.
//
// * **A side chat** (`sideOf`) answers the person while the session's agent works on. Its agent knows the conversation so far, works in
//   the same folder and is held at `read-only`, the level that changes nothing. It has an empty log of its own: what is said in it stays
//   there until the person sends it on themselves, as their message.
// * **A branch** has the conversation up to one answer, in the same folder or in a worktree of its own, and goes on as any session.
// * **Another version of a chat** (`instead`) has it up to before a message of the person's, which they write anew. To them it is the same
//   chat (`SessionView.chat.version`).
// * **Beside a chat** (chat.ts): a side chat reads the chat's folder; a branch has a copy of it, since each chat has a folder of its own.
// * The agent's memory is copied by the agent's own means: MOSS's here at once (saved-fork.ts), another's as its program starts
//   (`session/fork`, `DaemonAgentRecord.fork`). An agent with no such means has neither.
// * Both run where the session runs, so they are made by the computer that keeps it (sessions/kept-there.ts).
import type { z } from "zod";
import { SESSIONS_METHODS, type AgentBackendView, type SessionView } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { AgentBackend, AnswerPoint, SessionFork } from "../contracts/agent-backend";
import type { SessionRecord } from "../contracts/session-host";
import type { HandedMeta } from "../sessions/durable-host";
import { isShownEarlierSeq } from "../sessions/earlier-shown";
import { answerHash } from "./saved-fork";
import { startedId } from "./started-id";

const M = SESSIONS_METHODS;
const refuse = (why: string) => new ContractError("refused", why);
const PAGE = 1_000;

/** What an agent can do beside a session, as `agent.backends` says it. */
export function besideOf(b: Pick<AgentBackend, "quirks"> & { readOnlyMode?: unknown; inProcess?: boolean; userStartable?: boolean }): Pick<AgentBackendView, "branches" | "sideChats"> {
  if (b.userStartable === false || b.quirks.placement !== "local") return {};
  // MOSS's own agent runs in the engine, which copies its saved session itself.
  const own = b.inProcess === true;
  const { fork } = b.quirks.sessions;
  if (!own && fork === undefined) return {};
  const holds = own || b.readOnlyMode !== undefined || !b.quirks.marks.includes("unasked-actions");
  return { branches: own || fork?.point !== undefined ? "answer" : "end", ...(holds ? { sideChats: true } : {}) };
}

export interface BesidesOptions {
  host: {
    get(id: string): SessionView | undefined;
    length(id: string): number;
    /** Once the drive holds the session's log (`DurableSessionHost.settled`). */
    settled?(id: string): Promise<boolean>;
    history(id: string, o?: { afterSeq?: number; limit?: number }): readonly SessionRecord[];
    keptHere(id: string): boolean;
    handing(id: string): unknown;
    handedMeta(id: string): HandedMeta;
    duplicate(id: string, as: string, title: string | undefined, o?: { upTo?: number; root?: string; side?: true; version?: ChatVersion }): void;
  };
  manager: {
    movable(id: string): { backend: string; name: string; agentSession?: string } | undefined;
    copyRecord(id: string, as: string, agentSessionId: string | undefined, o?: { fork?: SessionFork; root?: string; first?: string }): void;
    dropRecord(id: string): void;
    newSessionId(): string;
    reopen(id: string): boolean;
  };
  backend(id: string): Parameters<typeof besideOf>[0] | undefined;
  /** This computer's name. */
  self(): string;
  /** A copy of a saved session of MOSS's own agent. */
  fork(from: string, at?: AnswerPoint): Promise<string>;
  worktree: { /** `start`: the call's own id, one worktree each. */ make(root: string, start?: string): Promise<{ root: string; branch: string }>; drop(w: { root: string; branch: string }): Promise<void> };
  /** The folder of a session made beside a chat, `as` (`AgentManager.chatBeside`). */
  chatFolder?(root: string, as: string, how: "side" | "branch" | { since: number }, again?: boolean): Promise<{ root?: string; first?: string; changed?: true; drop(): Promise<void> }>;
  /** A tree path as a folder here, for the agent's ears. */
  folder(root: string): Promise<string>;
}

type ChatVersion = NonNullable<NonNullable<SessionView["chat"]>["version"]>;

/** A new session as the asking computer's copy begins. */
export interface Beside { id: string; view: SessionView; meta: HandedMeta }

export class Besides {
  constructor(private readonly o: BesidesOptions) {}

  /** What a call made here before (`startedId`): asked again after its answer was lost, it is that. */
  async #madeBefore(once: string | undefined): Promise<Beside | undefined> {
    const as = once === undefined ? undefined : startedId(once), view = as === undefined ? undefined : this.o.host.get(as);
    if (view === undefined) return undefined;
    await this.o.host.settled?.(as!);
    return { id: as!, view, meta: this.o.host.handedMeta(as!) };
  }

  async sideChat(id: string, once?: string): Promise<Beside> {
    const made = await this.#madeBefore(once);
    if (made !== undefined) return made;
    const { view, agent, can } = this.#of(id);
    if (can.sideChats !== true) throw refuse(`${agent.name} can't hold a side chat.`);
    return this.#make(id, undefined, { side: true, fork: this.#spoke(id) && agent.agentSession !== undefined ? { from: agent.agentSession } : undefined, own: this.#own(agent), first: sideWords(view.title) }, once);
  }

  async branch(id: string, o: { seq?: number; place: "folder" | "worktree" }, once?: string): Promise<Beside> {
    const made = await this.#madeBefore(once);
    if (made !== undefined) return made;
    const { view, agent, can } = this.#of(id);
    if (can.branches === undefined) throw refuse(`${agent.name} can't copy a conversation, so a new session can't go on from this one.`);
    if (view.chat !== undefined && o.place === "worktree") throw refuse("A chat has a folder of its own, so it can't go on in a worktree.");
    const answer = this.#answer(id, o.seq);
    if (agent.agentSession === undefined) throw refuse("The agent's memory of this conversation isn't here any more.");
    if (can.branches === "end") {
      if (!answer.last || !["idle", "stopped"].includes(view.status)) throw refuse(`${agent.name} can only go on from its last answer, once it has finished.`);
      if (o.place === "worktree") throw refuse(`${agent.name} goes on in the same folder only.`);
    }
    const tree = o.place === "worktree" ? await this.o.worktree.make(view.root!, once) : undefined;
    try {
      const at = can.branches === "end" ? {} : { at: answer.at };
      const { whole } = answer;
      const was = view.title?.trim();
      return await this.#make(id, was ? `${was.slice(0, 180)} (branch)` : undefined, {
        upTo: answer.upTo, fork: { from: agent.agentSession, ...at }, own: this.#own(agent), ...(whole === undefined ? {} : { whole }),
        ...(tree === undefined ? {} : { root: tree.root, first: treeWords(await this.o.folder(view.root!), await this.o.folder(tree.root), tree.branch) }),
      }, once);
    } catch (err) {
      if (tree !== undefined) await this.o.worktree.drop(tree).catch(() => {});
      throw err;
    }
  }

  /** The chat from before the person's message at `seq` on: what they write in its place goes to the new version. */
  async version(id: string, seq: number, once?: string): Promise<Beside> {
    const made = await this.#madeBefore(once);
    if (made !== undefined) return made;
    const { view, agent, can } = this.#of(id);
    if (view.chat === undefined || can.branches !== "answer") throw refuse("Only a message in a chat can be written anew.");
    if (!["idle", "stopped", "failed"].includes(view.status)) throw refuse("Write the message anew once the chat has finished its answer.");
    const cut = this.#before(id, seq);
    if (cut.upTo > 0 && agent.agentSession === undefined) throw refuse("The agent's memory of this conversation isn't here any more.");
    // Whose message it is: one of the part this version shares with an earlier one is that one's.
    let of = view;
    for (let v = of.chat?.version; v !== undefined && cut.upTo <= v.at; v = of.chat?.version) {
      const from = this.o.host.get(v.from);
      if (from === undefined) break;
      of = from;
    }
    return this.#make(id, undefined, {
      upTo: cut.upTo, fork: cut.at === undefined ? undefined : { from: agent.agentSession!, at: cut.at }, own: this.#own(agent), ...(cut.whole === undefined ? {} : { whole: cut.whole }),
      since: cut.sent, version: { root: of.chat?.version?.root ?? of.id, from: of.id, at: cut.upTo },
    }, once);
  }

  async #make(id: string, title: string | undefined, o: { side?: true; upTo?: number; root?: string; fork: SessionFork | undefined; own: boolean; whole?: AnswerPoint; first?: string; version?: ChatVersion; since?: number }, once: string | undefined): Promise<Beside> {
    const { host, manager } = this.o;
    const as = once === undefined ? manager.newSessionId() : startedId(once);
    const { fork, whole } = o;
    const saved = o.own && fork !== undefined ? await this.o.fork(fork.from, fork.at).catch((err: unknown) => { if (whole === undefined) throw err; return this.o.fork(fork.from, whole); }) : undefined;
    const { chat, root: from } = host.get(id)!;
    const own = chat === undefined ? undefined : await this.o.chatFolder?.(from!, as, o.side === true ? "side" : o.since === undefined ? "branch" : { since: o.since }, once !== undefined);
    const root = own?.root !== undefined ? { root: own.root } : o.root === undefined ? {} : { root: o.root };
    const first = own?.first ?? o.first;
    try {
      manager.copyRecord(id, as, saved, { ...root, ...(saved === undefined && o.fork !== undefined ? { fork: o.fork } : {}), ...(first === undefined ? {} : { first }) });
      host.duplicate(id, as, title, { ...root, ...(o.upTo === undefined ? {} : { upTo: o.upTo }), ...(o.side === undefined ? {} : { side: o.side }), ...(o.version === undefined ? {} : { version: { ...o.version, ...(own?.changed === undefined ? {} : { files: true as const }) } }) });
    } catch (err) {
      manager.dropRecord(as);
      await own?.drop().catch(() => {});
      throw err;
    }
    manager.reopen(as);
    await host.settled?.(as);
    return { id: as, view: host.get(as)!, meta: host.handedMeta(as) };
  }

  #own(agent: { backend: string }): boolean { return this.o.backend(agent.backend)?.inProcess === true; }

  #of(id: string): { view: SessionView; agent: { backend: string; name: string; agentSession?: string }; can: ReturnType<typeof besideOf> } {
    const view = this.o.host.get(id);
    if (view === undefined || view.kind !== "coding" || view.root === undefined || !this.o.host.keptHere(id)) throw new ContractError("not_found", "That session isn't here.");
    if (view.sideOf !== undefined) throw refuse("This is a side chat already.");
    if (this.o.host.handing(id) !== undefined) throw refuse("This session is being moved. Try again when it is there.");
    const agent = this.o.manager.movable(id);
    if (agent === undefined) throw refuse("The session's record can't be read.");
    if (view.computer.toLowerCase() !== this.o.self().toLowerCase()) throw refuse(`This session's agent works on ${view.computer} and its conversation is kept here, so this can't be done yet. Move the session to ${view.computer} first.`);
    const backend = this.o.backend(agent.backend);
    if (backend === undefined) throw refuse(`${agent.name} isn't on ${view.computer} any more.`);
    return { view, agent, can: besideOf(backend) };
  }

  *#records(id: string): Generator<SessionRecord> {
    for (let after = -1, end = this.o.host.length(id); after + 1 < end;) {
      const page = this.o.host.history(id, { ...(after < 0 ? {} : { afterSeq: after }), limit: PAGE });
      if (page.length === 0) return;
      yield* page;
      after = page[page.length - 1]!.seq;
    }
  }

  /** Whether its agent has said or done anything: then it has a memory to copy. */
  #spoke(id: string): boolean {
    for (const r of this.#records(id)) if (r.type === "driver" && (r.event.type === "agent_text" || r.event.type === "agent_tool_call")) return true;
    return false;
  }

  /** Where the log is cut before the person's message at `seq`: after the last turn that ended with an answer, or at its start. */
  #before(id: string, seq: number): { at?: AnswerPoint; whole?: AnswerPoint; upTo: number; sent: number } {
    let ended: number | undefined;
    let said: number | undefined;
    let mine: SessionRecord | undefined;
    let first: number | undefined;
    for (const r of this.#records(id)) {
      if (r.type === "input" && r.input.from === "user" && r.requeues === undefined) {
        first ??= r.seq;
        if (r.seq === seq) { mine = r; break; }
      }
      if (wordsOf(r) !== undefined) said = r.seq;
      if (r.type === "turn_ended" && said !== undefined) { ended = r.seq; said = undefined; first = undefined; }
    }
    if (mine === undefined) throw refuse("That message isn't in this chat.");
    if (first !== seq) throw refuse("Write the first message after an answer anew.");
    if (ended === undefined) return { upTo: 0, sent: mine.ts };
    const { at, whole, upTo } = this.#answer(id, undefined, ended);
    return { at, ...(whole === undefined ? {} : { whole }), upTo, sent: mine.ts };
  }

  /** The answer at `seq` (the last one, without it): the last words of a turn that has ended, and where the log is cut after it. */
  #answer(id: string, seq: number | undefined, end = Number.POSITIVE_INFINITY): { at: AnswerPoint; whole?: AnswerPoint; upTo: number; last: boolean } {
    if (seq !== undefined && isShownEarlierSeq(seq)) throw refuse("That answer came from another environment. Choose a later one.");
    const heard = new Map<string, number>();
    const pointOf = (text: string): AnswerPoint => { const sha256 = answerHash(text), nth = (heard.get(sha256) ?? 0) + 1; heard.set(sha256, nth); return { sha256, nth }; };
    // `seq` as the person's window has it (sessions/wire.ts `projectRecords`): replies with nothing between them are one message there,
    // under the first one's place. `whole`: those as one text, which is what an older log's pieces are.
    let said: { seq: number; at: AnswerPoint; texts: string[] } | undefined;
    let open = false;
    let found: { at: AnswerPoint; whole?: AnswerPoint; upTo: number } | undefined;
    let last = true;
    for (const r of this.#records(id)) {
      if (r.seq > end) break;
      if (r.type === "turn_started") {
        if (found !== undefined && seq !== undefined) { last = false; break; }
        said = undefined;
      }
      const text = wordsOf(r);
      if (text !== undefined) {
        const joins = open && r.type === "driver" && r.event.type === "agent_text" && said !== undefined;
        said = joins ? { seq: said!.seq, at: pointOf(text), texts: [...said!.texts, text] } : { seq: r.seq, at: pointOf(text), texts: [text] };
        open = r.type === "driver" && r.event.type === "agent_text";
      } else if (r.type !== "status") open = false;
      if (r.type === "turn_ended" && said !== undefined && (seq === undefined || said.seq === seq)) {
        found = { at: said.at, ...(said.texts.length > 1 ? { whole: { sha256: answerHash(said.texts.join("")), nth: 1 } } : {}), upTo: r.seq + 1 };
      }
    }
    if (found === undefined) throw refuse(seq === undefined ? "There is no answer to go on from yet." : "Go on from the end of an answer, once it is finished.");
    return { ...found, last };
  }
}

/** A whole reply in the log: one record, or the end of one said in pieces. */
export function wordsOf(r: SessionRecord): string | undefined {
  if (r.type !== "driver" || typeof r.event["text"] !== "string" || r.event["text"] === "") return undefined;
  return r.event.type === "agent_text_end" || (r.event.type === "agent_text" && (r.event["reply"] === undefined || r.event["reply"] === "")) ? r.event["text"] : undefined;
}

const sideWords = (title: string | undefined) => [
  `[This is a side chat beside the session${title?.trim() ? ` "${title.trim()}"` : ""}. You remember that session's conversation up to now, but you don't do its work: its agent goes on with it in the same folder at this moment, and doesn't see this chat.`,
  "The user asks you things here. Answer them, briefly. Read whatever you need. Change nothing, start nothing in the background, make no plan and don't go on with the session's task; if something should be done, say what, and the user passes it on.]",
].join("\n");
const treeWords = (was: string, now: string, branch: string) => `[The user goes on from here in a new session, and you work in a folder of your own now: ${now}, a git worktree on the branch ${branch}, made from the last commit. ${was} is the first session's, which goes on there: leave it alone. What wasn't committed there isn't here.]`;

const CALLS = {
  [M.sessionSideChat.name]: (b: Besides, raw: unknown, once?: string) => b.sideChat(parsed(M.sessionSideChat, raw).id, once),
  [M.sessionBranch.name]: (b: Besides, raw: unknown, once?: string) => { const { id, ...o } = parsed(M.sessionBranch, raw); return o.instead === undefined ? b.branch(id, o, once) : b.version(id, o.instead, once); },
};
function parsed<S extends { name: string; params: z.ZodType }>(spec: S, raw: unknown): z.output<S["params"]> {
  const p = spec.params.safeParse(raw ?? {});
  if (!p.success) throw new ContractError("invalid", `${spec.name}: ${p.error.issues.map((i) => `${i.path.join(".") || "params"}: ${i.message}`).join("; ")}`);
  return p.data as z.output<S["params"]>;
}
/** One of the person's calls, on the computer that keeps the session; `once`: its own id, when it comes from another environment. */
export const besideCall = (b: Besides, method: string, raw: unknown, once?: string): Promise<Beside> => CALLS[method]!(b, raw, once);
