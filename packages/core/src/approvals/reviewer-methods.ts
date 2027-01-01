// `reviewer.compare`: what the command reviewer's two ways (its chat model, its provider's decision model) each say of one command, for the person's own
// comparison (`moss reviewer compare`). The command is text here and nothing else: no shell sees it, and nothing of it is kept or logged.
import { APPROVALS_METHODS } from "@waifucave/moss-protocol";
import { ReviewerNoRunnableModel, type BashReviewer } from "../agent/reviewer";
import { ContractError } from "../contracts/common";
import { handler, type MethodHandler } from "../rpc/handler";

/** Judged as a session's command is where a level judges risk and there is no sandbox (`request-reviewer.ts`). */
export function reviewerMethods(reviewer: () => Pick<BashReviewer, "compare"> | undefined): Record<string, MethodHandler> {
  return {
    [APPROVALS_METHODS.reviewerCompare.name]: handler(APPROVALS_METHODS.reviewerCompare, async ({ command, cwd }, ctx) => {
      if (ctx.caller.kind !== "user") throw new ContractError("refused", "only the person compares the reviewer's two ways");
      const r = reviewer();
      if (r === undefined) throw new ContractError("refused", "no model can judge commands here: connect a provider first");
      try {
        return await r.compare({ class: "bash", command, justification: "The user's session asks.", open: true, ...(cwd === undefined ? {} : { cwd }) });
      } catch (err) {
        if (err instanceof ReviewerNoRunnableModel) throw new ContractError("refused", "no model can judge commands here: connect a provider first");
        throw new ContractError("refused", "the comparison didn't finish");
      }
    }),
  };
}
