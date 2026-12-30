// What the person does here with a coding session that another of their computers keeps (it moved there): their stop, model, level,
// answer and the like are done on that computer, and what the session is called and set to is the same on both.
//
// * **Here or there** (`KeptThere`): the one part that knows which of the person's environments keeps a session, and takes what the person does
//   with it there: an act, a message, a picture, a file, a question about a file. Every door of theirs asks it, a phone's too.
// * **Acts** (`carried`, the protocol's lives.ts, through links/one-door.ts): the person's own call, already checked here as theirs, runs on the keeper's own method, with that
//   computer's checks. A plugin's or a bot's call never crosses. That computer away, the person is told so in a sentence.
// * **Told**: the keeper's settings reach the others as they change and when a link comes up. Name, pin and archive are changed on
//   whichever computer the person is at, reachable or not, and go both ways: each with its time, the last change wins.
import { missing } from "./missing";
import { z } from "zod";
import { carried, DeviceId, DEVICES_METHODS, ERR, LEVELS, MOSS_METHODS, phoneLacks, SESSIONS_METHODS, SessionId, SessionView, type Caller, type UserMessageInput } from "@waifucave/moss-protocol";
import { awayError, awayWords, type OutOf } from "../links/away";
import { CONTRACT_ERROR_CODES, ContractError, type ContractErrorCode, type Unsubscribe } from "../contracts/common";
import { InOrder, standing, type Goes } from "../links/in-order";
import { MethodError, type MethodHandler } from "../rpc/handler";
import type { DurableSessionHost, HandedMeta, ToldSession } from "./durable-host";
import { Meta as HandedMetaShape } from "../agents/hand-over";
import { NOT_CARRIED, OlderPlace } from "../agents/older-place";
import { putThere, type PutFile } from "../agents/sent-files";
import type { StageImageMediaType } from "../agent/stage-image";
import { mayStartSessions, type DeviceRecord } from "../contracts/device-registry";
import { requirePairedPhone } from "../rpc/phone-door";
import type { UserInput } from "../contracts/session-host";
import type { FileAsk } from "./named-files";

/** One act for the keeper. `phone`: it came from the person's phone (`by`: which one), which may do there what it may do at the environment it is
 *  linked to, judged by the keeper's own record of that phone. */
export const KeptAct = z.object({ method: z.string().max(64), params: z.record(z.string(), z.unknown()), phone: z.literal(true).optional(), by: z.object({ device: DeviceId, client: z.enum(["ios", "android", "web"]) }).optional(),
  /** This act's own id (`Lives.once`): asked again under it, it is the one done already. */
  once: z.string().regex(/^[0-9a-f]{24}$/).optional(),
  /** What the engine starts for a session whose agent asked (`MethodContext.by`, `.named`). */
  startedBy: z.object({ session: SessionId, atMost: z.enum(LEVELS) }).optional(), named: z.object({ title: z.string().max(400).optional() }).optional(),
  /** The person's message: its device, when it was sent, and what a talk says of it (`MethodContext.sent`). */
  sent: DEVICES_METHODS.peerSessionDeliver.params.pick({ device: true, sentAt: true, spoken: true }).optional(),
  /** The person made it in a window of MOSS Code (`MethodContext.window`). An older MOSS leaves it out. */
  window: z.literal(true).optional(),
  /** The window or phone it was made from can show a tool's page (`MethodContext.pages`). An older MOSS leaves it out. */
  pages: z.literal(true).optional(),
  /** The person's message, taken there from themselves: in a window, on the command line or from a phone (`MethodContext.person`). What a plugin passes on
   *  of a talk, or the engine says for them, goes without it; an older MOSS leaves it out. */
  person: z.literal(true).optional(),
});
export type KeptAct = z.infer<typeof KeptAct>;

/** A session that has just begun there is listed here a moment later. */
const LIST_WAIT_MS = 3_000;

/** What the keeper of a session is asked over the link (`agents/places.ts`). */
export type ThereCall = "session.act" | "session.file" | "session.made" | "session.delete" | "picture.put" | "file.put";

export interface KeptThereOptions {
  host: Pick<DurableSessionHost, "get" | "runsElsewhere" | "watch"> & Partial<Pick<DurableSessionHost, "runsNowHere">>;
  /** How long a session that isn't listed yet is waited for. */
  waitMs?: number;
  /** Asks another of the person's environments (`AnyPlace.ask`). Without it nothing but a message goes there. */
  ask?(computer: string, call: ThereCall, params: Record<string, unknown>): Promise<unknown>;
  /** The person's message, taken to the environment that runs the session (`BotService.sendUserToSession`). */
  send(computer: string, id: string, input: Omit<UserInput, "from">, message: UserMessageInput, person?: true): Promise<{ seq: number }>;
  /** The environment that runs a bot's conversation now, by the lease (`BotService.computerFor`). Without it the session's own view says. */
  botOn?(bot: string): string | undefined;
  /** Waits out the moment in which a session is handed over to the environment that runs it (`SessionMoves.settled`). */
  settled?(id: string): Promise<void>;
  /** The person opened a session (`SessionMoves.opened`). */
  opened?(id: string): void;
  /** Brings the conversation of a session that is only listed here from `computer`, which keeps it (`SessionRecordSync.fetch`). */
  fetch?(computer: string, id: string): Promise<void>;
  /** The person's other environments, by name, and whether one's link is up. */
  others?(): string[];
  up?(computer: string): boolean;
  /** Whether it was one of the person's environments and isn't any more. */
  out?: OutOf;
  /** When an environment was last heard of (the device registry's `lastSeenAt`). */
  seenAt?(computer: string): number | undefined;
  log?(line: string): void;
}

/** How what is read here of a session another environment keeps stands (`KeptThere.copy`). */
export interface ReadCopy {
  computer: string;
  /** That environment can be asked now. */
  up: boolean;
  /** It isn't one of the person's any more. */
  out: boolean;
  /** Its conversation never came here: nothing of it can be read. Absent: a copy of it is here. */
  absent?: true;
  /** When that environment was last heard of, where that is known. (The conversation may have come from there before that.) */
  at?: number;
}

/** The sessions an agent runs in. */
const AGENTS: ReadonlySet<string | undefined> = new Set(["coding", "agent"]);

const listed = (v: SessionView): boolean => AGENTS.has(v.kind) && (v.kind === "agent") === (v.bot !== undefined);

/** Waits until a session another environment keeps is listed here; false when it isn't in that time. */
export function listedHere(host: Pick<DurableSessionHost, "get" | "watch">, id: string, ms = LIST_WAIT_MS): Promise<boolean> {
  if (host.get(id) !== undefined) return Promise.resolve(true);
  return new Promise((done) => {
    const end = (is: boolean): void => { off(); clearTimeout(late); done(is); };
    const off = host.watch((v) => { if (v.id === id) end(true); });
    const late = setTimeout(() => end(false), ms);
  });
}

/** This side: which environment keeps a session, and what the person does with it, done there. */
export class KeptThere {
  constructor(private readonly o: KeptThereOptions) {}

  /** Whether another environment can be asked anything from here. */
  get asks(): boolean { return this.o.ask !== undefined; }

  /** The person's other environments, and whether one can be asked now. */
  others(): string[] { return this.asks ? this.o.others?.() ?? [] : []; }
  linked(computer: string): boolean { return this.o.up?.(computer) === true; }
  /** Whether it was one of the person's environments and isn't any more. */
  out(computer: string): boolean { return this.o.out?.(computer) === true; }

  /** The other environment that keeps and runs this session; undefined for one kept here. */
  keeper(id: string): string | undefined { return this.o.host.runsElsewhere(id) ? this.o.host.get(id)?.computer : undefined; }

  /** The same for a coding session and a bot's agent alone, whose acts are done where it is kept; undefined too where no environment can be asked. */
  acts(id: string): string | undefined { return this.asks && AGENTS.has(this.o.host.get(id)?.kind) ? this.keeper(id) : undefined; }

  /** The other environment that runs the bots now, for a bot's conversation; undefined where it runs here. */
  botAt(id: string): string | undefined { const v = this.o.host.get(id); return this.asks && v?.kind === "bot" && this.o.host.runsNowHere?.(id) === false ? (v.bot === undefined ? undefined : this.o.botOn?.(v.bot)) ?? v.computer : undefined; }

  /** The same by the bot's own name, for what is made there for it. */
  runsBot(bot: string): string | undefined { const at = this.o.botOn?.(bot)?.toLowerCase(); return at === undefined ? undefined : this.others().find((c) => c.toLowerCase() === at); }

  async settled(id: string): Promise<void> { await this.o.settled?.(id); }
  opened(id: string): void { this.o.opened?.(id); }

  /** Conversations on their way because somebody opened them. One counts as here a moment before it can be read, so another reader waits for it too. */
  readonly #coming = new Map<string, Promise<void>>();
  /** Before the person reads a session: a conversation that is only listed here comes first. Its environment away, what is here is read (`copy`
   *  says so). */
  whole(id: string): Promise<void> {
    const going = this.#coming.get(id);
    if (going !== undefined) return going;
    const coming = this.#bring(id).finally(() => { this.#coming.delete(id); });
    this.#coming.set(id, coming);
    return coming;
  }
  async #bring(id: string): Promise<void> {
    const computer = this.o.fetch !== undefined && this.o.host.get(id)?.listed === true ? this.keeper(id) : undefined;
    if (computer === undefined) return;
    try { await this.o.fetch!(computer, id); this.#wanted.delete(id); } catch (err) {
      this.#wanted.add(id);
      this.o.log?.(`[sessions] the conversation of ${id} on ${computer} didn't come: ${err instanceof Error ? err.message.slice(0, 200) : "?"}`);
    }
  }
  /** What a reader of a session is told once it was asked for (`whole`): undefined for one kept here, and for one whose conversation is here and
   *  whose environment can be asked, so that the copy follows it. */
  copy(id: string): ReadCopy | undefined {
    const computer = this.keeper(id);
    if (computer === undefined) return undefined;
    const absent = this.o.host.get(id)?.listed === true, up = this.linked(computer), at = this.o.seenAt?.(computer);
    return up && !absent ? undefined : { computer, up, out: this.out(computer), ...(absent ? { absent } : {}), ...(at === undefined ? {} : { at }) };
  }
  /** The person opens a session of `computer`'s from a list of that environment's own (a project's sessions, a routine's runs): one that isn't
   *  listed here yet is waited for a moment, and its conversation comes. */
  async open(computer: string, id: string): Promise<void> {
    const { host } = this.o;
    if (!(await listedHere(host, id, this.o.waitMs))) throw new ContractError("not_found", `That session can't be opened from here now. Open it on ${computer}.`);
    if (host.get(id)?.listed !== true || this.o.fetch === undefined) return;
    // (Pressed there, so that it can't come is said there.)
    try { await this.o.fetch(computer, id); } catch { throw new ContractError("computer_offline", awayWords(computer, { out: this.o.out, there: "this session is there" }), { about: "environment" }); }
  }
  /** Opened while their environment was away. */
  readonly #wanted = new Set<string>();

  /** A link to `computer` is up: what was opened meanwhile comes now, and whoever has it open sees it come. */
  up(computer: string): void {
    for (const id of [...this.#wanted]) {
      if (this.o.host.get(id)?.listed !== true) this.#wanted.delete(id);
      else if (this.keeper(id)?.toLowerCase() === computer.toLowerCase()) void this.whole(id);
    }
  }

  /** Asks `computer` about a session it keeps. */
  async ask(computer: string, call: ThereCall, params: Record<string, unknown>): Promise<unknown> {
    if (this.o.ask === undefined) throw new ContractError("refused", `This environment has no way to ask ${computer}.`);
    return this.o.ask(computer, call, params);
  }

  /** The act done on `computer`, or a sentence saying it can't be reached. */
  act(computer: string, act: KeptAct, thing = "session"): Promise<unknown> {
    const lost = (err: unknown): boolean => err instanceof ContractError && err.code === "computer_offline";
    const flown = (err: unknown): boolean => (err as ContractError).detail?.["lostInFlight"] === true;
    // An answer that was lost is asked for once more: it may be done. (Where the second try never leaves, the first one's mark stands.)
    let gone = false;
    return this.ask(computer, "session.act", act).catch((err: unknown) => { if (act.once !== undefined && lost(err)) { gone = flown(err); return this.ask(computer, "session.act", act); } throw err; })
      .catch((err: unknown) => {
        if (!lost(err)) throw err;
        const away = awayError(computer, { out: this.o.out, ...(thing === "environment" ? { about: thing } : { there: `this ${thing} is there` }) });
        // Lost with the call in flight: it may be done there, and whoever says what happened has to know.
        throw gone || flown(err) ? new ContractError(away.code, away.message, { ...away.detail, lostInFlight: true }) : away;
      });
  }

  /** What the engine itself asks there as the person, by the same way; `older`: how one whose MOSS knows no such call is asked. */
  carry(computer: string, method: string, params: Record<string, unknown>, older: () => Promise<unknown>, thing = "environment"): Promise<unknown> {
    return this.act(computer, { method, params }, thing).catch((err: unknown) => { if (err instanceof OlderPlace) return older(); throw err; });
  }

  /** The person's message to a session `computer` runs. `person`: they wrote it here themselves (`KeptAct.person`). */
  send(computer: string, id: string, input: Omit<UserInput, "from">, message: UserMessageInput, person?: true): Promise<{ seq: number }> { return this.o.send(computer, id, input, message, person); }

  /** A picture kept beside the session there; its place there. */
  async picture(computer: string, p: { id: string; mediaType: StageImageMediaType; dataBase64: string }): Promise<string> {
    return (await this.carry(computer, SESSIONS_METHODS.sessionStageImage.name, p, () => this.ask(computer, "picture.put", p), "session") as { path: string }).path;
  }

  /** A file that lies here, taken to the session there; its place there. */
  file(computer: string, id: string, file: { path: string; name: string }): Promise<string> {
    return putThere((p: PutFile) => this.carry(computer, SESSIONS_METHODS.sessionPutFile.name, p, () => this.ask(computer, "file.put", p), "session") as Promise<{ upload: string; path?: string }>, id, file);
  }

  /** What `computer` says of a file the session's conversation names. */
  askFile(computer: string, q: FileAsk): Promise<unknown> { return this.ask(computer, "session.file", q); }

  /** What `computer` says of the outputs of sessions it keeps (sessions/library/). */
  made(computer: string, q: Record<string, unknown>): Promise<unknown> { return this.ask(computer, "session.made", q); }

  /** A session `computer` keeps, deleted there; the person was asked here (deletion/session-rpc.ts). */
  async delete(computer: string, id: string): Promise<void> { await this.carry(computer, SESSIONS_METHODS.sessionDelete.name, { id }, () => this.ask(computer, "session.delete", { id }), "session"); }
}

/** What another environment tells of a list it is asked for: that it changed, as the event a window here reads it again by. */
export const ListChanged = z.object({ type: z.enum(["routines_changed", "code_routines_changed", "projects_changed"]), bot: z.string().max(128).optional() });
export type ListChanged = z.infer<typeof ListChanged>;

/** What was done here once under an act's own id, and its answer, for one that asks again, also while it is being done. (What outlives this engine is
 *  what was made: a session has its id from the act's, `startedId`, agents/manager.ts.) */
class DoneOnce {
  readonly #done = new Map<string, Promise<unknown>>();
  run(id: string | undefined, act: () => Promise<unknown>): Promise<unknown> {
    if (id === undefined) return act();
    const had = this.#done.get(id);
    if (had !== undefined) return had;
    const doing = act();
    this.#done.set(id, doing);
    doing.catch(() => {});
    while (this.#done.size > 200) this.#done.delete(this.#done.keys().next().value!);
    return doing;
  }
}

const DONE = new WeakMap<object, DoneOnce>();
/** One of it for each environment's sessions. */
const doneOnce = (host: object): DoneOnce => { let d = DONE.get(host); if (d === undefined) DONE.set(host, d = new DoneOnce()); return d; };

const ORDER = new WeakMap<object, InOrder>();
const orderOf = (host: object): InOrder => { let l = ORDER.get(host); if (l === undefined) ORDER.set(host, l = new InOrder()); return l; };

/** The keeper's side: the act on this computer's own method. */
export async function actHere(o: { host: Pick<DurableSessionHost, "get" | "keptHere"> & Partial<Pick<DurableSessionHost, "runsNowHere" | "unsure">>; method(name: string): MethodHandler | undefined; /** This environment, and its level now. */ self?: () => { name: string; level: string }; /** This environment's record of one of the person's devices (the group's, links/one-group.ts). */ record?(device: string): Pick<DeviceRecord, "kind" | "publicKey" | "answerKey" | "revokedAt"> | undefined }, raw: unknown, device?: string): Promise<unknown> {
  const { method, params, phone, by, once, startedBy, named, sent, window, pages, person } = KeptAct.parse(raw);
  const self = o.self?.();
  // A phone is judged here as if it were linked here: as itself, by every handler's own rule for it. Every phone of the person's is known on every
  // environment (links/one-group.ts): nothing is taken from one that isn't, or that isn't named.
  let as: Caller = { kind: "user", client: "app" };
  if (phone === true || by !== undefined) {
    const known = by === undefined ? undefined : o.record?.(by.device);
    if (by === undefined || known?.kind !== "phone" || known.revokedAt !== undefined) throw new ContractError("refused", `${self?.name ?? "That environment"} doesn't have this phone among your devices, so it takes nothing from it.`);
    as = { kind: "user", client: by.client, device: by.device };
  }
  // (A project is its main session.)
  const lives = carried(method), one = lives !== undefined && lives.all === undefined && (lives.of === "session" || lives.of === "project"), id = one ? params[lives.key!] : undefined;
  if (lives === undefined || (one && typeof id !== "string")) throw new ContractError("invalid", NOT_CARRIED);
  if (lives.writes === true && self?.level === "read-only") throw new ContractError("refused", `${self.name} is set to read only, so nothing is changed there from another environment.`);
  if (typeof id === "string" && lives.left !== true && lives.first === undefined && (lives.bot === true ? o.host.get(id)?.kind !== "bot" || o.host.runsNowHere?.(id) === false : (lives.chats === true ? o.host.get(id) === undefined : !AGENTS.has(o.host.get(id)?.kind)) || !o.host.keptHere(id))) throw o.host.get(id) === undefined ? missing(o.host, id, `That ${lives.of} isn't here.`) : new ContractError("not_found", `That ${lives.of} isn't here.`);
  // What a phone can't press at the environment it is paired with, it can't press through it either.
  if (phone === true && MOSS_METHODS.get(method)?.roles.includes("remote") !== true) throw new ContractError("refused", phoneLacks(method) ?? "This is done on an environment.");
  if (lives.paired !== undefined) requirePairedPhone(as, (id) => mayStartSessions(o.record?.(id)), lives.paired);
  const run = o.method(method);
  // (Still starting: asked again until it is up, `AnyPlace.ask`; an older one takes it as one that can't be reached yet.)
  if (run === undefined) throw new ContractError("computer_offline", "This environment isn't ready yet. Try again in a moment.", { reason: "starting" });
  try {
    // (In the order they came, as those pressed here: links/in-order.ts.)
    const at = standing(method, params);
    const act = (goes?: Goes): Promise<unknown> => doneOnce(o.host).run(once, async () => { const doing = run(params, {
      caller: as, ...(device === undefined ? {} : { from: { device, ...(phone === true ? { phone: true as const } : {}) } }),
      ...(startedBy === undefined ? {} : { by: startedBy }), ...(named === undefined ? {} : { named }), ...(once === undefined ? {} : { once }), ...(sent === undefined ? {} : { sent }), ...(window === undefined ? {} : { window }), ...(pages === undefined ? {} : { pages }), ...(person === undefined ? {} : { person }),
      ...(goes === undefined || at?.says !== true ? {} : { stands: goes.stands }),
    }); goes?.begun(); return doing; });
    return await (at === undefined ? act() : orderOf(o.host).run(at, act));
  } catch (err) {
    if (!(err instanceof MethodError)) throw err;
    const code = err.data?.["code"], about = err.data?.["about"];
    // An internal one with no contract's code is what a handler threw. It stands as this environment's refusal (`one-door.ts`
    // answers from what it knows on any other code), and `said: ""`: none of it is MOSS's to repeat. What the error already
    // carries for whoever says it comes with it: MOSS's own words (`said`), and that the call had gone out (`lostInFlight`).
    const said = code === undefined && err.code === ERR.INTERNAL ? "" : err.data?.["said"];
    const detail = { ...(typeof about === "string" ? { about } : {}), ...(typeof said === "string" ? { said } : {}), ...(err.data?.["lostInFlight"] === true ? { lostInFlight: true } : {}) };
    throw new ContractError((CONTRACT_ERROR_CODES as readonly unknown[]).includes(code) ? (code as ContractErrorCode) : "refused", err.message, Object.keys(detail).length === 0 ? undefined : detail);
  }
}

const At = z.number().finite().nonnegative();
const Told = z.object({
  id: SessionId,
  inputHint: HandedMetaShape.shape.inputHint,
  title: z.string().max(400).optional(), titleBy: z.enum(["user", "spawn", "engine"]).optional(), pinned: z.boolean().optional(), label: z.string().max(200).optional(), under: SessionId.nullable().optional(), transcript: z.enum(["short", "all"]).optional(), pins: z.array(z.number().int().nonnegative()).max(50).optional(), seen: z.number().int().nonnegative().optional(), archived: z.boolean().optional(), archivedWhy: z.string().max(300).optional(),
  at: z.object({ title: At.optional(), pinned: At.optional(), archived: At.optional(), transcript: At.optional(), pins: At.optional(), label: At.optional(), under: At.optional() }),
  settings: z.object({ model: z.string().max(256).optional(), effort: z.string().max(128).optional(), level: z.string().max(32).optional(), awake: z.literal(true).optional(), project: z.object({ id: SessionId, name: z.string().max(400) }).nullable().optional() }).optional(),
});
/** Sessions told in one call. */
const TOLD_MAX = 100;
export const ToldSessions = z.object({ sessions: z.array(Told).max(TOLD_MAX) });

/** Sessions listed in one call, and how many ids one environment names as all it keeps. */
const OFFER_MAX = 50, ALL_MAX = 20_000;
export const Offered = z.object({
  sessions: z.array(z.object({ view: SessionView, meta: HandedMetaShape })).max(OFFER_MAX),
  /** Which of this keeper's session copies went away, including ones opened on the other environment. */
  removed: z.array(SessionId).max(TOLD_MAX).optional(),
  /** With the last of them after a link came up: every session this environment keeps. What another lists of it beside these is gone. */
  all: z.array(SessionId).max(ALL_MAX).optional(),
});
/** Changes of the same moment go in one call. */
const OFFER_SOON_MS = 300;

/** The list: every coding session and every bot's agent this environment keeps is listed on the person's others under it, older ones and archived
 *  ones too, and what they keep is listed here. The conversation isn't in it: that comes when the session is first opened. */
export class SessionLists {
  readonly #withdrawn = new Set<string>();
  readonly #said = new Map<string, string>();
  readonly #due = new Set<string>();
  /** Environments whose MOSS knows no such list: asked again at their next link. */
  readonly #older = new Set<string>();
  /** Environments that didn't take what they were last told (one that is still starting answers its link before it can): told all of it again
   *  when they say what they keep themselves, which is as they are ready, or with the next change here. */
  readonly #missed = new Set<string>();
  /** What was told last of copies that can't be read here now, by session: taken once they can be. */
  readonly #untaken = new Map<string, { view: SessionView; meta: HandedMeta; computer: string }>();
  readonly #off: Unsubscribe;
  #soon: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  constructor(private readonly o: {
    host: Pick<DurableSessionHost, "get" | "list" | "watch" | "keptHere" | "toList" | "listAs" | "listNoMore" | "withdrawCopies"> & Partial<Pick<DurableSessionHost, "wholeList" | "unsure">>;
    removed?(id: string): void;
    up(): readonly string[]; offer(computer: string, p: z.input<typeof Offered>): Promise<unknown>;
    /** The person deleted it here: it isn't listed again. */ deleted?(id: string): boolean;
    /** Everything a link that has come up is told, for one that missed it; without it, the list alone. */ again?(computer: string): void;
    log?(line: string): void; soonMs?: number;
  }) {
    this.#off = o.host.watch((v) => {
      if (this.#closed || !this.#mine(v)) return;
      const { updatedAt, ...rest } = v;
      const now = JSON.stringify([rest, Math.floor(updatedAt / 60_000)]);
      if (this.#said.get(v.id) === now) return;
      this.#said.set(v.id, now);
      this.#due.add(v.id);
      this.#soon ??= setTimeout(() => { this.#soon = undefined; const ids = [...this.#due]; this.#due.clear(); for (const c of o.up()) if (this.#missed.has(c.toLowerCase())) this.#again(c); else if (!this.#older.has(c.toLowerCase())) void this.#send(c, ids); }, o.soonMs ?? OFFER_SOON_MS);
    });
  }

  #mine(v: SessionView): boolean { return listed(v) && this.o.host.keptHere(v.id); }

  /** Use the authenticated list channel. Only the authoritative keeper announces a withdrawal. */
  withdraw(ids: readonly string[]): void {
    for (const id of ids) { this.#withdrawn.add(id); this.#due.delete(id); this.#said.delete(id); }
    for (const computer of this.o.up()) void this.#withdraw(computer, ids);
  }

  async #withdraw(computer: string, ids: readonly string[]): Promise<void> {
    for (let i = 0; !this.#closed && i < ids.length; i += TOLD_MAX) {
      try { await this.o.offer(computer, { sessions: [], removed: ids.slice(i, i + TOLD_MAX) }); }
      catch { this.#missed.add(computer.toLowerCase()); return; }
    }
  }

  /** A link to `computer` is up: it is told of all this environment keeps, and lets go of what isn't here any more. While some of its sessions can't be
   *  read the list isn't the whole one, and goes without `all`: nothing is let go of by it. It is told again once they can be (daemon-parts.ts). */
  up(computer: string): Promise<void> {
    this.#takeLeft();
    this.#older.delete(computer.toLowerCase());
    this.#missed.delete(computer.toLowerCase());
    return this.#send(computer, this.o.host.list().filter((v) => this.#mine(v)).map((v) => v.id), true)
      .then(() => this.#withdraw(computer, [...this.#withdrawn]));
  }

  #takeLeft(): void {
    for (const [id, { view, meta, computer }] of [...this.#untaken]) if (this.o.host.unsure?.(id) !== true) { this.#untaken.delete(id); this.#take(view, meta, computer); }
  }

  /** One row of another environment's. One that isn't taken keeps none of the others from it: why, or undefined. */
  #take(view: SessionView, meta: HandedMeta, computer: string): unknown {
    try { this.o.host.listAs(view, meta, computer); this.#untaken.delete(view.id); return undefined; } catch (err) {
      this.o.log?.(`sessions: ${view.id} of ${computer} isn't listed now: ${err instanceof Error ? err.message : String(err)}`);
      if (this.o.host.unsure?.(view.id) !== true) return err;
      this.#untaken.set(view.id, { view, meta, computer });
      return undefined;
    }
  }

  #again(computer: string): void {
    if (this.o.again !== undefined) this.o.again(computer); else void this.up(computer);
  }

  async #send(computer: string, ids: readonly string[], all = false): Promise<void> {
    const known = ids.filter((id) => { const v = this.o.host.get(id); return v !== undefined && this.#mine(v); });
    for (let i = 0; !this.#closed && (i < known.length || (all && i === 0)); i += OFFER_MAX) {
      const last = i + OFFER_MAX >= known.length;
      try { await this.o.offer(computer, { sessions: known.slice(i, i + OFFER_MAX).map((id) => this.o.host.toList(id)), ...(all && last && known.length <= ALL_MAX && this.o.host.wholeList?.() !== false ? { all: known } : {}) }); } catch (err) {
        if (err instanceof OlderPlace) this.#older.add(computer.toLowerCase()); else this.#missed.add(computer.toLowerCase());
        this.o.log?.(`sessions: ${computer} doesn't list this environment's sessions yet: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }
  }

  /** What `computer` keeps, as it says. */
  hear(computer: string, raw: unknown): { ok: true } {
    const { sessions, all, removed } = Offered.parse(raw);
    let failed: unknown;
    for (const { view, meta } of sessions) {
      if (!listed(view) || view.computer.toLowerCase() !== computer.toLowerCase() || this.o.deleted?.(view.id) === true) continue;
      failed = this.#take(view, meta as HandedMeta, computer) ?? failed;
    }
    for (const id of removed ?? []) this.#untaken.delete(id);
    if (removed?.length) for (const id of this.o.host.withdrawCopies(computer, removed)) this.o.removed?.(id);
    if (all !== undefined) for (const [id, u] of [...this.#untaken]) if (u.computer.toLowerCase() === computer.toLowerCase() && !all.includes(id)) this.#untaken.delete(id);
    if (all !== undefined) for (const id of this.o.host.listNoMore(computer, new Set(all))) this.o.removed?.(id);
    if (all !== undefined && this.#missed.has(computer.toLowerCase())) this.#again(computer);
    // (One that couldn't be written: it is told of all again.)
    if (failed !== undefined) throw failed;
    return { ok: true };
  }

  close(): void { this.#closed = true; clearTimeout(this.#soon); this.#off(); }
}

type ToldHost = Pick<DurableSessionHost, "list" | "watch" | "handed" | "keptHere" | "told" | "hearTold">;

/** Both sides of what is told. */
export class KeptTold {
  readonly #said = new Map<string, string>();
  readonly #due = new Set<string>();
  readonly #off: Unsubscribe;
  #soon = false;
  #closed = false;

  constructor(private readonly o: { host: ToldHost; /** The person's other environments whose link is up. */ up(): readonly string[]; tell(computer: string, sessions: ToldSession[]): Promise<unknown>; log?(line: string): void }) {
    this.#off = o.host.watch((v) => {
      if (this.#closed || o.host.handed(v.id) === undefined) return;
      const now = JSON.stringify(o.host.told(v.id));
      if (this.#said.get(v.id) === now) return;
      this.#said.set(v.id, now);
      this.#due.add(v.id);
      if (this.#soon) return;
      this.#soon = true;
      queueMicrotask(() => { this.#soon = false; const ids = [...this.#due]; this.#due.clear(); for (const c of o.up()) void this.#send(c, ids); });
    });
  }

  /** A link to `computer` is up: each hears what the other changed meanwhile. */
  up(computer: string): Promise<void> { return this.#send(computer, this.o.host.list().map((v) => v.id)); }

  close(): void { this.#closed = true; this.#off(); }

  async #send(computer: string, ids: readonly string[]): Promise<void> {
    const same = (a: string) => a.toLowerCase() === computer.toLowerCase();
    // What this computer keeps, to any that has its copy; a copy's name, pin and archive to its keeper alone.
    const all = ids.flatMap((id) => { const k = this.o.host.handed(id); return k !== undefined && (this.o.host.keptHere(id) || same(k.by)) ? [this.o.host.told(id)] : []; });
    for (let i = 0; i < all.length && !this.#closed; i += TOLD_MAX) {
      // Away or older: it is told when its link is up again.
      try { await this.o.tell(computer, all.slice(i, i + TOLD_MAX)); } catch (err) { this.o.log?.(`sessions: ${computer} wasn't told of a change yet: ${err instanceof Error ? err.message : String(err)}`); return; }
    }
  }

  /** What `computer` told. */
  hear(computer: string, raw: unknown): { ok: true } {
    for (const t of ToldSessions.parse(raw).sessions) this.o.host.hearTold(t as ToldSession, computer);
    return { ok: true };
  }
}
