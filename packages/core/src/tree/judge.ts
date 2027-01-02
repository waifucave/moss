import { holderLevel, type SessionActor } from "./session-level";
// How a holder judges another computer's call (review N2; controller ruling R1, "approvals that follow the files"):
// at the stricter of its own level and the call's.
//
// * `allow` runs, and `deny` (read-only) refuses, whatever the answer.
// * At `ask-risky` the holder runs its own reviewer on the call, as it does on a local one (lane C's reviewer). What it
//   passes runs; what it judges risky needs the user's answer. Where the level always asks (`ask`, and deletes at
//   `ask-risky`), the answer is needed in every case.
// * The answer is the user's, signed on any of their devices (any desktop or phone, item 91) and bound to exactly this
//   call; the holder rebuilds its own card for it and compares (`verifySignedAnswer`). A refusal that an answer would
//   lift says so (`needsAnswer`) and carries the holder's own card, so the calling computer shows the user exactly that
//   card and sends the signed answer back with the call.
import { createHash } from "node:crypto";
import type { Caller, CardContent, Level, SignedCardAnswer, TreeTransferParams, TurnOrigin } from "@waifucave/moss-protocol";
import { TREE_TRANSFER } from "@waifucave/moss-protocol";
import {
  levelDecision, strictestLevel, verifySignedAnswer,
  type ActionEffect, type AnswerDevices, type AnswerLedger, type CallCardRenderer,
  REVIEWER_SILENT,
} from "../contracts/approval-broker";
import { whileCardWaits } from "../approvals/card-waits";
import { ContractError, isContractError } from "../contracts/common";
import { CARD_PROOF_MAX_AGE_MS } from "../contracts/computer-registry";
import type { PeerPassBy } from "../fence/peer-floor";

/** How old a signed answer may be when it arrives: the card proof's own bound (the unattended card timeout). A device
 *  signs the moment the user answers and the call goes again at once; an older answer is a replay, or the user's
 *  answer to an earlier try, and the card goes back to them. It also bounds how long a used card id must be kept
 *  (the node's `FileAnswerLedger` keeps each twice as long). */
export const SIGNED_ANSWER_MAX_AGE_MS = CARD_PROOF_MAX_AGE_MS;

/** Whether a signed answer is recent enough to take (`SIGNED_ANSWER_MAX_AGE_MS`); its upper bound is
 *  `answerTimeOk`'s, inside `verifySignedAnswer`. */
export function answerFresh(answer: Pick<SignedCardAnswer, "at">, now: number): boolean {
  return answer.at >= now - SIGNED_ANSWER_MAX_AGE_MS;
}

/** The reviewer for a peer's call at `ask-risky` (lane C's): `safe` runs; `risky`, or `unavailable` (no model can run),
 *  needs the user's answer. A peer's command gets its effect too; a tree change is B-M1's `TreeReviewer`, which any
 *  `PeerReviewer` also is. */
export type PeerReviewer = (call: { computer: string; method: string; params: unknown; as: Caller; effect?: ActionEffect; /** No sandbox under it here (`peer-open.ts`): judged by its harm; `cwd`: the folder a command starts in. */ open?: { cwd?: string }; /** Who asked for it, in whose words (`approvals/what-was-asked.ts`). */ asked?: string }) => Promise<"safe" | "risky" | "unavailable">;

/** The reviewer, told what the call says of who asked (`HolderCall.asked`). */
export function reviewerFor<C extends object, V>(review: (c: C & { asked?: string }) => V, call: { asked?: string }): (c: C) => V {
  return (c) => review(call.asked === undefined ? c : { ...c, asked: call.asked });
}

export interface Answers {
  devices: AnswerDevices;
  ledger: AnswerLedger;
  render: CallCardRenderer;
}

/** What a refusal an answer would lift carries. */
export interface NeedsAnswer {
  needsAnswer: true;
  computer: string;
  method: string;
  /** The holder's own card for the call, for the calling computer to show. */
  card?: CardContent;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The refusal that tells the calling computer which card to show. */
export function needsAnswer(computer: string, method: string, params: unknown, render: CallCardRenderer | undefined, why: string): ContractError {
  const card = render?.({ computer, method, params });
  const detail: NeedsAnswer = { needsAnswer: true, computer, method, ...(card ? { card } : {}) };
  return new ContractError("refused", why, detail as unknown as Record<string, unknown>);
}

/** The refusal's detail, when an answer would lift it. */
export function answerNeeded(err: unknown): NeedsAnswer | null {
  if (!isContractError(err, "refused")) return null;
  const d = err.detail as Partial<NeedsAnswer> | undefined;
  return d?.needsAnswer === true && typeof d.computer === "string" && typeof d.method === "string" ? (d as NeedsAnswer) : null;
}

export async function judgePeer(o: {
  computer: string;
  ownLevel: Level | undefined;
  actor?: SessionActor | undefined;
  callLevel: Level;
  effect: ActionEffect;
  method: string;
  /** What an answer binds: the call's method and params without session, level and answer. */
  params: unknown;
  as: Caller;
  answer?: SignedCardAnswer;
  reviewer?: PeerReviewer;
  answers?: Answers;
  now: number;
  /** A command the bot check judges read-only (`fencedReadOnlyCommand`): at every level it runs with no reviewer and
   *  no card, as a bot's read-only command does here (step 3b). */
  readOnly?: boolean;
}): Promise<PeerPass> {
  // The computer the card names: this one, or for a move or copy between two (R15) the destination its params name,
  // whichever end asks; the answer is checked as this computer either way (`bindsComputer`).
  const cardComputer = o.method === TREE_TRANSFER ? (o.params as TreeTransferParams).destination : o.computer;
  const level = strictestLevel([holderLevel(o.as, o.ownLevel, o.actor), o.callLevel])!;
  const d = levelDecision(level, o.effect);
  if (d === "allow") return { by: "level", level };
  // A read-only command runs with no reviewer and no card at every level, as a bot's does here (the bot check allows
  // it before any level's rule); it writes only its own temp folder.
  if (o.readOnly === true) return { by: "read-only", level };
  if (d === "deny") throw new ContractError("refused", `${o.computer} doesn't let another environment do this at its level`);
  // This computer's card, saying that its reviewer gave no answer where that is why it asks. (The answered card comes back whole: it is rebuilt with the line
  // or without it, as it was shown, and the line is only ever these words. A move or copy between two has none: both ends rebuild that card, and one with a MOSS
  // from before the line would refuse it.)
  const cardOf = (silent: boolean): CallCardRenderer | undefined => {
    const render = o.answers?.render;
    if (render === undefined || !silent) return render;
    return (c) => { const card = render(c); return card && { ...card, fields: { ...card.fields, reason: { type: "text", text: REVIEWER_SILENT } } }; };
  };
  if (!o.answer) {
    let silent = false;
    if (d === "review" && o.reviewer) {
      const verdict = await o.reviewer({ computer: o.computer, method: o.method, params: o.params, as: o.as, effect: o.effect });
      if (verdict === "safe") return { by: "reviewer", level };
      silent = verdict === "unavailable" && o.method !== TREE_TRANSFER;
    }
    throw needsAnswer(cardComputer, o.method, o.params, cardOf(silent), `${o.computer} needs the user's answer for this, signed and bound to it`);
  }
  if (!o.answers) throw new ContractError("refused", `${o.computer} takes no signed answers`);
  const line = o.answer.card.fields.reason, render = cardOf(line?.type === "text" && line.text === REVIEWER_SILENT)!;
  // Too old to take: checked before the signature, so a stale answer never claims its card id.
  if (!answerFresh(o.answer, o.now)) {
    throw needsAnswer(cardComputer, o.method, o.params, render, `that answer is too old; ${o.computer} needs a new one`);
  }
  // Each end checks the one answer as itself: for `tree.transfer` its card binds both computers (`bindsComputer`).
  const verdict = await verifySignedAnswer(o.answer, { self: o.computer, method: o.method, params: o.params, now: o.now, sha256, ...o.answers, render });
  // An answer spent already, or too old, is the user's real answer to an earlier try: the card goes back to them
  // (#177's review), and the caller asks again. Anything else is refused outright.
  if (verdict === "used" || verdict === "bad-time") {
    throw needsAnswer(cardComputer, o.method, o.params, render, `that answer was ${verdict === "used" ? "used already" : "too old"}; ${o.computer} needs a new one`);
  }
  // A program key that changed on the answering computer (its app reinstalled): not a silent failure (lane XC).
  if (verdict === "replaced-key") {
    throw new ContractError("refused", `${o.computer} holds an earlier key for the app this was answered in: accept its new key on ${o.computer}'s card, or answer this on another of your devices`, { verdict });
  }
  if (verdict !== "ok") throw new ContractError("refused", `the answer doesn't hold for this call (${verdict})`, { verdict });
  return { by: "answer", level };
}

/** How a peer's call was let through, and at which level (the strictest of the holder's and the call's). */
export interface PeerPass {
  by: PeerPassBy;
  level: Level;
}

/** The calling computer's side (R1, "the card on the caller"): shows the user the holder's own card, on any of their
 *  devices, and gives back their signed answer, or null for a deny or no answer (lanes B and C's broker). */
export type AnswerAsker = (need: NeedsAnswer, ctx: AskContext) => Promise<SignedCardAnswer | null>;

/** Whose call the card is for, on the calling computer (askUser raises it through this computer's broker): the
 *  caller (a bot's or a coding session's, the user's own surface, a plugin), the turn's origin when the tool layer
 *  knows it, and the call's signal. A card from a turn the user didn't start is denied 10 minutes after it shows. */
export interface AskContext {
  as: Caller;
  origin?: TurnOrigin;
  signal?: AbortSignal;
  /** In-process only, never sent: told `up` when the card for this call is shown to the user and `down` when it is answered, refused or
   *  dropped (always, in a `finally`), with the computer whose card it is. Nothing else about the card or the call. */
  cardNotice?: CardNotice;
  /** Run after the user's answer, before the call goes again with it; it throws to stop the call (lane XC). */
  afterAnswer?: () => Promise<void>;
}

/** A card going up or down for a call, as the calling computer knows it: it raises the holder's card itself (`AnswerAsker`),
 *  so the notice is made here and crosses no link. Carries the state and the computer whose card it is, and nothing else. */
export interface CardNoticeInfo { state: "up" | "down"; computer: string }
export type CardNotice = (n: CardNoticeInfo) => void;

/** Asks the user the holder's card (`ask`), telling `ctx.cardNotice` `up` before and `down` after, whatever the answer. A
 *  notice that throws never fails the call. */
export async function askWithNotice(ask: AnswerAsker, need: NeedsAnswer, ctx: AskContext): Promise<SignedCardAnswer | null> {
  const tell = (state: "up" | "down") => {
    try { ctx.cardNotice?.({ state, computer: need.computer }); } catch { /* a notice never fails the call */ }
  };
  tell("up");
  try {
    return await whileCardWaits(() => ask(need, ctx));
  } finally {
    tell("down");
  }
}

/** The origin a card shows with when the call didn't say: the user's own surfaces' calls are the user's; anything
 *  else is taken as unattended (its card expires), never as the user's. */
export function askOrigin(ctx: AskContext): TurnOrigin {
  if (ctx.origin !== undefined) return ctx.origin;
  switch (ctx.as.kind) {
    case "user": return "user";
    case "plugin": return "plugin";
    case "peer": return "peer";
    case "session": return ctx.as.sessionKind === "agent" ? "agent" : "bot";
    default: return "bot";
  }
}

/** The ask context for an in-process call. */
export function askContextOf(call: { as: Caller; origin?: TurnOrigin; signal?: AbortSignal; afterAnswer?: () => Promise<void>; cardNotice?: CardNotice }): AskContext {
  return { as: call.as, ...(call.origin === undefined ? {} : { origin: call.origin }), ...(call.signal === undefined ? {} : { signal: call.signal }), ...(call.afterAnswer === undefined ? {} : { afterAnswer: call.afterAnswer }), ...(call.cardNotice === undefined ? {} : { cardNotice: call.cardNotice }) };
}

/** Runs a call; when the holder says an answer would lift its refusal, asks the user with the holder's card (for
 *  `ctx`'s caller) and runs it once more with their signed answer. */
export async function withAnswer<T>(ask: AnswerAsker | undefined, ctx: AskContext, run: (answer?: SignedCardAnswer) => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const need = answerNeeded(e);
    if (!need || !ask) throw e;
    const answer = await askWithNotice(ask, need, ctx);
    if (!answer) throw e;
    await ctx.afterAnswer?.();
    return run(answer);
  }
}
