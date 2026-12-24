// What the person does here with a coding session that another of their computers keeps (it moved there): their stop, model, level,
// answer and the like are done on that computer, and what the session is called and set to is the same on both.
//
// * **Here or there** (`KeptThere`): the one part that knows which of the person's environments keeps a session, and takes what the person does
//   with it there: an act, a message, a picture, a file, a question about a file. Every door of theirs asks it, a phone's too.
// * **Acts** (`carried`, the protocol's lives.ts, through links/one-door.ts): the person's own call, already checked here as theirs, runs on the keeper's own method, with that
//   computer's checks. A plugin's or a bot's call never crosses. That computer away, the person is told so in a sentence.
// * **Told**: the keeper's settings reach the others as they change and when a link comes up. Name, pin and archive are changed on
//   whichever computer the person is at, reachable or not, and go both ways: each with its time, the last change wins.
import { z } from "zod";
import { carried, DeviceId, MOSS_METHODS, SESSIONS_METHODS, SessionId, SessionView, type Caller, type UserMessageInput } from "@waifucave/moss-protocol";
import { CONTRACT_ERROR_CODES, ContractError, type ContractErrorCode, type Unsubscribe } from "../contracts/common";
import { MethodError, type MethodHandler } from "../rpc/handler";
import { composerModes, type ComposerOffersDeps } from "./composer-offers";
import type { DurableSessionHost, HandedMeta, ToldSession } from "./durable-host";
import { besideCall, isBesideCall, type Besides } from "../agents/beside";
import { Meta as HandedMetaShape } from "../agents/hand-over";
import { NOT_CARRIED, OlderPlace } from "../agents/older-place";
import { putThere, type PutFile } from "../agents/sent-files";
import type { StageImageMediaType } from "../agent/stage-image";
import type { DeviceRecord } from "../contracts/device-registry";
import type { UserInput } from "../contracts/session-host";
import type { FileAsk } from "./named-files";
import { isMoveCall, moveCall, type SessionMoves } from "../agents/moves";

const M = SESSIONS_METHODS;
/** One act for the keeper. `phone`: it came from the person's phone (`by`: which one), which may do there what it may do at the environment it is
 *  linked to, judged by the keeper's own record of that phone. */
export const KeptAct = z.object({ method: z.string().max(64), params: z.record(z.string(), z.unknown()), phone: z.literal(true).optional(), by: z.object({ device: DeviceId, client: z.enum(["ios", "android", "web"]) }).optional() });
export type KeptAct = z.infer<typeof KeptAct>;

/** A session that has just begun there is listed here a moment later. */
const LIST_WAIT_MS = 3_000;
const awayWords = (computer: string, thing: string): string => `${computer} can't be reached now${thing === "environment" ? "" : `, and this ${thing} is there`}. Try again when it is back.`;

/** What the keeper of a session is asked over the link (`agents/places.ts`). */
export type ThereCall = "session.act" | "session.file" | "session.made" | "session.delete" | "picture.put" | "file.put";

export interface KeptThereOptions {
  host: Pick<DurableSessionHost, "get" | "runsElsewhere" | "watch">;
  /** How long a session that isn't listed yet is waited for. */
  waitMs?: number;
  /** Asks another of the person's environments (`AnyPlace.ask`). Without it nothing but a message goes there. */
  ask?(computer: string, call: ThereCall, params: Record<string, unknown>): Promise<unknown>;
  /** The person's message, taken to the environment that runs the session (`BotService.sendUserToSession`). */
  send(computer: string, id: string, input: Omit<UserInput, "from">, message: UserMessageInput): Promise<{ seq: number }>;
  /** Waits out the moment in which a session is handed over to the environment that runs it (`SessionMoves.settled`). */
  settled?(id: string): Promise<void>;
  /** The person opened a session (`SessionMoves.opened`). */
  opened?(id: string): void;
  /** Brings the conversation of a session that is only listed here from `computer`, which keeps it (`SessionRecordSync.fetch`). */
  fetch?(computer: string, id: string): Promise<void>;
  /** The person's other environments, by name, and whether one's link is up. */
  others?(): string[];
  up?(computer: string): boolean;
  log?(line: string): void;
}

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

  /** The other environment that keeps and runs this session; undefined for one kept here. */
  keeper(id: string): string | undefined { return this.o.host.runsElsewhere(id) ? this.o.host.get(id)?.computer : undefined; }

  /** The same for a coding session alone, whose acts are done where it is kept; undefined too where no environment can be asked. */
  acts(id: string): string | undefined { return this.asks && this.o.host.get(id)?.kind === "coding" ? this.keeper(id) : undefined; }

  async settled(id: string): Promise<void> { await this.o.settled?.(id); }
  opened(id: string): void { this.o.opened?.(id); }

  /** Before the person reads a session: a conversation that is only listed here comes first. Its environment away, what is here is read. */
  async whole(id: string): Promise<void> {
    const computer = this.o.fetch !== undefined && this.o.host.get(id)?.listed === true ? this.keeper(id) : undefined;
    if (computer === undefined) return;
    try { await this.o.fetch!(computer, id); this.#wanted.delete(id); } catch (err) {
      this.#wanted.add(id);
      this.o.log?.(`[sessions] the conversation of ${id} on ${computer} didn't come: ${err instanceof Error ? err.message.slice(0, 200) : "?"}`);
    }
  }
  /** The person opens a session of `computer`'s from a list of that environment's own (a project's sessions, a routine's runs): one that isn't
   *  listed here yet is waited for a moment, and its conversation comes. */
  async open(computer: string, id: string): Promise<void> {
    const { host } = this.o;
    if (!(await listedHere(host, id, this.o.waitMs))) throw new ContractError("not_found", `That session can't be opened from here now. Open it on ${computer}.`);
    if (host.get(id)?.listed !== true || this.o.fetch === undefined) return;
    // (Pressed there, so that it can't come is said there.)
    try { await this.o.fetch(computer, id); } catch { throw new ContractError("computer_offline", `${computer} can't be reached now.`, { about: "environment" }); }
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
    return this.ask(computer, "session.act", act).catch((err: unknown) => { throw err instanceof ContractError && err.code === "computer_offline" ? new ContractError("computer_offline", awayWords(computer, thing)) : err; });
  }

  /** The person's message to a session `computer` runs. */
  send(computer: string, id: string, input: Omit<UserInput, "from">, message: UserMessageInput): Promise<{ seq: number }> { return this.o.send(computer, id, input, message); }

  /** A picture kept beside the session there; its place there. */
  async picture(computer: string, p: { id: string; mediaType: StageImageMediaType; dataBase64: string }): Promise<string> { return (await this.ask(computer, "picture.put", p) as { path: string }).path; }

  /** A file that lies here, taken to the session there; its place there. */
  file(computer: string, id: string, file: { path: string; name: string }): Promise<string> {
    return putThere((p: PutFile) => this.ask(computer, "file.put", p) as Promise<{ upload: string; path?: string }>, id, file);
  }

  /** What `computer` says of a file the session's conversation names. */
  askFile(computer: string, q: FileAsk): Promise<unknown> { return this.ask(computer, "session.file", q); }

  /** What `computer` says of the outputs of sessions it keeps (sessions/library/). */
  made(computer: string, q: Record<string, unknown>): Promise<unknown> { return this.ask(computer, "session.made", q); }

  /** A session `computer` keeps, deleted there; the person was asked here (deletion/session-rpc.ts). */
  async delete(computer: string, id: string): Promise<void> { await this.ask(computer, "session.delete", { id }); }
}

/** What another environment tells of a list it is asked for: that it changed, as the event a window here reads it again by. */
export const ListChanged = z.object({ type: z.enum(["routines_changed", "code_routines_changed", "projects_changed"]), bot: z.string().max(128).optional() });
export type ListChanged = z.infer<typeof ListChanged>;

/** The keeper's side: the act on this computer's own method. */
export async function actHere(o: { host: Pick<DurableSessionHost, "get" | "keptHere">; method(name: string): MethodHandler | undefined; models?: ComposerOffersDeps["models"]; moves?: () => SessionMoves | undefined; besides?: () => Besides | undefined; /** This environment, and its level now. */ self?: () => { name: string; level: string }; /** This environment's record of one of the person's devices (the group's, links/one-group.ts). */ record?(device: string): Pick<DeviceRecord, "kind" | "revokedAt"> | undefined }, raw: unknown, device?: string): Promise<unknown> {
  const { method, params, phone, by } = KeptAct.parse(raw);
  const self = o.self?.();
  // A phone this environment knows is judged here as if it were linked here: as itself, by every handler's own rule for it. (One it doesn't know yet, by
  // what was already asked of it where it is linked and by the two rules below.)
  const known = by === undefined ? undefined : o.record?.(by.device);
  if (known !== undefined && (known.kind !== "phone" || known.revokedAt !== undefined)) throw new ContractError("refused", `This phone isn't one of your devices any more, so ${self?.name ?? "that environment"} takes nothing from it.`);
  // Its move, on from here: asked about to its end, when another computer keeps it.
  if (isMoveCall(method)) {
    const moves = o.moves?.();
    if (moves === undefined) throw new ContractError("refused", "This environment isn't ready yet. Try again in a moment.");
    return moveCall(moves, method, params);
  }
  // (A phone branches in one way only: a chat's message written anew.)
  if (phone === true && method === M.sessionBranch.name && typeof params["instead"] !== "number") throw new ContractError("refused", "A new session from an answer is made at one of your computers.");
  if (isBesideCall(method)) {
    const besides = o.besides?.();
    if (besides === undefined) throw new ContractError("refused", "This environment isn't ready yet. Try again in a moment.");
    return besideCall(besides, method, params);
  }
  // (A project is its main session.)
  const lives = carried(method), one = lives !== undefined && lives.all === undefined && (lives.of === "session" || lives.of === "project"), id = one ? params[lives.key] : undefined;
  if (lives === undefined || (one && typeof id !== "string")) throw new ContractError("invalid", NOT_CARRIED);
  if (lives.writes === true && self?.level === "read-only") throw new ContractError("refused", `${self.name} is set to read only, so nothing is changed there from another environment.`);
  if (typeof id === "string" && (o.host.get(id)?.kind !== "coding" || !o.host.keptHere(id))) throw new ContractError("not_found", `That ${lives.of} isn't here.`);
  // What a phone can't press at the environment it is paired with, it can't press through it either.
  if (phone === true && MOSS_METHODS.get(method)?.roles.includes("remote") !== true) throw new ContractError("refused", "This is done on a computer.");
  const as: Caller = by !== undefined && known !== undefined ? { kind: "user", client: by.client, device: by.device } : { kind: "user", client: "app" };
  const modes = typeof id === "string" && phone === true && known === undefined && o.models !== undefined ? composerModes((await o.models(id)).options) : [];
  if (phone === true && known === undefined && method === M.sessionSetConfig.name && !modes.some((m) => m.option === params["option"] && m.id === params["value"])) throw new ContractError("refused", "this mode isn't offered");
  const run = o.method(method);
  // (Still starting: as one that can't be reached yet.)
  if (run === undefined) throw new ContractError("computer_offline", "This environment isn't ready yet. Try again in a moment.");
  try {
    const out = await run(params, { caller: as, ...(device === undefined ? {} : { from: { device, ...(phone === true ? { phone: true as const } : {}) } }) });
    return method === M.sessionComposerOffers.name && modes.length > 0 ? { ...(out as object), modes } : out;
  } catch (err) {
    if (!(err instanceof MethodError)) throw err;
    const code = err.data?.["code"];
    throw new ContractError((CONTRACT_ERROR_CODES as readonly unknown[]).includes(code) ? (code as ContractErrorCode) : "refused", err.message);
  }
}

const At = z.number().finite().nonnegative();
const Told = z.object({
  id: SessionId,
  title: z.string().max(400).optional(), titleBy: z.enum(["user", "spawn", "engine"]).optional(), pinned: z.boolean().optional(), label: z.string().max(200).optional(), transcript: z.enum(["short", "all"]).optional(), pins: z.array(z.number().int().nonnegative()).max(50).optional(), seen: z.number().int().nonnegative().optional(), archived: z.boolean().optional(), archivedWhy: z.string().max(300).optional(),
  at: z.object({ title: At.optional(), pinned: At.optional(), archived: At.optional(), transcript: At.optional(), pins: At.optional(), label: At.optional() }),
  settings: z.object({ model: z.string().max(256).optional(), effort: z.string().max(128).optional(), level: z.string().max(32).optional(), awake: z.literal(true).optional(), project: z.object({ id: SessionId, name: z.string().max(400) }).nullable().optional() }).optional(),
});
/** Sessions told in one call. */
const TOLD_MAX = 100;
export const ToldSessions = z.object({ sessions: z.array(Told).max(TOLD_MAX) });

/** Sessions listed in one call, and how many ids one environment names as all it keeps. */
const OFFER_MAX = 50, ALL_MAX = 20_000;
export const Offered = z.object({
  sessions: z.array(z.object({ view: SessionView, meta: HandedMetaShape })).max(OFFER_MAX),
  /** With the last of them after a link came up: every session this environment keeps. What another lists of it beside these is gone. */
  all: z.array(SessionId).max(ALL_MAX).optional(),
});
/** Changes of the same moment go in one call. */
const OFFER_SOON_MS = 300;

/** The list: every coding session this environment keeps is listed on the person's others under it, older ones and archived ones too, and
 *  what they keep is listed here. The conversation isn't in it: that comes when the session is first opened. A bot's agents' sessions stay
 *  where their bot is. */
export class SessionLists {
  readonly #said = new Map<string, string>();
  readonly #due = new Set<string>();
  /** Environments whose MOSS knows no such list: asked again at their next link. */
  readonly #older = new Set<string>();
  /** Environments that didn't take what they were last told (one that is still starting answers its link before it can): told all of it again
   *  when they say what they keep themselves, which is as they are ready, or with the next change here. */
  readonly #missed = new Set<string>();
  readonly #off: Unsubscribe;
  #soon: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  constructor(private readonly o: {
    host: Pick<DurableSessionHost, "get" | "list" | "watch" | "keptHere" | "toList" | "listAs" | "listNoMore">;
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

  #mine(v: SessionView): boolean { return v.kind === "coding" && v.bot === undefined && this.o.host.keptHere(v.id); }

  /** A link to `computer` is up: it is told of all this environment keeps, and lets go of what isn't here any more. */
  up(computer: string): Promise<void> {
    this.#older.delete(computer.toLowerCase());
    this.#missed.delete(computer.toLowerCase());
    return this.#send(computer, this.o.host.list().filter((v) => this.#mine(v)).map((v) => v.id), true);
  }

  #again(computer: string): void {
    if (this.o.again !== undefined) this.o.again(computer); else void this.up(computer);
  }

  async #send(computer: string, ids: readonly string[], all = false): Promise<void> {
    const known = ids.filter((id) => { const v = this.o.host.get(id); return v !== undefined && this.#mine(v); });
    for (let i = 0; !this.#closed && (i < known.length || (all && i === 0)); i += OFFER_MAX) {
      const last = i + OFFER_MAX >= known.length;
      try { await this.o.offer(computer, { sessions: known.slice(i, i + OFFER_MAX).map((id) => this.o.host.toList(id)), ...(all && last && known.length <= ALL_MAX ? { all: known } : {}) }); } catch (err) {
        if (err instanceof OlderPlace) this.#older.add(computer.toLowerCase()); else this.#missed.add(computer.toLowerCase());
        this.o.log?.(`sessions: ${computer} doesn't list this environment's sessions yet: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }
  }

  /** What `computer` keeps, as it says. */
  hear(computer: string, raw: unknown): { ok: true } {
    const { sessions, all } = Offered.parse(raw);
    for (const { view, meta } of sessions) {
      if (view.kind !== "coding" || view.bot !== undefined || view.computer.toLowerCase() !== computer.toLowerCase() || this.o.deleted?.(view.id) === true) continue;
      this.o.host.listAs(view, meta as HandedMeta, computer);
    }
    if (all !== undefined) this.o.host.listNoMore(computer, new Set(all));
    if (all !== undefined && this.#missed.has(computer.toLowerCase())) this.#again(computer);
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

  constructor(private readonly o: { host: ToldHost; /** The person's other computers whose link is up. */ up(): readonly string[]; tell(computer: string, sessions: ToldSession[]): Promise<unknown>; log?(line: string): void }) {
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
