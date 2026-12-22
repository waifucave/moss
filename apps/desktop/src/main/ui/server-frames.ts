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

/** Who holds a request for a server's page (what `serverPageAllowed` judges): `null` for a window's own page (none does), undefined
 *  when the frame isn't known. `frame` is the request's frame as Electron names it, `bound` whether main bound it to a layer,
 *  `initiatorOrigin` the origin of the document that asks (Chromium's own word, not the page's).
 *
 *  A frame's navigation is held by the frame's parent, unless the frame named is the layer's own (it asks for an iframe it holds).
 *  Any other request is held by the frame that makes it. One case more: a page asks for its first files (its styles, its scripts)
 *  as soon as its renderer has it, which can be before the main process hears that the frame shows it: the frame's address is then
 *  still empty, though the document that asks is a server's page already. Such a frame is passed over like any that shows one, and
 *  its parent decides; refusing it left the page half loaded, for good ("The editor failed to load"). Measured on the pinned Electron: 7 of
 *  3,000 pages asked for their stylesheet that early. */
export function serverRequestHolder(o: { frame: FrameLink | undefined; bound: boolean; resourceType: string; initiatorOrigin?: string | undefined }): FrameLink | null | undefined {
  if (o.frame === undefined) return undefined;
  if (o.resourceType === "mainFrame") return null;
  if (o.bound) return o.frame;
  if (o.resourceType === "subFrame" || beforeItsCommitWasHeard(o.frame, o.initiatorOrigin)) return o.frame.parent;
  return o.frame;
}

/** Whether the document that asks is a server's page in a frame whose address main has not heard yet. */
export function beforeItsCommitWasHeard(frame: FrameLink, initiatorOrigin: string | undefined): boolean {
  return (frame.url === "" || frame.url === "about:blank") && initiatorOrigin !== undefined && isServerPageUrl(`${initiatorOrigin}/`);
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
