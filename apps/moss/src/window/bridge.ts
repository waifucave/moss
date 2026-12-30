import { saidWords } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "./window-text";
// The window's side of MOSS's fixed bridge (shared/view.ts `MossBridge`, preload.ts): the only way the page reaches
// anything. There is no generic call.
import type { Attached, MossBridge } from "../shared/view";

declare global {
  interface Window {
    moss?: MossBridge;
  }
}

export function bridge(): MossBridge {
  const b = window.moss;
  if (b === undefined) throw new Error("MOSS's bridge isn't here");
  return b;
}

/** A bridge without screen work may answer unknown names with a fallback function. */
export function workPort(): MossBridge["work"] {
  const port = bridge().work;
  return port && typeof port.works === "function" && typeof port.changed === "function" ? port : undefined;
}

export async function receiveFiles(files: readonly File[]): Promise<{ items: Attached[]; why?: string }> {
  try {
    const got = await bridge().dropAttachments(files);
    if (!Array.isArray(got)) return { items: [], why: saidWords(got.why) };
    if (got.length >= files.length) return { items: got };
    if (got.length) bridge().releaseAttachments(got.map((item) => item.id));
  } catch { /* The same line if the window lost contact with main. */ }
  return { items: [], why: windowText("moss.bots.find.attachFailed") };
}

/** A time beside a row or a bubble: "now", minutes, the hour today, the day this week, else the date. A time to come
 *  (a routine's next run) is its hour today, else its day and hour. */
/** The centred line over a stretch of messages, as on the iPhone and the iPad: "Today 10:00", "Yesterday 10:00", then the day. */
export function dividerTime(at: number, now: number = Date.now()): string {
  const then = new Date(at), hour = then.toLocaleTimeString(windowLanguage(), { hour: "numeric", minute: "2-digit" });
  const day = (t: number): number => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return windowText("moss.bots.find.today", { hour });
  if (days === 1) return windowText("moss.bots.find.yesterday", { hour });
  return `${then.toLocaleDateString(windowLanguage(), { weekday: "short", month: "short", day: "numeric" })} ${hour}`;
}

export function shortTime(at: number, now: number = Date.now()): string {
  const d = now - at;
  if (d < -60_000) {
    const then = new Date(at);
    const hour = then.toLocaleTimeString(windowLanguage(), { hour: "numeric", minute: "2-digit" });
    return then.toDateString() === new Date(now).toDateString() ? hour : `${then.toLocaleDateString(windowLanguage(), { weekday: "short" })} ${hour}`;
  }
  if (d < 60_000) return windowText("moss.bots.find.now");
  if (d < 60 * 60_000) return windowText("moss.bots.find.ago", { count: Math.floor(d / 60_000) });
  const then = new Date(at);
  const today = new Date(now);
  if (then.toDateString() === today.toDateString()) return then.toLocaleTimeString(windowLanguage(), { hour: "numeric", minute: "2-digit" });
  if (d < 6 * 24 * 60 * 60_000) return then.toLocaleDateString(windowLanguage(), { weekday: "short" });
  return then.toLocaleDateString(windowLanguage(), { month: "short", day: "numeric" });
}
