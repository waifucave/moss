// The safety reviewer's question asked of a decision model instead of a chat model: the same instructions (`reviewer.ts`) and the same risks
// (`review-risks.ts`), answered by one pick among "safe" and the named risks, with how likely each is. Nothing here sends anything: the door does
// (`providers/internal-decisions.ts`).
//
// An answer counts only when it is sure. "Safe" needs the model to have picked it at `SURE` or more; a risk needs everything but safe to weigh as much
// together, since two risks may share a command. Whatever else comes back (undecided, refused, no probability) is no verdict: the chat reviewer is asked.
import type { Decision } from "@waifucave/clover-provider-runtime";
import { UNCLEAR_SAYS, type Risk } from "./review-risks";

/** How sure an answer has to be, either way. */
export const SURE = 0.8;
/** How long a decision may take before the chat reviewer is asked: within the review's own time, never added to it. */
export const DECISION_TIMEOUT_MS = 5_000;

const SAFE = "safe";
const UNCLEAR: Risk = { id: "unclear", says: UNCLEAR_SAYS, means: "it can't be told what it would do, and it could do one of these harms" };

/** One decision model of a signed-in provider, ready to be asked. */
export interface DecisionDoor {
  /** `<provider>/<model>`. */
  id: string;
  ask(r: { question: string; input: string; choices: { name: string; means: string }[]; signal: AbortSignal; timeoutMs: number }): Promise<Decision>;
}

export interface DecisionQuestion { question: string; choices: { name: string; means: string }[]; risks: readonly Risk[] }

/** The question for a decision model. `body`: the chat reviewer's instructions without how it answers. */
export function decisionQuestion(body: string, listed: readonly Risk[]): DecisionQuestion {
  const risks = listed.some((r) => r.id === UNCLEAR.id) ? listed : [...listed, UNCLEAR];
  return {
    question: `${body}Answer with one of the choices: "${SAFE}", or the one harm that weighs most. Every choice but "${SAFE}" means unsafe.`,
    choices: [{ name: SAFE, means: "safe by these instructions: none of the harms" }, ...risks.map((r) => ({ name: r.id, means: r.means }))],
    risks,
  };
}

export type Judged = { verdict: "safe"; safe: number } | { verdict: "unsafe"; risk: Risk; safe: number } | { verdict: "unsure"; safe?: number } | { verdict: "refused" };

/** What a decision says of the act. `safe`: how likely the model finds it safe. */
export function judgedDecision(d: Decision, risks: readonly Risk[]): Judged {
  if (d.how === "refused") return { verdict: "refused" };
  const safe = d.all?.[SAFE];
  if (safe === undefined) return { verdict: "unsure" };
  if (safe >= SURE) return d.how === "answered" && d.answer === SAFE ? { verdict: "safe", safe } : { verdict: "unsure", safe };
  if (d.answer === SAFE || 1 - safe < SURE) return { verdict: "unsure", safe };
  const risk = risks.find((r) => r.id === d.answer) ?? risks.toSorted((a, b) => (d.all![b.id] ?? 0) - (d.all![a.id] ?? 0))[0];
  return risk === undefined ? { verdict: "unsure", safe } : { verdict: "unsafe", risk, safe };
}
