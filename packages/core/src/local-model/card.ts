// The one card with no internet (`offline.ts`): the owner's words, "use local model instead? allow/wait". MOSS's own sentences only.
import type { ApprovalRequest } from "../contracts/approval-broker";

export function noInternetCard(session: string, bot: string | undefined, name = "The local model"): ApprovalRequest {
  return {
    kind: "change", change: "local-model", session, ...(bot === undefined ? {} : { bot }), origin: "user", computers: [], effect: "other",
    fields: {
      title: { type: "text", text: "No internet" },
      what: { type: "text", text: "Use the local model instead?" },
      reason: { type: "text", text: `${name} answers in every chat on this environment until the connection is back. Wait keeps your messages and sends them then.` },
    },
    options: [{ id: "allow", kind: "approve", label: "Allow" }, { id: "wait", kind: "deny", label: "Wait" }],
  };
}
