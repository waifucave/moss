// The words under a key or sign-in row: that it came from another computer (lead L12's key sync), and what is left of a free one today. Plain data in, plain text out.
import { windowText as t } from "./window-words";
import { ownDay } from "@waifucave/moss-protocol/own-day";

export interface RowFrom { computer: string; at: number }
export interface RowRenewsOn { computer: string; self: boolean; waiting?: "off"; id?: string }

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago", then the date. */
export function relativeTime(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return t("moss.bots.origin.justNow");
  const m = Math.round(s / 60);
  if (m < 60) return t("moss.bots.origin.minutes", { count: m });
  const h = Math.round(m / 60);
  if (h < 24) return t("moss.bots.origin.hours", { count: h });
  const d = Math.round(h / 24);
  if (d < 30) return t("moss.bots.origin.days", { count: d });
  return ownDay(at);
}

/** "Added on Studio · 5 minutes ago", or nothing when the value was written here. */
export function addedLine(from: RowFrom | undefined, now: number): string | undefined {
  return from === undefined ? undefined : t("moss.bots.origin.added", { computer: from.computer, when: relativeTime(from.at, now) });
}

/** What says which computer renews a sign-in: nothing when this one does; plain when it is reachable. The "off" case is
 *  "Renews on <Computer>, which is off. Renew here instead, or sign in here.", its two actions buttons of the row's own:
 *  `renewHere` (the sign-in's record id, for `signins.renewHere`) and the row's sign-in. An engine that doesn't name the
 *  record offers the sign-in alone. */
export function renewsLine(r: RowRenewsOn | undefined): { text: string; renewHere?: string; between?: string; signInHere?: true; end?: string } | undefined {
  if (r === undefined || r.self) return undefined;
  if (r.waiting === "off" && r.id !== undefined) return { text: t("moss.bots.origin.renewsOffHere", { computer: r.computer }), renewHere: r.id, between: t("moss.bots.origin.renewsOffOr"), signInHere: true, end: t("moss.bots.origin.renewsOffEnd") };
  if (r.waiting === "off") return { text: t("moss.bots.origin.renewsOff", { computer: r.computer }), signInHere: true };
  return { text: t("moss.bots.origin.renews", { computer: r.computer }) };
}

/** What the row says after "Renew here instead". */
export function renewedNote(state: "renewed" | "sign-in" | "failed"): string {
  if (state === "renewed") return t("moss.bots.origin.renewed");
  if (state === "sign-in") return t("moss.bots.origin.ended");
  return t("moss.bots.origin.notRenewed");
}

/** How much of today is left of a provider that is free up to a day's amount, and when it is new, from its plan reading
 *  (`usage.plans`): "38% of today is left; new at 01:00.", with the reading's own sentence after it. */
export function todayLine(r: { window: string; usedPercent: number; resetsAt?: number; note?: string } | undefined, now: number): string | undefined {
  if (r === undefined || r.window !== "other@1440") return undefined;
  const left = Math.max(0, 100 - Math.round(r.usedPercent));
  const at = r.resetsAt === undefined || r.resetsAt <= now ? undefined : new Date(r.resetsAt);
  const when = at === undefined ? "" : t("moss.bots.origin.newAt", { time: `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` });
  return `${left === 0 ? t("moss.bots.origin.usedUp") : t("moss.bots.origin.left", { left })}${when}${t("moss.bots.origin.renewsOffEnd")}${r.note === undefined ? "" : ` ${r.note}`}`;
}
