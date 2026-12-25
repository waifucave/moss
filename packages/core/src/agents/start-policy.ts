// How a bot's `Agent` call is judged before anything starts, for bot-check's `agentStart` (the controller's ruling of
// 2026-11-11, with the owner's word of 2026-12-10 in place of its "a card at each start, no always"):
//
// * **MOSS's own sandboxed coding agents** (`moss`, `moss-code`; `AgentManager.isContainedBackend`: the reserved id
//   resolves to that backend, installed, its own, tested and sandboxed) start with no card, at every level. The start
//   itself does nothing: the child's every act asks at its bot's level (a routine's raised level included), its
//   commands ask on a card while the bot's do, its commands write temp alone, and the MOSS home and the user's secret
//   places are out of its reach (the manager). At read-only it runs read-only.
// * **Any other backend** (a coding agent outside MOSS's sandbox: Codex, Claude Code, Grok, a plugin's backend, one
//   not admitted here) follows the level, as the bot's other acts do: at fully automatic it starts with no card; below
//   it one card asks, naming the backend and showing the whole task as the agent gets it, and offers "Always allow"
//   for this bot and this backend (the answer is kept for that pair, never for a task's words), after which that bot's
//   later starts of that backend raise no card; read-only refuses it. The start is the one card: the manager asks
//   nothing more for a bot's start (the person's OK of an unsandboxed program is for a start the person makes
//   themselves), and says in a notice that the agent is not held to read rules. A definition's words count in the
//   task: an edited definition takes its plugin out of action until the user OKs it again, so the text the card
//   showed is the text that runs.
// * **Who may start what, by the turn's origin:** an outside backend only in a turn the user's own message started (any
//   other origin is refused at once, no card: no one asked for it, and a bot can bring those turns about itself);
//   MOSS's own from the user's turn, an agent's report (`task-notification`) or a routine's run, never from a
//   plugin's, a peer's, another bot's or an agent's message.
// * **How many agents a bot may have** (the owner's word, 2026-12-22): one number, "Agents per bot" (settings.ts
//   `agentsPerBotFrom`, read at each start), counts for a bot's agents running at once, for its starts in one turn and for a
//   routine's whole run; between two of the user's messages it is four times that, across the bot's conversation and every turn
//   its agents' reports start (one count per root conversation, reset only by a turn the user's message starts, as `SeenUrls`). A
//   start past it is refused at once, with no card and nothing kept to start later. Only a start that ran counts: one that
//   failed before its agent came up is given back (`settled`).
// * **Checked before any card** (`start-check.ts`; the owner's word, 2026-12-22): the agent, the model, the environment and the folder
//   there, so a card is only for a start that can work. A task too long for a card to show whole (`AGENT_TASK_CARD_MAX`) is
//   refused by the approval check where a card would show it, never at fully automatic.
// * **One yes for one wish** (`AgentStarts.covered`): when the start the person allowed on its card failed by itself, the same bot's
//   next try in the same turn raises no card while it is no wider than what they allowed: the same agent, the same environment,
//   the same task word for word, and the same folder or the bot's own work folder. The effort may differ, and so may the model,
//   except where the start uses a key MOSS holds: then another model is another wish. The level and every check above still
//   stand, and a start that ran uses the yes up.
// * **One card says all of it** (the controller, 2026-12-22): the start's card names the model where one was named and, where the
//   start uses a key MOSS holds for the person (`storedKeyOf`: MOSS's own agents only), that key; the yes on it is for that model
//   and key in this one start (`keyShown`), and keeps nothing. A start with no card (the level, a kept rule, MOSS's own sandboxed
//   agents) asks for the key alone, as the provider check always has (`bots/provider-consent.ts`).
// * **One level:** an agent's own tools have no `Agent` (the in-process and moss-code tool lists, the bridge's tools),
//   and only a bot's session is offered it.
import type { TurnOrigin } from "@waifucave/moss-protocol";
import type { AgentStartClass } from "../approvals/bot-check";
import type { BotSessionContext } from "../bots/service";
import { listedModelName } from "../approvals/title-name";
import { RESERVED_BACKEND_IDS } from "./plugin-backends";
import { callRefusal, checkAgentStart, modelName, splitWorker, type CheckedStart, type StartCheckOptions } from "./start-check";
import { environmentOf } from "../tree/environment-names";
import { agentTaskText, type AgentDefinitionView } from "./tools";
import { checkHeldStart } from "./held-tools";
import { AGENTS_PER_BOT_DEFAULT, AGENTS_PER_BOT_TITLE } from "../settings";

/** How many of the user's messages' worth of starts a conversation has between two of them. */
export const STARTS_PER_MESSAGE_FACTOR = 4;
/** The limits "Agents per bot" sets. */
export const agentLimits = (perBot: number): { running: number; turn: number; routineRun: number; userMessage: number } =>
  ({ running: perBot, turn: perBot, routineRun: perBot, userMessage: perBot * STARTS_PER_MESSAGE_FACTOR });
export { AGENT_TASK_CARD_MAX } from "../approvals/bot-check";

/** What a start's card said yes to: the agent, the environment, the whole task and (never shown) its folder. `key`: the model, where
 *  the card also said it runs with a key MOSS holds. */
export interface AgentWish { backend: string; computer: string; text: string; root: string; key?: string }

/** The starts' budgets: each session's this turn, and each root conversation's since the user last spoke (or, for a
 *  routine's run, in the whole run). */
export class AgentStarts {
  readonly #turn = new Map<string, number>();
  readonly #root = new Map<string, number>();
  /** Starts taken and not yet settled, by session, and how many of them the host doesn't list yet. */
  readonly #pending = new Map<string, number>();
  readonly #unlisted = new Map<string, number>();
  /** What the person allowed on a card in this turn, by session; `open` once that start failed by itself. */
  readonly #wishes = new Map<string, (AgentWish & { open: boolean })[]>();
  readonly #perBot: () => number;
  readonly #rootOf: (sessionId: string) => string | undefined;

  /** `rootOf`: the conversation a session's starts are charged to (`budgetRootOf`, as `SeenUrls`); undefined when it
   *  can't be known, and then nothing starts. `perBot`: the "Agents per bot" setting now. */
  constructor(o: { rootOf?: (sessionId: string) => string | undefined; perBot?: () => number } = {}) {
    this.#rootOf = o.rootOf ?? ((id) => id);
    this.#perBot = o.perBot ?? (() => AGENTS_PER_BOT_DEFAULT);
  }

  get limits(): ReturnType<typeof agentLimits> {
    return agentLimits(this.#perBot());
  }

  /** Starts of `session` allowed that the host's list of agents doesn't have yet. */
  unlisted(session: string): number {
    return this.#unlisted.get(session) ?? 0;
  }

  /** One of them is open: the host lists it from now on. */
  opened(session: string): void {
    this.#unlisted.set(session, Math.max(0, this.unlisted(session) - 1));
  }

  /** The person allowed this start on its card. */
  allowed(session: string, wish: AgentWish): void {
    const held = (this.#wishes.get(session) ?? []).filter((w) => !sameWish(w, wish));
    this.#wishes.set(session, [...held, { ...wish, open: false }]);
  }

  /** Whether the person's yes to an earlier try of this turn, which failed by itself, covers this one (`own`: its folder is the
   *  bot's own work folder). Covering it takes the yes, until this try fails by itself too. */
  covered(session: string, wish: AgentWish, own: boolean): boolean {
    const w = (this.#wishes.get(session) ?? []).find((x) => x.open && sameWish(x, wish) && (own || x.root === wish.root));
    if (w === undefined) return false;
    w.open = false;
    return true;
  }

  /** Whether the card the person said yes to for this start named its model with the key it uses (`wish.key`). */
  keyShown(session: string, wish: Omit<AgentWish, "root">): boolean {
    return wish.key !== undefined && (this.#wishes.get(session) ?? []).some((w) => !w.open && sameWish(w, wish));
  }

  /** How a start that was taken ended: `ran`, its agent came up; else it is given back, and unless that was the person's own act
   *  (`theirs`) their yes to it stands for the next try. `unopened`: it never got as far as being listed. */
  settled(session: string, wish: Omit<AgentWish, "root">, end: { ran: boolean; theirs?: boolean; unopened?: boolean }): void {
    const pending = this.#pending.get(session) ?? 0;
    if (pending === 0) return; // a turn that has passed: its count is gone
    this.#pending.set(session, pending - 1);
    if (end.unopened === true) this.opened(session);
    if (end.ran || end.theirs === true) {
      this.#wishes.set(session, (this.#wishes.get(session) ?? []).filter((w) => !sameWish(w, wish)));
    } else {
      for (const w of this.#wishes.get(session) ?? []) if (sameWish(w, wish)) w.open = true;
    }
    if (end.ran) return;
    this.#turn.set(session, Math.max(0, (this.#turn.get(session) ?? 0) - 1));
    const root = this.#rootOfSafe(session);
    if (root !== undefined) this.#root.set(root, Math.max(0, (this.#root.get(root) ?? 0) - 1));
  }

  /** A new turn of `session`, started from `origin`: its turn count starts again; only the user's own message starts
   *  its root's count again, or a routine's turn its own run's (a run begins). A root this daemon hasn't seen either
   *  of since it started counts as spent (`take`): after a restart, an agent's report arriving with nobody there
   *  starts nothing until the person writes. */
  turnStarted(session: string, origin: TurnOrigin | undefined, sideThread = false): void {
    this.#turn.delete(session);
    this.#pending.delete(session);
    this.#unlisted.delete(session);
    this.#wishes.delete(session);
    if (origin !== "user" && origin !== "routine") return;
    const root = this.#rootOfSafe(session);
    if (root === undefined) return;
    // A routine's turn begins its own run only (a side thread, its own root): it never refreshes a bot's conversation.
    if (origin === "routine" && (!sideThread || root !== session)) return;
    this.#root.set(root, 0);
  }

  #rootOfSafe(session: string): string | undefined {
    try { return this.#rootOf(session); } catch { return undefined; }
  }

  /** Whether one more start for `session` would be taken, without taking it (a card is raised only for a start the
   *  budgets still allow; the start is taken once it really goes ahead). */
  check(session: string, routine: boolean): { ok: true } | { ok: false; why: string } {
    return this.#judge(session, routine);
  }

  /** One more start for `session`, or why not. `routine`: the session is a routine's run (its own budget). */
  take(session: string, routine: boolean): { ok: true } | { ok: false; why: string } {
    const v = this.#judge(session, routine);
    if (!v.ok) return v;
    const root = this.#rootOfSafe(session)!;
    this.#turn.set(session, (this.#turn.get(session) ?? 0) + 1);
    this.#root.set(root, (this.#root.get(root) ?? 0) + 1);
    this.#pending.set(session, (this.#pending.get(session) ?? 0) + 1);
    this.#unlisted.set(session, this.unlisted(session) + 1);
    return { ok: true };
  }

  #judge(session: string, routine: boolean): { ok: true } | { ok: false; why: string } {
    const root = this.#rootOfSafe(session);
    if (root === undefined) return { ok: false, why: "its conversation can't be told apart, so nothing is started from it" };
    const { turn, routineRun, userMessage } = this.limits;
    const inTurn = this.#turn.get(session) ?? 0;
    const sinceUser = this.#root.get(root);
    if (sinceUser === undefined) {
      return { ok: false, why: routine ? "this routine's run began before MOSS last started, so it starts no more agents" : "MOSS started again since the person last wrote here, so no agent starts until they do" };
    }
    if (inTurn >= turn) return { ok: false, why: `${inTurn} of ${turn} agents started in this turn; go on with those, or ${RAISE_IT}` };
    const limit = routine ? routineRun : userMessage;
    if (sinceUser >= limit) {
      return { ok: false, why: routine ? `${sinceUser} of ${limit} agents started in this routine's run; ${RAISE_IT}` : `${sinceUser} of ${limit} agents started since the person last wrote; ask them before starting more, or ${RAISE_IT}` };
    }
    return { ok: true };
  }
}

const sameWish = (a: Omit<AgentWish, "root">, b: Omit<AgentWish, "root">): boolean => a.backend === b.backend && a.computer === b.computer && a.text === b.text && a.key === b.key;
const RAISE_IT = `the person can raise "${AGENTS_PER_BOT_TITLE}" in Settings`;

export interface AgentStartPolicyOptions {
  /** Whether `backend` is one of MOSS's own sandboxed agents here (`AgentManager.isContainedBackend`). */
  contained(backend: string): Promise<boolean>;
  /** The backends offered on this computer, by id. */
  backends(): readonly string[];
  /** A backend's name where a sentence of the engine's may carry it (`trustedTitleName`); undefined: it is named by its id. */
  name?: (backend: string) => string | undefined;
  /** A plugin's agent definition by Glossary's name, for the session. */
  definition?: (ctx: BotSessionContext, name: string) => AgentDefinitionView | undefined;
  starts: AgentStarts;
  /** The titles of `bot`'s agents that run now (not finished, stopped or failed), all backends together. */
  running(bot: string): readonly string[];
  /** The environment and the folder a start gets there (`AgentManager.lookAtStart`), and the models an agent offers there. */
  look?: StartCheckOptions["look"];
  modelsOf?: StartCheckOptions["modelsOf"];
  /** The bot's own model now, as the tool reads it (`AgentToolOptions.botModel`). */
  botModel?: (ctx: BotSessionContext) => string | undefined;
  /** A provider's name where a sentence of the engine's may carry it; undefined: it is said by its id. */
  providerName?: (provider: string) => string | undefined;
}

/** The model a start's card shows: named in the sentence only from the agent's own list, and only where the agent itself is
 *  (`listedModelName`); any other is said by its id. */
function shownModel(place: CheckedStart, trusted: boolean, providerName: AgentStartPolicyOptions["providerName"]): Extract<AgentStartClass, { kind: "card" }>["model"] {
  const runs = place.runs;
  if (runs === undefined || (place.model === undefined && place.key === undefined)) return undefined;
  const name = trusted && runs.row !== undefined ? listedModelName(runs.row.id, modelName(runs.row)) : undefined;
  const provider = place.key === undefined ? undefined : providerName?.(place.key);
  return {
    id: runs.model, ...(name === undefined ? {} : { name }), ...(runs.taken === true ? { taken: true as const } : {}),
    ...(place.key === undefined ? {} : { key: { provider: place.key, ...(provider === undefined ? {} : { name: provider }) } }),
  };
}

/** The turns a contained start may come from: the user's, an agent's report, a routine's run. */
const CONTAINED_ORIGINS: ReadonlySet<TurnOrigin> = new Set(["user", "task-notification", "routine"]);

export function agentStartPolicy(o: AgentStartPolicyOptions): (ctx: BotSessionContext, input: Record<string, unknown>, origin: TurnOrigin) => Promise<AgentStartClass> {
  return async (ctx, input, origin) => {
    const refused = (message: string): AgentStartClass => ({ kind: "refused", message });
    // A limit is told to the bot, with what it can do.
    const full = (why: string): AgentStartClass => refused(`Not started: ${why}.`);
    if (ctx.kind !== "bot" && ctx.kind !== "side-thread") return refused("Agent was refused: only a bot's own conversation starts agents, never an agent");
    // The agent is `worker`'s part before its first "/" (`splitWorker`); its model is the tool's to check.
    const backend = typeof input.worker === "string" ? splitWorker(input.worker).agent : "";
    const brief = typeof input.prompt === "string" ? input.prompt : "";
    if (backend === "" || !o.backends().includes(backend)) return refused(`Agent was refused: no agent backend ${backend.slice(0, 64) || "was named"} here (${o.backends().join(", ") || "none"})`);
    const named = typeof input.agent === "string" ? input.agent : undefined;
    const def = named === undefined ? undefined : o.definition?.(ctx, named);
    if (named !== undefined && def === undefined) return refused(`Agent was refused: no agent definition ${named.slice(0, 120)} (Glossary lists them as <plugin>:<id>)`);
    const unreadable = callRefusal(input);
    if (unreadable !== undefined) return refused(`Not started: ${unreadable}.`);
    const held = (elsewhere?: string): AgentStartClass | undefined => { try { checkHeldStart(def?.held, { backend, ...(elsewhere === undefined ? {} : { elsewhere }) }); return undefined; } catch (err) { return refused(`Not started: ${(err as Error).message}`); } };
    const kept = held();
    if (kept !== undefined) return kept;
    const contained = await o.contained(backend);
    if (contained && !CONTAINED_ORIGINS.has(origin)) return refused(`Agent was refused: an agent starts only from the person's message, an agent's report or a routine's run, not from a ${origin} message`);
    if (!contained && (origin !== "user" || ctx.kind !== "bot")) {
      return refused(`Agent was refused: ${backend} runs outside MOSS's sandbox, so it starts only when the person's own message asks for it; only MOSS's own agents (moss, moss-code) start from here`);
    }
    const text = def === undefined ? brief : agentTaskText(def, brief);
    const side = ctx.kind === "side-thread";
    const running = o.running(ctx.botId);
    const limit = o.starts.limits.running;
    const tooMany = (now: number): AgentStartClass => {
      const names = running.slice(0, 20).map((t) => t.replace(/\s+/g, " ").trim().slice(0, 60)).filter((t) => t !== "").join(", ");
      const said = `${now} of ${limit} agents are running${names === "" ? "" : ` (${names})`}`;
      return refused(`Not started: ${said}. Wait for one to finish (its report comes to you) or stop one with TaskStop, or ${RAISE_IT}.`);
    };
    if (running.length >= limit) return tooMany(running.length);
    const budget = o.starts.check(ctx.sessionId, side);
    if (!budget.ok) return full(budget.why);
    // Those allowed a moment ago and not up yet count too (several calls in one round).
    const atOnce = running.length + o.starts.unlisted(ctx.sessionId);
    if (atOnce >= limit) return tooMany(atOnce);
    let place: CheckedStart;
    const { computer: _older, ...asked } = input, where = environmentOf(input);
    try {
      place = await checkAgentStart({
        worker: input.worker as string, ...(typeof input.root === "string" && input.root.trim() !== "" ? { root: input.root } : {}),
        ...(where === undefined ? {} : { computer: where }), ...(typeof input.effort === "string" && input.effort !== "" ? { effort: input.effort } : {}),
      }, { bot: ctx.botId, ...(o.look === undefined ? {} : { look: o.look }), ...(o.modelsOf === undefined ? {} : { modelsOf: o.modelsOf }), ...(o.botModel === undefined ? {} : { botModel: () => o.botModel!(ctx) }) });
    } catch (err) {
      return refused(`Not started: ${err instanceof Error ? err.message : String(err)}.`);
    }
    const computer = place.computer === "" ? ctx.computer : place.computer;
    const there = computer === ctx.computer ? undefined : held(computer);
    if (there !== undefined) return there;
    // The call as it was checked is the call that runs.
    const call = { ...asked, worker: place.worker, root: place.root, ...(place.computer === "" ? (where === undefined ? {} : { environment_id: where }) : { environment_id: place.computer }) };
    const wish: AgentWish = { backend, computer, text, root: place.root, ...(place.key === undefined ? {} : { key: place.runs!.model }) };
    const take = (): string | undefined => {
      const took = o.starts.take(ctx.sessionId, side);
      return took.ok ? undefined : `Not started: ${took.why}.`;
    };
    // An outside agent's start is taken from the budgets by the approval check only once it is allowed: a declined start never uses one up.
    if (!contained) {
      const shown = o.name?.(backend);
      const model = shownModel(place, shown !== undefined || RESERVED_BACKEND_IDS.has(backend), o.providerName);
      return {
        kind: "card", backend, ...(shown === undefined ? {} : { name: shown }), ...(model === undefined ? {} : { model }), text, computer, call, take,
        covered: () => o.starts.covered(ctx.sessionId, wish, place.own === true), allowed: () => o.starts.allowed(ctx.sessionId, wish),
      };
    }
    const took = o.starts.take(ctx.sessionId, side);
    return took.ok ? { kind: "contained", call } : full(took.why);
  };
}
