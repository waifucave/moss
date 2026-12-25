// The words under a key or sign-in row that came from another computer (lead L12's key sync). Plain data in, plain text out.
import { ownDay } from "@waifucave/moss-protocol/own-day";

export interface RowFrom { computer: string; at: number }
export interface RowRenewsOn { computer: string; self: boolean; waiting?: "off"; id?: string }

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago", then the date. */
export function relativeTime(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? "1 minute ago" : `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? "1 hour ago" : `${h} hours ago`;
  const d = Math.round(h / 24);
  if (d < 30) return d === 1 ? "1 day ago" : `${d} days ago`;
  return ownDay(at);
}

/** "Added on Studio · 5 minutes ago", or nothing when the value was written here. */
export function addedLine(from: RowFrom | undefined, now: number): string | undefined {
  return from === undefined ? undefined : `Added on ${from.computer} · ${relativeTime(from.at, now)}`;
}

/** What says which computer renews a sign-in: nothing when this one does; plain when it is reachable. The "off" case is
 *  "Renews on <Computer>, which is off. Renew here instead, or sign in here.", its two actions buttons of the row's own:
 *  `renewHere` (the sign-in's record id, for `signins.renewHere`) and the row's sign-in. An engine that doesn't name the
 *  record offers the sign-in alone. */
export function renewsLine(r: RowRenewsOn | undefined): { text: string; renewHere?: string; between?: string; signInHere?: true; end?: string } | undefined {
  if (r === undefined || r.self) return undefined;
  if (r.waiting === "off" && r.id !== undefined) return { text: `Renews on ${r.computer}, which is off. `, renewHere: r.id, between: ", or ", signInHere: true, end: "." };
  if (r.waiting === "off") return { text: `Renews on ${r.computer}, which is off: turn it on, or `, signInHere: true };
  return { text: `Renews on ${r.computer}` };
}

/** What the row says after "Renew here instead". */
export function renewedNote(state: "renewed" | "sign-in" | "failed"): string {
  if (state === "renewed") return "Renewed. This environment renews it from now on.";
  if (state === "sign-in") return "That sign-in has ended. Sign in here to go on.";
  return "It wasn't renewed. Try again, or sign in here.";
}
