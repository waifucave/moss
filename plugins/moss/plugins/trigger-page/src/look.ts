// One look at a page: its lines, that it is the same as last time, or why it can't be read.
import { convertFetchedHtml } from "@waifucave/clover-web";
import type { NetApi } from "@waifucave/moss-plugin-sdk";
import { linesOf, withoutMenus } from "./text";

export type PageFetch = (url: string, init: { method: "GET"; redirect: "follow"; headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;
export interface Seen { lines: string[]; etag?: string; modified?: string; scripts?: true; browser?: true }
export interface Failure { why: string; signIn?: true; connection?: true; restMs?: number; battery?: true; unavailable?: true }
export type Look = Seen | "same" | Failure;

export const LOOK_TIMEOUT_MS = 60_000;
export const REST_MS = 3_600_000;
const HTML_MAX = 3_000_000;

const host = (url: string): string => new URL(url).hostname.replace(/^www\./, "");
const signsIn = (path: string): boolean => /\/(?:log-?in|sign-?in|sso|auth|account\/login)(?:[/?#.]|$)/i.test(path);
const restOf = (v: string | null, now: number): number => {
  const s = Number(v), at = v === null || v === "" ? NaN : Number.isFinite(s) ? s * 1000 : Date.parse(v) - now;
  return Math.min(Math.max(Number.isFinite(at) ? at : 0, REST_MS), 24 * REST_MS);
};

function failed(name: string, status: number, retry: string | null, now: number): Failure {
  if (status === 429 || status === 503) return { why: `${name} asks to be left alone for a while (${status})`, restMs: restOf(retry, now) };
  if (status === 401) return { why: `${name} asks for a sign-in` };
  if (status === 403) return { why: `${name} turns programs away, or asks for a sign-in (403)` };
  if (status === 404 || status === 410) return { why: `the page isn't there any more (${status})` };
  return { why: `${name} answered ${status}` };
}

const pageLines = async (html: string) => linesOf(await convertFetchedHtml(withoutMenus(html.slice(0, HTML_MAX))));
const login = (url: string, to: string) => signsIn(new URL(to).pathname) && !signsIn(new URL(url).pathname);

/** Read the rendered HTML just like the original response, including the heading levels. */
export async function inBrowser(page: NetApi["page"], url: string, now: number, watch?: string): Promise<Seen | Failure> {
  const name = host(url);
  try {
    const r = await page(url, watch);
    if (r === "battery") return { why: "this page needs the built-in browser, which waits for power to be connected", battery: true };
    if (r === "unavailable") return { why: "the built-in browser isn't available on this environment", unavailable: true };
    if (watch && (r.status === 401 || r.status === 403 || login(url, r.url) || /<input\b[^>]*\btype=["']?password\b/i.test(r.html))) {
      return { signIn: true, why: `${name} needs a new sign-in in the bot’s built-in browser on this environment` };
    }
    if (r.status < 200 || r.status >= 300) return failed(name, r.status, r.retryAfter ?? null, now);
    if (login(url, r.url)) return { why: `${name} asks for a sign-in` };
    const lines = await pageLines(r.html);
    return lines.length === 0 ? { why: "there is no text on the page after its scripts run" } : { lines, browser: true };
  } catch (err) {
    if (watch) return { why: `${name} couldn't be read in the bot’s built-in browser`, connection: true };
    return { why: `${name} couldn't be read in the built-in browser: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`, connection: true };
  }
}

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
      return failed(name, res.status, res.headers.get("retry-after"), now);
    }
    body = (await res.text()).slice(0, HTML_MAX);
  } catch (err) {
    if (signal?.aborted === true) throw err;
    return { why: `${name} couldn't be reached: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`, connection: true };
  }
  const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "" && !/^text\/|html|xml|json/.test(type)) return { why: `it is a file (${type}), not a page of text` };
  const to = res.url === "" ? url : res.url;
  if (login(url, to)) return { why: `${name} asks for a sign-in` };
  const html = type.includes("html") || type === "" && /<html|<body/i.test(body), lines = html ? await pageLines(body) : linesOf(body);
  const scripts = html && /<script[\s>]/i.test(body);
  if (lines.length === 0 && !scripts) return { why: "there is no text on the page" };
  const etag = res.headers.get("etag"), modified = res.headers.get("last-modified");
  return { lines, ...(scripts ? { scripts: true } : {}), ...(etag === null ? {} : { etag: etag.slice(0, 500) }), ...(modified === null ? {} : { modified: modified.slice(0, 100) }) };
}
