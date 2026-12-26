// The words under a key or sign-in row that came from another computer (lead L12's key sync). Plain data in, plain data out;
// the page puts the words through its own strings.
import { ownDay } from "@waifucave/moss-protocol/own-day";

export interface RowFrom { computer: string; at: number }
export interface RowRenewsOn { computer: string; self: boolean; waiting?: "off"; id?: string }

/** "5 minutes ago", "3 hours ago", "2 days ago" (the reader's own language), then the date after a month. */
export function relativeTime(at: number, now: number, locale?: string): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  const f = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (s < 60) return f.format(0, "second");
  const m = Math.round(s / 60);
  if (m < 60) return f.format(-m, "minute");
  const h = Math.round(m / 60);
  if (h < 24) return f.format(-h, "hour");
  const d = Math.round(h / 24);
  if (d < 30) return f.format(-d, "day");
  return ownDay(at);
}

/** Which of the three renewal lines a row shows: none (this computer renews it, or nothing says), plain, or the off case. */
export function renewsKind(r: RowRenewsOn | undefined): "off" | "other" | undefined {
  if (r === undefined || r.self) return undefined;
  return r.waiting === "off" ? "off" : "other";
}
