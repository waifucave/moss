// The words under a key or sign-in row: that it came from another computer (lead L12's key sync), and what is left of a free one today. Plain data in, plain text out,
// in the window's language.
import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { ownDay } from "@waifucave/moss-protocol/own-day";
import en from "../window/locales/en.json" with { type: "json" };
import { windowText } from "./window-words";

/** What stands between two parts of a line in the window's language: nothing in Japanese. */
export const lineGap = (): string => (/^ja(?:-|$)/i.test(windowLanguage()) ? "" : " ");

export interface RowFrom { computer: string; at: number }
export interface RowRenewsOn { computer: string; self: boolean; waiting?: "off"; id?: string }

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago", then the date. */
export function relativeTime(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return windowText("moss.bots.key.justNow");
  const ago = (n: number, unit: "minute" | "hour" | "day") => new Intl.RelativeTimeFormat(windowLanguage(), { numeric: "always" }).format(-n, unit);
  const m = Math.round(s / 60);
  if (m < 60) return ago(m, "minute");
  const h = Math.round(m / 60);
  if (h < 24) return ago(h, "hour");
  const d = Math.round(h / 24);
  if (d < 30) return ago(d, "day");
  return ownDay(at);
}

/** "Added on Studio · 5 minutes ago", or nothing when the value was written here. */
export function addedLine(from: RowFrom | undefined, now: number): string | undefined {
  return from === undefined ? undefined : windowText("moss.bots.key.addedOn", { on: from.computer, when: relativeTime(from.at, now) });
}

/** What says which computer renews a sign-in: nothing when this one does; plain when it is reachable. The "off" case is
 *  "Renews on <Computer>, which is off. Renew here instead, or sign in here.", its two actions buttons of the row's own:
 *  `renewHere` (the sign-in's record id, for `signins.renewHere`) and the row's sign-in. An engine that doesn't name the
 *  record offers the sign-in alone. */
export function renewsLine(r: RowRenewsOn | undefined): { text: string; renewHere?: string; between?: string; signInHere?: true; end?: string } | undefined {
  if (r === undefined || r.self) return undefined;
  if (r.waiting === "off" && r.id !== undefined) return { text: windowText("moss.bots.key.renewsOffHere", { on: r.computer }), renewHere: r.id, between: windowText("moss.bots.key.renewsOr"), signInHere: true, end: windowText("moss.bots.key.renewsEnd") };
  if (r.waiting === "off") return { text: windowText("moss.bots.key.renewsOff", { on: r.computer }), signInHere: true };
  return { text: windowText("moss.bots.key.renewsOn", { on: r.computer }) };
}

/** What the row says after "Renew here instead". */
export function renewedNote(state: "renewed" | "sign-in" | "failed"): string {
  if (state === "renewed") return windowText("moss.bots.key.renewed");
  if (state === "sign-in") return windowText("moss.bots.key.renewEnded");
  return windowText("moss.bots.key.renewFailed");
}

/** How much of today is left of a provider that is free up to a day's amount, and when it is new, from its plan reading
 *  (`usage.plans`): "38% of today is left; new at 01:00.", with the reading's own sentence after it. */
export function todayLine(r: { window: string; usedPercent: number; resetsAt?: number; note?: string } | undefined, now: number): string | undefined {
  if (r === undefined || r.window !== "other@1440") return undefined;
  const left = Math.max(0, 100 - Math.round(r.usedPercent));
  const at = r.resetsAt === undefined || r.resetsAt <= now ? undefined : new Date(r.resetsAt);
  const time = at === undefined ? undefined : `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const line = left === 0 ? (time === undefined ? windowText("moss.bots.key.todayUp") : windowText("moss.bots.key.todayUpNew", { time }))
    : time === undefined ? windowText("moss.bots.key.todayLeft", { left }) : windowText("moss.bots.key.todayLeftNew", { left, time });
  return r.note === undefined ? line : `${line}${lineGap()}${r.note === en.strings["moss.bots.key.todaySmaller"] ? windowText("moss.bots.key.todaySmaller") : r.note}`;
}
