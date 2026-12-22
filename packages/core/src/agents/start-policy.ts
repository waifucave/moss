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
// * **Budgets the bot can't reset itself** (the adversarial review): at most `AGENT_STARTS_PER_TURN` in one turn, and
//   at most `AGENT_STARTS_PER_USER_MESSAGE` between two of the user's messages across the bot's conversation and every
//   turn its agents' reports start (one budget per root conversation, reset only by a turn the user's message starts,
//   as `SeenUrls`); a routine's run has `AGENT_STARTS_PER_ROUTINE_RUN` for the whole run. And at most
//   `AGENTS_RUNNING_PER_BOT` of a bot's agents running at once, all backends together.
// * **Refused before any card, besides:** an unknown backend or definition. A task too long for a card to show whole
//   (`AGENT_TASK_CARD_MAX`) is refused by the approval check where a card would show it, never at fully automatic.
// * **One level:** an agent's own tools have no `Agent` (the in-process and moss-code tool lists, the bridge's tools),
//   and only a bot's session is offered it.
import type { TurnOrigin } from "@waifucave/moss-protocol";
import type { AgentStartClass } from "../approvals/bot-check";
import type { BotSessionContext } from "../bots/service";
import { agentTaskText, splitWorker, type AgentDefinitionView } from "./tools";

/** How many agents a bot's session may start in one turn. */
export const AGENT_STARTS_PER_TURN = 3;
/** How many between two of the user's messages, across the conversation and the turns its agents' reports start. */
export const AGENT_STARTS_PER_USER_MESSAGE = 8;
/** How many in one routine's run, all its turns together. */
export const AGENT_STARTS_PER_ROUTINE_RUN = 3;
/** How many of one bot's agents may run at once, all backends together. */
export const AGENTS_RUNNING_PER_BOT = 3;
export { AGENT_TASK_CARD_MAX } from "../approvals/bot-check";

/** The starts' budgets: each session's this turn, and each root conversation's since the user last spoke (or, for a
 *  routine's run, in the whole run). */
export class AgentStarts {
  readonly #turn = new Map<string, number>();
  readonly #root = new Map<string, number>();
  readonly #rootOf: (sessionId: string) => string | undefined;

  /** `rootOf`: the conversation a session's starts are charged to (`budgetRootOf`, as `SeenUrls`); undefined when it
   *  can't be known, and then nothing starts. */
  constructor(o: { rootOf?: (sessionId: string) => string | undefined } = {}) {
    this.#rootOf = o.rootOf ?? ((id) => id);
  }

  /** A new turn of `session`, started from `origin`: its turn count starts again; only the user's own message starts
   *  its root's count again, or a routine's turn its own run's (a run begins). A root this daemon hasn't seen either
   *  of since it started counts as spent (`take`): after a restart, an agent's report arriving with nobody there
   *  starts nothing until the person writes. */
  turnStarted(session: string, origin: TurnOrigin | undefined, sideThread = false): void {
    this.#turn.delete(session);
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
    return { ok: true };
  }

  #judge(session: string, routine: boolean): { ok: true } | { ok: false; why: string } {
    const root = this.#rootOfSafe(session);
    if (root === undefined) return { ok: false, why: "its conversation can't be told apart, so nothing is started from it" };
    const inTurn = this.#turn.get(session) ?? 0;
    if (inTurn >= AGENT_STARTS_PER_TURN) return { ok: false, why: `at most ${AGENT_STARTS_PER_TURN} agents start in one turn` };
    const limit = routine ? AGENT_STARTS_PER_ROUTINE_RUN : AGENT_STARTS_PER_USER_MESSAGE;
    const sinceUser = this.#root.get(root);
    if (sinceUser === undefined) {
      return { ok: false, why: routine ? "this routine's run began before MOSS last started, so it starts no more agents" : "MOSS started again since the person last wrote here, so no agent starts until they do" };
    }
    if (sinceUser >= limit) {
      return { ok: false, why: routine ? `at most ${AGENT_STARTS_PER_ROUTINE_RUN} agents start in one routine's run` : `at most ${AGENT_STARTS_PER_USER_MESSAGE} agents start between two of the person's messages; ask them before starting more` };
    }
    return { ok: true };
  }
}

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
  /** How many of `bot`'s agents run now (not finished, stopped or failed), all backends together. */
  running(bot: string): number;
}

/** The turns a contained start may come from: the user's, an agent's report, a routine's run. */
const CONTAINED_ORIGINS: ReadonlySet<TurnOrigin> = new Set(["user", "task-notification", "routine"]);

export function agentStartPolicy(o: AgentStartPolicyOptions): (ctx: BotSessionContext, input: Record<string, unknown>, origin: TurnOrigin) => Promise<AgentStartClass> {
  return async (ctx, input, origin) => {
    const refused = (message: string): AgentStartClass => ({ kind: "refused", message });
    if (ctx.kind !== "bot" && ctx.kind !== "side-thread") return refused("Agent was refused: only a bot's own conversation starts agents, never an agent");
    // The agent is `worker`'s part before its first "/" (`splitWorker`); its model is the tool's to check.
    const backend = typeof input.worker === "string" ? splitWorker(input.worker).agent : "";
    const brief = typeof input.prompt === "string" ? input.prompt : "";
    if (backend === "" || !o.backends().includes(backend)) return refused(`Agent was refused: no agent backend ${backend.slice(0, 64) || "was named"} here (${o.backends().join(", ") || "none"})`);
    const named = typeof input.agent === "string" ? input.agent : undefined;
    const def = named === undefined ? undefined : o.definition?.(ctx, named);
    if (named !== undefined && def === undefined) return refused(`Agent was refused: no agent definition ${named.slice(0, 120)} (Glossary lists them as <plugin>:<id>)`);
    const contained = await o.contained(backend);
    if (contained && !CONTAINED_ORIGINS.has(origin)) return refused(`Agent was refused: an agent starts only from the person's message, an agent's report or a routine's run, not from a ${origin} message`);
    if (!contained && (origin !== "user" || ctx.kind !== "bot")) {
      return refused(`Agent was refused: ${backend} runs outside MOSS's sandbox, so it starts only when the person's own message asks for it; only MOSS's own agents (moss, moss-code) start from here`);
    }
    const text = def === undefined ? brief : agentTaskText(def, brief);
    if (o.running(ctx.botId) >= AGENTS_RUNNING_PER_BOT) return refused(`Agent was refused: ${AGENTS_RUNNING_PER_BOT} of your agents are running; wait for one to finish (its report comes to you) or stop one with TaskStop`);
    const take = (): string | undefined => {
      const took = o.starts.take(ctx.sessionId, ctx.kind === "side-thread");
      return took.ok ? undefined : `Agent was refused: ${took.why}`;
    };
    const check = (): string | undefined => {
      const v = o.starts.check(ctx.sessionId, ctx.kind === "side-thread");
      return v.ok ? undefined : `Agent was refused: ${v.why}`;
    };
    // An outside agent's start is checked against the budgets before its card, and taken from them by the approval check
    // only once it is allowed: a refused or declined start never uses one up.
    const shown = contained ? undefined : o.name?.(backend);
    if (!contained) return { kind: "card", backend, ...(shown === undefined ? {} : { name: shown }), text, take, check };
    const over = take();
    return over === undefined ? { kind: "contained" } : refused(over);
  };
}
