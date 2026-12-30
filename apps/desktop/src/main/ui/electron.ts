// The Electron half of the plugin runtime: the app's schemes, the UI session's hardening, the protocol handlers that
// serve the core root and the layers, the IPC the preload's bridge speaks, and the crash census. Spike S9's measured
// design, with decision 94 (stock Electron) and the E-M0 review: the WebRTC UDP policy on every window, no PAC.
import { layerCallParams } from "./layer-call";
import { unlockGivenOf } from "@waifucave/moss-protocol";
import { nativeText } from "../native-words";
import { Answers } from "@waifucave/moss-app-release/leaving";
import { browserReach, browserRefusal } from "./browser-calls";
import { readFileSync } from "node:fs";
import type { FrameWatches } from "./frame-watches";
import { join, normalize } from "node:path";
import { randomBytes } from "node:crypto";
import { app, ipcMain, protocol, webFrameMain, BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, type Session, type WebContents, type WebFrameMain } from "electron";
import type { ShellApp, ShellState } from "@waifucave/moss-plugin-sdk";
import { type LayerMessage, type OpenTarget, type SurfaceEnvironment } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { APP_SCHEME, CORE_CSP, CORE_SCHEME, LAYER_SCHEME, SEALED_SCHEME, WEB_SCHEME, commonHeaders, layerDocument, layerHeaders, layerMicrophone, withMicrophone } from "./documents";
import { checkMenu, frameGesture, mayOpen, menuOpens, openRefusal, mayPlaceView, menuPoint, openTarget, viewRect, type MenuItem, type Rect } from "./brokers";
import { openLinkFor } from "./open-link";
import { beforeItsCommitWasHeard, isServerPageUrl, serverOptInHeaders, serverPageAllowed, serverRequestHolder, type FrameLink } from "./server-frames";
import { builtClientFile, dataFile, DOWNLOAD_FILE_MAX_BYTES, downloadFile, rangeResponse, entryIcon, isInside, mediaType, modelResponse, ownDataFile, ownDataPlugin, ownDataRequest, pluginFile } from "./files";
import { SEALED_BARS, SEALED_PRESS_WORDS } from "../sealed-pages";
import { pointInWindow, rectInWindow } from "../text-size";
import { thinBarsOn } from "@waifucave/moss-plugin-sdk/scroll-bars";
import { forPage } from "./not-yet";
import { LayerError, isInstanceId, type FrameRef, type PartEnd, type Starting, type UiRuntime } from "./runtime";
import { HANG_PING_MS } from "../hang";
import { liveFrames } from "../live-frames";
import { FileGrants, PICK_METHODS, grantResponse, readHanded, routeDrop, routePick, type DialogRequest, type Grant } from "./file-grants";
import { PickTokens, routeCall, type KeyTarget, type PickUse, type TreeRoute, settingField } from "./tree-calls";
import { iconRequest } from "./plugin-icon";
import { routeComposer, type FullyAutomaticQuestion } from "./composer-calls";
import { cleanReport, hearsShell, providedNow, routeShell } from "./shell-calls";
import { cleanTrail, trailLines, type TrailSeen } from "./shell-trail";
import type { UiPlugin } from "./model";
import { NAMED_EVENTS, NAMED_METHODS, type IpcStats } from "./ipc-stats";
import { isComponentCall } from "@waifucave/moss-plugin-sdk";
import type { AppNote } from "./web-views";
import { madePageOf, mayPlaceAppView } from "./app-page";
import { parsePressRef, type PressRef } from "../press-bound";
import { ENGINE_SAID } from "./engine-send";

/** Registers the app's schemes as standard and secure origins, before the app is ready. Service workers and
 *  `bypassCSP` are never granted. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([CORE_SCHEME, LAYER_SCHEME, SEALED_SCHEME, WEB_SCHEME, APP_SCHEME].map((scheme) => ({
    scheme,
    // `stream`: a layer's <video> and <audio> may play from the app's own scheme (the granted-file route answers Range requests).
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  })));
}

/** The answers going out to the app's own pages, which the app's end waits for (leaving.ts). */
export const pageAnswers = new Answers();

/** Every session the app has, the default one included (S9, and the E-M0 review's S2): no permission, an explicit
 *  proxy (no WPAD lookups), no spellchecker. On Windows and Linux Chromium's spellchecker loads a dictionary for the
 *  app's language as soon as the session exists, downloading it from Google's CDN, which no request filter sees and
 *  turning it off doesn't stop (the UI test's net log caught it on Linux): so the session gets no languages at all,
 *  first thing, and a download URL on loopback in case one starts anyway. Call it right after the session is made. */
export async function hardenSession(ses: Session, log: (line: string) => void): Promise<void> {
  pageAnswers.watch(ses);
  if (process.platform !== "darwin") {
    ses.setSpellCheckerLanguages([]);
    ses.setSpellCheckerDictionaryDownloadURL("http://127.0.0.1:9/");
  }
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on("spellcheck-dictionary-download-begin", (_e, lang) => log(`session: the spellchecker began a dictionary download (${lang}); it should be off`));
  ses.on("will-download", (e) => e.preventDefault());
  await ses.setProxy({ mode: "direct" });
}

const ALLOWED_PROTOCOLS = new Set([`${CORE_SCHEME}:`, `${LAYER_SCHEME}:`, `${SEALED_SCHEME}:`, "data:", "blob:", "devtools:"]);

/** A theme asset's CSP: an SVG opened as a document runs nothing, loads nothing and has no origin of its own. */
const THEME_ASSET_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

function forbidden(): Response {
  return new Response("forbidden", { status: 403, headers: commonHeaders() });
}

function notFound(): Response {
  return new Response("not found", { status: 404, headers: commonHeaders() });
}

function fileResponse(path: string, type: string, headers: Record<string, string>): Response {
  try {
    return new Response(readFileSync(path), { headers: { ...headers, "Content-Type": type } });
  } catch {
    return notFound();
  }
}

/** Serves the core root (`moss-core://app/`) and the layers on the UI session, and keeps the session off the
 *  network: no plugin layer declares a host until lane B's registry hands them over, so every request outside the
 *  app's own schemes is cancelled. */
export interface UiSessionOptions {
  /** Layers served without `Connection-Allowlist`: only the UI test's positive control for the DNS probe, and only in
   *  an unpackaged run (index.ts decides). */
  unguardedLayers?: ReadonlySet<string>;
  /** The home's plugin data folders, `<home>/plugin-data`: what a plugin shares with its own pages (its `shared/`
   *  folder) is served at `/_d/<id>/…` to its own layer only, inert data and media. */
  pluginDataDir?: string;
  /** A plugin's own icon for the Plugins page's lists (`plugin-icon.ts`): served at `/_icon/<id>` in the moss tree's
   *  layer only, a raster picture or nothing. */
  pluginIcon?: (id: string) => Promise<{ data: Buffer; type: string } | undefined>;
  /** The files the user handed plugins' pages (`files.pick*`), served at `/_g/<id>` on the plugin's own layer: the same
   *  record `installIpc` fills. Without it nothing is served there. */
  grants?: FileGrants;
}

/** The most one file of the user's own model may be (the core's import refuses more). */

export function installUiSession(ses: Session, runtime: UiRuntime, dirs: { core: string; layer: string }, log: (line: string) => void, options: UiSessionOptions = {}): void {
  // MOSS's thin scroll bars on every OS but macOS (scroll-bars.ts): the sealed pages carry them as the layer documents do.
  SEALED_BARS.on = thinBarsOn(process.platform);
  ses.protocol.handle(CORE_SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.host !== "app") return notFound();
    const name = url.pathname === "/" ? (url.searchParams.has("surface") || url.searchParams.has("render") ? "surface.html" : "index.html") : url.pathname.slice(1);
    const file = normalize(join(dirs.core, ...name.split("/")));
    if (!isInside(dirs.core, file)) return forbidden();
    const type = mediaType(file) ?? (file.endsWith(".html") ? "text/html; charset=utf-8" : undefined);
    if (type === undefined) return notFound();
    // The core's document is the top of every window: same-origin opener policy (with the embedder policy of `commonHeaders`) is
    // what lets a frame of it be cross-origin isolated; it severs `window.opener`, which no window of the app uses (popups are denied).
    return fileResponse(file, type, { ...(type.startsWith("text/html") ? withMicrophone(commonHeaders(), "*") : commonHeaders()), ...(type.startsWith("text/html") ? { "Content-Security-Policy": CORE_CSP, "Cross-Origin-Opener-Policy": "same-origin" } : {}) });
  });

  // The sealed frames' own scheme (§5.5; E-M3): the frame's page answered once, served once, from the store's own
  // copy of the card's sealed content. What runs in it is the page's own check (IOv2 in E-M3's next piece); its
  // answers go over the preload's own channel (`moss:sealed-answer`). Nothing in production relaxes `isTrusted`
  // or the open-delay: there is no `trust` knob. Serving is single-use per token (the store marks it); the token
  // itself is 20 crypto-random bytes, so no header gate is needed.
  ses.protocol.handle(SEALED_SCHEME, async (request) => {
    const url = new URL(request.url);
    // A render window's placeholder (`moss-sealed://placeholder/<id>`, runtime.ts): served once, a page with no
    // token and no answer bridge.
    if (url.host === "placeholder") {
      const served = runtime.servePlaceholder(url.pathname.replace(/^\//, "").slice(0, 64));
      return served === undefined ? notFound() : new Response(served.html, { headers: served.headers });
    }
    // Minted URLs are `moss-sealed://card/<cardId>/<element>?token=…` (parts and the fallback alike); the token's
    // single use is the real gate.
    if (url.host !== "card") {
      log(`sealed: refusing a sealed load (bad host)`);
      return notFound();
    }
    const token = url.searchParams.get("token");
    if (token === null || token === "" || token.length > 128) {
      log(`sealed: refusing a sealed load (bad token)`);
      return forbidden();
    }
    await runtime.iconReady(token);
    const serving = runtime.serveSeal(token);
    if (serving === undefined) {
      log(`sealed: refusing a sealed load (no channel)`);
      return forbidden();
    }
    return new Response(serving.html, { headers: serving.headers });
  });

  ses.protocol.handle(LAYER_SCHEME, (request) => {
    const url = new URL(request.url);
    const layer = url.host;
    if (url.pathname === "/") {
      const mount = runtime.serveDocument(layer, url.searchParams.get("mount"));
      if (mount === undefined) return forbidden();
      const doc = runtime.mountForDocument(mount);
      // The microphone policy by one rule for every layer (`layerMicrophone`): open while its own layer holds `microphone`. The
      // permission itself is main's (microphone.ts), by the requesting frame's own layer.
      const microphone = layerMicrophone(doc.layer, (l) => runtime.layerHolds(l, "microphone"));
      const headers = layerHeaders("text/html; charset=utf-8", [], doc.layers, doc.layer !== "moss", microphone, runtime.layerServesPages(doc.layer));
      // The DNS probe's positive control (the UI test, unpackaged runs only): the same document without its allowlist.
      if (options.unguardedLayers?.has(doc.layer) === true) delete headers["Connection-Allowlist"];
      return new Response(layerDocument({ css: doc.assets.css, title: doc.name, bars: thinBarsOn(process.platform) }), { headers });
    }
    if (url.pathname.startsWith("/_icon/")) {
      // The Plugins page's lists: a plugin's icon, even one off or waiting for its OK, as a small still raster picture
      // only (plugin-icon.ts). Who asks is checked before this, by the requesting frame (`onBeforeRequest`); this
      // host check is a second lock, not the gate.
      if (layer !== "moss" || options.pluginIcon === undefined) return forbidden();
      let id: string;
      try {
        id = decodeURIComponent(url.pathname.slice("/_icon/".length));
      } catch {
        return notFound();
      }
      return options.pluginIcon(id).then(
        (icon) => (icon === undefined
          ? notFound()
          : new Response(new Uint8Array(icon.data), { headers: { ...commonHeaders(), "Content-Type": icon.type, "Content-Security-Policy": THEME_ASSET_CSP } })),
        () => notFound(),
      );
    }
    if (url.pathname.startsWith("/_moss/")) {
      const file = normalize(join(dirs.layer, ...url.pathname.slice("/_moss/".length).split("/")));
      if (!isInside(dirs.layer, file)) return forbidden();
      const type = mediaType(file);
      if (type === undefined) return notFound();
      // The `moss` tree's bundle is served only in the `moss` layer, and no source map to anyone.
      if (url.pathname.endsWith(".map")) return notFound();
      if (/^moss\.(js|css)$/.test(url.pathname.slice("/_moss/".length)) && layer !== "moss") return forbidden();
      return fileResponse(file, type, layerHeaders(type));
    }
    if (url.pathname.startsWith("/_p/")) {
      const [, , encoded, ...rest] = url.pathname.split("/");
      let id: string;
      let path: string;
      try {
        id = decodeURIComponent(encoded ?? "");
        path = rest.map((p) => decodeURIComponent(p)).join("/");
      } catch {
        return notFound();
      }
      // A layer serves its own plugin's files only.
      const plugin = runtime.registry.find((p) => p.id === id && p.layer === layer);
      if (plugin === undefined) return forbidden();
      let file: string;
      try {
        file = pluginFile(plugin, path);
      } catch {
        return notFound();
      }
      const type = mediaType(file);
      if (type === undefined) return forbidden();
      return fileResponse(file, type, layerHeaders(type));
    }
    if (url.pathname.startsWith("/_b/")) {
      // A plugin's client the core built at load (its view's `clientBuild`): on its own layer's origin only, with a
      // shipped client's headers, and only while the file is the one the core built.
      const [, , encoded, key, name, ...more] = url.pathname.split("/");
      if (more.length > 0) return notFound();
      let id: string;
      let file: string;
      try {
        id = decodeURIComponent(encoded ?? "");
        file = decodeURIComponent(name ?? "");
      } catch {
        return notFound();
      }
      const plugin = runtime.registry.find((p) => p.id === id && p.layer === layer);
      if (plugin === undefined) return forbidden();
      const bytes = builtClientFile(plugin, key ?? "", file);
      if (bytes === undefined) return notFound();
      const type = "text/javascript; charset=utf-8";
      return new Response(bytes, { headers: { ...layerHeaders(type), "Content-Type": type } });
    }
    if (url.pathname.startsWith("/_x/")) {
      // A plugin's pinned download (its manifest's `downloads`, placed by the engine): on its own layer's origin only, as
      // `/_p/` checks it, from the folder of the hash it pins now, by `/_p/`'s types (never HTML), streamed.
      const [, , encodedId, encodedName, ...rest] = url.pathname.split("/");
      let id: string;
      let name: string;
      let path: string;
      try {
        id = decodeURIComponent(encodedId ?? "");
        name = decodeURIComponent(encodedName ?? "");
        path = rest.map((p) => decodeURIComponent(p)).join("/");
      } catch {
        return notFound();
      }
      const plugin = runtime.registry.find((p) => p.id === id && p.layer === layer);
      if (plugin === undefined) return forbidden();
      const served = downloadFile(plugin, name, path);
      if (served === "forbidden") return forbidden();
      if (served === "missing") return notFound();
      return rangeResponse(served.file, served.type, layerHeaders(served.type), DOWNLOAD_FILE_MAX_BYTES, request.headers.get("range"));
    }
    if (url.pathname.startsWith("/_d/") && options.pluginDataDir !== undefined) {
      // What a plugin of this layer shares with its own pages (`<home>/plugin-data/<id>/shared/`): inert data and media, to
      // this layer only (the frame was checked before, `ownDataRequest`; this host check is a second lock).
      const id = ownDataPlugin(url.pathname);
      const owner = id === undefined ? undefined : runtime.registry.find((p) => p.id === id && p.layer === layer);
      if (owner === undefined) return forbidden();
      const served = ownDataFile(options.pluginDataDir, owner.id, url.pathname);
      if (served === "forbidden") return forbidden();
      if (served === "missing") return notFound();
      return modelResponse(served.file, served.type, { ...commonHeaders(), "Content-Security-Policy": THEME_ASSET_CSP }, served.maxBytes);
    }
    if (url.pathname.startsWith("/_g/") && options.grants !== undefined) {
      // A file the user handed this plugin's page (`files.pickOpen`, `files.pickSave`): only its own READ-capable grant on
      // a file, with Range support, never a listing. The id alone names it; whose it is, is the layer's plugin.
      const rest = url.pathname.slice("/_g/".length);
      if (rest.includes("/")) return notFound();
      const range = request.headers.get("range");
      for (const p of runtime.registry) {
        if (p.layer !== layer) continue;
        if (options.grants.byId(p.id, rest) !== undefined) return grantResponse(options.grants, p.id, rest, range, commonHeaders());
      }
      return forbidden();
    }
    if (url.pathname.startsWith("/_t/")) {
      // A theme's or a layout's images and fonts, a bot's portrait (the core's `assetUrl`) and a plugin's icon, in every layer they
      // reach (§5.5): only a plugin with themes, style entries, a bot's layout or a bot, only images and fonts, inside
      // its folder; and the files a plugin's point entries bring (`dataFiles`), by their declared kinds. Never a document: an SVG opened as a page gets no origin.
      const [, , encoded, ...rest] = url.pathname.split("/");
      let id: string;
      let path: string;
      try {
        id = decodeURIComponent(encoded ?? "");
        path = rest.map((p) => decodeURIComponent(p)).join("/");
      } catch {
        return notFound();
      }
      // A plugin's own picture (its view's `icon`) too, by that exact path: the Plugins page's lists; and a plugin whose point
      // entries bring files (`dataFiles`).
      const looks = (p: (typeof runtime.registry)[number]) => p.isBot || p.themes.length > 0 || p.entries.some((e) => e.style !== undefined) || (p.icon !== undefined && p.icon === path) || entryIcon(p, path);
      const plugin = runtime.registry.find((p) => p.id === id && (looks(p) || p.dataFiles.length > 0));
      if (plugin === undefined) return forbidden();
      let file: string;
      try {
        file = pluginFile(plugin, path);
      } catch {
        return notFound();
      }
      // The files that come with a plugin's point entries (a model's binaries and JSON, a word list, a sound bank…) are its inert
      // data: served by the kinds the point's declaration names (`dataFiles`), inside the folder of the entry's file, capped,
      // nosniff and sandboxed, never as a document.
      const model = dataFile(plugin, file);
      if (model !== undefined) return modelResponse(file, model.media, { ...commonHeaders(), "Content-Security-Policy": THEME_ASSET_CSP }, model.maxBytes);
      // Let in by its data files alone: those files and nothing else of its folder.
      if (!looks(plugin)) return forbidden();
      const type = mediaType(file);
      if (type === undefined || !(type.startsWith("image/") || type.startsWith("font/"))) return forbidden();
      return fileResponse(file, type, { ...commonHeaders(), "Content-Security-Policy": THEME_ASSET_CSP });
    }
    return notFound();
  });

  // The sealed frames' scheme: handled above with its own single-use serving (E-M3's own registration). The web
  // scheme never carries a card (§5.5 "Where cards appear").
  const refused = new Set<string>();
  let earlySaid = false;
  const iconRefusals = new Set<string>();
  // A declaring plugin's own servers' pages (`server-frames.ts`): admitted only inside its layer's frames.
  const serverFrame = (holder: FrameLink | null | undefined, url: string): boolean =>
    serverPageAllowed(url, holder, (f) => {
      const w = f as unknown as WebFrameMain;
      return w.detached ? undefined : runtime.layerOfFrame({ processId: w.processId, routingId: w.routingId });
    }, (layer) => runtime.layerServesPages(layer));
  serverFrameCheck = serverFrame;
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (isServerPageUrl(details.url)) {
      const f = details.frame;
      const frame = f === undefined || f === null || f.detached ? undefined : f;
      // Who holds the page. A window's own page has no holder; any other request is held by the frame that makes it. For a frame's
      // navigation Electron's `details.frame` is the REQUESTING frame, which for an iframe the layer's document puts in itself is
      // the layer's own frame (the page's holder), not the new iframe (about:blank until it commits, whose holder is its parent).
      // Both readings are handled by what main knows: a frame bound to a layer is the requester and holds the page itself; any
      // other frame is the navigating iframe, and its parent holds it. A non-serving plugin's frame nested in a serving layer is
      // a layer frame, so it holds its own page and is refused, never judged by the layer above it.
      const bound = frame !== undefined && runtime.layerOfFrame({ processId: frame.processId, routingId: frame.routingId }) !== undefined;
      const holder = serverRequestHolder({ frame: frame as unknown as FrameLink | undefined, bound, resourceType: details.resourceType, initiatorOrigin: details.initiatorOrigin });
      const early = !bound && frame !== undefined && details.resourceType !== "mainFrame" && details.resourceType !== "subFrame" && beforeItsCommitWasHeard(frame as unknown as FrameLink, details.initiatorOrigin);
      if (serverFrame(holder, details.url)) {
        if (early && !earlySaid) {
          earlySaid = true;
          log("layers: a plugin server's page asked for its first files before its frame's address was known here (they load)");
        }
        return callback({});
      }
    }
    let protocolName = "";
    try {
      protocolName = new URL(details.url).protocol;
    } catch {
      /* refused */
    }
    // A plugin's icon (`/_icon/`): only for a frame main bound to the moss tree's layer, by the frame that asks.
    if (protocolName === `${LAYER_SCHEME}:`) {
      const f = details.frame;
      const layer = f === undefined || f === null || f.detached ? undefined : runtime.layerOfFrame({ processId: f.processId, routingId: f.routingId });
      // A layer's own data (`/_d/`): only for a frame main bound to that same layer.
      if (ownDataRequest(layer, details.url) === "refuse") {
        log(`layers: cancelled a request for another layer's own data from ${layer === undefined ? "a frame main doesn't know" : `the ${layer} layer's frame`}`);
        return callback({ cancel: true });
      }
      if (iconRequest(layer, details.url) === "refuse") {
        // Said once per icon and asker: a frame main doesn't know, or another layer's.
        const id = (() => {
          try {
            return decodeURIComponent(new URL(details.url).pathname.slice("/_icon/".length)).slice(0, 64);
          } catch {
            return "?";
          }
        })();
        const said = `${layer ?? ""}\u0000${id}`;
        if (!iconRefusals.has(said) && iconRefusals.size < 1000) {
          iconRefusals.add(said);
          log(`layers: cancelled ${id}'s icon for ${layer === undefined ? "a frame main doesn't know" : `the ${layer} layer's frame`}`);
        }
        return callback({ cancel: true });
      }
    }
    if (ALLOWED_PROTOCOLS.has(protocolName)) return callback({});
    const origin = details.initiatorOrigin ?? "unknown";
    if (!refused.has(origin)) {
      refused.add(origin);
      log(`layers: refused a request to the network from ${origin} (no layer declares a host yet)`);
    }
    callback({ cancel: true });
  });
  // A declaring plugin's server page is framed inside a layer document, and the app's documents are COEP `credentialless`: a
  // response that doesn't opt in (CORP, COEP) is blocked, and a page that nests frames or workers from its own origin (an editor's
  // webviews) needs every one of them to. The request filter above has already refused whatever wasn't admitted, so only admitted
  // pages get here; the headers a server didn't send are added, never changed (`server-frames.ts`).
  ses.webRequest.onHeadersReceived((details, callback) => {
    // A redirect (an editor's server sends the person from `/?tkn=…` to `/?folder=…`) is left as the server sent it: a rewritten redirect
    // response ends in ERR_UNSAFE_REDIRECT. Its target page gets the headers.
    if (details.statusCode >= 300 && details.statusCode < 400) return callback({});
    const added = serverOptInHeaders(details.url, details.responseHeaders);
    callback(added === undefined ? {} : { responseHeaders: added });
  });
}

/** The UI session's check for a declaring plugin's server page (set by `installUiSession`): the frame-navigation guard
 *  lets a subframe go to one only when it passes. */
let serverFrameCheck: ((holder: FrameLink | null | undefined, url: string) => boolean) | undefined;

/** The guards every app window's page gets: no popups, no navigation away, no `<webview>`, WebRTC's UDP only through
 *  a proxy (the E-M0 review's B3: with Connection-Allowlist it read zero on every vector with a positive control). */
export function guardContents(wc: WebContents, log: (line: string) => void): void {
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (e) => e.preventDefault());
  wc.on("will-frame-navigate", (e) => {
    if (e.isMainFrame) {
      // A fallback card's own window is a main frame on the sealed scheme; every other main frame stays on the core.
      if (!e.url.startsWith(`${CORE_SCHEME}://app/`) && !e.url.startsWith(`${SEALED_SCHEME}://`)) {
        log(`layers: a window tried to leave for ${e.url.slice(0, 120)}`);
        e.preventDefault();
      }
      return;
    }
    // A sealed frame is an iframe on the sealed scheme inside a plugin's layer document; every other subframe stays
    // on the layer scheme.
    // A declaring plugin's own server page, in a frame inside its layer (`server-frames.ts`).
    if (isServerPageUrl(e.url) && e.frame !== null && e.frame !== undefined && serverFrameCheck?.(e.frame.parent as FrameLink | null, e.url) === true) return;
    if (!e.url.startsWith(`${LAYER_SCHEME}://`) && !e.url.startsWith(`${SEALED_SCHEME}://`)) {
      log(`layers: a frame tried to leave for ${e.url.slice(0, 120)}`);
      e.preventDefault();
    }
  });
  wc.on("will-attach-webview", (e) => e.preventDefault());
  wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
}

function frameRef(f: WebFrameMain, depth = 0): FrameRef {
  return {
    processId: f.processId,
    routingId: f.routingId,
    url: f.url,
    osPid: f.osProcessId,
    parent: f.parent !== null && depth < 1 ? frameRef(f.parent, depth + 1) : null,
  };
}

function sender(event: IpcMainEvent | IpcMainInvokeEvent): { frame: FrameRef; windowId: number } {
  const f = event.senderFrame;
  if (f === null || f.detached) throw new LayerError("the frame is gone");
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win === null) throw new LayerError("no window");
  return { frame: frameRef(f), windowId: win.id };
}

const MAX_PROPS_BYTES = 1_000_000;

function str(v: unknown, max = 256): string | undefined {
  return typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined;
}

export interface IpcHooks {
  /** What a window's shell said of its place (`app.open` waits on it). */
  shellState?(windowId: number, state: ShellState): void;
  /** A window's shell asks about a session in a window of its own (session-windows.ts), checked to come from that window's shell. */
  sessionWindow?(windowId: number, ask: unknown): void;
  /** What a window had open and what stands in its boxes (kept-windows.ts), asked by the app's own parts alone; none: nothing is kept. */
  kept?: {
    here(windowId: number, offer?: (root: string) => string): unknown;
    window(windowId: number, state: unknown): void;
    box(box: string, words: string, files: readonly string[], folder?: string | null): void;
    sent?(windowId: number, session: string, words: string, files: readonly string[]): void;
    /** The word for a file the person attached: its place, or its grant's token with the plugin that holds it. */
    file(at: { path: string } | { token: string; pluginId: string }): string | undefined;
    files(box: string): unknown;
  };
  /** How many tabs the window's shell could close now (the panel's and the session strip's): what the close chord asks. */
  shellTabs?(windowId: number, tabs: { panel: number; sessions: number }): void;
  /** Whether something dims the window now (Settings, the search, a question over it). */
  shellDimmed?(windowId: number, on: boolean): void;
  /** The root's measured title-bar area, for the frame's variables. */
  frameMetrics(windowId: number, m: { top: number; start: number; end: number }): void;
  /** The text size's factor of a window (text-size.ts): a place in its pages is that many times as far in its points. None: 1. */
  textFactor?(windowId: number): number;
  /** Handed over once: puts every native view of a window where its page last said, after the window's factor changed. */
  placesAgain?(again: (windowId: number) => void): void;
  /** A command from the root (restart normally, open the plugin manager…). */
  rootCommand(windowId: number, name: string): void;
  /** A call from one of the core's own pages in the root (core-pages.ts checks it). */
  rootCall(windowId: number, name: string, params: unknown): Promise<unknown>;
  /** A surface window's own request: show or hide, its size or place, where it takes clicks. */
  surface(windowId: number, request: Record<string, unknown>): void;
  /** A surface window's environment: the OS, the display server, its display. */
  surfaceEnvironment(windowId: number): SurfaceEnvironment | undefined;
  /** Opens a place in the main window for a part of the plugin `pluginId`. */
  open(pluginId: string, target: OpenTarget): Promise<void>;
  /** Opens a checked http or https address in the person's browser for a part of the plugin `pluginId`. */
  openLink?(pluginId: string, url: string): void;
  /** Whether the engine that runs now has private chats. */
  privateChats?(): boolean;
  /** Where a part's native view goes in the window (undefined: nowhere now); `used` when the person just used it. */
  viewFrame(windowId: number, mount: string, name: string, bounds: Rect | undefined, used: boolean): void;
  /** A part's plugin-API call, on its plugin's own connection to the core. */
  api(pluginId: string, method: string, params: unknown): Promise<unknown>;
  /** The watches each frame opened, so its going ends them (frame-watches.ts). */
  frameWatches?: FrameWatches;
  /** One key press or click of the user's the main process saw land IN THE CALLER'S OWN FRAME (`frameId`), spent (the
   *  SendGate's `takeIn`, F2): a press in another frame of the window is not the caller's, and is left unspent. */
  takeGesture(windowId: number, frameId: string, arrived?: number): boolean;
  /** Whether this watch of a screen is the one the person's press in the floating picture just brought back (float/): once, and no other screen. */
  watchAgain?(params: unknown): boolean;
  /** Waits (briefly) until the window's latest press knows which frame it landed in (a click asks the frames under the
   *  pointer a moment after it), so `takeGesture` can tell. */
  settleGesture?(windowId: number): Promise<void>;
  /** A visible part asks for the `browser` area (on), or unsubscribed or was refused (off): the app unsubscribes its plugin's
   *  connection when the last such part goes (browser-calls.ts `BrowserAreaFrames`). */
  browserArea?(pluginId: string, mount: string, on: boolean): void;
  /** A watch opened on a `browser.*` call: its values go only to the plugin's visible documents. */
  noteBrowserWatch?(watch: string): void;
  /** Whether part `mount`'s own browser view is bound to tab `tab` (live or paused: browser-calls.ts `ViewBindings`). */
  showsTab?(windowId: number, mount: string, tab: string): boolean;
  /** A part's Browser call answered (its view's binding follows its show, open-and-show, hide and close). */
  noteBrowserResult?(mount: string, method: string, params: unknown, result: unknown): void;
  /** The bundled tree's call, already checked against the table (`tree-calls.ts`), on the app's own connection. */
  treeRequest(method: string, params: unknown): Promise<unknown>;
  /** Main's native folder or file dialog over a window, for the Plugins page's `ui.pick`: the path, or undefined. */
  pick?(windowId: number, kind: "folder" | "file", filters: readonly { name: string; extensions: string[] }[] | undefined, use: PickUse): Promise<string | undefined>;
  /** Main's native open, folder or save dialog over a window, for a plugin page's `files.pick*`: the chosen paths, none on cancel. */
  pickFiles?(windowId: number, request: DialogRequest): Promise<string[]>;
  /** The files the person gave the app from outside for this session's message box (`undefined`: the one a session is started from): once, then none. */
  handedFiles?(session: string | undefined): string[];
  /** The folder they gave it for a new session, by the name the page was given for it. */
  handedFolder?(name: string): string | undefined;
  /** Tells the core about a grant (`plugin.grant.add`): throws with a reason the user may be shown when the core refuses it,
   *  answers `"unserved"` when the core has no such call yet. */
  registerGrant?(grant: Grant): Promise<"ok" | "unserved">;
  /** The grants main holds (shared with `installUiSession`'s media route). */
  grants?: FileGrants;
  /** Opens the app's own key dialog for a plugin's key (the Plugins page's `ui.secret`, checked as one). */
  openKey?(target: KeyTarget): Promise<boolean>;
  /** Opens the setup guide again (`app.openSetup`, the person's press in Settings). */
  openGuide?(): Promise<void>;
  /** Brings MOSS Code forward at a session: this process's window, or the program the engine starts for its host. */
  showSession?(session: string): Promise<void>;
  /** What the last update changed (`app.news`). */
  news?: { page(): string | undefined; looked(): void };
  /** The downloaded update (`app.update`, `app.installUpdate`). */
  appUpdate?: TreeRoute["appUpdate"];
  /** Main's own native question before Settings raises an environment's level to Fully automatic (`settings.set`). */
  confirmFullyAutomatic?(windowId: number, q: FullyAutomaticQuestion): Promise<boolean>;
  /** A key press or paste in a terminal part's element, to write what the main process derives from its own input;
   *  `frameId` names the focused frame (the review's S2: the record the main process keeps is per frame). */
  terminalInput(windowId: number, frameId: string, pluginId: string, terminalId: string, input: { kind: "key"; key: string } | { kind: "paste" }): Promise<void>;
  /** The user's own words from a `moss` surface's part (`user.send`), after the gate. */
  userSend(windowId: number, to: unknown, message: { text: string; wait?: true; images?: unknown; files?: unknown }, active: boolean, frameId: string): Promise<{ seq?: number }>;
  /** A talk to one session from a part whose plugin holds `user.send` (`talk.open`), after the same gate. */
  talk(windowId: number, pluginId: string, to: { session: unknown; environment?: unknown }, active: boolean, frameId: string): Promise<unknown>;
  /** The shell's press on a drag region (`shell`: the main process's own record says this is the shell in `app.root`). */
  windowDrag(windowId: number, shell: boolean): void;
  /** The session a window shows now, as the `moss` layer's shell says (null: none). */
  activeSession(windowId: number, session: string | null): void;
  /** Where a web page part's view goes in the window (undefined: hidden). */
  webFrame(windowId: number, mount: string, web: { plugin: UiPlugin; web: Readonly<Record<string, unknown>> }, bounds: Rect | undefined): void;
  /** Where the page of an MCP tool call goes in the window (undefined: hidden), `key` naming the placement; `note` carries what
   *  the window hears of it (its height, or that no page could be shown). `larger`: whether that place is its larger one (undefined: it has none). The state the view is in now. */
  appFrame?(windowId: number, key: string, call: { session: string; callId: string }, bounds: Rect | undefined, note: (n: AppNote) => void, larger?: boolean): "pending" | "shown" | "hidden";
  /** What is known of that page already (its height, whether it can be shown larger), for a place that draws it anew. */
  appKnown?(key: string): { height?: number; can?: true };
  /** Its place is no longer drawn: the page closes (a file of the library; a tool call's stays behind, for when it is scrolled back to). */
  appGone?(key: string): void;
  /** Shows a checked menu at a point in the window; the id picked, or null. */
  menu(windowId: number, items: MenuItem[], point: { x: number; y: number }): Promise<string | null>;
  /** A sealed button's answer: the app signs it with the answer key over the frame's own channel (§5.5; E-M3), the
   *  computer-use gate first, in the main process (B3). `senderKey` is the sender frame's own key, checked against the
   *  mint's binding (B4). */
  sealedAnswer(token: string, option: string | undefined, senderKey: string, children?: readonly string[], press?: PressRef, unlock?: { password: string; keep: boolean }): Promise<{ accepted: boolean; reason?: string; /** Why, for the card itself. */ say?: string; key?: "changed" | "fault"; again?: true; covered?: "this" | "moss" | "code" | "host" | "ours" }>;
  /** A sealed frame's page reports its own visibility (IOv2), so the main process can disarm the fallback once all of
   *  a card's buttons show (§5.5's fallback rule). Checked like the answer: the sender must be the sealed frame its
   *  token was served to. */
  sealedVisible(token: string, visible: boolean, terms?: unknown): void;
  /** The report a press asked for: the button showed whole and uncovered at the press (`seen`), after `ms`. */
  sealedFresh(token: string, seen: boolean, ms: number, press: PressRef): void;
  /** A press the sealed page saw and what it did with it (one of `SEALED_PRESS_WORDS`). */
  sealedPress(token: string, what: string, press?: PressRef, senderWindow?: number): void;
  /** The key that allows a card (card-extras.ts): whether its button was told of the press. */
  cardKey(windowId: number, cardId: string, frameId: string): boolean;
  /** Whether the note is kept to go with the answer. */
  cardNote(cardId: string, text: string): boolean;
  readNextLevel(cardId: string): Promise<void>;
  readStep(cardId: string): Promise<void>;
  /** The app's own card page says how tall it is, so its window fits it (a number, nothing else). */
  sealedSize(token: string, height: number): void;
  /** The app's own card page asks for its card's Review (`plugin.review`): only that page, on its own token. */
  sealedReview(token: string, peek: boolean): Promise<{ state: string; report?: string; why?: string; model?: string }>;
}

function rect(v: unknown): Rect | undefined {
  if (v === null || typeof v !== "object") return undefined;
  const { x, y, width, height } = v as Record<string, unknown>;
  return [x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n)) ? { x: x as number, y: y as number, width: width as number, height: height as number } : undefined;
}

/** The IPC the preload's bridge speaks. Every call is bound to its sender's frame. */
export function installIpc(runtime: UiRuntime, hooks: IpcHooks, log: (line: string) => void, stats?: IpcStats): () => void {
  /** A gestured call's press, for the frame that sent it (F2): the frame's own activation, and a press the main process saw land in
   *  that very frame. Waits for a click's frame to be known first, only when the frame reports activation (nothing else can
   *  spend a press). */
  const fid = (f: { processId: number; routingId: number }) => `${f.processId}:${f.routingId}`;
  /** The shell API's calls that spend no press (`routeShell` answers them before its gesture). */
  const SHELL_NO_PRESS: ReadonlySet<string> = new Set(["state", "apps", "account", "dragWindow", "provide"]);
  const pressIn = async (s: { windowId: number; frame: { processId: number; routingId: number } }, active: unknown): Promise<(windowId: number) => boolean> => {
    const arrived = Date.now();
    if (active === true) await hooks.settleGesture?.(s.windowId);
    return (w) => frameGesture(active, () => hooks.takeGesture(w, fid(s.frame), arrived));
  };
  /** What the shell last said of each window's place, for the plugin frames that read it (`shell.state`). */
  const shellWindows = new Map<number, { state: ShellState; apps: ShellApp[] }>();
  const trailSeen = new Map<number, TrailSeen>();
  /** Which essential handles a shown bot's own frames offer (`shell.provide`), by window and frame; only while a bot of the plugin shows its tab. */
  const shellProvides = new Map<number, Map<string, Set<string>>>();
  const sayProvides = (windowId: number): void => {
    const state = shellWindows.get(windowId)?.state;
    const alive = (key: string): boolean => {
      const [, processId, routingId] = key.split(":");
      const f = webFrameMain.fromId(Number(processId), Number(routingId));
      return f !== undefined && f !== null && !f.detached;
    };
    runtime.rootPartMessage(windowId, { type: "shell-provides", ...providedNow(shellProvides.get(windowId) ?? new Map(), state, alive) });
  };
  runtime.send = (frame, message: LayerMessage) => {
    const f = webFrameMain.fromId(frame.processId, frame.routingId);
    if (f === undefined || f === null || f.detached) return;
    stats?.sent(message.type);
    if (stats !== undefined && message.type === "api-event") { const t = (message as { params?: { type?: unknown } }).params?.type; if (typeof t === "string") stats.detail(`ev:${t}`, NAMED_EVENTS.has(t)); }
    f.send("moss:message", message);
  };
  const handle = (channel: string, fn: (event: IpcMainInvokeEvent, arg: Record<string, unknown>) => unknown) =>
    ipcMain.handle(channel, (event, arg) => {
      stats?.received(channel);
      return fn(event, (arg ?? {}) as Record<string, unknown>);
    });
  const on = (channel: string, fn: (event: IpcMainEvent, arg: Record<string, unknown>) => void) =>
    ipcMain.on(channel, (event, arg) => {
      stats?.received(channel);
      try {
        fn(event, (arg ?? {}) as Record<string, unknown>);
      } catch (err) {
        if (!(err instanceof LayerError)) log(`layers: ${channel} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

  handle("moss:describe", (event, a) => {
    const s = sender(event);
    return runtime.describe(s.frame, s.windowId, str(a.token, 128));
  });
  handle("moss:resolve", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    const spot = str(a.spot, 128);
    if (mount === undefined || spot === undefined) throw new LayerError("bad request");
    const hints = typeof a.hints === "object" && a.hints !== null ? (a.hints as { session?: unknown; entry?: unknown; bot?: unknown; instance?: unknown }) : {};
    // The `<Spot>` instance asking: one that is sent must be a valid id (answering a bad one as if none came would put it back on the
    // places every caller without one shares, the very thing an instance is for); one that is not sent is a caller built before them.
    if (hints.instance !== undefined && !isInstanceId(hints.instance)) throw new LayerError("bad request");
    return runtime.resolve(s.frame, mount, spot, str(a.key), { ...(str(hints.session, 32) ? { session: str(hints.session, 32)! } : {}), ...(str(hints.entry, 300) ? { entry: str(hints.entry, 300)! } : {}), ...(str(hints.bot, 81) ? { bot: str(hints.bot, 81)! } : {}), ...(isInstanceId(hints.instance) ? { instance: hints.instance } : {}) });
  });
  handle("moss:entries", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    const spot = str(a.spot, 128);
    if (mount === undefined || spot === undefined) throw new LayerError("bad request");
    return runtime.entries(s.frame, mount, spot, str(a.key), str(a.bot, 81), str(a.session, 32));
  });
  handle("moss:reload", (event, a) => {
    const s = sender(event);
    const child = str(a.child, 32);
    return child === undefined ? undefined : runtime.reload(s.frame, child);
  });
  on("moss:props", (event, a) => {
    const child = str(a.child, 32);
    if (child === undefined) return;
    if (JSON.stringify(a.props ?? null).length > MAX_PROPS_BYTES) {
      log(`layers: props for ${child} were too large and were dropped`);
      runtime.propsDropped(sender(event).frame, child);
      return;
    }
    runtime.setProps(sender(event).frame, child, a.props);
  });
  on("moss:callback", (event, a) => {
    const id = str(a.id, 32);
    if (id === undefined || !Array.isArray(a.args) || JSON.stringify(a.args).length > MAX_PROPS_BYTES) return;
    runtime.callback(sender(event).frame, id, a.args);
  });
  on("moss:size", (event, a) => {
    if (typeof a.height === "number") runtime.reportSize(sender(event).frame, a.height);
  });
  on("moss:drawn", (event) => runtime.reportDrawn(sender(event).frame));
  // A frame holds itself awake: the sender is the frame, never an argument, so it can hold no other.
  on("moss:hold", (event, a) => {
    if (typeof a.held === "boolean") runtime.holdAwake(sender(event).frame, a.held, a.survivesQuit === true, a.kept === true || a.kept === "older" ? a.kept : false);
  });
  on("moss:typing", (event, a) => {
    if (typeof a.on === "boolean") runtime.typing(sender(event).frame, a.on);
  });
  on("moss:release", (event, a) => {
    if (!Array.isArray(a.mounts)) return;
    runtime.release(sender(event).frame, a.mounts.filter((m): m is string => typeof m === "string").slice(0, 1000));
  });
  // Answers whether the frame went to sleep: false for one that holds unsaved work (its parent then leaves it awake).
  handle("moss:sleep", (event, a) => {
    const child = str(a.child, 32);
    return child === undefined ? false : runtime.sleep(sender(event).frame, child);
  });
  handle("moss:wake", (event, a) => {
    const child = str(a.child, 32);
    return child === undefined ? undefined : runtime.wake(sender(event).frame, child);
  });
  on("moss:surface", (event, a) => {
    const id = runtime.surfaceOf(sender(event).frame);
    if (id !== undefined) hooks.surface(id, a);
  });
  handle("moss:surface-environment", (event) => {
    const id = runtime.surfaceOf(sender(event).frame);
    return id === undefined ? undefined : hooks.surfaceEnvironment(id);
  });
  handle("moss:open", async (event, a) => {
    const mount = str(a.mount, 32);
    if (mount === undefined) throw new LayerError("bad request");
    const pluginId = runtime.partOf(sender(event).frame, mount);
    const target = openTarget(a.target);
    if (target === undefined) throw new LayerError("not a place the app opens");
    // It brings the main window up: `shell.control`, and the user's own press in that frame, one open per press.
    const press = await pressIn(sender(event), a.active);
    const refused = openRefusal(runtime.capabilitiesOf(sender(event).frame, mount), () => press(sender(event).windowId));
    if (refused !== undefined) {
      log(`open: ${pluginId}: refused (${refused})`);
      throw new LayerError(refused);
    }
    return hooks.open(pluginId, target);
  });
  // A link in a part, opened in the person's browser: an http or https address, on the person's own press in that frame.
  handle("moss:open-link", async (event, a) => {
    const mount = str(a.mount, 32);
    if (mount === undefined) throw new LayerError("bad request");
    const pluginId = runtime.partOf(sender(event).frame, mount);
    const press = await pressIn(sender(event), a.active);
    return openLinkFor(a.url, () => press(sender(event).windowId), (url) => hooks.openLink?.(pluginId, url));
  });
  // The menu broker: where the asking frame sits, from each document above it, then the menu at that point.
  const rects = new Map<string, { from: string; resolve: (r: Rect | undefined) => void }>();
  on("moss:rect-reply", (event, a) => {
    const id = str(a.id, 64);
    const f = event.senderFrame;
    const waiting = id === undefined ? undefined : rects.get(id);
    if (waiting === undefined || f === null || `${f.processId}:${f.routingId}` !== waiting.from) return;
    rects.delete(id!);
    waiting.resolve(rect(a.rect));
  });
  const askRect = (parent: { processId: number; routingId: number }, child: string) => new Promise<Rect | undefined>((resolve) => {
    const id = randomBytes(12).toString("hex");
    const timer = setTimeout(() => {
      rects.delete(id);
      resolve(undefined);
    }, 1000);
    rects.set(id, { from: `${parent.processId}:${parent.routingId}`, resolve: (r) => {
      clearTimeout(timer);
      resolve(r);
    } });
    runtime.send(parent, { type: "rect-query", id, child });
  });
  handle("moss:menu", async (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    // The part asking must be in the asking document.
    if (mount === undefined) throw new LayerError("bad request");
    const asker = runtime.partOf(s.frame, mount);
    const checked = checkMenu(a);
    if ("error" in checked) throw new LayerError(checked.error);
    const mayGo = mayOpen(runtime.capabilitiesOf(s.frame, mount));
    const place = runtime.placeOf(s.frame);
    const chain = await Promise.all(place.steps.map((step) => askRect(step.parent, step.child)));
    if (chain.some((r) => r === undefined)) throw new LayerError("the frame's place in the window isn't known");
    const point = menuPoint({ x: typeof a.x === "number" ? a.x : 0, y: typeof a.y === "number" ? a.y : 0 }, chain as Rect[]);
    if (point === undefined) throw new LayerError("no place for the menu");
    const picked = await hooks.menu(place.windowId, checked.items, pointInWindow(point, factorOf(place.windowId)));
    // The person's own pick in the core's own menu opens its place: the part gets no press for it.
    const opens = menuOpens(checked.items, picked);
    if (opens !== undefined) {
      if (!mayGo) throw new LayerError("opening a place in MOSS's window takes the shell.control capability");
      await hooks.open(asker, opens);
    }
    return picked;
  });
  // A view stands in the window's points and its place comes in its page's own pixels: the text size's factor lies between. A part says its place
  // when it changes, and with another factor the same place is somewhere else: each is kept as said, to be put there again.
  const factorOf = (windowId: number): number => hooks.textFactor?.(windowId) ?? 1;
  const placed = new Map<string, { windowId: number; again: () => void }>();
  const inPoints = (r: Rect, chain: readonly (Rect | undefined)[], windowId: number): Rect | undefined => {
    const at = chain.some((c) => c === undefined) ? undefined : viewRect(r, chain as Rect[]);
    return at === undefined ? undefined : rectInWindow(at, factorOf(windowId));
  };
  hooks.placesAgain?.((windowId) => {
    for (const [key, p] of [...placed]) {
      if (p.windowId !== windowId) continue;
      // (Its document may be gone, or in another place: then it says so itself, if it is there at all. A part that went with its panel can't: `partOf`,
      // for a web page `webOf`, throws for it, and nothing is put back.)
      try { p.again(); } catch { placed.delete(key); }
    }
  });
  // A native view's frame (the MOSS Browser's live view): checked, clipped to the part's own frame, placed in the
  // window by each document above it. Reports from one part go in order, so a late answer never moves a view back.
  const viewSeq = new Map<string, number>();
  on("moss:view-frame", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    const name = str(a.name, 64);
    if (mount === undefined || name === undefined || !/^[a-z][a-z0-9:-]*$/.test(name)) return;
    if (!mayPlaceView(runtime.capabilitiesOf(s.frame, mount))) {
      log(`layers: ${runtime.partOf(s.frame, mount)} may not place the ${name} view (it needs the browser capability)`);
      return;
    }
    const used = a.used === true;
    const key = `${mount}|${name}`;
    const seq = (viewSeq.get(key) ?? 0) + 1;
    viewSeq.set(key, seq);
    const r = a.rect === null ? undefined : rect(a.rect);
    if (r === undefined) {
      placed.delete(`view|${key}`);
      hooks.viewFrame(s.windowId, mount, name, undefined, used);
      return;
    }
    const put = (byUse: boolean): void => {
      const place = runtime.placeOf(s.frame);
      placed.set(`view|${key}`, { windowId: place.windowId, again: () => { runtime.partOf(s.frame, mount); put(false); } });
      void Promise.all(place.steps.map((step) => askRect(step.parent, step.child))).then((chain) => {
        if (viewSeq.get(key) !== seq) return;
        hooks.viewFrame(place.windowId, mount, name, inPoints(r, chain, place.windowId), byUse);
      });
    };
    put(used);
  });
  // A web page part's view (§5.5 "Web pages"): the place its part reports, clipped to the frame, as for a native view.
  const webSeq = new Map<string, number>();
  on("moss:web-frame", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    if (mount === undefined) return;
    const web = runtime.webOf(s.frame, mount);
    const seq = (webSeq.get(mount) ?? 0) + 1;
    webSeq.set(mount, seq);
    const r = a.rect === null ? undefined : rect(a.rect);
    if (r === undefined) {
      placed.delete(`web|${mount}`);
      hooks.webFrame(web.windowId, mount, web, undefined);
      return;
    }
    const put = (): void => {
      const place = runtime.placeOf(s.frame);
      placed.set(`web|${mount}`, { windowId: place.windowId, again: () => { runtime.webOf(s.frame, mount); put(); } });
      void Promise.all(place.steps.map((step) => askRect(step.parent, step.child))).then((chain) => {
        if (webSeq.get(mount) !== seq) return;
        hooks.webFrame(place.windowId, mount, web, inPoints(r, chain, place.windowId));
      });
    };
    put();
  });
  // An MCP Apps page's view (§5.5 "MCP Apps"): the component `<AppView call>` reports the place it holds; the page is read
  // through the engine for that (session, call) and shown in a view of its own, clipped to the part's frame like a web
  // page's. Reports from one place go in order. What the view says back (its height, or that it can't be shown) goes to
  // the asking frame as an `app-view` message.
  const appSeq = new Map<string, number>();
  handle("moss:app-view", async (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    const session = str(a.session, 64);
    // A library file's id is longer than a tool call's (`madePageOf`).
    const callId = str(a.callId, 128) ?? (typeof a.callId === "string" && madePageOf(a.callId) !== undefined ? str(a.callId, 730) : undefined);
    if (mount === undefined || session === undefined || callId === undefined) throw new LayerError("bad request");
    runtime.partOf(s.frame, mount);
    // Only a part that draws a conversation (one its OK let read sessions or bots' conversations) may place a page: any other
    // part that learns a (session, call) can't open one, and so can't replace the real page's bridge under it.
    if (!mayPlaceAppView(runtime.capabilitiesOf(s.frame, mount), callId)) {
      log(`layers: ${runtime.partOf(s.frame, mount)} may not place an app view (it needs a conversation or session read capability)`);
      return { state: "hidden" };
    }
    if (hooks.appFrame === undefined) return { state: "hidden" };
    const key = `${mount}|${session}|${callId}`;
    const seq = (appSeq.get(key) ?? 0) + 1;
    appSeq.set(key, seq);
    const frame = s.frame;
    const note = (n: AppNote) => {
      try {
        runtime.send(frame, { type: "app-view", session, callId, ...(n.state === "unavailable" ? { unavailable: true } : { ...(n.height !== undefined ? { height: n.height } : {}), ...(n.can !== undefined ? { can: n.can } : {}), ...(n.asks !== undefined ? { asks: n.asks } : {}) }) });
      } catch { /* the frame went */ }
    };
    const call = { session, callId };
    const larger = typeof a.larger === "boolean" ? a.larger : undefined;
    const show = (bounds: Rect | undefined, windowId: number) => { const state = hooks.appFrame!(windowId, key, call, bounds, note, larger); return { state, ...hooks.appKnown?.(key) }; };
    const r = a.rect === null ? undefined : rect(a.rect);
    if (r === undefined) {
      appSeq.delete(key);
      placed.delete(`app|${key}`);
      if (a.gone === true && (madePageOf(callId) !== undefined || /^entry-[a-f0-9]{64}$/.test(callId)) && hooks.appGone !== undefined) { hooks.appGone(key); return { state: "hidden" }; }
      return show(undefined, s.windowId);
    }
    const put = async () => {
      const place = runtime.placeOf(frame);
      placed.set(`app|${key}`, { windowId: place.windowId, again: () => { runtime.partOf(frame, mount); void put().catch(() => placed.delete(`app|${key}`)); } });
      const chain = await Promise.all(place.steps.map((step) => askRect(step.parent, step.child)));
      if (appSeq.get(key) !== seq) return { state: "pending" };
      return show(inPoints(r, chain, place.windowId), place.windowId);
    };
    return put();
  });
  // The Plugins page's picked folders, as one-use tokens (tree-calls.ts): their paths stay in main.
  const pickTokens = new PickTokens();
  handle("moss:api", async (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    const method = str(a.method, 128);
    if (mount === undefined || method === undefined) throw new LayerError("bad request");
    if (stats !== undefined) {
      const call = (a.params as { call?: unknown } | undefined)?.call;
      const named = typeof call === "string" && isComponentCall(call) ? `${method}:${call}` : method;
      stats.detail(named, NAMED_METHODS.has(method));
    }
    const pluginId = runtime.partOf(s.frame, mount);
    const press = await pressIn(s, a.active);
    // The MOSS Browser from a component (browser-calls.ts): none from a part in the background, and an acting call only with
    // the user's own press in this part's frame (`press`: the SendGate's `takeIn`, one press, one call; a refused call spends
    // nobody's gesture).
    const reach = browserReach(method, a.params, { showing: (tab) => hooks.showsTab?.(s.windowId, mount, tab) === true });
    const browserWhy = browserRefusal(reach, { background: runtime.inBackground(s.frame, mount), takePress: () => press(s.windowId) });
    if (browserWhy !== undefined) {
      log(`layers: ${pluginId}: ${reach.kind === "none" ? method : reach.call} refused (${browserWhy}); frame ${s.frame.processId}:${s.frame.routingId}, active ${a.active === true}`);
      throw new LayerError(browserWhy);
    }
    // Files the person gave the app from outside (dropped on its icon, opened with it), for the session whose message box asks: tokens as a
    // drop's. Only the app's own parts are told of them.
    if (method === "files.handed") {
      const asked = a.params as { session?: unknown; start?: unknown } | undefined;
      // The page a session is started from holds them itself until there is one: what is in them, for a part that may start a session with files.
      if (asked?.start === true) {
        const may = runtime.capabilitiesOf(s.frame, mount);
        if (!pluginId.startsWith("moss/") || !may.has("sessions.start") || !may.has("user.send") || hooks.handedFiles === undefined) return { files: [] };
        return { files: await readHanded(hooks.handedFiles(undefined)) };
      }
      const session = str(asked?.session, 128);
      if (!pluginId.startsWith("moss/") || session === undefined || hooks.handedFiles === undefined || hooks.registerGrant === undefined || hooks.grants === undefined) return { grants: [] };
      const paths = hooks.handedFiles(session);
      if (paths.length === 0) return { grants: [] };
      return (await routeDrop({ paths, plugin: { id: pluginId, capabilities: runtime.capabilitiesOf(s.frame, mount) }, grants: hooks.grants, register: hooks.registerGrant, log })) ?? { grants: [] };
    }
    // The pickers are main's own: a plugin that holds `files`, the user's own click, main's dialog; the page gets tokens.
    if (PICK_METHODS.has(method)) {
      if (pluginId === "core" || hooks.pickFiles === undefined || hooks.registerGrant === undefined || hooks.grants === undefined) throw new LayerError("this part can't ask for a file");
      return routePick({
        method,
        params: a.params,
        plugin: { id: pluginId, capabilities: runtime.capabilitiesOf(s.frame, mount) },
        windowId: s.windowId,
        takeGesture: press,
        dialog: hooks.pickFiles,
        grants: hooks.grants,
        register: hooks.registerGrant,
        log,
        refuse: (why) => new LayerError(why),
      });
    }
    return routeCall({
      caller: runtime.partCaller(s.frame, mount),
      method,
      params: a.params,
      tokens: pickTokens,
      exportFallback: () => nativeText(runtime.coreStrings())("dialog.session"),
      ...(hooks.handedFolder ? { handedFolder: hooks.handedFolder } : {}),
      ...(hooks.pick ? { pick: (w: number, kind: "folder" | "file", filters: readonly { name: string; extensions: string[] }[] | undefined, use: PickUse) => hooks.pick!(w, kind, filters, use) } : {}),
      ...(hooks.pickFiles ? { saveAs: async (w: number, suggestedName: string, filters: readonly { name: string; extensions: string[] }[]) => (await hooks.pickFiles!(w, { kind: "save", multiple: false, forWriting: true, suggestedName, filters: filters.map((f) => ({ name: f.name, extensions: [...f.extensions] })) }))[0] } : {}),
      ...(hooks.openKey ? { openKey: (target: KeyTarget) => hooks.openKey!(target) } : {}),
      ...(hooks.openGuide ? { openGuide: () => hooks.openGuide!() } : {}),
      ...(hooks.showSession ? { showSession: (session: string) => hooks.showSession!(session) } : {}),
      ...(hooks.news ? { news: hooks.news } : {}),
      ...(hooks.appUpdate ? { appUpdate: hooks.appUpdate } : {}),
      ...(hooks.confirmFullyAutomatic ? { confirmFullyAutomatic: (w: number, q: { environment: string; self: boolean; choice: string }) => hooks.confirmFullyAutomatic!(w, q) } : {}),
      ...(hooks.openLink ? { openLink: (url: string) => hooks.openLink!(pluginId, url) } : {}),
      ...(hooks.privateChats ? { privateChats: hooks.privateChats } : {}),
      // The key press or click must have come to THIS frame: its own transient activation (read in the preload) AND a press the
      // main process saw land in this frame (F2); a refused call spends nobody's gesture.
      takeGesture: (w: number) => press(w) || (method === "screen.remote.watch" && hooks.watchAgain?.(a.params) === true),
      request: hooks.treeRequest,
      // A session a part started (the person's own press) is shown: the window takes the session's tab (spec revision 20, §9.5).
      openSession: (windowId: number, session: string) => runtime.rootPartMessage(windowId, { type: "shell-act", act: { kind: "go", target: { session } } }),
      entries: (spot) => runtime.entries(s.frame, mount, spot),
      layer: () => {
        const got = method !== "plugin.layer.call" ? hooks.api(pluginId, method, a.params)
          : layerCallParams(a.params, { field: (key) => settingField({ request: hooks.treeRequest }, pluginId, key), press: () => press(s.windowId) }).then((params) => hooks.api(pluginId, method, params));
        // The `browser` area, by the visible part that asked for it (a background part's ask was refused above).
        const areas = (a.params as { areas?: unknown } | undefined)?.areas;
        if ((method === "events.subscribe" || method === "events.unsubscribe") && Array.isArray(areas) && areas.includes("browser")) {
          // Counted from its ask on, and no longer when that was refused: a part leaving meanwhile doesn't end what this one asked for.
          if (method === "events.subscribe") {
            hooks.browserArea?.(pluginId, mount, true);
            void got.catch(() => hooks.browserArea?.(pluginId, mount, false));
          } else void got.then(() => hooks.browserArea?.(pluginId, mount, false), () => undefined);
        }
        if (reach.kind !== "none") void got.then((r) => hooks.noteBrowserResult?.(mount, method, a.params, r), () => undefined);
        const watched = (a.params as { call?: unknown } | undefined)?.call;
        if (method === "plugin.layer.watch" && typeof watched === "string" && watched.startsWith("browser.")) {
          void got.then((r) => { const w = (r as { watch?: unknown } | undefined)?.watch; if (typeof w === "string") hooks.noteBrowserWatch?.(w); }, () => undefined);
        }
        // A frame's watch is the frame's: noted, so the frame's going ends it (frame-watches.ts).
        const fw = hooks.frameWatches;
        if (fw === undefined) return got;
        if (method === "plugin.layer.unwatch") {
          const w = (a.params as { watch?: unknown } | undefined)?.watch;
          if (typeof w === "string") fw.forget(mount, w);
        }
        if (method !== "plugin.layer.watch") return got;
        return got.then((r) => {
          const w = (r as { watch?: unknown } | undefined)?.watch;
          if (typeof w === "string") fw.add(mount, pluginId, w);
          return r;
        });
      },
      log,
      refuse: (why) => new LayerError(why),
    }).catch((err: unknown) => { throw forPage(err); });
  });
  // A file dropped on a plugin's page (the preload read the real paths of a trusted drop): tokens like a pick's, for a plugin
  // that holds `files`, sent back to that frame's page as `files-dropped`.
  on("moss:drop-files", (event, a) => {
    const s = sender(event);
    const who = runtime.documentPlugin(s.frame);
    if (hooks.registerGrant === undefined || hooks.grants === undefined) return;
    void routeDrop({
      paths: a.paths,
      plugin: who === undefined ? undefined : { id: who.pluginId, capabilities: who.capabilities },
      grants: hooks.grants,
      register: hooks.registerGrant,
      log,
    }).then((out) => {
      if (out !== undefined) runtime.send(s.frame, { type: "files-dropped", grants: out.grants, ...(out.refused !== undefined ? { refused: out.refused } : {}) });
    }, () => undefined);
  });
  // `PluginApi.shell` (spec §5.4: `shell.read`, `shell.control`): every rule is in shell-calls.ts.
  handle("moss:shell", async (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    if (mount === undefined) throw new LayerError("bad request");
    const plugin = { id: runtime.partOf(s.frame, mount), capabilities: runtime.capabilitiesOf(s.frame, mount) };
    let r;
    try {
      // Only the shell's acts take a press: a read, the drag (main follows the pointer itself, at once) and `provide` never wait for one.
      const press = SHELL_NO_PRESS.has(String(a.method)) ? () => false : await pressIn(s, a.active);
      r = routeShell({ method: a.method, args: a.args, plugin, window: shellWindows.get(s.windowId), appButtons: () => runtime.appButtons(), takeGesture: () => press(s.windowId) });
    } catch (err) {
      throw new LayerError(err instanceof Error ? err.message : "refused");
    }
    if (r.kind === "answer") return Promise.resolve(r.value);
    if (r.kind === "provide") {
      const key = `${plugin.id}:${s.frame.processId}:${s.frame.routingId}`;
      const mine = shellProvides.get(s.windowId) ?? new Map<string, Set<string>>();
      if (r.parts.length === 0) mine.delete(key); else mine.set(key, new Set(r.parts));
      shellProvides.set(s.windowId, mine);
      sayProvides(s.windowId);
      return Promise.resolve();
    }
    if (r.kind === "drag") {
      hooks.windowDrag(s.windowId, true);
      return Promise.resolve();
    }
    runtime.rootPartMessage(s.windowId, { type: "shell-act", act: r.act });
    return Promise.resolve();
  });
  on("moss:shell-report", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    if (mount === undefined) return;
    // Only the window's shell (the part the core mounted in `app.root`, whichever plugin's) says where the window is.
    if (runtime.mainShell(s.frame, mount) === undefined) return;
    const report = cleanReport(a.report);
    if (report === undefined) return;
    const before = JSON.stringify(shellWindows.get(s.windowId)?.state);
    // The log's lines about the open panels: only what changed (ids and fixed words).
    const traced = trailLines(s.windowId, trailSeen.get(s.windowId), report.state, cleanTrail((a.report as { trail?: unknown } | undefined)?.trail));
    trailSeen.set(s.windowId, traced.seen);
    for (const line of traced.lines) log(line);
    shellWindows.set(s.windowId, report);
    hooks.shellState?.(s.windowId, report.state);
    if (report.tabs !== undefined) hooks.shellTabs?.(s.windowId, report.tabs);
    hooks.shellDimmed?.(s.windowId, report.dimmed === true);
    sayProvides(s.windowId);
    if (JSON.stringify(report.state) !== before) runtime.windowPluginMessage(s.windowId, (p) => hearsShell(p, report.state), { type: "shell-state", state: report.state });
  });
  // A session in a window of its own (session-windows.ts): only the window's shell (the part in its `app.root`) asks; main decides.
  on("moss:session-window", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    if (mount === undefined) return;
    try {
      if (runtime.mainShell(s.frame, mount) === undefined) return;
    } catch {
      return;
    }
    hooks.sessionWindow?.(s.windowId, a.ask);
  });
  /** The app's own document that asks; nothing for any other's, or one that is gone. */
  const keeper = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    if (hooks.kept === undefined) return undefined;
    try { return runtime.ownDocument(sender(event).frame); } catch { return undefined; }
  };
  // Only a part that can already choose a session folder gets a fresh token. Main alone sees the path.
  const startingPart = (event: IpcMainEvent, id: unknown) => {
    const mount = str(id, 32);
    if (!mount) return undefined;
    try {
      const { frame } = sender(event);
      const part = runtime.ownPart(frame, mount);
      return part && runtime.capabilitiesOf(frame, mount).has("sessions.start") ? part.pluginId : undefined;
    } catch { return undefined; } // A late batch can outlive its mount.
  };
  on("moss:kept", (event, a) => {
    // A window waits for the answer, so there is one whatever comes of it; said once: the first value set is what is sent.
    let here: unknown;
    try {
      const by = keeper(event);
      if (by === undefined) return;
      const part = startingPart(event, a.mount);
      here = hooks.kept!.here(by.windowId, part === undefined ? undefined : (root) => pickTokens.issue(part, root, "agent.start"));
    } finally { event.returnValue = here; }
  });
  on("moss:keep", (event, a) => {
    const by = keeper(event);
    const what = typeof a.what === "object" && a.what !== null ? (a.what as Record<string, unknown>) : {};
    if (by === undefined) return;
    if (typeof what.sent === "string") {
      if (typeof what.words === "string" && Array.isArray(what.files) && what.files.every((id) => typeof id === "string")) {
        hooks.kept!.sent?.(by.windowId, what.sent, what.words, what.files);
      }
    } else if (typeof what.box === "string") {
      if (typeof what.words !== "string" || !Array.isArray(what.files)) return;
      const part = what.box === "new" && what.folder !== undefined ? startingPart(event, a.mount) : undefined;
      const folder = what.folder === null ? null : part === undefined ? undefined : pickTokens.draftRoot(what.folder, part) ?? null;
      hooks.kept!.box(what.box, what.words, what.files.filter((f): f is string => typeof f === "string"), folder);
    } else if (what.window !== undefined) hooks.kept!.window(by.windowId, what.window);
  });
  handle("moss:keep-file", (event, a) => {
    if (keeper(event) === undefined) return undefined;
    const path = str(a.path, 4_096), token = str(a.token, 128), mount = str(a.mount, 32);
    if (path !== undefined) return hooks.kept!.file({ path });
    const by = token === undefined || mount === undefined ? undefined : runtime.ownPart(sender(event).frame, mount);
    return by === undefined ? undefined : hooks.kept!.file({ token: token!, pluginId: by.pluginId });
  });
  handle("moss:kept-files", (event, a) => (keeper(event) === undefined || typeof a.box !== "string" ? [] : hooks.kept!.files(a.box)));
  handle("moss:terminal-input", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    const terminalId = str(a.terminalId, 128);
    const input = (a.input ?? {}) as { kind?: unknown; key?: unknown };
    if (mount === undefined || terminalId === undefined) throw new LayerError("bad request");
    const checked = input.kind === "paste" ? { kind: "paste" as const } : input.kind === "key" && typeof input.key === "string" && input.key.length <= 32 ? { kind: "key" as const, key: input.key } : undefined;
    if (checked === undefined) throw new LayerError("not a key press or a paste");
    return hooks.terminalInput(s.windowId, `${s.frame.processId}:${s.frame.routingId}`, runtime.partOf(s.frame, mount), terminalId, checked);
  });
  handle("moss:composer", async (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    if (mount === undefined) throw new LayerError("bad request");
    const pluginId = runtime.partOf(s.frame, mount);
    const press = await pressIn(s, a.active);
    return routeComposer({
      composer: runtime.composerOf(s.frame, mount),
      op: a.op,
      args: a.args,
      takeGesture: press,
      asApp: hooks.treeRequest,
      asLayer: (id, method, params) => hooks.api(id || pluginId, method, params),
      ...(hooks.confirmFullyAutomatic ? { confirmFullyAutomatic: (w: number, q: FullyAutomaticQuestion) => hooks.confirmFullyAutomatic!(w, q) } : {}),
      log,
      refuse: (why) => new LayerError(why),
    });
  });
  handle("moss:user-send", (event, a) => {
    try {
    const s = sender(event);
    const mount = str(a.mount, 32);
    if (mount === undefined) throw new LayerError("bad request");
    const { windowId, only } = runtime.userSender(s.frame, mount);
    // A composer's words go to its own session and nowhere else.
    if (only !== undefined && !(typeof a.to === "object" && a.to !== null && Object.keys(a.to).length === 1 && (a.to as { session?: unknown }).session === only.session)) throw new LayerError("a composer sends to its own session");
    const m = (a.message ?? {}) as { text?: unknown; wait?: unknown; images?: unknown; files?: unknown };
    if (typeof m.text !== "string" || m.text.length > 1_000_000) throw new LayerError("the words are text");
    return hooks.userSend(windowId, a.to, { text: m.text, ...(m.wait === true ? { wait: true as const } : {}), ...(m.images !== undefined ? { images: m.images } : {}), ...(m.files !== undefined ? { files: m.files } : {}) }, a.active === true, `${s.frame.processId}:${s.frame.routingId}`);
    } catch (err) {
      // Refused before the core's own checks (the part, the target, the words): the reason, never the words.
      if (err instanceof LayerError && !err.message.startsWith(ENGINE_SAID)) log(`send: refused (${err.message})`); // the engine's own sentence was logged by its kind where it came
      throw err;
    }
  });
  handle("moss:talk", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    if (mount === undefined) throw new LayerError("bad request");
    const { windowId, pluginId } = runtime.talker(s.frame, mount);
    return hooks.talk(windowId, pluginId, { session: a.session, environment: a.environment }, a.active === true, `${s.frame.processId}:${s.frame.routingId}`);
  });
  on("moss:window-drag", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    if (mount === undefined) return;
    // The mount's own record decides (window-drag.ts); a layer's drag message from any other part is refused.
    const shell = runtime.mainShell(s.frame, mount);
    hooks.windowDrag(shell?.windowId ?? s.windowId, shell !== undefined);
  });
  on("moss:active-session", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    if (mount === undefined) return;
    // Only the window's shell (the part the core mounted in `app.root`, whichever plugin's) says what the window shows.
    if (runtime.mainShell(s.frame, mount) === undefined) return;
    const session = a.session === null ? null : str(a.session, 128);
    if (session !== undefined) hooks.activeSession(s.windowId, session);
  });
  handle("moss:drag-offer", (event, a) => {
    const mount = str(a.mount, 32);
    if (mount === undefined) throw new LayerError("bad request");
    return runtime.dragOffer(sender(event).frame, mount, a.offer);
  });
  handle("moss:drag-claim", (event, a) => {
    const mount = str(a.mount, 32);
    const token = str(a.token, 128);
    if (mount === undefined || token === undefined) throw new LayerError("bad request");
    return runtime.dragClaim(sender(event).frame, mount, token);
  });
  // The app's own page for a plugin's OK card a part places, for its Review: navigation the user's click asks for, never an
  // answer (the runtime holds the same placing rule as for its frames).
  handle("moss:card-page", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    const cardId = str(a.cardId, 64);
    if (mount === undefined || cardId === undefined) throw new LayerError("bad card page");
    if (a.active !== true) throw new LayerError("opening a card's page takes the user's click");
    return runtime.cardPageOf(s.frame, mount, cardId);
  });
  // A sealed frame's own single-use URL: its part asks, the runtime mints (the plugin's `approvals` capability's own
  // gate), and the scheme's handler serves once from the store's own copy of the card's sealed content.
  // The key that allows a card, asked for by the part that shows it: the app goes by the press it saw come to this very frame, and the card's own
  // sealed button answers by its own checks. And the note the person adds, kept until they answer.
  handle("moss:card-key", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    const cardId = str(a.cardId, 64);
    if (mount === undefined || cardId === undefined) throw new LayerError("bad card key");
    return hooks.cardKey(runtime.mayAnswerWith(s.frame, mount, cardId).windowId, cardId, `${s.frame.processId}:${s.frame.routingId}`);
  });
  handle("moss:card-note", (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    const cardId = str(a.cardId, 64);
    if (mount === undefined || cardId === undefined || typeof a.text !== "string") throw new LayerError("bad card note");
    runtime.mayAnswerWith(s.frame, mount, cardId);
    return hooks.cardNote(cardId, a.text);
  });
  handle("moss:sealed-frame", async (event, a) => {
    const s = sender(event);
    const mount = str(a.mount, 32);
    const cardId = str(a.cardId, 64);
    const element = typeof a.element === "string" && (a.element.startsWith("field:") || a.element.startsWith("button:") || a.element === "own") && a.element.length <= 80 ? a.element : undefined;
    if (mount === undefined || cardId === undefined || element === undefined) throw new LayerError("bad sealed frame");
    const look = typeof a.look === "string" && a.look.length <= 8 ? a.look : undefined;
    // The part's own `card.*` style values: names of the card's own family, plain values, a handful (the page keeps only
    // what its own grammar accepts).
    const given: Record<string, string> = {};
    if (a.tokens !== null && typeof a.tokens === "object") {
      for (const [name, value] of Object.entries(a.tokens as Record<string, unknown>).slice(0, 40)) {
        if (/^card\.[a-z0-9.]{1,60}$/.test(name) && typeof value === "string" && value.length <= 300) given[name] = value;
      }
    }
    // The agent's own words for the step stand in its call, not on the card; the row that also raises the session's level says which: both read now,
    // from the engine.
    if (element === "field:step") await hooks.readStep(cardId);
    if (look === "next") await hooks.readNextLevel(cardId);
    return runtime.sealedFrameOf(s.frame, mount, cardId, element, look, given);
  });

  // The sealed frames' answer: the sender is the sealed page itself (its own scheme), and the sender's key is what the
  // mint bound (a part's channel, its document's own frame; the fallback's `own`, its window's main frame). The app
  // signs it out of doors and takes the core's answer, with the gate first (B3, B4).
  // Nothing a render window's page says about a card counts (an answer, a visibility, a press): it has placeholders, never
  // a minted frame, and this holds even if one ever got a token.
  const inRender = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => runtime.isRenderWindow(BrowserWindow.fromWebContents(event.sender)?.id);
  handle("moss:sealed-answer", (event, a) => {
    try {
      const f = event.senderFrame;
      if (f === null || f.detached || !f.url.startsWith("moss-sealed://")) throw new LayerError("not a sealed frame");
      if (inRender(event)) throw new LayerError("a render window answers no card");
      const token = str(a.token, 128);
      const option = str(a.option, 64);
      const ch = Array.isArray(a.children) && a.children.every((c: unknown) => typeof c === "string") ? a.children as readonly string[] : undefined;
      if (token === undefined) throw new LayerError("bad sealed answer");
      // The token in the message must be the one in the sender's own URL (B4): a frame holding another frame's token
      // can't answer with it, and a plugin can't guess a fallback's `own` token and answer from its own page.
      const urlToken = new URL(f.url).searchParams.get("token");
      if (urlToken === null || urlToken !== token) throw new LayerError("bad sealed answer");
      // The sender's own key, the binding the mint held: the page's own parent (a part's channel) or its own main frame
      // (the fallback's `own`).
      const key = f.parent !== null && !f.parent.detached
        ? `p:${f.parent.processId}:${f.parent.routingId}`
        : `m:${f.processId}:${f.routingId}`;
      return hooks.sealedAnswer(token, option, key, ch, parsePressRef(a.press), unlockGivenOf(a.unlock));
    } catch (err) {
      if (err instanceof LayerError) log(`sealed: answer refused at handler (${err.message})`);
      throw err;
    }
  });
  // A sealed frame's page reports its own visibility (IOv2), so the main process can disarm the fallback once all of
  // a card's buttons show (§5.5's fallback rule). Checked like the answer: the sender must be the sealed frame its
  // token was served to, on the channel the mint bound (a part's document frame, the fallback's main frame).
  on("moss:sealed-visible", (event, a) => {
    const f = event.senderFrame;
    if (f === null || f.detached || !f.url.startsWith("moss-sealed://")) throw new LayerError("not a sealed frame");
    if (inRender(event)) return;
    const token = str(a.token, 128);
    const visible = typeof a.visible === "boolean" ? a.visible : undefined;
    if (token === undefined || visible === undefined) throw new LayerError("bad sealed visibility");
    const urlToken = new URL(f.url).searchParams.get("token");
    if (urlToken === null || urlToken !== token) throw new LayerError("bad sealed visibility");
    const key = f.parent !== null && !f.parent.detached
      ? `p:${f.parent.processId}:${f.parent.routingId}`
      : `m:${f.processId}:${f.routingId}`;
    const bound = runtime.boundOf(token);
    if (bound === undefined || bound !== key) throw new LayerError("bad sealed visibility");
    return hooks.sealedVisible(token, visible, a.terms);
  });
  // The report a press asked for: a new observer the page made at the press says whether the button shows whole and uncovered right
  // now. Checked like the visibility report: the sender is the sealed frame its token was served to, on the channel the mint bound.
  on("moss:sealed-fresh", (event, a) => {
    const f = event.senderFrame;
    if (f === null || f.detached || !f.url.startsWith("moss-sealed://")) throw new LayerError("not a sealed frame");
    if (inRender(event)) return;
    const token = str(a.token, 128);
    const seen = typeof a.seen === "boolean" ? a.seen : undefined;
    const ms = typeof a.ms === "number" && Number.isFinite(a.ms) ? Math.max(0, Math.min(60_000, Math.round(a.ms))) : undefined;
    if (token === undefined || seen === undefined || ms === undefined) throw new LayerError("bad sealed report");
    const urlToken = new URL(f.url).searchParams.get("token");
    if (urlToken === null || urlToken !== token) throw new LayerError("bad sealed report");
    const key = f.parent !== null && !f.parent.detached
      ? `p:${f.parent.processId}:${f.parent.routingId}`
      : `m:${f.processId}:${f.routingId}`;
    const bound = runtime.boundOf(token);
    if (bound === undefined || bound !== key) throw new LayerError("bad sealed report");
    const press = parsePressRef(a.press);
    if (press === undefined) throw new LayerError("bad sealed report");
    return hooks.sealedFresh(token, seen, ms, press);
  });
  // A press the sealed page saw, in one word of a fixed set: logged with the card's id, so a press that did nothing says why.
  // Checked like the visibility report: the sender is the sealed frame its token was served to, on the channel the mint bound.
  on("moss:sealed-press", (event, a) => {
    const f = event.senderFrame;
    if (f === null || f.detached || !f.url.startsWith("moss-sealed://") || inRender(event)) return;
    const token = str(a.token, 128);
    const what = str(a.what, 24);
    if (token === undefined || what === undefined || !SEALED_PRESS_WORDS.includes(what)) return;
    const urlToken = new URL(f.url).searchParams.get("token");
    if (urlToken === null || urlToken !== token) return;
    const key = f.parent !== null && !f.parent.detached ? `p:${f.parent.processId}:${f.parent.routingId}` : `m:${f.processId}:${f.routingId}`;
    if (runtime.boundOf(token) !== key) return;
    // The window is the sender's own (this frame's web contents), never a page's word: a card minted for no window is bound to it.
    const senderWindow = BrowserWindow.fromWebContents(event.sender)?.id;
    hooks.sealedPress(token, what, what === "received" ? parsePressRef(a.press) : undefined, senderWindow);
  });
  // The app's own card page says how tall it is (a number): only its own window's main frame, on its own token, which the
  // mint bound to that frame, so a plugin's sealed frame can't size a card window.
  on("moss:sealed-size", (event, a) => {
    const f = event.senderFrame;
    if (f === null || f.detached || f.parent !== null || !f.url.startsWith("moss-sealed://") || inRender(event)) return;
    const token = str(a.token, 128);
    const height = typeof a.height === "number" && Number.isFinite(a.height) ? Math.min(4000, Math.max(0, Math.round(a.height))) : undefined;
    if (token === undefined || height === undefined) return;
    const urlToken = new URL(f.url).searchParams.get("token");
    if (urlToken === null || urlToken !== token) return;
    if (runtime.boundOf(token) !== `m:${f.processId}:${f.routingId}`) return;
    hooks.sealedSize(token, height);
  });
  // The key the mint bound a page to: the document that placed it, or its own window's main frame.
  const keyOf = (f: Electron.WebFrameMain): string => (f.parent !== null && !f.parent.detached ? `p:${f.parent.processId}:${f.parent.routingId}` : `m:${f.processId}:${f.routingId}`);
  // The person ticked or unticked a box on a card's whole page (in its own window, or placed in MOSS Code's): only that page, on its own token.
  on("moss:sealed-ticks", (event, a) => {
    const f = event.senderFrame;
    if (f === null || f.detached || !f.url.startsWith("moss-sealed://") || inRender(event)) return;
    const token = str(a.token, 128);
    if (token === undefined || !Array.isArray(a.children) || !a.children.every((c: unknown) => typeof c === "string")) return;
    if (new URL(f.url).searchParams.get("token") !== token || runtime.boundOf(token) !== keyOf(f)) return;
    runtime.keepTicks(token, a.children as readonly string[]);
  });
  // The Review on a card's whole page: only that page, on its own token, bound to where it stands (a field's or a button's frame, which any
  // part may place, can't ask for a review's report: `sealedReview` asks for the whole page's element).
  handle("moss:sealed-review", (event, a) => {
    const f = event.senderFrame;
    if (f === null || f.detached || !f.url.startsWith("moss-sealed://") || inRender(event)) throw new LayerError("not the app's own card page");
    const token = str(a.token, 128);
    const urlToken = new URL(f.url).searchParams.get("token");
    if (token === undefined || urlToken === null || urlToken !== token || runtime.boundOf(token) !== keyOf(f)) throw new LayerError("not the app's own card page");
    return hooks.sealedReview(token, a.peek === true);
  });
  // The root's own calls: only from a window's main frame on the core's origin.
  const fromRoot = (event: IpcMainEvent | IpcMainInvokeEvent): number | undefined => {
    const f = event.senderFrame;
    if (f === null || f.parent !== null || !f.url.startsWith(`${CORE_SCHEME}://app/`)) return undefined;
    return BrowserWindow.fromWebContents(event.sender)?.id;
  };
  on("moss:frame-metrics", (event, a) => {
    const id = fromRoot(event);
    const n = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(1000, Math.round(v))) : d);
    if (id !== undefined) hooks.frameMetrics(id, { top: n(a.top, 45), start: n(a.start, 0), end: n(a.end, 0) });
  });
  on("moss:root-command", (event, a) => {
    const id = fromRoot(event);
    const name = str(a.name, 64);
    if (id !== undefined && name !== undefined) hooks.rootCommand(id, name);
  });
  handle("moss:root-call", (event, a) => {
    const id = fromRoot(event);
    const name = str(a.name, 64);
    if (id === undefined || name === undefined) throw new LayerError("only the core's root calls that");
    return hooks.rootCall(id, name, a.params);
  });

  return () => {
    for (const c of ["moss:describe", "moss:resolve", "moss:reload", "moss:wake", "moss:menu", "moss:drag-offer", "moss:drag-claim", "moss:surface-environment", "moss:open", "moss:open-link", "moss:root-call", "moss:entries", "moss:user-send", "moss:composer", "moss:api", "moss:terminal-input", "moss:shell", "moss:sealed-frame", "moss:app-view", "moss:sealed-answer", "moss:sealed-visible", "moss:sealed-fresh", "moss:sleep", "moss:keep-file", "moss:kept-files"]) ipcMain.removeHandler(c);
    for (const c of ["moss:props", "moss:callback", "moss:size", "moss:sealed-ticks", "moss:hold", "moss:release", "moss:surface", "moss:rect-reply", "moss:frame-metrics", "moss:root-command", "moss:view-frame", "moss:web-frame", "moss:active-session", "moss:window-drag", "moss:shell-report", "moss:session-window", "moss:kept", "moss:keep", "moss:sealed-size", "moss:sealed-press"]) ipcMain.removeAllListeners(c);
  };
}

/** What the watch over the windows' pages needs of the app. */
export interface PageWatch {
  /** Ends the process of a page that answers nothing (the same way as for one that hangs later, index.ts). */
  stop(pid: number): void;
  /** The processes the app ended so. */
  stopped: ReadonlySet<number>;
  /** Ends a window's own page that never answered: its `render-process-gone` has it loaded again. */
  endPage(windowId: number): void;
  intervalMs?: number;
  /** How long a page may answer nothing after it was loaded. */
  silentMs?: number;
}

/** How long a page that was just loaded may answer nothing (no look of twelve in a row): then its process is ended and it is loaded again. */
export const SILENT_START_MS = 60_000;
/** A frame that isn't there is looked for again after this. A panel's frame goes from the page before the app hears that it was closed, and a window's page
 *  that loads anew takes its parts' frames with it: neither is a part that stopped. */
const LOOK_AGAIN_MS = 500;

/** Whether the page in a frame answers; undefined for a frame that isn't there. */
async function answers(frame: { processId: number; routingId: number }): Promise<boolean | undefined> {
  const f = webFrameMain.fromId(frame.processId, frame.routingId);
  if (f === undefined || f === null || f.detached) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = new Promise<boolean>((r) => { timer = setTimeout(() => r(false), HANG_PING_MS); });
  return Promise.race([f.executeJavaScript("0").then(() => true, () => true), quiet]).finally(() => clearTimeout(timer));
}

/** After a window's page has ended, how long until the process MOSS's own parts run in is asked whether it answers. */
const WEDGE_LOOK_MS = 1_000;

/** A page that ends while a part of it is still loading can leave the process MOSS's own parts share, in every window, answering nothing (seen on Windows,
 *  the pill's page ending while its part loaded): every window then stands still, the window whose page ended has only answering documents (its part never
 *  got there), and the census looks only at parts that are starting, after a minute. So once a window's page has ended, those processes are asked, and one
 *  that answers neither of two asks is ended at once: its parts load again, and so does a part that was waiting to get into it. Only MOSS's own: another
 *  plugin's process may be busy with work that isn't saved. */
export async function endWedgedParts(runtime: UiRuntime, watch: Pick<PageWatch, "stop" | "stopped">, log: (line: string) => void): Promise<void> {
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const silent = async (): Promise<number[]> => {
    const documents = runtime.documents();
    const others = new Set(documents.filter((d) => d.layer !== "moss").map((d) => d.frame.osPid));
    const pids = [...new Set(documents.map((d) => d.frame.osPid))].filter((pid): pid is number => pid !== undefined && pid !== process.pid && !others.has(pid));
    const said = await Promise.all(pids.map((pid) => Promise.all(documents.filter((d) => d.frame.osPid === pid).map((d) => answers(d.frame)))));
    return pids.filter((_, i) => said[i]!.includes(false) && !said[i]!.includes(true));
  };
  await wait(WEDGE_LOOK_MS);
  const first = await silent();
  if (first.length === 0) return;
  const second = new Set(await silent());
  const ended = first.filter((pid) => second.has(pid) && !watch.stopped.has(pid));
  if (ended.length === 0) return;
  log("layers: MOSS's parts answered nothing after a page ended: their process is ended and they are loaded again");
  // Parts that were still waiting to get into it, taken before it ends: those that lose their page with it are loaded again by the census.
  const waiting = runtime.starting().filter((p) => p.frame === undefined && p.before !== undefined && ended.includes(p.before));
  for (const pid of ended) watch.stop(pid);
  await wait(WEDGE_LOOK_MS);
  // One that was loaded again meanwhile is another load by now, and is left (`silent` looks at which).
  for (const p of waiting) runtime.silent(p);
}

/** The census: which frames lost their page, every few seconds while windows exist and at once when a process Electron does tell of goes. S9: it raises
 *  nothing when a subframe's renderer is gone, and says no reason, so the processes are counted. In each look of the clock's, each page that was
 *  just loaded is asked whether it answers. */
export function startCensus(runtime: UiRuntime, watch: PageWatch, log: (line: string) => void): () => void {
  const intervalMs = watch.intervalMs ?? 5_000;
  const silentLooks = Math.ceil((watch.silentMs ?? SILENT_START_MS) / intervalMs);
  /** Each process' memory at the last look that saw it. */
  let memory = new Map<number, number>();
  const processes = () => new Map(app.getAppMetrics().map((m) => [m.pid, Math.round(m.memory.workingSetSize / 1024)]));
  const look = (f: { processId: number; routingId: number; osPid?: number }, now: ReadonlyMap<number, number>): true | PartEnd => {
    const wf = webFrameMain.fromId(f.processId, f.routingId);
    const there = f.osPid === undefined || now.has(f.osPid);
    if (there && wf !== undefined && wf !== null && !wf.detached) return true;
    if (f.osPid !== undefined && watch.stopped.has(f.osPid)) return { why: "stopped" };
    const mb = f.osPid === undefined ? undefined : memory.get(f.osPid);
    return there ? { why: "left" } : { why: "ended", ...(mb !== undefined ? { memoryMb: mb } : {}) };
  };
  const again = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms: number) => { const t = setTimeout(() => { again.delete(t); fn(); }, ms); again.add(t); };

  /** `timed`: a look of the clock's. How long a page answers nothing is counted in those alone: processes that go bring a look each, a dozen in a moment. */
  const run = (timed: boolean) => {
    if (BrowserWindow.getAllWindows().length === 0) return;
    const now = processes();
    const key = (f: { processId: number; routingId: number }) => `${f.processId}:${f.routingId}`;
    /** The parts that aren't there, but for those of a window whose page is just being loaded: they went with the one before. */
    const gone = (at: ReadonlyMap<number, number>) => new Set(runtime.documents().filter((d) => d.layer !== "core" && look(d.frame, at) !== true && BrowserWindow.fromId(d.windowId)?.webContents.isLoadingMainFrame() !== true).map((d) => key(d.frame)));
    const missing = gone(now);
    if (missing.size > 0) later(() => { const then = processes(), still = gone(then); runtime.census((f) => !missing.has(key(f)) || !still.has(key(f)) || look(f, then)); }, LOOK_AGAIN_MS);
    // One that is missing keeps what it had: its line says it.
    memory = new Map([...[...memory].filter(([pid]) => !now.has(pid) && runtime.documents().some((d) => d.frame.osPid === pid)), ...now]);
    if (timed) for (const p of runtime.starting()) void ask(p).catch(() => undefined);
  };
  const ask = async (p: Starting) => {
    const win = BrowserWindow.fromId(p.windowId);
    // One that stands still in the developer tools answers nothing either.
    if (win === null || win.isDestroyed() || win.webContents.isDevToolsOpened()) return;
    const answered = p.frame === undefined ? false : await answers(p.frame);
    if (answered === undefined || !runtime.looked(p, answered, silentLooks)) return;
    if (p.layer === "core") return watch.endPage(p.windowId);
    // The process it runs in, or its last page ran in when this one never said a word, unless another page answers there or it is a window's own.
    const shown = p.frame === undefined ? liveFrames(win.webContents, log).find((f) => f.url.startsWith(`${LAYER_SCHEME}:`) && f.url.includes(p.load))?.frame.osProcessId : p.frame.osPid;
    const pid = shown ?? p.before;
    // Ended already, for another page in it.
    if (pid !== undefined && p.frame !== undefined && watch.stopped.has(pid)) return;
    const others = runtime.documents().filter((d) => d.mount !== p.mount && d.frame.osPid === pid);
    const ends = pid !== undefined && pid !== process.pid && processes().has(pid) && !others.some((d) => d.layer === "core") && !(await Promise.all(others.map((d) => answers(d.frame)))).includes(true);
    if (ends) watch.stop(pid);
    // A page that said what it is: the census finds its process gone, and has it loaded again.
    if (ends && p.frame !== undefined) return;
    later(() => runtime.silent(p), ends ? 1_000 : 0);
  };
  const timer = setInterval(() => run(true), intervalMs);
  const soon = () => later(() => run(false), 50);
  app.on("render-process-gone", soon);
  app.on("child-process-gone", soon);
  return () => {
    clearInterval(timer);
    for (const t of again) clearTimeout(t);
    app.removeListener("render-process-gone", soon);
    app.removeListener("child-process-gone", soon);
  };
}
