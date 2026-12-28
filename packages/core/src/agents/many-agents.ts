// "Many agents" of a coding session (the owner's word, 2026-12-24): its agent splits a big task and lets many agents work on it at once, in
// a workflow of the runtime. The runtime asks before each of them starts (`Options.workflowAgents`), and this answers:
//
// * after 100 agents of one task the person is asked once whether it goes on;
// * once 90% of the current window of their plan is used no new one starts, those at work finish, and they are asked once;
// * where no plan is read (a key, a model of their own), they are asked at a number of tokens in its place, and again after as many more.
//
// Go on starts it, Stop ends the task without a failure (the runtime says how many ran). A question nobody can answer is a stop.

/** When the person is asked (the owner's word, 2026-12-24 and 25): the agents one task starts first; the tokens it uses first where no plan is read, and again
 *  after each as many more; and how full the current window of the plan is, in percent. */
export const MANY_ASK_AFTER = 100, MANY_TOKENS = 5_000_000, MANY_PLAN_PERCENT = 90;
/** What `session.setManyAgents` says of a session that can't. */
export const MANY_REFUSED = "This session's agent can't split its work among many agents.";
/** Tasks whose answers are kept: an old one's are gone with it. */
const RUNS_MAX = 50;

/** What the runtime asks about (`WorkflowAgentStart`), as far as this reads it. */
export interface ManyAgentStart { agentId: string; taskId: string; runId: string; workflow: string; label: string; started: number; running: number; spentTokens?: number }

export type ManyAsk = { why: "count"; started: number } | { why: "plan"; percent: number } | { why: "tokens"; tokens: number };

export interface ManyAgentsDeps {
  /** How full the current window of the plan the session's model runs on is, in percent; undefined: no plan is read. */
  planPercent(): Promise<number | undefined>;
  /** Asks the person; true: go on. */
  ask(about: ManyAsk, signal: AbortSignal): Promise<boolean>;
}

interface Run { counted: boolean; planned: boolean; /** What the session had used when the task began, and the use it asks at next. */ from?: number; next: number }

export class ManyAgents {
  readonly #runs = new Map<string, Run>();
  constructor(private readonly deps: ManyAgentsDeps) {}

  async may(agent: ManyAgentStart, signal: AbortSignal): Promise<"start" | "stop"> {
    let run = this.#runs.get(agent.runId);
    if (run === undefined) {
      this.#runs.set(agent.runId, (run = { counted: false, planned: false, next: MANY_TOKENS }));
      for (const id of this.#runs.keys()) { if (this.#runs.size <= RUNS_MAX) break; this.#runs.delete(id); }
    }
    if (agent.spentTokens !== undefined) run.from ??= agent.spentTokens;
    if (!run.counted && agent.started >= MANY_ASK_AFTER) {
      if (!(await this.#goOn({ why: "count", started: agent.started }, signal))) return "stop";
      run.counted = true;
    }
    const percent = await this.deps.planPercent().catch(() => undefined);
    if (percent !== undefined) {
      if (run.planned || percent < MANY_PLAN_PERCENT) return "start";
      if (!(await this.#goOn({ why: "plan", percent }, signal))) return "stop";
      run.planned = true;
      return "start";
    }
    const used = agent.spentTokens === undefined ? 0 : agent.spentTokens - (run.from ?? 0);
    if (used < run.next) return "start";
    if (!(await this.#goOn({ why: "tokens", tokens: used }, signal))) return "stop";
    run.next = used + MANY_TOKENS;
    return "start";
  }

  #goOn(about: ManyAsk, signal: AbortSignal): Promise<boolean> { return signal.aborted ? Promise.resolve(false) : this.deps.ask(about, signal).catch(() => false); }
}

/** The provider a model id's plan is read for, by the usage source that reads it; any other runs on a key or on a model of the person's own. */
const PLAN_OF_PROVIDER: ReadonlyMap<string, string> = new Map([["codex-oauth", "codex"]]);
export const planSourceOf = (model: string): string | undefined => PLAN_OF_PROVIDER.get(model.split("/")[0]!);

/** The fullest of a plan's windows that count for every model and are still good; undefined: none was read. */
export function fullestWindow(windows: readonly { usedPercent: number; scope?: string; stale: boolean }[]): number | undefined {
  const all = windows.filter((w) => !w.stale && w.scope === undefined).map((w) => w.usedPercent);
  return all.length === 0 ? undefined : Math.max(...all);
}

/** What the agent is told while it is on. `helpers`: with its ordinary helpers. */
export const manyWords = (atOnce: number, helpers: boolean): string => `# Many agents
The person turned on "Many agents" for this session. When a task is big and falls into parts that don't need each other, split it and let agents work on the parts at the same time, up to ${atOnce} at once${helpers
  ? ": send them off with the Agent tool, more of them as others finish"
  : ", with the Workflow tool"}. Give each one all it needs to know. Do a small task yourself, as always. Check what they bring before you say that it is done.`;

export const GO_ON = "Go on";
const STOP = "Stop";
/** The card's question. Whole numbers only: it stands on every device of the person. */
export function manyQuestion(about: ManyAsk): { questions: { question: string; header: string; multiSelect: false; options: { label: string; description: string }[] }[] } {
  const question = about.why === "count" ? `${about.started} agents have started on this task. Go on with more?`
    : about.why === "plan" ? `${Math.floor(about.percent)}% of your plan's current window is used. Start more agents?`
    : `This task has used about ${Math.round(about.tokens / 1_000_000)} million tokens so far. Start more agents?`;
  return { questions: [{ question, header: "Many agents", multiSelect: false, options: [
    { label: GO_ON, description: "" },
    { label: STOP, description: "Those at work finish. No new ones start." },
  ] }] };
}
