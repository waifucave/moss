// A plugin's own servers' pages in its panel (`host.outside.servers`, `api.outside.serve`): the app's UI session keeps
// every frame on its own schemes, except that a frame inside the layer of a plugin that declares a server may load
// pages from this computer's loopback (`http://127.0.0.1:<port>/`, `http://localhost:<port>/`, and their `ws:`
// connections). Pure, so it is unit-tested; `electron.ts` calls it from the request filter and the frame-navigation guard.
//
// Who may: walk up from the frame that holds the page (for a navigation, the navigating frame's parent; for any other
// request, the frame that makes it). Frames that show a loopback page are passed over; the first frame that isn't one
// must be a layer frame main bound (`layerOf`), and that layer must be a declaring plugin's. A top-level window, a frame
// of another plugin's layer, or any frame main doesn't know is refused. Only loopback hosts, and only with a port.

/** A frame as the check sees it: its URL now, its parent, and the layer main bound it to (if any). */
export interface FrameLink {
  readonly url: string;
  readonly parent: FrameLink | null;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);
const PAGE_PROTOCOLS = new Set(["http:", "ws:"]);

/** Whether `url` is a page or connection on this computer's loopback, by `http:` or `ws:`, naming its port. */
export function isServerPageUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return PAGE_PROTOCOLS.has(u.protocol) && LOOPBACK_HOSTS.has(u.hostname) && u.port !== "" && u.username === "" && u.password === "";
}

/** How many frames up the walk goes at most. */
const MAX_DEPTH = 16;

/** Whether a request for `url` may go: `holder` is the frame that will hold it (a navigation's parent, or the frame that
 *  makes a subresource request); `layerOf` the layer main bound a frame to; `servesPages` whether a layer is a declaring
 *  plugin's. */
export function serverPageAllowed(url: string, holder: FrameLink | null | undefined, layerOf: (frame: FrameLink) => string | undefined, servesPages: (layer: string) => boolean): boolean {
  if (!isServerPageUrl(url)) return false;
  let f = holder ?? null;
  for (let depth = 0; f !== null && depth < MAX_DEPTH; depth++) {
    const layer = layerOf(f);
    if (layer !== undefined) return servesPages(layer);
    if (!isServerPageUrl(f.url)) return false;
    f = f.parent;
  }
  return false;
}

/** The two headers that let a page be framed (or run as a worker) inside the app's documents, which are cross-origin isolatable
 *  (`Cross-Origin-Embedder-Policy: credentialless`): without them Chromium blocks the response (ERR_BLOCKED_BY_RESPONSE). */
const OPT_IN: readonly (readonly [string, string])[] = [
  ["Cross-Origin-Resource-Policy", "cross-origin"],
  ["Cross-Origin-Embedder-Policy", "credentialless"],
];

/** A response from a server page's address (`isServerPageUrl`: any path and query on that loopback host and port) with the
 *  opt-in headers it lacks added; undefined when the URL isn't one or the response already has both. A header the server sent is
 *  never changed or removed, whatever the case of its name. By the time a response arrives the request filter has refused every
 *  request that wasn't admitted, so this runs only on admitted pages: the page itself, the frames it nests from its own origin,
 *  and its workers and subresources. */
export function serverOptInHeaders(url: string, headers: Record<string, string | string[]> | undefined): Record<string, string | string[]> | undefined {
  if (!isServerPageUrl(url)) return undefined;
  const have = new Set(Object.keys(headers ?? {}).map((k) => k.toLowerCase()));
  const missing = OPT_IN.filter(([name]) => !have.has(name.toLowerCase()));
  if (missing.length === 0) return undefined;
  return { ...(headers ?? {}), ...Object.fromEntries(missing.map(([name, value]) => [name, [value]])) };
}

/** The server-page requests the filter admitted, by the request's id, so the redirects of an admitted request are let through.
 *  A server sends a person from `/?tkn=…` to `/?folder=…` with its token cookie set (an editor's server does); Electron asks the
 *  filter again for that redirect, where the frame the request belongs to is no longer told, and the redirect was cancelled
 *  (`ERR_UNSAFE_REDIRECT`). Only the same origin as the admitted request is followed (the same loopback host and port), and only
 *  for an id the filter admitted itself; a bounded memory, the oldest forgotten first. */
export class AdmittedServerRequests {
  readonly #origins = new Map<number, string>();
  readonly #max: number;

  constructor(max = 512) {
    this.#max = max;
  }

  /** The filter admitted request `id` for `url` (a server page URL). */
  admit(id: number | undefined, url: string): void {
    if (typeof id !== "number") return;
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return;
    }
    this.#origins.delete(id);
    this.#origins.set(id, origin);
    if (this.#origins.size > this.#max) this.#origins.delete(this.#origins.keys().next().value as number);
  }

  /** Whether `url` is a server page URL on the origin request `id` was admitted for (a redirect it follows). */
  follows(id: number | undefined, url: string): boolean {
    if (typeof id !== "number") return false;
    const origin = this.#origins.get(id);
    if (origin === undefined || !isServerPageUrl(url)) return false;
    try {
      return new URL(url).origin === origin;
    } catch {
      return false;
    }
  }
}
