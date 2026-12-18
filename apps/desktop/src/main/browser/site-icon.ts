// A tab's site icon: the one its page declares (Electron's `page-favicon-updated`, which names the icons' URLs and fetches
// none), fetched ONCE through the tab's own session, so with the page's partition, cookies, URL rule and proxy, and
// from the place the page named. Never an icon service, never another place. The result is a small `data:` URL
// (`isTabIcon`) that the tab's view carries (`TabView.icon`); every client draws it as an image (`<img src>`), where an
// SVG runs nothing. Anything else falls back to the tab's type icon: a failed or slow fetch, an answer that isn't an
// image, one too big. Nothing is retried: the next try is the page's next declaration, or its next document.
import { TAB_ICON_MAX, isBrowserUrlAllowed, isTabIcon } from "./contract";

/** A fetch that answers in this long, or not at all. */
export const ICON_FETCH_MS = 10_000;

/** How the tab's own session fetches (Electron's `Session.fetch`, Chromium's network stack). */
export type IconFetch = (url: string, init: { cache: "force-cache"; redirect: "follow"; signal: AbortSignal }) => Promise<Response>;

/** The icon of a page's declared list that MOSS may load: the first one that is http(s) under the browser's URL rule, or
 *  an image the page wrote inline (`data:image/…`). */
export function firstIcon(urls: readonly unknown[]): string | undefined {
  for (const u of urls) {
    if (typeof u !== "string" || u.length === 0) continue;
    if (/^data:image\//i.test(u)) return u;
    if (/^https?:\/\//i.test(u) && isBrowserUrlAllowed(u)) return u;
  }
  return undefined;
}

/** What the bytes are, read from their first bytes (a server's word on the type isn't taken alone): the `image/` subtype
 *  the `data:` URL names, or undefined for anything that isn't one of the icon types. */
export function sniffIcon(b: Uint8Array): string | undefined {
  const at = (i: number, ...xs: number[]) => xs.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "gif";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  if (at(0, 0x00, 0x00, 0x01, 0x00)) return "x-icon";
  const head = new TextDecoder("utf-8", { fatal: false }).decode(b.subarray(0, 1024)).replace(/^\uFEFF/, "").trimStart().toLowerCase();
  if ((head.startsWith("<svg") || head.startsWith("<?xml")) && head.includes("<svg")) return "svg+xml";
  return undefined;
}

/** The most bytes of an image whose `data:` URL of this subtype fits in `TAB_ICON_MAX`. */
export function iconByteCap(subtype: string): number {
  const prefix = `data:image/${subtype};base64,`.length;
  return Math.floor((TAB_ICON_MAX - prefix) / 4) * 3;
}

/** Reads a body up to `cap` bytes; undefined past it (the rest is never read). */
async function readCapped(res: Response, cap: number): Promise<Uint8Array | undefined> {
  if (res.body === null) {
    const all = new Uint8Array(await res.arrayBuffer());
    return all.length <= cap ? all : undefined;
  }
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > cap) {
      void reader.cancel().catch(() => undefined);
      return undefined;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Bytes as the icon's `data:` URL, when they are one of the icon types and fit. */
export function iconFromBytes(bytes: Uint8Array): string | undefined {
  if (bytes.length === 0) return undefined;
  const subtype = sniffIcon(bytes);
  if (subtype === undefined || bytes.length > iconByteCap(subtype)) return undefined;
  const url = `data:image/${subtype};base64,${Buffer.from(bytes).toString("base64")}`;
  return isTabIcon(url) ? url : undefined;
}

/** The site icon at `url`, as a `data:` URL, or undefined (the tab keeps its type icon). One fetch at most. */
export async function siteIconData(url: string, fetch: IconFetch): Promise<string | undefined> {
  if (/^data:/i.test(url)) {
    // An icon the page wrote inline: its bytes read like a fetched one's (base64 or percent-encoded text), and encoded again.
    const m = /^data:image\/[a-z0-9.+-]+(;[^,]*)?,(.*)$/is.exec(url);
    if (m === null) return undefined;
    try {
      const raw = /;base64/i.test(m[1] ?? "") ? Buffer.from(m[2]!, "base64") : Buffer.from(decodeURIComponent(m[2]!), "utf8");
      return iconFromBytes(new Uint8Array(raw));
    } catch {
      return undefined;
    }
  }
  if (!/^https?:\/\//i.test(url) || !isBrowserUrlAllowed(url)) return undefined;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ICON_FETCH_MS);
  try {
    const res = await fetch(url, { cache: "force-cache", redirect: "follow", signal: stop.signal });
    if (!res.ok) return undefined;
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!type.startsWith("image/")) {
      void res.body?.cancel().catch(() => undefined);
      return undefined;
    }
    // The largest of the types' caps: the bytes' own type is read after.
    const cap = iconByteCap("png");
    const length = Number(res.headers.get("content-length") ?? NaN);
    if (Number.isFinite(length) && length > cap) {
      void res.body?.cancel().catch(() => undefined);
      return undefined;
    }
    const bytes = await readCapped(res, cap);
    return bytes === undefined ? undefined : iconFromBytes(bytes);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
