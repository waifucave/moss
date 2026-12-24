// The one card with no internet (`offline.ts`): the owner's words, "use local model instead? allow/wait". MOSS's own sentences only.
// Small: its title, one plain sentence, Wait and Allow (what Wait does, the line above the card says).
import type { ApprovalRequest } from "../contracts/approval-broker";
import { nameInLine } from "../approvals/title-name";

export function noInternetCard(session: string, bot: string | undefined, name = "The local model"): ApprovalRequest {
  return {
    kind: "change", change: "local-model", session, ...(bot === undefined ? {} : { bot }), origin: "user", computers: [], effect: "other",
    fields: {
      title: { type: "text", text: "No internet. Use the local model instead?" },
      what: { type: "text", text: `${name} answers until the connection is back.` },
    },
    words: { title: "Use the local model?", line: `There's no internet. ${nameInLine(name) ?? "The local model"} answers until it's back.` },
    options: [{ id: "wait", kind: "deny", label: "Wait" }, { id: "allow", kind: "approve", label: "Allow" }],
  };
}
