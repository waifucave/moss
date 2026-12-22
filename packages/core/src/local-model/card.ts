// The one card with no internet (`offline.ts`): the owner's words, "use local model instead? allow/wait". MOSS's own sentences only.
import type { ApprovalRequest } from "../contracts/approval-broker";

export function noInternetCard(session: string, bot: string | undefined, name = "The local model"): ApprovalRequest {
  return {
    kind: "change", change: "local-model", session, ...(bot === undefined ? {} : { bot }), origin: "user", computers: [], effect: "other",
    fields: {
      title: { type: "text", text: "No internet. Use the local model instead?" },
      detail: { type: "rows", rows: [
        { label: "Allow", value: `${name} answers every chat here until the connection is back` },
        { label: "Wait", value: "Your messages are sent when it is back" },
      ] },
    },
    options: [{ id: "allow", kind: "approve", label: "Allow" }, { id: "wait", kind: "deny", label: "Wait" }],
  };
}
