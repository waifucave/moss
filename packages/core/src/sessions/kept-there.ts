// What the person does here with a coding session that another of their computers keeps (it moved there): their stop, model, level,
// answer and the like are done on that computer, and what the session is called and set to is the same on both.
//
// * **Here or there** (`KeptThere`): the one part that knows which of the person's environments keeps a session, and takes what the person does
//   with it there: an act, a message, a picture, a file, a question about a file. Every door of theirs asks it, a phone's too.
// * **Acts** (`KEPT_ACTS`): the person's own call, already checked here as theirs, runs on the keeper's own method, with that
//   computer's checks. A plugin's or a bot's call never crosses. That computer away, the person is told so in a sentence.
// * **Told**: the keeper's settings reach the others as they change and when a link comes up. Name, pin and archive are changed on
//   whichever computer the person is at, reachable or not, and go both ways: each with its time, the last change wins.
import { z } from "zod";
import { SESSIONS_METHODS, SessionId, type UserMessageInput } from "@waifucave/moss-protocol";
import { CONTRACT_ERROR_CODES, ContractError, type ContractErrorCode, type Unsubscribe } from "../contracts/common";
import { MethodError, type MethodHandler } from "../rpc/handler";
import { composerModes, type ComposerOffersDeps } from "./composer-offers";
import type { DurableSessionHost, ToldSession } from "./durable-host";
import { besideCall, isBesideCall, type Besides } from "../agents/beside";
import { putThere, type PutFile } from "../agents/sent-files";
import type { StageImageMediaType } from "../agent/stage-image";
import type { UserInput } from "../contracts/session-host";
import type { FileAsk } from "./named-files";
import { isMoveCall, moveCall, type SessionMoves } from "../agents/moves";

const M = SESSIONS_METHODS;
/** The calls that run where the session is kept, each with the name of its session's id. */
export const KEPT_ACTS: Readonly<Record<string, "id" | "session">> = {
  [M.sessionInterrupt.name]: "id", [M.sessionSetModel.name]: "id", [M.sessionSetLevel.name]: "id", [M.sessionSetConfig.name]: "id",
  [M.sessionCompact.name]: "id", [M.sessionAnswer.name]: "id", [M.sessionResend.name]: "session", [M.sessionComposerOffers.name]: "id", [M.modelsList.name]: "session",
  [M.sessionOffers.name]: "id", [M.sessionTakeBack.name]: "id", [M.sessionSendWaiting.name]: "id",
  [M.sessionAddFolder.name]: "id", [M.sessionRemoveFolder.name]: "id", [M.sessionSetStyle.name]: "id", [M.sessionSetCompactAt.name]: "id",
  [M.sessionKeepAwake.name]: "id", [M.sessionSetPlugin.name]: "id", [M.sessionConnectors.name]: "id", [M.sessionContext.name]: "id",
};
/** One act for the keeper. `phone`: it came from the person's phone, which may choose only what its composer offers. */
export const KeptAct = z.object({ method: z.string().max(64), params: z.record(z.string(), z.unknown()), phone: z.literal(true).optional() });
export type KeptAct = z.infer<typeof KeptAct>;

const awayWords = (computer: string): string => `${computer} can't be reached now, and this session is there. Try again when it is back.`;

/** What the keeper of a session is asked over the link (`agents/places.ts`). */
export type ThereCall = "session.act" | "session.file" | "session.made" | "session.delete" | "picture.put" | "file.put";

export interface KeptThereOptions {
  host: Pick<DurableSessionHost, "get" | "runsElsewhere">;
  /** Asks another of the person's environments (`AnyPlace.ask`). Without it nothing but a message goes there. */
  ask?(computer: string, call: ThereCall, params: Record<string, unknown>): Promise<unknown>;
  /** The person's message, taken to the environment that runs the session (`BotService.sendUserToSession`). */
  send(computer: string, id: string, input: Omit<UserInput, "from">, message: UserMessageInput): Promise<{ seq: number }>;
  /** Waits out the moment in which a session is handed over to the environment that runs it (`SessionMoves.settled`). */
  settled?(id: string): Promise<void>;
  /** The person opened a session (`SessionMoves.opened`). */
  opened?(id: string): void;
}

/** This side: which environment keeps a session, and what the person does with it, done there. */
export class KeptThere {
  constructor(private readonly o: KeptThereOptions) {}

  /** Whether another environment can be asked anything from here. */
  get asks(): boolean { return this.o.ask !== undefined; }

  /** The other environment that keeps and runs this session; undefined for one kept here. */
  keeper(id: string): string | undefined { return this.o.host.runsElsewhere(id) ? this.o.host.get(id)?.computer : undefined; }

  /** The same for a coding session alone, whose acts are done where it is kept; undefined too where no environment can be asked. */
  acts(id: string): string | undefined { return this.asks && this.o.host.get(id)?.kind === "coding" ? this.keeper(id) : undefined; }

  async settled(id: string): Promise<void> { await this.o.settled?.(id); }
  opened(id: string): void { this.o.opened?.(id); }

  async #ask(computer: string, call: ThereCall, params: Record<string, unknown>): Promise<unknown> {
    if (this.o.ask === undefined) throw new ContractError("refused", `This environment has no way to ask ${computer}.`);
    return this.o.ask(computer, call, params);
  }

  /** The act done on `computer`, or a sentence saying it can't be reached. */
  act(computer: string, act: KeptAct): Promise<unknown> {
    return this.#ask(computer, "session.act", act).catch((err: unknown) => { throw err instanceof ContractError && err.code === "computer_offline" ? new ContractError("computer_offline", awayWords(computer)) : err; });
  }

  /** The person's message to a session `computer` runs. */
  send(computer: string, id: string, input: Omit<UserInput, "from">, message: UserMessageInput): Promise<{ seq: number }> { return this.o.send(computer, id, input, message); }

  /** A picture kept beside the session there; its place there. */
  async picture(computer: string, p: { id: string; mediaType: StageImageMediaType; dataBase64: string }): Promise<string> { return (await this.#ask(computer, "picture.put", p) as { path: string }).path; }

  /** A file that lies here, taken to the session there; its place there. */
  file(computer: string, id: string, file: { path: string; name: string }): Promise<string> {
    return putThere((p: PutFile) => this.#ask(computer, "file.put", p) as Promise<{ upload: string; path?: string }>, id, file);
  }

  /** What `computer` says of a file the session's conversation names. */
  askFile(computer: string, q: FileAsk): Promise<unknown> { return this.#ask(computer, "session.file", q); }

  /** What `computer` says of the outputs of sessions it keeps (sessions/library/). */
  made(computer: string, q: Record<string, unknown>): Promise<unknown> { return this.#ask(computer, "session.made", q); }

  /** A session `computer` keeps, deleted there; the person was asked here (deletion/session-rpc.ts). */
  async delete(computer: string, id: string): Promise<void> { await this.#ask(computer, "session.delete", { id }); }
}

/** The keeper's side: the act on this computer's own method. */
export async function actHere(o: { host: Pick<DurableSessionHost, "get" | "keptHere">; methods: Readonly<Record<string, MethodHandler>>; models?: ComposerOffersDeps["models"]; moves?: () => SessionMoves | undefined; besides?: () => Besides | undefined }, raw: unknown): Promise<unknown> {
  const { method, params, phone } = KeptAct.parse(raw);
  // Its move, on from here: asked about to its end, when another computer keeps it.
  if (isMoveCall(method) && phone === undefined) {
    const moves = o.moves?.();
    if (moves === undefined) throw new ContractError("refused", "This environment isn't ready yet. Try again in a moment.");
    return moveCall(moves, method, params);
  }
  if (isBesideCall(method) && phone === undefined) {
    const besides = o.besides?.();
    if (besides === undefined) throw new ContractError("refused", "This environment isn't ready yet. Try again in a moment.");
    return besideCall(besides, method, params);
  }
  const key = Object.hasOwn(KEPT_ACTS, method) ? KEPT_ACTS[method]! : undefined;
  const id = key === undefined ? undefined : params[key];
  if (typeof id !== "string") throw new ContractError("invalid", "not something done to a session kept elsewhere");
  if (o.host.get(id)?.kind !== "coding" || !o.host.keptHere(id)) throw new ContractError("not_found", "That session isn't here.");
  if (method === M.modelsList.name) {
    if (o.models === undefined) throw new ContractError("refused", "This environment isn't ready yet. Try again in a moment.");
    return o.models(id);
  }
  const modes = phone === true && o.models !== undefined ? composerModes((await o.models(id)).options) : [];
  if (phone === true && method === M.sessionSetConfig.name && !modes.some((m) => m.option === params["option"] && m.id === params["value"])) throw new ContractError("refused", "this mode isn't offered");
  const run = o.methods[method];
  if (run === undefined) throw new ContractError("refused", "This environment isn't ready yet. Try again in a moment.");
  try {
    const out = await run(params, { caller: { kind: "user", client: "app" } });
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
  settings: z.object({ model: z.string().max(256).optional(), effort: z.string().max(128).optional(), level: z.string().max(32).optional(), awake: z.literal(true).optional() }).optional(),
});
/** Sessions told in one call. */
const TOLD_MAX = 100;
export const ToldSessions = z.object({ sessions: z.array(Told).max(TOLD_MAX) });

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
