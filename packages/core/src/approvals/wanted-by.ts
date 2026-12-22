// Who wanted a change that a card asks about, when it wasn't the person: another bot, an agent's report, a plugin. MOSS's settings tools
// run a change under this, and whichever part of the engine raises the change's one card says it there, so no second card is needed.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ApprovalRequest } from "../contracts/approval-broker";

const wanted = new AsyncLocalStorage<string>();
export const underWish = <T>(who: string | undefined, run: () => T): T => (who === undefined ? run() : wanted.run(who, run));

export const WANTED_BY = "Wanted by";
/** The request with that row, on a change's or a plugin's card; any other, and a card another environment already sealed, as it is. */
export function withWish(req: ApprovalRequest): ApprovalRequest {
  const who = wanted.getStore();
  const detail = req.fields.detail;
  if (who === undefined || (req.kind !== "change" && req.kind !== "plugin-ok") || req.boundCard !== undefined || req.binds !== undefined || (detail !== undefined && detail.type !== "rows")) return req;
  const rows = detail?.type === "rows" ? detail.rows : [];
  if (rows.some((r) => r.label === WANTED_BY)) return req;
  return { ...req, fields: { ...req.fields, detail: { type: "rows", rows: [...rows, { label: WANTED_BY, value: who, name: true }] } } };
}
