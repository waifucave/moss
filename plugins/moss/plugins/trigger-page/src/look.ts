// One look at a page: its lines, that it is the same as last time, or why it can't be read.
import { convertFetchedHtml } from "@waifucave/clover-web";
import { linesOf, withoutMenus } from "./text";

export type PageFetch = (url: string, init: { method: "GET"; redirect: "follow"; headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
export interface Seen { lines: string[]; etag?: string; modified?: string }
export type Look = Seen | "same" | { why: string; /** The connection, not the page. */ connection?: true; /** The site asked for this much rest. */ restMs?: number };

export const LOOK_TIMEOUT_MS = 60_000;
export const REST_MS = 3_600_000;
const HTML_MAX = 3_000_000;

const host = (url: string): string => new URL(url).hostname.replace(/^www\./, "");
const signsIn = (path: string): boolean => /\/(?:log-?in|sign-?in|sso|auth|account\/login)(?:[/?#.]|$)/i.test(path);
const restOf = (v: string | null, now: number): number => {
  const s = Number(v), at = v === null || v === "" ? NaN : Number.isFinite(s) ? s * 1000 : Date.parse(v) - now;
  return Math.min(Math.max(Number.isFinite(at) ? at : 0, REST_MS), 24 * REST_MS);
};

export async function lookAt(fetch: PageFetch, url: string, now: number, had?: { etag?: string | undefined; modified?: string | undefined }, signal?: AbortSignal): Promise<Look> {
  const limit = AbortSignal.timeout(LOOK_TIMEOUT_MS), name = host(url);
  let res: Response, body: string;
  try {
    res = await fetch(url, {
      method: "GET", redirect: "follow", signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
      headers: { accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5", ...(had?.etag === undefined ? {} : { "if-none-match": had.etag }), ...(had?.modified === undefined ? {} : { "if-modified-since": had.modified }) },
    });
    if (res.status === 304) return "same";
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      if (res.status === 429 || res.status === 503) return { why: `${name} asks to be left alone for a while (${res.status})`, restMs: restOf(res.headers.get("retry-after"), now) };
      if (res.status === 401) return { why: `${name} asks for a sign-in` };
      if (res.status === 403) return { why: `${name} turns programs away, or asks for a sign-in (403)` };
      if (res.status === 404 || res.status === 410) return { why: `the page isn't there any more (${res.status})` };
      return { why: `${name} answered ${res.status}` };
    }
    body = (await res.text()).slice(0, HTML_MAX);
  } catch (err) {
    if (signal?.aborted === true) throw err;
    return { why: `${name} couldn't be reached: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`, connection: true };
  }
  const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "" && !/^text\/|html|xml|json/.test(type)) return { why: `it is a file (${type}), not a page of text` };
  const to = res.url === "" ? url : res.url;
  if (signsIn(new URL(to).pathname) && !signsIn(new URL(url).pathname)) return { why: `${name} asks for a sign-in` };
  const html = type.includes("html") || type === "" && /<html|<body/i.test(body), lines = linesOf(html ? await convertFetchedHtml(withoutMenus(body)) : body);
  if (html && lines.join("").length < 80 && /<script/i.test(body)) return { why: "the page has no text before its scripts run, and MOSS reads it without them" };
  if (lines.length === 0) return { why: "there is no text on the page" };
  const etag = res.headers.get("etag"), modified = res.headers.get("last-modified");
  return { lines, ...(etag === null ? {} : { etag: etag.slice(0, 500) }), ...(modified === null ? {} : { modified: modified.slice(0, 100) }) };
}
