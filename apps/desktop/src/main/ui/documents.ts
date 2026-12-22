// The documents and headers the app serves on its own schemes (spec §5.5; spike S9's measured design, decision 94).
// Pure, so the headers are unit-tested.
//
//   moss-core://app/        the window's root: core code only, no plugin's
//   moss-plugin://<layer>/  one plugin layer's origin; `/?mount=<token>` is a frame's document (single use),
//                             `/_moss/…` the layer runtime (React, the UI API, the boot, the moss tree's bundle),
//                             `/_p/<plugin id>/…` that plugin's own files
//   moss-sealed://          sealed card frames (E-M3); refused until then
//   moss-web://<layer>/     a web page entry's folder page, served only in that plugin's own web session
//
// Every layer document and script carries a CSP that keeps it to its own origin, and `Connection-Allowlist`, which
// Chromium 156 enforces per document and worker, DNS lookups included: a document's lookups are matched against the
// list by host only (`HostOnlyMatch`), so the list never holds a `*` host. A script's list is `(response-origin)`; a
// document's also names each installed layer's origin by its label (`moss-plugin://<layer>/*`), because Chromium
// holds a child frame's navigation to its parent's list. So a document can look up only the installed layers' labels
// (the E-M1 review's B1; the app CI job's DNS-prefetch probe, with its positive control, checks it). Declared network
// hosts join both when lane B's registry hands them over; until then every layer is fail-closed (S9 item 7). The known
// gap stays (decision 94): a remote ICE candidate can still make a directly mounted document send checks to an
// undeclared address; the windows' `disable_non_proxied_udp` policy is the defence in depth.
import { createHash } from "node:crypto";
import { CLIENT_BARE_IMPORTS } from "@waifucave/moss-plugin-sdk";
import { THIN_BARS_ATTRIBUTE, THIN_BARS_VALUE } from "@waifucave/moss-plugin-sdk/scroll-bars";

export const LAYER_SCHEME = "moss-plugin";
export const CORE_SCHEME = "moss-core";
export const SEALED_SCHEME = "moss-sealed";
/** A web page entry's folder page (§5.5 "Web pages"), in that plugin's own web session only. */
export const WEB_SCHEME = "moss-web";
/** An MCP Apps view's own documents (§5.5 "MCP Apps"), one session and one origin per view (`web-views.ts`). */
export const APP_SCHEME = "moss-app";

/** What the layer runtime serves under `/_moss/`. */
export const RUNTIME_PATH = "/_moss/";

/** The bare specifiers every layer provides, each to the layer's one copy: exactly `CLIENT_BARE_IMPORTS`, the names a
 *  client's build keeps as imports and the loader check lets a client-only file import without shipping. A plugin
 *  that ships its own react still gets this one in its layer. */
const IMPORT_PATHS: Record<(typeof CLIENT_BARE_IMPORTS)[number], string> = {
  react: "/_moss/vendor/react.js",
  "react/jsx-runtime": "/_moss/vendor/react-jsx-runtime.js",
  "react/jsx-dev-runtime": "/_moss/vendor/react-jsx-runtime.js",
  "react-dom": "/_moss/vendor/react-dom.js",
  "react-dom/client": "/_moss/vendor/react-dom-client.js",
  "@waifucave/moss-plugin-sdk/ui": "/_moss/sdk-ui.js",
};
export const IMPORT_MAP = { imports: Object.fromEntries(CLIENT_BARE_IMPORTS.map((name) => [name, IMPORT_PATHS[name]])) } as const;

const IMPORT_MAP_TEXT = JSON.stringify(IMPORT_MAP);
const IMPORT_MAP_HASH = `'sha256-${createHash("sha256").update(IMPORT_MAP_TEXT).digest("base64")}'`;

/** The layer's own declared hosts (none until lane B's registry hands them over). `wasm`: WebAssembly may be compiled in the
 *  layer's document (a third-party plugin's own tools: a codec, ffmpeg.wasm). It is not `'unsafe-eval'`: strings still never
 *  become code, and the module's bytes come from a script-src source, the plugin's own folder (`/_p/`, fetched under
 *  `connect-src 'self'`). The bundled `moss` layer never gets it. `servesPages`: the layer is a plugin's that declares
 *  servers of its own (`host.outside.servers`), and its frames may show the pages they serve on this computer
 *  (`SERVER_FRAME_SOURCES`); every other layer's policy is exactly as without it. */
export function layerCsp(hosts: readonly string[] = [], wasm = false, servesPages = false): string {
  const net = hosts.join(" ");
  return [
    "default-src 'none'",
    `script-src 'self' ${IMPORT_MAP_HASH}${wasm ? " 'wasm-unsafe-eval'" : ""}`,
    // React sets styles through the CSSOM; some parts add a <style> element of their own.
    `style-src 'self' 'unsafe-inline'${net ? ` ${net}` : ""}`,
    `img-src 'self' data: blob:${net ? ` ${net}` : ""}`,
    `font-src 'self'${net ? ` ${net}` : ""}`,
    // `'self'` is the plugin's own files (`/_p/`) and the files the user handed it (`/_g/`, with Range support); blob: is what it makes.
    "media-src 'self' blob:",
    `connect-src 'self'${net ? ` ${net}` : ""}`,
    "worker-src 'self' blob:",
    // A part from another layer is a frame from that layer's origin; the core checks every frame's token and parent.
    // The sealed frames settle their card's fields and buttons (§5.5); a card is never on a web page.
    `frame-src ${LAYER_SCHEME}: ${SEALED_SCHEME}:${servesPages ? ` ${SERVER_FRAME_SOURCES.join(" ")}` : ""}`,
    `frame-ancestors ${CORE_SCHEME}: ${LAYER_SCHEME}:`,
    "form-action 'none'",
    "object-src 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/** Where a plugin's own servers serve their pages (`api.outside.serve`, loopback only): the frame sources a layer that
 *  declares servers adds. */
export const SERVER_FRAME_SOURCES: readonly string[] = ["http://127.0.0.1:*", "http://localhost:*"];

/** A layer's origin label as the allowlist may name it: a plugin id's characters only, never a pattern. */
const LAYER_LABEL = /^[a-z0-9][a-z0-9-]*$/;

/** `Connection-Allowlist` for a layer document or script: its own origin and its declared hosts. A document also names
 *  each installed layer's origin (`layers`), from which it may load frames: Chromium 156 holds a frame's navigation to
 *  its parent's list (`ERR_NETWORK_ACCESS_REVOKED` otherwise), and each such frame is checked by its token, its parent
 *  and CSP. The sealed frames' own origin rides along always (E-M3): a part's sealed iframes navigate there, gated by
 *  their single-use tokens. Never a `*` host: the list also gates the document's DNS lookups, by host alone. */
export function connectionAllowlist(hosts: readonly string[] = [], layers: readonly string[] | undefined = undefined, servesPages = false): string {
  const frames = (layers ?? []).filter((l) => LAYER_LABEL.test(l)).map((l) => JSON.stringify(`${LAYER_SCHEME}://${l}/*`));
  // A document of a layer that declares servers frames their pages, so its list names them too (by host, any port).
  const servers = servesPages && layers !== undefined ? SERVER_FRAME_SOURCES.map((s) => JSON.stringify(`${s}/*`)) : [];
  return `(${[...hosts.map((h) => JSON.stringify(`${h}/*`)), ...frames, ...servers, JSON.stringify(`${SEALED_SCHEME}://card/*`), "response-origin"].join(" ")})`;
}

/** The sealed frames' own headers: the pages come from the app's own scheme, and their scripts and styles are
 *  inline-on with no network at all (§5.5: style tokens go in, nothing comes out), and the parents that may hold them
 *  are the core's own origins, never a web page. */
export function sealHeaders(): Readonly<Record<string, string>> {
  return { ...commonHeaders(), "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": sealCsp() };
}

const sealCsp = (): string => [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'none'",
  `frame-ancestors ${CORE_SCHEME}: ${LAYER_SCHEME}:`,
  "form-action 'none'",
  "object-src 'none'",
  "base-uri 'none'",
].join("; ");

export const CORE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  `frame-src ${LAYER_SCHEME}:`,
  "connect-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "base-uri 'none'",
].join("; ");

/** A layer document's microphone policy, ONE rule for every layer (the bundled tree's and a third party's alike; a plugin and
 *  its children share a layer, which holds `microphone` when any of them does): `"*"` while its own layer holds it (open to
 *  itself, and to the frames it holds that may open it too), else `false` (closed). A frame carries `allow="microphone"`
 *  only when its own layer holds it (the runtime's `microphone` flag), and main's permission handler answers by the
 *  requesting frame's own layer (microphone.ts). Permissions Policy passes a feature to a child frame only when every
 *  document above it has it, so a holder's frame inside a document of a layer that doesn't hold it gets no microphone. */
export function layerMicrophone(layer: string, holds: (layer: string) => boolean): MicrophonePolicy | false {
  return holds(layer) ? "*" : false;
}
export type MicrophonePolicy = "(self)" | "*";

/** `headers` with the microphone policy opened to `allow` (`(self)` for the moss layer's own document, the layer's origin for
 *  the core root that frames it); the iframe still needs `allow="microphone"` (root.ts), and main's permission handler
 *  still answers only for a layer that holds `microphone` (microphone.ts). */
export function withMicrophone(headers: Record<string, string>, allow: MicrophonePolicy): Record<string, string> {
  const policy = headers["Permissions-Policy"];
  if (policy === undefined || !policy.includes("microphone=()")) return headers;
  return { ...headers, "Permissions-Policy": policy.replace("microphone=()", `microphone=${allow}`) };
}

/** Headers every response on the app's schemes carries. */
export function commonHeaders(): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), display-capture=(), clipboard-read=()",
    "X-DNS-Prefetch-Control": "off",
    // The app is cross-origin isolatable (SharedArrayBuffer for a plugin that asks, `client.isolated`): every document and script
    // of its schemes says so. `credentialless`, not `require-corp`: a no-cors cross-origin image or media a layer is allowed to
    // load (a declared host) still loads, without credentials, and needs no CORP. Isolation itself reaches a frame only with
    // `allow="cross-origin-isolated"`, which the core sets on the frames of plugins whose manifest asks, and nowhere else.
    "Cross-Origin-Embedder-Policy": "credentialless",
    // A frame of another origin inside an isolated document must opt in too (else ERR_BLOCKED_BY_RESPONSE): the app's schemes
    // are never reachable from a web page, so this admits nothing new.
    "Cross-Origin-Resource-Policy": "cross-origin",
  };
}

/** The headers of a plugin web page's own scheme (`moss-web:`): `commonHeaders` without the isolation pair. A web page is
 *  its own top-level view with its own session and may embed any site's frames (a map, a video, a sign-in), which an
 *  embedder policy would block unless each of those sent one. Nothing of it is ever isolated. */
export function webHeaders(): Record<string, string> {
  const h = commonHeaders();
  delete h["Cross-Origin-Embedder-Policy"];
  delete h["Cross-Origin-Resource-Policy"];
  return h;
}

/** The headers of a response on a layer's origin. A document (`text/html`) names the installed layers it may frame. */
export function layerHeaders(contentType: string, hosts: readonly string[] = [], layers: readonly string[] = [], wasm = false, microphone: boolean | MicrophonePolicy = false, servesPages = false): Record<string, string> {
  // `true`: `(self)`; a policy string as `layerMicrophone` makes it. A frame still needs its `allow` (root.ts, the SDK's Spot) and
  // main's permission handler.
  const h: Record<string, string> = { ...(typeof microphone === "string" ? withMicrophone(commonHeaders(), microphone) : microphone ? withMicrophone(commonHeaders(), "(self)") : commonHeaders()), "Content-Type": contentType };
  const doc = contentType.startsWith("text/html");
  if (doc) h["Content-Security-Policy"] = layerCsp(hosts, wasm, servesPages);
  if (doc || contentType.startsWith("text/javascript")) h["Connection-Allowlist"] = connectionAllowlist(hosts, doc ? layers : undefined, servesPages);
  return h;
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/** A frame's document: the import map, the layer's base styles, the plugin's stylesheets, and the boot. The mount
 *  token stays in the URL, where the preload reads it. With `bars` (its OS draws classic scroll bars, `thinBarsOn`), the root carries the
 *  mark that turns on MOSS's thin bars in the layer's base styles (layer.css, scroll-bars.ts). */
export function layerDocument(input: { css: readonly string[]; title: string; bars?: boolean }): string {
  return [
    "<!doctype html>",
    input.bars === true ? `<html lang="en" ${THIN_BARS_ATTRIBUTE}="${THIN_BARS_VALUE}">` : '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${escapeAttr(input.title)}</title>`,
    `<script type="importmap">${IMPORT_MAP_TEXT}</script>`,
    '<link rel="stylesheet" href="/_moss/layer.css">',
    ...input.css.map((href) => `<link rel="stylesheet" href="${escapeAttr(href)}">`),
    '<script type="module" src="/_moss/boot.js"></script>',
    "</head>",
    '<body><div id="moss-root"></div></body>',
    "</html>",
  ].join("\n");
}
