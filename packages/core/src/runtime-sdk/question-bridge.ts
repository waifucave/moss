import { z } from "zod";
import type { PermissionResult } from "@waifucave/clover-agent-sdk";
import { QUESTION_PLACEHOLDER_MAX, utf16, type NewSessionEvent, type Question } from "@waifucave/moss-protocol";
import type { QuestionBroker } from "../agent/questions";
import { NO_PARK_TIMEOUT_MS, type BridgeLogger } from "./bridge-common";

/** MOSS's built-in question tool. Pinned by the SDK surface map §5.6 (`canonicalName` /
 *  `advertisedName: "AskUserQuestion"`). */
export const ASK_USER_QUESTION_TOOL = "AskUserQuestion";

/**
 * **`AskUserQuestion`'s input schema, hard-coded (G-9).**
 *
 * The descriptor lives in the PRIVATE `winter-agent-runtime` package, so this shape is a repo fact
 * rather than a published type — SDK surface map §5.6 quotes it: `questions` (required, 1..4), each
 * `{ question: string; header: string (maxLength 12); options?: Array<{ label; description;
 * preview? }> (absent, 0, or 2..4); multiSelect?: boolean; placeholder?: string }`, plus `answers?`,
 * `annotations?` and `metadata?`.
 *
 * **Free-text questions (2026-10-20).** No options (absent or `[]`) is a question the user answers
 * by typing alone; a menu of 2–4 always gets a free-text box under it too. The typed text goes back
 * as the answer string exactly like a chosen label — the runtime reads an answer that is no label as
 * `otherResponse`. Exactly one option is still refused. `placeholder` is the box's hint: trimmed, a
 * blank one dropped, a long one CLAMPED to `QUESTION_PLACEHOLDER_MAX` (a hint is never worth refusing
 * the question over, and the wire schema refuses anything longer).
 *
 * Only `questions` is modelled: this schema's job is to VALIDATE, never to reshape. The answer is
 * returned as `{ ...input, answers }` off the ORIGINAL object, so `answers`/`annotations`/`metadata`
 * (and anything a later runtime adds) ride through untouched whether or not they appear here — the
 * "strip unknown keys" default can therefore never lose a field. `header` is REQUIRED (1–12), as the
 * runtime's own executor requires it (SDK #47): a header-less question would be asked, answered and THEN
 * rejected by the executor, so it is refused here, up front, before anyone is asked. (MOSS's wire
 * `QuestionSchema` keeps `header` optional for chat's simplified card; this tool never produces one.)
 * `options: null` is a free-text question like an absent or empty list, and a free-text question is never
 * multiple-choice (`multiSelect` is forced false, as the runtime does).
 */
export const AskUserQuestionInput = z.object({
  questions: z.array(z.object({
    question: z.string().min(1),
    // In UTF-16 units under any zod (`utf16`), the strictest count: a header this takes is one the executor takes.
    header: utf16(12, 1),
    options: z.array(z.object({
      // One line: a label is written into the person's answer message, so a newline or control character in it is refused at ask time.
      label: z.string().min(1).refine((l) => !/[\u0000-\u001f\u007f\u0085\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/.test(l), { message: "an option's label is one line: no newline, control, invisible or direction-changing character" }),
      description: z.string().optional(),
      preview: z.string().optional(),
    })).max(4).refine((options) => options.length !== 1, {
      message: "options must be omitted or empty (a free-text question) or hold 2-4 entries",
    }).nullable().optional(),
    multiSelect: z.boolean().optional(),
    placeholder: z.string().optional(),
  })).min(1).max(4),
});

/** A question's `placeholder` as the wire carries it: trimmed, `undefined` when blank, at most
 *  `QUESTION_PLACEHOLDER_MAX` UTF-16 units (what the wire schema's `.max` counts), cut on a code-point
 *  boundary so a clamp never splits a surrogate pair, and ended with "…" when cut. */
export function clampPlaceholder(raw: string | undefined): string | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  if (text.length <= QUESTION_PLACEHOLDER_MAX) return text;
  let kept = "";
  for (const ch of text) {
    if (kept.length + ch.length > QUESTION_PLACEHOLDER_MAX - 1) break;
    kept += ch;
  }
  return `${kept.trimEnd()}…`;
}

export interface AskUserQuestionDeps {
  /** The OWNING MOSS session. A MOSS sub-agent's question surfaces HERE (see below). */
  sessionId: string;
  threadId?: string;
  questions: QuestionBroker;
  emit: (event: NewSessionEvent) => void;
  /** Once the drive holds what was emitted; false when it refused. Someone's answer goes to the agent only then. */
  kept?: () => Promise<boolean>;
  log?: BridgeLogger;
  now?: () => number;
  /** How long a question waits for its answer before it resolves unanswered (`by: "timeout"`, a
   *  typed deny). Absent: it waits for its human (P8b-19). A dispatch child's questions, relayed to
   *  its coordinator, and a dispatch session's own are bounded (`approval-bridge.ts`'s
   *  `DISPATCH_CHILD_APPROVAL_TIMEOUT_MS`) — decided PER QUESTION through the getter form, since one a
   *  person's own turn raises is not (`dispatchCardTimeoutMs`); the getter answering `undefined` means "no bound". */
  timeoutMs?: number | (() => number | undefined);
}

/** A call's `questions` as the wire carries them, or the refusal the model can act on. A malformed question is the model's bug, not
 *  the human's: it is refused with a message the model can act on rather than thrown (a throw becomes an opaque runtime deny).
 *
 *  MOSS's `QuestionSchema` requires `multiSelect`; the descriptor makes it optional, so the default is `false` (a single choice).
 *  `options` is ALWAYS emitted (`[]` for a free-text question): a shipped Swift client decodes it as a required array. */
export function askedQuestions(input: unknown): { ok: true; questions: Question[] } | { ok: false; message: string } {
  const parsed = AskUserQuestionInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: `${ASK_USER_QUESTION_TOOL} input was not valid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` };
  }
  const questions: Question[] = parsed.data.questions.map((q) => {
    const placeholder = clampPlaceholder(q.placeholder);
    return {
      question: q.question,
      header: q.header,
      options: (q.options ?? []).map((o) => ({
        label: o.label,
        ...(o.description ? { description: o.description } : {}),
        ...(o.preview ? { preview: o.preview } : {}),
      })),
      // A free-text question is never multiple-choice (the runtime forces it false too).
      multiSelect: (q.options ?? []).length > 0 && (q.multiSelect ?? false),
      ...(placeholder ? { placeholder } : {}),
    };
  });
  // An answer is keyed by its question's text: two questions with one text would share one answer (the second lost),
  // so such a call is refused here, at ask time, in words the model can act on.
  const seen = new Set<string>();
  for (const q of questions) {
    if (seen.has(q.question)) {
      return { ok: false, message: `${ASK_USER_QUESTION_TOOL}: each question needs its own text ("${q.question.slice(0, 80)}" is asked twice). Ask it once, or word the questions differently.` };
    }
    seen.add(q.question);
  }
  return { ok: true, questions };
}

/**
 * **The `AskUserQuestion` bridge** — a MOSS child's question over the daemon's EXISTING
 * `QuestionBroker`, `question_asked`/`question_resolved` events and `ask_user.respond` RPC, the
 * same machinery `ask_user` (code) and `AskQuestion` (chat/dispatch) use today. The two tools
 * collapse into this one (MOSS map §5.3 / digest item 51); the answer goes back to the model as
 * `canUseTool`'s `updatedInput.answers`, keyed by question TEXT — which is exactly how
 * `QuestionBroker`, `AskUserRespondParams` and `QuestionResolvedEvent.answers` are already keyed,
 * so no translation is needed anywhere on the phone's path.
 *
 * **Routing, and `agentID`.** The event is emitted on `deps.sessionId` — the owning MOSS session —
 * *by construction*: this bridge is built once per session and never learns a child session id. A
 * MOSS `agentID` names a sub-agent INSIDE that session's one child process, not a MOSS session
 * of its own; it has no event stream, no `SessionStore` row and no id `ask_user.respond` could
 * address. So a sub-agent's question surfaces on the parent's stream and is answered at the
 * parent's `sessionId` — the same end state today's dispatch relay reaches by MIRRORING a child
 * session's `question_asked` into the parent's stream (`agent/dispatch-children.ts`), minus the
 * mirror, because there is no second stream to mirror from. (`AskUserQuestion` is in any case
 * `availability: { insideSubagent: false }` in MOSS's own descriptor, so `agentID` here is the
 * narrow case of a non-Agent-tool sub-agent.)
 *
 * **Fail-closed** (P8b-19): a timeout, an abort, an unparseable input, an emit failure or an empty
 * answer map all return a typed deny. There is no path that allows the call without a human answer.
 */
export type AskUserQuestionBridge = ((toolUseID: string, input: unknown, ctx: { signal: AbortSignal; agentID?: string }) => Promise<PermissionResult>) & {
  /**
   * 2026-09-22 (C2): the child has abandoned this call (its `tool_result` is on the wire), so a
   * question still pending for it is moot. Emits `question_resolved{answers:{}, by:"aborted"}`
   * SYNCHRONOUSLY — the caller appends the child's `tool_result` right after, and the withdrawal
   * must land first — and the parked invocation then skips its own emit. `true` iff one was pending.
   */
  withdraw(callId: string): boolean;
};

/** What the agent hears when the person skips its question: nobody waits for an answer any more, and it goes on. */
export const skippedReply = (asked: number): string => `The person skipped your ${asked === 1 ? "question" : "questions"}. Carry on without an answer, and do not ask the same thing again.`;

/** What stands as the answer to one question the person skipped while they answered another: the agent hears that it was left out on purpose. The log
 *  keeps the answers as given, without it. */
export const SKIPPED_ANSWER = "(The person skipped this question. Carry on without an answer to it.)";

export function askUserQuestionBridge(deps: AskUserQuestionDeps): AskUserQuestionBridge {
  const threadId = deps.threadId ?? "main";
  const log = deps.log;
  /** `callId` → how many stale invocations must SKIP their own `question_resolved` emit, because
   *  the superseding one already emitted it in the right order. */
  const supersededEmits = new Map<string, number>();
  /** `callId` → how many parked invocations must skip their `aborted` emit because `withdraw` already
   *  put it out (C2). A separate count from `supersededEmits`: the two withdrawals carry different
   *  `by` values and are consumed by different branches. */
  const withdrawnEmits = new Map<string, number>();

  const withdraw = (callId: string): boolean => {
    const { sessionId } = deps;
    if (deps.questions.respond(sessionId, callId, {}, "aborted").alreadyResolved) return false;
    withdrawnEmits.set(callId, (withdrawnEmits.get(callId) ?? 0) + 1);
    log?.info(`AskUserQuestion: withdrawn session=${sessionId} call=${callId} reason=the child abandoned the call`);
    try {
      deps.emit({ type: "question_resolved", sessionId, threadId, callId, answers: {}, by: "aborted" });
    } catch (err) {
      log?.error(`AskUserQuestion: failed to emit the withdrawal session=${sessionId} call=${callId}: ${(err as Error).message}`);
    }
    return true;
  };

  const ask = async (toolUseID: string, input: unknown, ctx: { signal: AbortSignal; agentID?: string }): Promise<PermissionResult> => {
    const { sessionId } = deps;
    const callId = toolUseID;

    if (ctx.signal.aborted) {
      return { behavior: "deny", message: `${ASK_USER_QUESTION_TOOL} was not answered — the turn was aborted before the question could be asked.` };
    }

    const asked = askedQuestions(input);
    if (!asked.ok) {
      log?.info(`AskUserQuestion: deny session=${sessionId} call=${callId} reason=invalid-input`);
      return { behavior: "deny", message: asked.message };
    }
    const questions = asked.questions;

    // Supersede guard — the same defect the approval side guards, and the same ordering rule.
    //
    // `QuestionBroker.wait` does `pending.set(k, …)`, so a second `AskUserQuestion` for the SAME
    // `toolUseID` would overwrite the entry: the first promise never settles and its ~24.8-day
    // timer leaks. `respond` is already a safe no-op when nothing is pending (it reports
    // `alreadyResolved: true`), so it doubles as the "was one pending?" question — no `pendingMeta`
    // equivalent is needed.
    //
    // The WITHDRAWAL is emitted HERE, synchronously, before this invocation's own `question_asked`
    // — not from the stale invocation's microtask continuation, which would arrive AFTER the
    // replacement question and dismiss the live card (clients resolve pending cards by `callId`
    // alone). The stale invocation skips its own emit through the suppression count.
    if (!deps.questions.respond(sessionId, callId, {}, "superseded").alreadyResolved) {
      supersededEmits.set(callId, (supersededEmits.get(callId) ?? 0) + 1);
      log?.info(`AskUserQuestion: superseding a pending question session=${sessionId} call=${callId}`);
      deps.emit({ type: "question_resolved", sessionId, threadId, callId, answers: {}, by: "superseded" });
    }

    // Wait-before-emit, for the same reason the engine and `buildLeasePolicy` do it: the broadcast
    // is synchronous, so a watcher that answers on sight would race an unregistered wait.
    const timeoutMs = typeof deps.timeoutMs === "function" ? deps.timeoutMs() : deps.timeoutMs;
    const waiting = deps.questions.wait(sessionId, callId, timeoutMs ?? NO_PARK_TIMEOUT_MS);
    try {
      deps.emit({ type: "question_asked", sessionId, threadId, callId, questions });
    } catch (err) {
      deps.questions.respond(sessionId, callId, {}, "emit-failure");
      await waiting;
      log?.error(`AskUserQuestion: failed to emit question_asked session=${sessionId} call=${callId}: ${(err as Error).message}`);
      return { behavior: "deny", message: `${ASK_USER_QUESTION_TOOL} was not answered — this session could not raise the question.` };
    }

    const onAbort = () => { deps.questions.respond(sessionId, callId, {}, "aborted"); };
    ctx.signal.addEventListener("abort", onAbort, { once: true });

    let res: Awaited<ReturnType<QuestionBroker["wait"]>> | null | undefined;
    try {
      res = await waiting;
    } finally {
      ctx.signal.removeEventListener("abort", onAbort);
    }

    const answered = !!res && typeof res === "object" && "answers" in res ? res : undefined;
    const answers = answered?.answers ?? {};
    const notes = answered && "notes" in answered ? answered.notes : undefined;
    const by = answered && typeof answered.by === "string" ? answered.by : "timeout";
    const skipped = answered?.skipped === true;

    // A stale invocation whose question was already withdrawn by the SUPERSEDING one must not emit
    // a second `question_resolved` — the withdrawal went out in the right order above, and a
    // duplicate arriving here (after the replacement question) would dismiss the live card.
    const suppressions = supersededEmits.get(callId) ?? 0;
    const withdrawals = withdrawnEmits.get(callId) ?? 0;
    if (by === "superseded" && suppressions > 0) {
      if (suppressions > 1) supersededEmits.set(callId, suppressions - 1);
      else supersededEmits.delete(callId);
    } else if (by === "aborted" && withdrawals > 0) {
      // C2: `withdraw` already emitted this resolution, ahead of the child's `tool_result`.
      if (withdrawals > 1) withdrawnEmits.set(callId, withdrawals - 1);
      else withdrawnEmits.delete(callId);
    } else {
      deps.emit({
        type: "question_resolved", sessionId, threadId, callId,
        answers, by,
        ...(notes ? { notes } : {}),
        ...(skipped ? { skipped: true } : {}),
      });
    }

    if ((skipped || Object.keys(answers).length > 0) && await deps.kept?.() === false) {
      return { behavior: "deny", message: `${ASK_USER_QUESTION_TOOL} was not answered: the person's answer couldn't be saved on this environment.` };
    }

    // Fail closed: no answers (timeout, abort, emit-failure, or a genuinely empty response) is a
    // deny, never a silent allow with an unanswered question in the input.
    if (Object.keys(answers).length === 0) {
      log?.info(`AskUserQuestion: deny session=${sessionId} call=${callId} by=${by}`);
      // No `decisionClassification`: nobody answered, which is not the same thing as a user
      // rejecting the call (see the approval bridge's own note on the same distinction).
      return {
        behavior: "deny",
        message: by === "aborted"
          ? `${ASK_USER_QUESTION_TOOL} was not answered — the turn was aborted while the question was pending.`
          : skipped ? skippedReply(questions.length)
          : `${ASK_USER_QUESTION_TOOL} was not answered — no response was given.`,
      };
    }

    log?.info(`AskUserQuestion: answered session=${sessionId} call=${callId} by=${by} count=${Object.keys(answers).length}`);
    // `annotations` is §5.6's own home for per-question free text, keyed by question text exactly
    // like `answers` — so the broker's `notes` fold in there rather than inventing a field. MERGED
    // over whatever the model already sent (it may have supplied its own `preview` annotations):
    // a wholesale replacement would silently drop the model's half of the field.
    const priorInput = (input ?? {}) as Record<string, unknown>;
    const priorAnnotations = (typeof priorInput.annotations === "object" && priorInput.annotations !== null)
      ? priorInput.annotations as Record<string, Record<string, unknown>>
      : undefined;
    const annotations = notes
      ? {
          ...priorAnnotations,
          ...Object.fromEntries(Object.entries(notes).map(([q, n]) => [q, { ...priorAnnotations?.[q], notes: n }])),
        }
      : undefined;
    return {
      behavior: "allow",
      updatedInput: {
        ...priorInput,
        answers: Object.fromEntries(questions.map((q) => [q.question, answers[q.question] ?? SKIPPED_ANSWER])),
        ...(annotations ? { annotations } : {}),
      },
      decisionClassification: "user_temporary",
    };
  };
  return Object.assign(ask, { withdraw });
}
