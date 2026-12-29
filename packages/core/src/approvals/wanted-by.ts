// Who wanted a change that a card asks about, when it wasn't the person: another bot, an agent's report, a plugin. MOSS's settings tools
// run a change under this, and whichever part of the engine raises the change's one card says it there, so no second card is needed.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ApprovalRequest } from "../contracts/approval-broker";

/** Who wanted it, by the name the person knows it by; why, in its own words; what is known of the thing wanted (a plugin's record keeps them:
 *  `PluginProvenance.wanted`). `asked`: the person told them to. */
export interface Wish { by: string; why?: string; about?: string[]; asked?: true;
  /** Nobody's message to them began it: a routine, a report, a word of their own. */ wantedByOther?: true;
  /** The conversation it comes from, for a card that belongs there. */ session?: string; bot?: string }
const wanted = new AsyncLocalStorage<Wish>();
export const underWish = <T>(who: string | Wish | undefined, run: () => T): T => (who === undefined ? run() : wanted.run(typeof who === "string" ? { by: who } : who, run));
/** A wish as a plugin's record keeps it. */
export function keptWish(w: Wish): Wish {
  const cut = (t: string, max: number): string => { const s = t.toWellFormed().replace(/\s+/g, " ").trim(); return s.length <= max ? s : `${s.slice(0, max - 1).toWellFormed()}…`; };
  const about = (w.about ?? []).map((t) => cut(t, 400)).filter((t) => t !== "").slice(0, 4), why = cut(w.why ?? "", 300);
  return { by: cut(w.by, 200) || "Somebody else", ...(why === "" ? {} : { why }), ...(about.length === 0 ? {} : { about }), ...(w.asked === true ? { asked: true } : {}) };
}
/** The wish this runs under. */
export const wishNow = (): Wish | undefined => wanted.getStore();

/** Whether what a session does now was begun by somebody else than the person: no message of theirs waits in it, and the turn that runs, or that waits to
 *  run, isn't one of theirs. */
export function beganByOther(host: { userWaits(id: string): boolean; turnOrigin(id: string): string | undefined; waiting(id: string): number }, session: string): boolean {
  if (host.userWaits(session)) return false;
  const origin = host.turnOrigin(session);
  return origin === undefined ? host.waiting(session) > 0 : origin !== "user";
}

/** What a conversation proposes itself: its card names it, and one no message of the person's began isn't theirs. */
export function conversationWish(host: (Parameters<typeof beganByOther>[0] & { get(id: string): { bot?: string } | undefined }) | undefined, session: string, by: string, wish: Pick<Wish, "why" | "about">): Wish {
  const bot = host?.get(session)?.bot;
  return { by, session, ...(bot === undefined ? {} : { bot }), ...(host !== undefined && beganByOther(host, session) ? { wantedByOther: true as const } : {}), ...wish };
}

export const WANTED_BY = "Wanted by";
/** The request saying who wanted it: a row of its own in `reason`, which every screen shows at first look (the rest of a card can sit behind
 *  "Show everything"). A card with a reason already gets the row among its other rows. */
export function wantedBy<R extends Pick<ApprovalRequest, "fields" | "words">>(asked: R, who: string): R {
  const req: R = { ...asked, words: { ...asked.words, by: who } };
  const row = { label: WANTED_BY, value: who, name: true as const };
  const { detail, source, reason } = req.fields;
  if (reason === undefined) return { ...req, fields: { ...req.fields, reason: { type: "rows", rows: [row] } } };
  for (const [at, field] of [["reason", reason], ["detail", detail], ["source", source]] as const) {
    if (field?.type !== "rows") continue;
    return field.rows.some((r) => r.label === WANTED_BY) ? req : { ...req, fields: { ...req.fields, [at]: { type: "rows", rows: [...field.rows, row] } } };
  }
  if (detail === undefined) return { ...req, fields: { ...req.fields, detail: { type: "rows", rows: [row] } } };
  if (source === undefined) return { ...req, fields: { ...req.fields, source: { type: "rows", rows: [row] } } };
  return detail.type === "list" ? { ...req, fields: { ...req.fields, detail: { type: "list", items: [...detail.items, `${WANTED_BY}: ${who}`] } } } : req;
}

/** The same for a request raised under a wish: a change's or a plugin's card; any other, and a card another environment already sealed, as
 *  it is. (A small card says it in its own sentence.) */
export function withWish(req: ApprovalRequest): ApprovalRequest {
  const who = wanted.getStore()?.by;
  return who === undefined || (req.kind !== "change" && req.kind !== "plugin-ok") || req.boundCard !== undefined || req.binds !== undefined || (req as { access?: unknown }).access !== undefined ? req : wantedBy(req, who);
}
