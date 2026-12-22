// A plugin that declares servers of its own (`host.outside.servers`) may frame the pages they serve on this computer:
// its layer's CSP adds the loopback frame sources, and its document's Connection-Allowlist names them. Every other
// layer's headers are byte for byte what they were.
import { describe, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import { IMPORT_MAP, SERVER_FRAME_SOURCES, connectionAllowlist, layerCsp, layerHeaders } from "../src/main/ui/documents";
import { readUiPlugins } from "../src/main/ui/model";
import { isServerPageUrl, serverOptInHeaders, serverPageAllowed, type FrameLink } from "../src/main/ui/server-frames";

mock.module("electron", () => ({ app: {}, ipcMain: {}, protocol: {}, webFrameMain: {}, BrowserWindow: class {} }));

const hash = `'sha256-${createHash("sha256").update(JSON.stringify(IMPORT_MAP)).digest("base64")}'`;
/** The layer CSP as it was before servers existed, written out. */
const before = (wasm: boolean) => [
  "default-src 'none'",
  `script-src 'self' ${hash}${wasm ? " 'wasm-unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src moss-plugin: moss-sealed:",
  "frame-ancestors moss-core: moss-plugin:",
  "form-action 'none'",
  "object-src 'none'",
  "base-uri 'none'",
].join("; ");

describe("server frames", () => {
  test("only a plugin that declares a server gets the widened frame-src; another plugin's CSP is unchanged", () => {
    for (const wasm of [false, true]) {
      expect(layerCsp([], wasm)).toBe(before(wasm));
      expect(layerCsp([], wasm, false)).toBe(before(wasm));
      expect(layerCsp([], wasm, true)).toBe(before(wasm).replace("frame-src moss-plugin: moss-sealed:", "frame-src moss-plugin: moss-sealed: http://127.0.0.1:* http://localhost:*"));
    }
    expect(SERVER_FRAME_SOURCES).toEqual(["http://127.0.0.1:*", "http://localhost:*"]);
    const plain = layerHeaders("text/html; charset=utf-8", [], ["moss", "editor"], true, false);
    const serving = layerHeaders("text/html; charset=utf-8", [], ["moss", "editor"], true, false, true);
    expect(plain["Content-Security-Policy"]).toBe(before(true));
    expect(serving["Content-Security-Policy"]).toContain("frame-src moss-plugin: moss-sealed: http://127.0.0.1:* http://localhost:*");
  });

  test("its document's Connection-Allowlist names the loopback servers; a script's and every other layer's are unchanged", () => {
    expect(connectionAllowlist([], ["moss", "editor"])).toBe('("moss-plugin://moss/*" "moss-plugin://editor/*" "moss-sealed://card/*" response-origin)');
    expect(connectionAllowlist([], ["moss", "editor"], true)).toBe('("moss-plugin://moss/*" "moss-plugin://editor/*" "http://127.0.0.1:*/*" "http://localhost:*/*" "moss-sealed://card/*" response-origin)');
    expect(layerHeaders("text/javascript; charset=utf-8", [], ["moss"], true, false, true)["Connection-Allowlist"]).toBe('("moss-sealed://card/*" response-origin)');
    expect(layerHeaders("text/html; charset=utf-8", [], ["moss"])["Connection-Allowlist"]).toBe('("moss-plugin://moss/*" "moss-sealed://card/*" response-origin)');
  });
});

/** A frame: its URL, its parent and the layer main bound it to (a layer frame's processId names its layer here). */
type Frame = FrameLink & { processId: number; routingId: number; detached: boolean; layer?: string };
let ids = 1;
const frame = (url: string, parent: Frame | null, layer?: string): Frame => ({ url, parent, processId: ids, routingId: ids++, detached: false, ...(layer !== undefined ? { layer } : {}) });
/** The window's root, a declaring plugin's layer frame (`editor`) and another plugin's (`notes`), each in the root. */
function windowOf() {
  const root = frame("moss-core://app/", null);
  const editor = frame("moss-plugin://editor/?mount=x", root, "editor");
  const notes = frame("moss-plugin://notes/?mount=y", root, "notes");
  const all = [root, editor, notes];
  const runtime = {
    layerOfFrame: (f: { processId: number; routingId: number }) => all.find((x) => x.processId === f.processId && x.routingId === f.routingId)?.layer,
    layerServesPages: (layer: string) => layer === "editor",
  };
  return { root, editor, notes, all, runtime };
}

describe("a declaring plugin's frames load its loopback pages; nothing else does", () => {
  const w = windowOf();
  const layerOf = (f: FrameLink) => w.runtime.layerOfFrame(f as Frame);
  const allowed = (url: string, holder: Frame | null) => serverPageAllowed(url, holder, layerOf, w.runtime.layerServesPages);

  test("a declaring plugin's layer frame may load 127.0.0.1:<port>, and its page's own requests go too", () => {
    expect(allowed("http://127.0.0.1:41234/", w.editor)).toBe(true);
    expect(allowed("http://localhost:41234/static/app.js", w.editor)).toBe(true);
    const page = frame("http://127.0.0.1:41234/", w.editor);
    w.all.push(page);
    expect(allowed("http://127.0.0.1:41234/static/app.js", page)).toBe(true);
    expect(allowed("ws://127.0.0.1:41234/socket", page)).toBe(true);
    // A frame the page holds (its own webviews) is still inside the declaring plugin's layer.
    expect(allowed("http://127.0.0.1:41234/webview/", frame("http://127.0.0.1:41234/", page))).toBe(true);
  });

  test("a non-loopback frame nested inside a declaring plugin's loopback frame is refused", () => {
    const page = frame("http://127.0.0.1:41234/", w.editor);
    const foreign = frame("https://example.com/embed", page);
    expect(allowed("http://127.0.0.1:41234/", foreign)).toBe(false);
    expect(allowed("http://127.0.0.1:41234/x", frame("http://127.0.0.1:41234/", foreign))).toBe(false);
    expect(allowed("https://example.com/embed", page)).toBe(false);
  });

  test("another plugin's frame may not", () => {
    expect(allowed("http://127.0.0.1:41234/", w.notes)).toBe(false);
    expect(allowed("http://127.0.0.1:41234/", frame("http://127.0.0.1:41234/", w.notes))).toBe(false);
  });

  test("the top-level window may not, nor a frame main doesn't know", () => {
    expect(allowed("http://127.0.0.1:41234/", null)).toBe(false);
    expect(allowed("http://127.0.0.1:41234/", w.root)).toBe(false);
    expect(allowed("http://127.0.0.1:41234/", frame("about:blank", w.editor))).toBe(false);
  });

  test("a declaring plugin's frame may not load a non-loopback host, or loopback without a port", () => {
    for (const url of ["http://example.com/", "https://127.0.0.1:41234/", "http://127.0.0.2:41234/", "http://0.0.0.0:41234/", "http://[::1]:41234/", "http://127.0.0.1/", "http://user@127.0.0.1:41234/", "file:///etc/hosts"]) {
      expect([url, isServerPageUrl(url), allowed(url, w.editor)]).toEqual([url, false, false]);
    }
  });

  test("the app's request filter and frame guard answer the same way", async () => {
    const { installUiSession, guardContents } = await import("../src/main/ui/electron");
    let filter: ((d: unknown, cb: (r: { cancel?: boolean }) => void) => void) | undefined;
    const ses = { protocol: { handle: () => {} }, webRequest: { onBeforeRequest: (fn: typeof filter) => { filter = fn; }, onHeadersReceived: () => {} } };
    const v = windowOf();
    installUiSession(ses as never, v.runtime as never, { core: "/nonexistent", layer: "/nonexistent" }, () => {}, {} as never);
    const ask = (url: string, f: Frame | null, resourceType: string, initiatorOrigin = "x") => new Promise<boolean>((resolve) => filter!({ url, frame: f, resourceType, initiatorOrigin }, (r) => resolve(r.cancel !== true)));
    const nav = (f: Frame) => frame("about:blank", f);
    expect(await ask("http://127.0.0.1:41234/", nav(v.editor), "subFrame")).toBe(true);
    expect(await ask("http://127.0.0.1:41234/", nav(v.notes), "subFrame")).toBe(false);
    expect(await ask("http://127.0.0.1:41234/", v.root, "mainFrame")).toBe(false);
    expect(await ask("http://example.com/", nav(v.editor), "subFrame")).toBe(false);
    // Electron hands the requesting frame for a frame's navigation: the layer's own frame holds the page it makes.
    expect(await ask("http://127.0.0.1:41234/", v.editor, "subFrame")).toBe(true);
    expect(await ask("http://127.0.0.1:41234/", v.notes, "subFrame")).toBe(false);
    expect(await ask("http://example.com/", v.editor, "subFrame")).toBe(false);
    // A page the layer shows, making a request of its own: held by its frame (a loopback page inside the layer).
    const page = frame("http://127.0.0.1:41234/", v.editor);
    expect(await ask("http://127.0.0.1:41234/app.js", page, "script")).toBe(true);
    expect(await ask("http://127.0.0.1:41234/inner", nav(page), "subFrame")).toBe(true);
    // The page's first files can be asked for before main hears that its frame shows it: the frame's address is still empty, and the
    // document that asks is the page (its origin says so). They load in the serving layer, and only there.
    const PAGE = "http://127.0.0.1:41234";
    for (const type of ["stylesheet", "script"]) {
      expect(await ask(`${PAGE}/static/workbench`, frame("", v.editor), type, PAGE)).toBe(true);
      expect(await ask(`${PAGE}/static/workbench`, frame("", v.notes), type, PAGE)).toBe(false);
      expect(await ask(`${PAGE}/static/workbench`, frame("", v.root), type, PAGE)).toBe(false);
      expect(await ask("http://example.com/a.js", frame("", v.editor), type, PAGE)).toBe(false);
      // An empty frame whose own document is no server's page asks for nothing of one's.
      for (const origin of ["moss-plugin://editor", "null", "https://example.com"]) expect(await ask(`${PAGE}/static/workbench`, frame("", v.editor), type, origin)).toBe(false);
      // A frame main knows to show something else is judged by that, whoever the asker says it is.
      expect(await ask(`${PAGE}/static/workbench`, frame("https://example.com/", v.editor), type, PAGE)).toBe(false);
    }
    // A non-serving plugin's frame nested inside a serving layer is a layer frame of its own: it holds its page itself, so it
    // is refused, whichever frame Electron names; and a serving layer's frame nested in a non-serving one is allowed.
    const notesInEditor = frame("moss-plugin://notes/?mount=z", v.editor, "notes");
    const editorInNotes = frame("moss-plugin://editor/?mount=w", v.notes, "editor");
    v.all.push(notesInEditor, editorInNotes);
    expect(await ask("http://127.0.0.1:41234/", notesInEditor, "subFrame")).toBe(false);
    expect(await ask("http://127.0.0.1:41234/", nav(notesInEditor), "subFrame")).toBe(false);
    expect(await ask("http://127.0.0.1:41234/", notesInEditor, "xhr")).toBe(false);
    expect(await ask("http://127.0.0.1:41234/", editorInNotes, "subFrame")).toBe(true);
    expect(await ask("http://127.0.0.1:41234/", nav(editorInNotes), "subFrame")).toBe(true);
    const handlers: Record<string, (e: unknown) => void> = {};
    guardContents({ setWindowOpenHandler: () => {}, setWebRTCIPHandlingPolicy: () => {}, on: (name: string, fn: (e: unknown) => void) => { handlers[name] = fn; } } as never, () => {});
    const goes = (url: string, f: Frame | null, isMainFrame = false) => {
      let stopped = false;
      handlers["will-frame-navigate"]!({ url, isMainFrame, frame: f === null ? null : nav(f), preventDefault: () => { stopped = true; } });
      return !stopped;
    };
    expect(goes("http://127.0.0.1:41234/", v.editor)).toBe(true);
    expect(goes("http://127.0.0.1:41234/", v.notes)).toBe(false);
    expect(goes("http://127.0.0.1:41234/", null, true)).toBe(false);
    expect(goes("http://example.com/", v.editor)).toBe(false);
  });

  test("the app reads servesPages from the core's view", () => {
    const view = (extra: Record<string, unknown>) => ({ pluginId: "editor", name: "Editor", treeHash: `sha256:${"3".repeat(64)}`, layer: "editor", assetBase: "/p/editor", ui: [], themes: [], locales: [], bots: "all", ...extra });
    expect(readUiPlugins([view({ servesPages: true })])[0]?.servesPages).toBe(true);
    expect(readUiPlugins([view({})])[0]?.servesPages).toBeUndefined();
    expect(readUiPlugins([view({ servesPages: "yes" })])[0]?.servesPages).toBeUndefined();
  });
});

describe("a server page's responses opt in to being framed", () => {
  const url = "http://127.0.0.1:41234/";
  const both = { "Cross-Origin-Resource-Policy": ["cross-origin"], "Cross-Origin-Embedder-Policy": ["credentialless"] };

  test("both headers are added when the server sent neither, and what it did send stays", () => {
    expect(serverOptInHeaders(url, { "Content-Type": ["text/html"] })).toEqual({ "Content-Type": ["text/html"], ...both });
    expect(serverOptInHeaders(url, undefined)).toEqual(both);
  });

  test("a header the server sent is kept, whatever the case of its name; only the one it lacks is added", () => {
    expect(serverOptInHeaders(url, { "cross-origin-resource-policy": ["same-site"] })).toEqual({ "cross-origin-resource-policy": ["same-site"], "Cross-Origin-Embedder-Policy": ["credentialless"] });
    expect(serverOptInHeaders(url, { "CROSS-ORIGIN-EMBEDDER-POLICY": ["require-corp"] })).toEqual({ "CROSS-ORIGIN-EMBEDDER-POLICY": ["require-corp"], "Cross-Origin-Resource-Policy": ["cross-origin"] });
    expect(serverOptInHeaders(url, { "cross-origin-resource-policy": ["same-origin"], "cross-origin-embedder-policy": ["require-corp"] })).toBeUndefined();
  });

  test("every path and query on the server's own host and port is covered, `localhost` too; nothing else is", () => {
    for (const u of ["http://127.0.0.1:41234/", "http://127.0.0.1:41234/webview/abc/index.html?id=1&parentOrigin=x", "http://127.0.0.1:41234/static/out/worker.js", "http://localhost:41234/a/b/c", "ws://127.0.0.1:41234/socket"]) {
      expect([u, serverOptInHeaders(u, {})]).toEqual([u, both]);
    }
    for (const u of ["https://example.com/", "http://example.com:80/", "https://127.0.0.1:41234/", "http://127.0.0.1/", "moss-plugin://editor/x", "moss-core://app/", "file:///etc/hosts"]) {
      expect([u, serverOptInHeaders(u, {})]).toEqual([u, undefined]);
    }
  });

  test("the app's session answers with them: a nested frame's and a worker's response from the same server get them, another host's response is untouched", async () => {
    const { installUiSession } = await import("../src/main/ui/electron");
    let received: ((d: unknown, cb: (r: { responseHeaders?: Record<string, string[]> }) => void) => void) | undefined;
    const ses = { protocol: { handle: () => {} }, webRequest: { onBeforeRequest: () => {}, onHeadersReceived: (fn: typeof received) => { received = fn; } } };
    const v = windowOf();
    installUiSession(ses as never, v.runtime as never, { core: "/nonexistent", layer: "/nonexistent" }, () => {}, {} as never);
    const answer = (u: string, resourceType: string, responseHeaders: Record<string, string[]>) => new Promise<{ responseHeaders?: Record<string, string[]> }>((resolve) => received!({ url: u, resourceType, responseHeaders }, resolve));
    expect(await answer("http://127.0.0.1:41234/", "subFrame", { "content-type": ["text/html"] })).toEqual({ responseHeaders: { "content-type": ["text/html"], ...both } });
    expect(await answer("http://127.0.0.1:41234/webview/x/index.html?id=2", "subFrame", {})).toEqual({ responseHeaders: both });
    expect(await answer("http://127.0.0.1:41234/worker.js", "script", {})).toEqual({ responseHeaders: both });
    expect(await answer("https://example.com/", "subFrame", {})).toEqual({});
    expect(await answer("http://127.0.0.1:41234/", "subFrame", { "cross-origin-resource-policy": ["cross-origin"], "cross-origin-embedder-policy": ["credentialless"] })).toEqual({});
    // A redirect response (an editor's server sends the person on after its token) is left as the server sent it: rewritten, it fails as an unsafe redirect.
    const redirect = (statusCode: number) => new Promise<unknown>((resolve) => received!({ url: "http://127.0.0.1:41234/?tkn=x", resourceType: "subFrame", statusCode, responseHeaders: { location: ["/?folder=a"] } }, resolve));
    expect(await redirect(302)).toEqual({});
    expect(await redirect(307)).toEqual({});
    expect(await redirect(200)).toEqual({ responseHeaders: { location: ["/?folder=a"], ...both } });
  });
});
