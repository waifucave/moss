// Who wanted a change that a card asks about, when it wasn't the person: another bot, an agent's report, a plugin. MOSS's settings tools
// run a change under this, and whichever part of the engine raises the change's one card says it there, so no second card is needed.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ApprovalRequest } from "../contracts/approval-broker";

const wanted = new AsyncLocalStorage<string>();
export const underWish = <T>(who: string | undefined, run: () => T): T => (who === undefined ? run() : wanted.run(who, run));

export const WANTED_BY = "Wanted by";
/** The request with that row, on a change's or a plugin's card; any other, and a card another environment already sealed, as it is. It joins the
 *  rows the card has (its detail, else its source); a card whose detail is a list, with no rows, says it as the list's last line. */
export function withWish(req: ApprovalRequest): ApprovalRequest {
  const who = wanted.getStore();
  if (who === undefined || (req.kind !== "change" && req.kind !== "plugin-ok") || req.boundCard !== undefined || req.binds !== undefined) return req;
  const { detail, source } = req.fields;
  const row = { label: WANTED_BY, value: who, name: true as const };
  for (const [at, field] of [["detail", detail], ["source", source]] as const) {
    if (field?.type !== "rows") continue;
    return field.rows.some((r) => r.label === WANTED_BY) ? req : { ...req, fields: { ...req.fields, [at]: { type: "rows", rows: [...field.rows, row] } } };
  }
  if (detail === undefined) return { ...req, fields: { ...req.fields, detail: { type: "rows", rows: [row] } } };
  if (source === undefined) return { ...req, fields: { ...req.fields, source: { type: "rows", rows: [row] } } };
  return detail.type === "list" ? { ...req, fields: { ...req.fields, detail: { type: "list", items: [...detail.items, `${WANTED_BY}: ${who}`] } } } : req;
}
