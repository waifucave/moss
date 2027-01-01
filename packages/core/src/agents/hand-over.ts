// A session that comes to this computer to stay (agents/moves.ts, move-halves.ts): what of it arrives besides its files, and how
// it becomes this computer's. The computer it leaves lets go of it first and waits for the answer, so `arrive` is the one moment
// at which who keeps it changes; asked again later, `kept` says whether it did.
import { missing, type TellsMissing } from "../sessions/missing";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { BotId, LEVELS, ProjectDetails, ProjectName, SessionChat, SessionIcon, SessionId, SessionPlanning, SessionView, utf16 } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { SessionRecord } from "../contracts/session-host";
import type { DurableSessionHost, HandedMeta } from "../sessions/durable-host";
import type { AgentManager } from "./manager";
import { Moved, MOVES_KEPT } from "../sessions/named-files";
import { OlderPlace } from "./older-place";
import { HandedRecord } from "./records";

const upTo = (max: number) => z.string().max(max).optional();
/** The settings that go along (`HANDED_META`): what this version doesn't know is left out. */
export const Meta = z.object({
  inputHint: z.union([z.object({ seq: z.number().int().nonnegative(), closed: z.literal(true) }), SessionView.shape.inputQuestion.unwrap()]).optional(),
  project: z.object({ id: SessionId, name: z.string().max(400) }).optional(),
  title: upTo(400), titleBy: upTo(32), pinned: z.boolean().optional(), label: upTo(200), under: SessionId.nullable().optional(), transcript: z.enum(["short", "all"]).optional(), pins: z.array(z.number().int().nonnegative()).max(50).optional(), seen: z.number().int().nonnegative().optional(), backend: upTo(200), model: upTo(200), effort: upTo(32), definition: upTo(400), shellMode: upTo(32),
  attachedComputer: upTo(200), level: upTo(32), planning: SessionPlanning.optional(), chat: SessionChat.optional(), pluginsOff: z.array(z.string().max(200)).max(1_000).optional(), workBranches: z.array(z.string().max(256)).max(50).optional(), linkedPrs: z.array(z.string().max(500)).max(50).optional(),
  watchedPrs: z.array(z.object({ url: z.string().max(500), n: z.number().int(), told: z.enum(["passed", "failed"]).optional() })).max(20).optional(), watchedSessions: z.array(z.string().max(200)).max(50).optional(),
  idleNotices: z.array(z.object({ session: z.string().min(1).max(200), at: z.number().finite(), depth: z.number().int().nonnegative().optional(), seen: z.number().finite().optional(), reports: z.literal(true).optional() })).max(20).optional(),
  refusedSuggestions: z.array(z.string().max(2_000)).max(200).optional(), tasksClearedAt: z.number().finite().optional(),
  archived: z.boolean().optional(), archivedWhy: upTo(300), organizedAt: z.object({ title: z.number().optional(), pinned: z.number().optional(), archived: z.number().optional(), transcript: z.number().optional(), pins: z.number().optional(), label: z.number().optional(), under: z.number().optional() }).optional(),
  startedBy: z.unknown().optional(), reports: z.literal(true).optional(), branchOf: upTo(200), wroteBy: z.array(z.string().max(200)).max(200).optional(), moved: z.array(Moved).max(MOVES_KEPT).optional(),
});
export const Handed = z.object({ from: z.string().min(1).max(200), view: SessionView, meta: Meta, record: HandedRecord });
export type Handed = z.infer<typeof Handed>;
/** `later`: said with the next message, not in a turn of its own (a chat's agent has nothing to look at first). `rests`: it had ended, and
 *  stays so until that message. */
export const Heard = z.object({ label: utf16(200, 1), text: utf16(60_000, 1), later: z.literal(true).optional(), rests: z.literal(true).optional() });

/** What a start on another computer names (`AgentRequest`'s, for the person's own coding session). `start`: this start's own id; asked
 *  again under it (the answer was lost), it is the same session. */
export const Begin = z.object({
  start: z.string().regex(/^[0-9a-f]{24}$/),
  backend: z.string().min(1).max(128), /** None for a chat: that gets a folder of its own there. */ root: z.string().min(1).max(4096).optional(), chat: z.literal(true).optional(), model: upTo(200), effort: upTo(32), title: upTo(120),
  definition: z.object({ pluginId: z.string().max(128), id: z.string().max(128) }).optional(), visual: z.literal(true).optional(),
  /** It is a project's main agent (`projects.begin`, which an older MOSS doesn't know: there it would start as a plain session). */
  /** Another session's agent starts it (`StartedFor`). */
  by: z.object({ session: z.string().min(1).max(200), atMost: z.enum(LEVELS) }).optional(),
  projectName: ProjectName.optional(), project: ProjectDetails.extend({ icon: SessionIcon.optional() }).optional(),
});
/** What starts an agent here for a bot, or a member for a project, whose own session runs on another computer (`AgentRequest`'s), with its task: it
 *  is there and at work, or it isn't there. An environment whose MOSS is older knows no such call. */
export const BeginAgent = Begin.pick({ start: true, backend: true, model: true, effort: true, title: true, definition: true }).extend({
  root: z.string().min(1).max(4096), session: SessionId, task: z.string().max(4_000_000),
  /** `level`: what the bot asked it to work at most at. */
  bot: BotId.optional(), level: z.enum(LEVELS).optional(), project: z.object({ id: SessionId, name: z.string().max(400) }).optional(),
  /** The turn that starts it goes back to the bot alone, or to a message from outside (`bots/unasked.ts`; an older MOSS drops the second). */
  unasked: z.literal(true).optional(), outside: z.literal(true).optional(),
}).refine((p) => (p.bot === undefined) !== (p.project === undefined), "a bot's or a project's");
export const Began = z.object({ view: SessionView, meta: Meta, records: z.array(z.record(z.string(), z.unknown())).max(1_000) });
/** Starts a session on another computer, which keeps it: its id. Undefined where that computer's MOSS is too old to. */
export type StartThere = (computer: string, p: Omit<z.input<typeof Begin>, "start">) => Promise<string | undefined>;
/** The same for a bot's agent and a project's member. */
export type StartAgentThere = (computer: string, p: Omit<z.input<typeof BeginAgent>, "start">) => Promise<string | undefined>;
type Begun = { view: SessionView; meta: HandedMeta; records: SessionRecord[] };

export interface HandOverOptions {
  host: Pick<DurableSessionHost, "keepHere" | "follow" | "handedMeta" | "history" | "arrive" | "handed" | "keptHere" | "get" | "heard" | "deliver" | "list"> & Partial<Pick<DurableSessionHost, "settled">> & TellsMissing;
  manager: Pick<AgentManager, "takeRecord" | "dropRecord" | "reopen" | "start" | "startChat" | "firstWords" | "checkImported">;
  self(): string;
  /** Whether a person starts sessions with this agent here. */
  startable?(backend: string): boolean;
  /** The person deleted it here: it doesn't come back. */
  deleted?(id: string): boolean;
  log?(line: string): void;
}

export class HandOver {
  constructor(private readonly o: HandOverOptions) {}

  keepsHere(id: string): boolean { return this.o.host.keptHere(id); }

  checkImported(agent: string, root: string, sid: string): Promise<void> {
    return this.o.manager.checkImported(agent, root, sid);
  }

  async arrive(h: Handed, records: SessionRecord[], to: { move: string; root: string; heard?: z.infer<typeof Heard> }): Promise<void> {
    const { id } = h.view;
    if (this.o.deleted?.(id) === true) throw new ContractError("refused", `This session was deleted on ${this.o.self()}, so it can't go there.`);
    const had = this.o.host.keptHere(id);
    if (!had) await this.o.manager.takeRecord(id, h.record, to.root);
    // Attached to this computer: that is its own now.
    const { attachedComputer, ...meta } = h.meta as HandedMeta;
    try {
      // (Its agent may have run here already, for the computer it comes from.)
      await this.o.host.arrive({ ...h.view, computer: h.from }, { ...meta, ...(attachedComputer === undefined || attachedComputer.toLowerCase() === this.o.self().toLowerCase() ? {} : { attachedComputer }) }, records, { from: h.from, ...to });
    } catch (err) {
      if (!had) this.o.manager.dropRecord(id);
      throw err;
    }
    void this.tell(id);
  }

  /** One that rested when it was handed over rests here: opened once the other computer has its copy, which follows from then on. */
  open(id: string, move: string): void { if (this.kept(id, move) !== undefined && this.o.host.get(id)?.status === "stopped") this.o.manager.reopen(id); }

  /** The person starts a session here from another of their computers: this one starts and keeps it, and answers with what that one
   *  needs for its copy. Their first message comes after, as any other does. */
  async begin(raw: unknown): Promise<Begun> {
    const { start, ...p } = Begin.parse(raw);
    const { host } = this.o;
    if (this.o.startable?.(p.backend) === false) throw new ContractError("refused", `${p.backend.slice(0, 64)} is not an agent a person opens a session with`);
    return this.#once(start, async () => {
      const { root, chat, backend, ...rest } = p, caller = { kind: "user" as const, device: "", clientMessageId: "" };
      if (chat !== true && root === undefined) throw new ContractError("invalid", "Choose a folder for the session.", { about: "folder" });
      const { sessionId } = chat === true ? await this.o.manager.startChat({ caller, prompt: "", ...(rest.model === undefined ? {} : { model: rest.model }), ...(rest.effort === undefined ? {} : { effort: rest.effort }), ...(rest.visual === undefined ? {} : { visual: true }) })
        : await this.o.manager.start({ ...rest, backend, root: root!, computer: this.o.self(), prompt: "", caller });
      return sessionId;
    });
  }

  /** A bot, or a project's main agent, that runs on another computer starts an agent here: this one keeps it, as any session begun here, and it reports as
   *  any session does. The start was judged where it was asked for; what the agent does is judged here, never above this computer's own level. */
  async beginAgent(raw: unknown): Promise<Begun> {
    const { start, bot, project, session, level, task, ...p } = BeginAgent.parse(raw);
    return this.#once(start, async () => (await this.o.manager.start({
      ...p, computer: this.o.self(), prompt: task,
      // (Whoever's turn it was there, here it is never the person's own.)
      caller: bot !== undefined ? { kind: "bot", bot, session, origin: "peer", ...(level === undefined ? {} : { level }) } : { kind: "project", session, there: project! },
    })).sessionId);
  }

  /** What a start makes here, once for its id, also while it is being made; and what the other computer needs for its copy. */
  async #once(start: string, make: () => Promise<string>): Promise<Begun> {
    const { host } = this.o;
    let going = this.#begun.get(start);
    if (going === undefined) {
      going = (async () => {
        const had = host.list().find((v) => host.handed(v.id)?.move === start)?.id;
        if (had !== undefined) return had;
        const id = await make();
        host.keepHere(id, start);
        return id;
      })().finally(() => this.#begun.delete(start));
      this.#begun.set(start, going);
    }
    const id = await going;
    await host.settled?.(id);
    return { view: host.get(id)!, meta: host.handedMeta(id), records: [...host.history(id, { limit: 1_000 })] };
  }
  readonly #begun = new Map<string, Promise<string>>();

  /** The other side of that: the session started on `computer`, and its copy made here. */
  startThere(ask: (computer: string, params: Record<string, unknown>) => Promise<unknown>): StartThere {
    return (computer, p) => this.#beginThere(computer, { ...p, start: randomBytes(12).toString("hex") }, (params) => ask(computer, params)).catch((err: unknown) => { if (err instanceof OlderPlace) return undefined; throw err; });
  }
  /** An agent of a bot or a project started on `computer`, which keeps it: its id. Undefined where that computer's MOSS knows no such start. */
  startAgentThere(ask: (computer: string, params: Record<string, unknown>) => Promise<unknown>): StartAgentThere {
    return (computer, p) => this.#beginThere(computer, { ...p, start: randomBytes(12).toString("hex") }, (params) => ask(computer, params)).catch((err: unknown) => { if (err instanceof OlderPlace) return undefined; throw err; });
  }
  /** A session another computer made beside one it keeps (beside.ts), as this one's copy. */
  followed(raw: unknown, computer: string): string {
    const { view, meta } = Began.pick({ view: true, meta: true }).parse(raw);
    this.o.host.follow(view, meta as HandedMeta, [], { from: computer, by: view.computer, start: view.id });
    return view.id;
  }
  async #beginThere(computer: string, p: z.input<typeof Begin> | z.input<typeof BeginAgent>, ask: (params: Record<string, unknown>) => Promise<unknown>): Promise<string> {
    // An answer that was lost is asked for once more: the session may have started.
    const got = Began.parse(await ask(p).catch((err: unknown) => { if (err instanceof ContractError && err.code === "computer_offline") return ask(p); throw err; }));
    this.o.host.follow(got.view, got.meta as HandedMeta, got.records as unknown as SessionRecord[], { from: computer, by: got.view.computer, start: p.start });
    return got.view.id;
  }

  /** Where it lies, if that move brought it here to stay. One that can't be read now may have: that is asked again, never answered with no. */
  kept(id: string, move: string): string | undefined {
    if (this.o.host.get(id) === undefined && this.o.host.unsure?.(id) === true) throw missing(this.o.host, id);
    const k = this.o.host.handed(id);
    return k?.move === move && this.o.host.keptHere(id) ? this.o.host.get(id)?.root : undefined;
  }

  /** Its agent hears where things lie now, once: right after it came, or after a stop of the engine in between. */
  async tell(id: string): Promise<void> {
    const words = this.o.host.handed(id)?.heard;
    if (words === undefined || !this.o.host.keptHere(id)) return;
    try {
      if (words.later === true) { this.o.manager.firstWords(id, words.text); if (words.rests !== true) this.o.manager.reopen(id); }
      else await this.o.host.deliver(id, { from: "notice", label: words.label, text: words.text });
      this.o.host.heard(id);
    } catch (err) {
      this.o.log?.(`moves: ${id}'s agent wasn't told yet: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  tellAll(): void { for (const v of this.o.host.list()) void this.tell(v.id); }
}
