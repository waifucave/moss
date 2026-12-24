// The conversation's one rule for links and images (review items 2 and 3).
//
// Links: only absolute http, https and mailto targets ever reach the host's `onOpenLink`. Relative
// (`/x`), protocol-relative (`//host`), `javascript:`, `file:` and every other scheme draw as plain
// text. A `#fragment` (a GFM footnote) scrolls inside the view and never leaves it.
//
// Images: only an asset the host has already resolved loads (`blob:`, an inline `data:image/…`, or the
// app's own `moss-asset:` scheme). Nothing in the conversation ever fetches from the web.

// Files: in a coding session a link can name a file or a folder, by its path. That is never an address: it goes to the host's
// `onOpenFile`, which finds it wherever it lies now (the engine's own door).

const LINK_SCHEMES = new Set(["http:", "https:", "mailto:"]);

/** The link's absolute URL when it may open, else undefined. */
export function safeLink(raw: string | undefined | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  // An absolute URL starts with its scheme; anything else would resolve against the app's own page.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (!LINK_SCHEMES.has(url.protocol)) return undefined;
  if (url.protocol !== "mailto:" && url.hostname.length === 0) return undefined;
  return url.href;
}

/** The path a link names, as it is written, else undefined: whole (`/x`, `~/x`, `C:\\x`, `file:///x`) or of the session's folder. */
export function filePathOf(raw: string | undefined | null): string | undefined {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text === "" || text.length > 4_096 || text.startsWith("#") || text.startsWith("//") || text.startsWith("?")) return undefined;
  if (/^file:\/\/(?:localhost)?\//i.test(text) || /^[a-z]:[\\/]/i.test(text)) return text;
  // (`shell.ts:12` is a file and a line, not an address of a scheme `shell.ts`.)
  return /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[\w-]*\.[\w.-]+:\d+(?:[:-]\d+)?$/.test(text) ? undefined : text;
}

/** Code in a line that is one whole path on a disk: it opens like a link. A command, a pattern or a route isn't one. */
export function wholePath(code: string): string | undefined {
  return /^(?:~\/|\/(?:Users|home|root|private|tmp|var\/folders|Volumes|mnt|media|srv)\/|[A-Za-z]:\\)[^\n*<>{}|$]+$/.test(code) && !/\s-|\s$/.test(code) ? code : undefined;
}

/** Where a safe link goes, for the reader: an http(s) link's host (with a port if it has one), a mailto link's address. */
export function targetOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (u.protocol === "mailto:") return decodeURIComponent(u.pathname);
    return u.host.length > 0 ? u.host : undefined;
  } catch {
    return undefined;
  }
}

/** True when the link's visible words already say its target (the URL itself, or just its host), so no host is added beside it. */
export function wordsShowTarget(words: string, url: string): boolean {
  const target = targetOf(url);
  const plain = words.trim().toLowerCase().replace(/^(https?:\/\/|mailto:)/, "").replace(/\/+$/, "");
  if (plain === "") return false;
  const href = url.toLowerCase().replace(/^(https?:\/\/|mailto:)/, "").replace(/\/+$/, "");
  return plain === href || (target !== undefined && plain === target.toLowerCase());
}

/** `#fragment` targets: footnotes and their back-references. */
export function fragmentOf(raw: string | undefined | null): string | undefined {
  if (typeof raw !== "string" || !raw.startsWith("#") || raw.length < 2) return undefined;
  return raw.slice(1);
}

const ASSET = /^(blob:|data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]|moss-asset:)/i;

/** An image source the host resolved, else undefined: never an http(s) URL. */
export function safeAsset(raw: string | undefined | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  return ASSET.test(raw.trim()) ? raw.trim() : undefined;
}

/** Scrolls to an element with this id inside the same conversation, if there is one. */
export function scrollToFragment(from: Element, id: string): void {
  const root = from.closest(".cl-conv") ?? from.ownerDocument.body;
  for (const el of Array.from(root.querySelectorAll("[id]"))) {
    if (el.id === id) {
      el.scrollIntoView?.({ block: "center" });
      return;
    }
  }
}
