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
