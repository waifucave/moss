// A page trigger's fields in a routine's file, read: `{ type: page, url, part?, every?, browser? }`.
import { MAX_URL_LENGTH, unfetchableUrlReason, upgradeToHttps } from "@waifucave/clover-web";

export const EVERY_DEFAULT_MS = 15 * 60_000;
export const EVERY_LEAST_MS = 10 * 60_000;
export const EVERY_MOST_MS = 24 * 3_600_000;
const UNIT = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export interface BrowserWatch { id: string; bot: string }
export interface PageFields { watch?: BrowserWatch; url: string; part?: string; everyMs: number }

export function readFields(fields: Record<string, unknown>, watch?: BrowserWatch): PageFields {
  const { url, part, every, browser } = fields;
  if (browser !== undefined && browser !== "bot") throw new Error("Use bot for the bot’s browser sign-in, or leave the field empty.");
  if (browser === "bot" && !watch) throw new Error("The bot’s browser sign-in isn't available for this watch on this environment.");
  if (typeof url !== "string" || url.trim() === "") throw new Error("a page trigger needs `url`, the page's address");
  let at: URL;
  try { at = upgradeToHttps(new URL(url.trim())); } catch { throw new Error(`"${url.slice(0, 200)}" isn't a web address`); }
  if (at.href.length > MAX_URL_LENGTH || unfetchableUrlReason(at) !== undefined) throw new Error(`"${url.slice(0, 200)}" isn't the address of a public web page`);
  if (part !== undefined && (typeof part !== "string" || part.trim() === "" || part.length > 200)) throw new Error("`part` is up to 200 characters copied from the page");
  let everyMs = EVERY_DEFAULT_MS;
  if (every !== undefined) {
    const m = typeof every === "string" ? /^(?:every\s+)?(\d{1,4})\s*([mhd])$/.exec(every.trim()) : null;
    if (m === null) throw new Error("`every` is how often to look, such as 15m, 2h or 1d");
    everyMs = Number(m[1]) * UNIT[m[2] as keyof typeof UNIT];
    if (everyMs < EVERY_LEAST_MS || everyMs > EVERY_MOST_MS) throw new Error("a page is looked at every 10 minutes at the closest, and once a day at least");
  }
  return { url: at.href, everyMs, ...(browser === "bot" ? { watch } : {}), ...(typeof part === "string" ? { part: part.trim() } : {}) };
}

const often = (ms: number): string => {
  const [n, unit] = ms % UNIT.d === 0 ? [ms / UNIT.d, "day"] : ms % UNIT.h === 0 ? [ms / UNIT.h, "hour"] : [ms / UNIT.m, "minute"];
  return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
};
/** What stands in the lists. */
export const summaryOf = (f: PageFields): string => `When ${new URL(f.url).hostname.replace(/^www\./, "")} changes${f.part === undefined ? "" : ` (“${f.part}”)`}, looked at ${often(f.everyMs)}${f.watch ? " with the bot’s sign-in" : ""}`;
