// Lane XC's C (the security review's block): this computer's holder serves a session's call only when this
// computer's own bot check judged it. The judgement travels with the call as a `HereJudge`: an object only
// `mintHereJudge` makes (the turn-loop driver, from the approval check it gives the session's own file tools), held in
// a set private to this module. A request field can't carry one (a JSON value is never in the set), so neither the
// model nor another computer can claim it.

/** A transfer's paths on this computer, as `botPathsJudge` takes them (approvals/bot-check.ts). */
export interface HereJudgeOp {
  /** A delete: the source of a move on this disk. */
  effect: "read" | "write" | "delete";
  /** Real paths on this computer. */
  paths: readonly string[];
  /** The command, for the card. */
  command: string;
  /** Only saveFiles supplies this, on the holder. The first path is the destination folder, the rest its generated files. */
  resultFolder?: string;
  /** The command's judgement: the level and its one card. After it, each landing entry meets the per-path refusals. */
  top: boolean;
}

export interface HereJudge {
  /** Throws the refusal, or returns once the paths may be read or written. */
  judge(op: Omit<HereJudgeOp, "command">): Promise<void>;
}

const minted = new WeakSet<object>();

/** A judgement for one call of one session (the driver's, per tool call). */
export function mintHereJudge(command: string, judge: (op: HereJudgeOp) => Promise<void>): HereJudge {
  const j: HereJudge = Object.freeze({ judge: (op: Omit<HereJudgeOp, "command">) => judge({ ...op, command }) });
  minted.add(j);
  return j;
}

/** The judgement of one transfer a harness session asks for (agents/manager.ts, from the daemon's `judgeHere`): made here, so no other product file names the mint. */
export function hereJudgeForHarness(command: string, judge: (op: HereJudgeOp) => Promise<void>): HereJudge {
  return mintHereJudge(command, judge);
}

/** Whether `x` is a judgement `mintHereJudge` made. */
export function isHereJudge(x: unknown): x is HereJudge {
  return typeof x === "object" && x !== null && minted.has(x);
}
