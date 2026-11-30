// A session's call on this computer's holder needs this computer's own judgement (`src/tree/here-judge.ts`). Tests of the
// holder's own rules for a session (its fence, the memory rule, the landing floor) give it one that passes every path,
// so what they see is the holder's; `recordingJudge` also keeps what it was asked.
import { ContractError } from "../../src/contracts/common";
import { mintHereJudge, type HereJudge, type HereJudgeOp } from "../../src/tree/here-judge";

/** Passes every path: the bot check said yes, so the holder's own rules decide. */
export const JUDGED: HereJudge = mintHereJudge("test", async () => {});

/** A judgement that keeps every op it was asked, and refuses as `refuse` says. */
export function recordingJudge(refuse: (op: HereJudgeOp) => string | undefined = () => undefined): { here: HereJudge; ops: HereJudgeOp[] } {
  const ops: HereJudgeOp[] = [];
  const here = mintHereJudge("test", async (op) => {
    ops.push(op);
    const why = refuse(op);
    if (why !== undefined) throw new ContractError("refused", why);
  });
  return { here, ops };
}
