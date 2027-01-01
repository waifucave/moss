// The safety reviewer behind "ask for risky actions" (§9.1: the auto mode with the reviewer), as the broker asks it:
// the daemon's one `BashReviewer` (internal-jobs model), the one the computer node already judges other computers'
// calls with. What reaches it is only what is left after the level table: an ordinary file, a page the session already
// saw and an admitted agent run without it, so a model call is spent only where it is unclear.
//
// It is shown what the card shows, never more: a command as a command, a change as its paths, a fetch or another tool
// as a short line. `safe` only on its own safe verdict; `risky` on unsafe; `unavailable` (so a card, as before) with
// no reviewer, no model that can run, or any failure: it fails closed. A command that runs text nobody can read in it
// (`agent/review-unreadable.ts`) is risky by rule, before any of that. Why it is risky goes with the answer, for the card alone.
import type { ApprovalRequest, Reviewer } from "../contracts/approval-broker";
import type { ReviewInput } from "../agent/reviewer";
import { UNREADABLE_SAYS } from "../agent/review-risks";
import { runsUnreadable } from "../agent/review-unreadable";
import type { SafetyReviewer } from "../computers/node-parts";
import { plainOf } from "./strings";
import { PRICE, PRICE_UNKNOWN } from "../runtime-sdk/turn-loop/plugin-extras";

const PRECIS_MAX = 600;

function cut(s: string): string {
  const p = Array.from(plainOf(s));
  return p.length > PRECIS_MAX ? `${p.slice(0, PRECIS_MAX - 1).join("")}…` : p.join("");
}

/** A sealed field as plain text. */
function fieldText(req: ApprovalRequest, name: keyof ApprovalRequest["fields"]): string | undefined {
  const f = req.fields[name];
  if (f === undefined) return undefined;
  switch (f.type) {
    case "text": return f.text;
    case "code": return f.code;
    case "list": return f.items.join("\n");
    case "rows": return f.rows.map((r) => `${r.label}: ${r.value}`).join("\n");
  }
}

/** Who asks, in the reviewer's justification line. */
function asker(req: ApprovalRequest): string {
  const where = req.computers.length > 0 ? ` on ${req.computers.join(", ")}` : "";
  if (req.kind === "agent-permission") return `An agent${req.bot === undefined ? " the user started" : ` started by the bot ${req.bot}`}${where} asks.`;
  return `${req.bot === undefined ? "The user's session" : `The bot ${req.bot}`}${where} asks.`;
}

/** What a purchase costs, from its card's own row. */
function priceOf(req: ApprovalRequest): string {
  const row = req.fields.source?.type === "rows" ? req.fields.source.rows.find((r) => r.label === PRICE) : undefined;
  return row === undefined || row.value === PRICE_UNKNOWN ? "price not known" : row.value;
}

/** An agent's tool input, on one line, cut short. */
function rawInputLine(raw: unknown): string {
  let json: string;
  try { json = JSON.stringify(raw) ?? ""; } catch { json = ""; }
  const p = Array.from(plainOf(json));
  return `input ${p.length > 400 ? `${p.slice(0, 399).join("")}…` : p.join("")};`;
}

/** What the reviewer is shown for one request; `asked`: who asked for it, in whose words (`whatWasAsked`). */
export function reviewInputOf(req: ApprovalRequest, rules: readonly string[] = [], asked?: string): ReviewInput {
  const input = inputOf(req, rules);
  return asked === undefined ? input : { ...input, asked };
}

function inputOf(req: ApprovalRequest, rules: readonly string[]): ReviewInput {
  const raw = req.agent?.rawInput as { command?: unknown } | undefined;
  const command = typeof raw?.command === "string" ? raw.command : req.effect === "execute" ? fieldText(req, "command") : undefined;
  if (req.effect === "execute" && command !== undefined && req.outsideSandbox !== undefined && req.open !== true) {
    return { class: "bash", command, justification: `${asker(req)} It would run in the person's own shell, outside the sandbox, in a terminal tab they see, and go on after the agent's turn.`, unsandboxed: true, cwd: req.outsideSandbox.cwd };
  }
  // No sandbox at this level (`fence/open-level.ts`): judged by its harm, with the folder it starts in and what the person's rules keep bots from reading.
  // (A terminal tab too: it reaches no more than any other command there.)
  if (req.effect === "execute" && command !== undefined && req.open === true) {
    const cwd = req.outsideSandbox?.cwd ?? req.cwd, tab = req.outsideSandbox === undefined ? "" : " It would run in a terminal tab the user sees, and go on after the agent's turn.";
    return { class: "bash", command, justification: `${asker(req)}${tab}`, open: true, ...(cwd === undefined ? {} : { cwd }), ...(rules.length > 0 ? { rules } : {}) };
  }
  if (req.effect === "execute" && command !== undefined) return { class: "bash", command, justification: asker(req) };
  if ((req.effect === "edit" || req.effect === "move" || req.effect === "delete" || (req.open === true && (req.effect === "read" || req.effect === "search"))) && req.paths?.length) {
    // An agent's listed paths are what its agent reported (ACP `locations`, a diff's path, a few input keys), which
    // needn't name every file (a move's source under `source` or `from`): its own input comes first, so the cut never
    // drops it.
    const input = req.kind === "agent-permission" && req.agent?.rawInput !== undefined ? `${rawInputLine(req.agent.rawInput)} ` : "";
    return { class: "fs", precis: cut(`${req.effect} ${input}${req.paths.slice(0, 20).join(", ")}${req.paths.length > 20 ? ` and ${req.paths.length - 20} more` : ""} (${asker(req)})`), ...(req.open === true ? { open: true } : {}) };
  }
  const what = [fieldText(req, "title"), fieldText(req, "what"), fieldText(req, "host"), fieldText(req, "command"), fieldText(req, "detail")].filter((x) => x !== undefined).join(" ");
  // Money first, so that no long input cuts it off: what it costs, as the card has it.
  const price = req.effect !== "purchase" ? "" : `It spends the user's money (${priceOf(req)}). `;
  return { class: "external", precis: cut(`${req.effect}: ${price}${what} (${asker(req)})`) };
}

/** The broker's reviewer over the daemon's `SafetyReviewer` (none: always `unavailable`). */
export function requestReviewer(reviewer: SafetyReviewer | undefined, log?: (line: string) => void, rules: () => readonly string[] = () => [], asked: (req: ApprovalRequest) => string | undefined = () => undefined): Reviewer {
  return async (req) => {
    // What it runs can't be read by anybody: the person's to answer, and no model is asked.
    const act = inputOf(req, []);
    if ("command" in act && runsUnreadable(act.command)) return { verdict: "risky", why: UNREADABLE_SAYS, own: true };
    if (reviewer === undefined) return "unavailable";
    try {
      let kept: readonly string[] = [];
      try { kept = rules(); } catch { /* the review goes on without them */ }
      let words: string | undefined;
      try { words = asked(req); } catch { /* or without the request */ }
      const from = performance.now();
      const v = await reviewer.review(reviewInputOf(req, kept, words));
      // How long an act without a sandbox waited for it, never what it was.
      if (req.open === true) log?.(`the reviewer read ${req.effect === "execute" ? "a command" : `a request (${req.effect})`} in ${Math.round(performance.now() - from)} ms: ${v.verdict}`);
      if (v.verdict === "safe") return "safe";
      return v.reason.trim() === "" ? "risky" : { verdict: "risky", why: v.reason, ...(v.by === "decision" ? { own: true as const } : {}) };
    } catch (e) {
      log?.(`the safety reviewer couldn't judge a ${req.effect} request, so it asks the user: ${e instanceof Error ? e.message : String(e)}`);
      return "unavailable";
    }
  };
}
