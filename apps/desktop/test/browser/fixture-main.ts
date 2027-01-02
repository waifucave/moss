// The browser module's CI fixture: an Electron main process that drives `createBrowserHost` the way the daemon and
// lane E's runtime will, against pages served on loopback, and writes what it saw as JSON. `../browser.test.ts`
// builds and runs it (CI only: it shows a window) and asserts on the result. Each step records ok/detail and never
// throws past itself, so one failure doesn't hide the rest.
import { app, BrowserWindow, clipboard, screen, session, webContents, type BaseWindow } from "electron";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect as netConnect, createServer as createNetServer, type Socket } from "node:net";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createSecureServer, type Http2ServerRequest, type Http2ServerResponse } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { BROWSER_WEBRTC_POLICY, createBrowserHost, isBrowserContents, isBrowserTab, PERSON_POLICY, type BrowserHost, type TabView } from "../../src/main/browser/index";
import type { AppTabEvent } from "../../src/main/browser/contract";

const out = process.env.MOSS_BROWSER_TEST_OUT ?? "";
const preload = process.env.MOSS_BROWSER_TEST_PRELOAD ?? "";
const html = process.env.MOSS_BROWSER_TEST_HTML ?? "";
/** Set by the Windows scaling runs (`--force-device-scale-factor=<n>`): the fixture then checks what scale does. */
const wantScale = Number(process.env.MOSS_BROWSER_TEST_SCALE ?? "") || undefined;
/** Set by the Wayland run: the session must really be Wayland, with no X server to fall back on. */
const wantWayland = process.env.MOSS_BROWSER_TEST_WAYLAND === "1";

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Fixture page</title>
<style>body{margin:0;font:16px sans-serif} #p{position:fixed;left:20px;top:200px;margin:0;white-space:nowrap}</style></head><body>
<input id="field" style="position:fixed;left:20px;top:20px;width:300px">
<p id="p">select and copy this sentence</p>
<script>
  window.__t = { token: Math.random().toString(36).slice(2), ticks: 0, loads: (performance.getEntriesByType("navigation")[0] || {}).type || "?" };
  setInterval(() => { window.__t.ticks++; }, 50);
  window.addEventListener("message", (e) => { (window.__t.msgs ||= []).push(String(e.data)); });
</script></body></html>`;
/** Drawn once: nothing in it moves. */
const STILL = "<!doctype html><title>still</title><body style='margin:0;background:#fff'><h1>A still page</h1>";
const POPUP = `<!doctype html><html><head><title>Fixture popup</title></head><body>popup<script>
  try { window.opener && window.opener.postMessage("popup:hello", "*"); } catch (e) {}
  let n = 0; (function f(){ n++; document.title = "Fixture popup " + (n % 2); requestAnimationFrame(f); })();
</script></body></html>`;

interface Step { name: string; ok: boolean; detail: unknown; ms: number }
const steps: Step[] = [];
const reports: AppTabEvent[] = [];
const holds: string[] = [];
const menus: { selectionText: string; canCopy: boolean }[] = [];
const netLogs: string[] = [];
const netLog = (line: string): void => { if (netLogs.length < 200) netLogs.push(line); };

async function step(name: string, f: () => Promise<{ ok: boolean; detail?: unknown }>): Promise<void> {
  const t0 = Date.now();
  // Said as it starts: a run that gets stuck shows where.
  console.log(`step: ${name}`);
  try {
    const r = await Promise.race([f(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out after 45 s")), 45_000))]);
    steps.push({ name, ok: r.ok, detail: r.detail ?? null, ms: Date.now() - t0 });
  } catch (e) {
    steps.push({ name, ok: false, detail: `error: ${e instanceof Error ? e.message : String(e)}`, ms: Date.now() - t0 });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** rAF callbacks in one second, or what ran before 3 s passed (a page that never draws must not hang the step). */
const RAF_PER_SECOND = "new Promise(r => { let c = 0; const t0 = performance.now(); setTimeout(() => r(c), 3000); (function f(){ c++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else r(c); })(); })";
async function until<T>(f: () => T | undefined | Promise<T | undefined>, ms = 5000): Promise<T | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await f();
    if (v !== undefined && v !== false) return v;
    await sleep(50);
  }
  return undefined;
}

function pngSize(b64: string): { w: number; h: number } {
  const b = Buffer.from(b64, "base64");
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

async function evalIn(host: BrowserHost, id: string, expression: string): Promise<any> {
  const r = (await host.command(id, { kind: "cdp", method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } })) as { result?: { value?: unknown } };
  return r.result?.value;
}

/** How many distinct colours a BGRA bitmap has, sampled (stops counting at 16). */
function distinctColours(bgra: Buffer): number {
  const seen = new Set<number>();
  for (let i = 0; i + 3 < bgra.length && seen.size < 16; i += 4 * 97) seen.add(bgra.readUInt32LE(i));
  return seen.size;
}

/** The fixture's pages over HTTP/2, with a certificate made for this run; undefined where there is no openssl to make one. */
function secureServer(answer: (req: Http2ServerRequest, res: Http2ServerResponse) => void): { port: Promise<number>; close(): void } | undefined {
  const dir = mkdtempSync(join(tmpdir(), "moss-fixture-cert-")), [key, cert] = [join(dir, "k.pem"), join(dir, "c.pem")];
  const openssl = ["openssl", "C:\\Program Files\\Git\\usr\\bin\\openssl.exe"].find((p) => spawnSync(p, ["version"]).status === 0) ?? "openssl";
  const made = spawnSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=proxied.test"], { encoding: "utf8" });
  if (made.status !== 0) return undefined;
  const s = createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) }, answer);
  s.on("sessionError", () => undefined);
  const port = new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
  return { port, close: () => { s.close(); } };
}

function visibleWindows(except: BaseWindow[]): number {
  return BrowserWindow.getAllWindows().filter((w) => w.isVisible() && !except.includes(w)).length;
}

async function main(): Promise<void> {
  // What lane E's guards would see: whether each webContents is the browser's, at the moment it is made.
  const created: { id: number; tab: boolean; contents: boolean }[] = [];
  app.on("web-contents-created", (_e, wc) => { created.push({ id: wc.id, tab: isBrowserTab(wc), contents: isBrowserContents(wc) }); });
  /** The posts that came, over plain http and over HTTP/2: each is answered after a while, one to `/hang` never. */
  const posts: string[] = [];
  const paid = (req: { url?: string | undefined; method?: string | undefined; resume(): unknown }, res: { end(body: string): unknown }): boolean => {
    if (req.method !== "POST") return false;
    posts.push(req.url ?? "");
    req.resume();
    if (!req.url?.startsWith("/hang")) setTimeout(() => res.end("paid"), 2_000);
    return true;
  };
  // What a page holds open with a device: a WebSocket (`/socket?<name>`) and an event stream (`/events?<name>`). Each says something ten times a second.
  const held = new Map<string, { said: number; heard: number; open: boolean }>();
  const hold = (url: string | undefined): { said: number; heard: number; open: boolean } => {
    const h = { said: 0, heard: 0, open: true };
    held.set((url ?? "").split("?")[1] ?? "", h);
    return h;
  };
  const events = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (!req.url?.startsWith("/events")) return false;
    const h = hold(req.url);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    const every = setInterval(() => { h.said++; res.write(`data: ${h.said}\n\n`); }, 100);
    res.on("close", () => { h.open = false; clearInterval(every); });
    return true;
  };
  const server = createServer((req, res) => {
    if (paid(req, res) || events(req, res)) return;
    const body = req.url?.startsWith("/popup") ? POPUP : req.url?.startsWith("/still") ? STILL : PAGE;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(body);
  });
  server.on("upgrade", (req: IncomingMessage, socket: Socket) => {
    const h = hold(req.url);
    socket.on("error", () => undefined);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")}\r\n\r\n`);
    const every = setInterval(() => { h.said++; socket.write(Buffer.from([0x81, 2, 0x68, 0x69])); }, 100);
    socket.on("data", () => { h.heard++; });
    socket.on("close", () => { h.open = false; clearInterval(every); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;

  // The default session as lane E hardens the app's own (no spellchecker, nowhere to fetch a dictionary from), so the
  // net log below speaks for the browser's sessions alone.
  session.defaultSession.setSpellCheckerEnabled(false);
  try {
    session.defaultSession.setSpellCheckerLanguages([]);
    session.defaultSession.setSpellCheckerDictionaryDownloadURL("http://127.0.0.1:9/");
  } catch {
    // macOS: the system's spellchecker.
  }
  const appWindow = new BrowserWindow({ width: 1100, height: 760, show: true, webPreferences: { sandbox: true, contextIsolation: true, spellcheck: false } });
  await appWindow.loadURL("data:text/html,<title>MOSS Code</title><body style='margin:0;background:%23eee'></body>");
  const viewTarget = { window: appWindow, bounds: { x: 20, y: 40, width: 900, height: 600 } };
  let n = 0;
  const hostOpts = {
    computer: "ci",
    report: (events: AppTabEvent[]) => { reports.push(...events); },
    hold: (id: string) => { holds.push(id); },
    assets: { preload, html },
    newId: () => `tab_${++n}`,
    contextMenu: (_tab: TabView, params: Electron.ContextMenuParams, actions: { copy(): void }) => {
      menus.push({ selectionText: params.selectionText, canCopy: params.editFlags.canCopy });
      if (params.editFlags.canCopy) actions.copy();
    },
    // The fixture's pages are on loopback, which a bot's tab may not reach (R13): these hosts let bot "alpha" reach
    // its own machine, as the person's tabs may. The step below runs a host with the real policies.
    network: { policyFor: () => PERSON_POLICY, log: netLog },
  };
  const host = createBrowserHost({ ...hostOpts, screenReader: { override: false } });
  await host.start();
  host.setView("browser", viewTarget);
  const alpha = { kind: "bot" as const, bot: "alpha" };
  let tab!: TabView;
  let token = "";

  await step("a bot's tab opens offscreen, in its own partition, and puts no window on screen", async () => {
    tab = await host.open({ id: "tab_main", owner: alpha, url: `${origin}/page`, place: "headless" });
    // The first page of a fresh partition: a loaded Windows runner takes more than 10 s to draw it (the step ran 13.7 s
    // and every later step then failed for want of the page). It returns the moment the token is there.
    token = (await until(() => evalIn(host, tab.id, "window.__t && window.__t.token"), 45_000)) ?? "";
    const size = await evalIn(host, tab.id, "innerWidth + 'x' + innerHeight");
    return { ok: token !== "" && tab.partition === "persist:bot-alpha" && size === "1280x800" && visibleWindows([appWindow]) === 0, detail: { partition: tab.partition, size, visible: visibleWindows([appWindow]) } };
  });

  await step("a hidden tab draws: its rAF runs and its picture is fresh, 1280×800", async () => {
    // Its first picture (a slow runner's first frames take seconds), then its rate once it runs.
    const t0 = Date.now();
    const first = await until(async () => {
      try {
        return (await host.command(tab.id, { kind: "screenshot", format: "png" })) as { data: string };
      } catch {
        return undefined;
      }
    }, 12_000);
    const firstPictureMs = Date.now() - t0;
    const raf = await evalIn(host, tab.id, RAF_PER_SECOND);
    const shot = (await host.command(tab.id, { kind: "screenshot", format: "png" })) as { data: string; width: number; height: number; contentAgeMs?: number };
    const px = pngSize(shot.data);
    // It runs at all; the rate (10 asked) is recorded, as a slow runner gives less (linux-arm64: 2).
    return { ok: first !== undefined && Number(raf) >= 2 && px.w === 1280 && px.h === 800 && (shot.contentAgeMs ?? 0) < 1000, detail: { firstPictureMs, rafPerSecond: raf, png: px, contentAgeMs: shot.contentAgeMs } };
  });

  await step("a JPEG picture comes from the newest frame", async () => {
    const shot = (await host.command(tab.id, { kind: "screenshot", format: "jpeg", quality: 70 })) as { data: string; width: number; height: number };
    return { ok: shot.width === 1280 && shot.height === 800 && shot.data.length > 100, detail: { width: shot.width, height: shot.height, bytes: shot.data.length } };
  });

  await step("DevTools: an allowed call works; a denied domain is refused in the app too", async () => {
    const two = await evalIn(host, tab.id, "1 + 1");
    let refused = "";
    try {
      await host.command(tab.id, { kind: "cdp", method: "Target.getTargets" });
    } catch (e) {
      refused = e instanceof Error ? e.message : String(e);
    }
    return { ok: two === 2 && refused !== "", detail: { two, refused } };
  });

  await step("refused schemes never load: not by the API, not by the page", async () => {
    let apiRefused = false;
    try {
      await host.command(tab.id, { kind: "navigate", url: "file:///etc/hosts" });
    } catch {
      apiRefused = true;
    }
    await evalIn(host, tab.id, "location.href = 'file:///etc/hosts'; 1");
    await sleep(800);
    const url = await evalIn(host, tab.id, "location.href");
    return { ok: apiRefused && String(url).startsWith(origin), detail: { apiRefused, url } };
  });

  await step("shown in the view: laid out at the view's size, no reload, frames reach the viewport", async () => {
    const before = await evalIn(host, tab.id, "window.__t.ticks");
    await host.command(tab.id, { kind: "place", place: "shown", view: "browser", viewport: { width: 900, height: 600 } });
    const size = await until(async () => { const s = await evalIn(host, tab.id, "innerWidth + 'x' + innerHeight"); return s === "900x600" ? s : undefined; });
    const same = await evalIn(host, tab.id, "window.__t.token");
    // The page keeps running: its 50 ms timer ticks on.
    const after = await until(async () => { const t = await evalIn(host, tab.id, "window.__t.ticks"); return Number(t) > Number(before) ? t : undefined; }, 3000);
    return { ok: size === "900x600" && same === token && after !== undefined && visibleWindows([appWindow]) === 0, detail: { size, sameDocument: same === token, ticks: [before, after] } };
  });

  // The viewport's own page: the test sends the person's input to it, as the OS would.
  // Found once its page has committed (its URL is empty until then).
  const findViewport = (): Electron.WebContentsView | undefined =>
    appWindow.contentView.children.find((v) => (v as Electron.WebContentsView).webContents?.getURL().includes("browser-viewport")) as Electron.WebContentsView | undefined;
  let viewport: Electron.WebContentsView | undefined;
  const vin = (ev: Electron.MouseInputEvent | Electron.KeyboardInputEvent): void => viewport?.webContents.sendInputEvent(ev);
  const mod = process.platform === "darwin" ? "meta" : "control";

  await step("the viewport is in the app's window, at the frame, and draws the tab", async () => {
    viewport = await until(async () => {
      const v = findViewport();
      return v !== undefined && !v.webContents.isLoading() ? v : undefined;
    }, 10_000);
    if (viewport === undefined) return { ok: false, detail: { children: appWindow.contentView.children.map((v) => (v as Electron.WebContentsView).webContents?.getURL() ?? "?") } };
    const vp = viewport;
    // The person's keys reach the focused window's focused view, as the OS would send them (S7 §7.3 did the same).
    if (process.platform === "darwin") app.focus({ steal: true });
    appWindow.focus();
    vp.webContents.focus();
    // The tab's frames on its canvas: the viewport's own picture shows the page (text and a field), not one colour.
    const colours = await until(async () => {
      const img = await vp.webContents.capturePage();
      const n = distinctColours(img.toBitmap());
      return n > 2 ? n : undefined;
    }, 5000);
    const b = vp.getBounds();
    return { ok: colours !== undefined && b.x === viewTarget.bounds.x && b.y === viewTarget.bounds.y && b.width === viewTarget.bounds.width && b.height === viewTarget.bounds.height, detail: { bounds: b, colours } };
  });

  if (wantScale !== undefined) {
    await step(`at a display scale of ${wantScale}: the viewport draws at its frame's size and its page runs at that scale`, async () => {
      const vp = viewport;
      if (vp === undefined) return { ok: false, detail: "no viewport" };
      const display = screen.getPrimaryDisplay().scaleFactor;
      const img = await vp.webContents.capturePage();
      const pixels = img.toBitmap().length / 4;
      const b = vp.getBounds();
      const expected = b.width * b.height * wantScale * wantScale;
      const dpr = await vp.webContents.executeJavaScript("devicePixelRatio");
      const inner = await vp.webContents.executeJavaScript("innerWidth + 'x' + innerHeight");
      // The tab itself, shown at the frame: laid out in the frame's CSS pixels, whatever the scale.
      const tabInner = await evalIn(host, tab.id, "innerWidth + 'x' + innerHeight");
      const tabDpr = await evalIn(host, tab.id, "devicePixelRatio");
      return {
        ok: display === wantScale && dpr === wantScale && Math.abs(pixels - expected) / expected < 0.02 && inner === "900x600" && tabInner === "900x600",
        detail: { displayScale: display, viewportDpr: dpr, tabDpr, viewportInner: inner, tabInner, pictureSize: img.getSize(), pixels, expectedPixels: expected },
      };
    });
  }

  if (wantWayland) {
    await step("the run is on Wayland, with no X server: nothing of the app's is a visible window but its own", async () => {
      const sessionType = process.env.XDG_SESSION_TYPE;
      const display = process.env.DISPLAY ?? "";
      return { ok: sessionType === "wayland" && display === "" && (process.env.WAYLAND_DISPLAY ?? "") !== "", detail: { XDG_SESSION_TYPE: sessionType, DISPLAY: display, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY, ozone: app.commandLine.getSwitchValue("ozone-platform"), visible: visibleWindows([appWindow]) } };
    });
  }

  await step("drag-selecting the page's text through the viewport selects it, and the person holds the tab", async () => {
    const r = (await evalIn(host, tab.id, "(() => { const b = document.getElementById('p').getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; })()")) as number[];
    const y = Math.round((r[1]! + r[3]!) / 2);
    const x0 = Math.round(r[0]! + 1), x1 = Math.round(r[2]! - 2);
    vin({ type: "mouseMove", x: x0, y });
    vin({ type: "mouseDown", x: x0, y, button: "left", clickCount: 1 });
    for (let i = 1; i <= 10; i++) { vin({ type: "mouseMove", x: Math.round(x0 + ((x1 - x0) * i) / 10), y, modifiers: ["leftbuttondown"] }); await sleep(30); }
    vin({ type: "mouseUp", x: x1, y, button: "left", clickCount: 1 });
    const sel = await until(async () => { const s = await evalIn(host, tab.id, "String(getSelection())"); return String(s).includes("copy this") ? s : undefined; });
    return { ok: sel !== undefined && holds.includes(tab.id), detail: { selection: sel, holds } };
  });

  await step("copying with the copy key puts the selection on the clipboard", async () => {
    await clipboard.writeText("before");
    vin({ type: "keyDown", keyCode: "c", modifiers: [mod] });
    vin({ type: "keyUp", keyCode: "c", modifiers: [mod] });
    const got = await until(async () => { const c = await clipboard.readText(); return c !== "before" ? c : undefined; });
    return { ok: got === "select and copy this sentence", detail: { clipboard: got } };
  });

  await step("a right click brings the tab's menu, and its Copy copies", async () => {
    await clipboard.writeText("before");
    const r = (await evalIn(host, tab.id, "(() => { const b = document.getElementById('p').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()")) as number[];
    const x = Math.round(r[0]!), y = Math.round(r[1]!);
    vin({ type: "mouseDown", x, y, button: "right", clickCount: 1 });
    vin({ type: "mouseUp", x, y, button: "right", clickCount: 1 });
    const got = await until(async () => { const c = await clipboard.readText(); return c !== "before" ? c : undefined; });
    return { ok: menus.length > 0 && got === "select and copy this sentence", detail: { menus, clipboard: got } };
  });

  await step("typing through the viewport reaches the page's field", async () => {
    await evalIn(host, tab.id, "document.getElementById('field').focus(); 1");
    for (const ch of "hi") { vin({ type: "keyDown", keyCode: ch }); vin({ type: "char", keyCode: ch }); vin({ type: "keyUp", keyCode: ch }); }
    const v = await until(async () => { const s = await evalIn(host, tab.id, "document.getElementById('field').value"); return s === "hi" ? s : undefined; });
    return { ok: v === "hi", detail: { value: v } };
  });

  // The device preview (presenting.ts): a live view shows the page as a phone would, through the tab's own DevTools path.
  let desktop: { ua: string; touchPoints: number; coarse: boolean } | undefined;
  const PRESENTED_EVENTS = "(() => { window.__ev = []; for (const t of ['touchstart', 'touchend', 'mousedown', 'mouseup', 'click']) addEventListener(t, () => window.__ev.push(t), true); return 1; })()";
  const presentingNow = async () => (await evalIn(host, tab.id, "JSON.stringify({ ua: navigator.userAgent, touchPoints: navigator.maxTouchPoints, coarse: matchMedia('(pointer: coarse)').matches })")) as string;

  await step("the device preview on the shown tab: touch, the mouse as touch and a mobile user agent", async () => {
    const before = JSON.parse(await presentingNow()) as { ua: string; touchPoints: number; coarse: boolean };
    desktop = before;
    const phoneUa = "Mozilla/5.0 (Linux; Android 14; Phone) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
    await host.command(tab.id, { kind: "cdp", method: "Emulation.setTouchEmulationEnabled", params: { enabled: true, maxTouchPoints: 5 } });
    await host.command(tab.id, { kind: "cdp", method: "Emulation.setEmitTouchEventsForMouse", params: { enabled: true, configuration: "mobile" } });
    await host.command(tab.id, { kind: "cdp", method: "Emulation.setUserAgentOverride", params: { userAgent: phoneUa } });
    const now = JSON.parse(await presentingNow()) as { ua: string; touchPoints: number; coarse: boolean };
    return { ok: now.ua === phoneUa && now.touchPoints > 0 && now.ua !== before.ua, detail: { desktop: before, now } };
  });

  await step("the device preview: a click through the viewport reaches the page as a touch", async () => {
    await evalIn(host, tab.id, PRESENTED_EVENTS);
    vin({ type: "mouseDown", x: 450, y: 420, button: "left", clickCount: 1 });
    await sleep(60);
    vin({ type: "mouseUp", x: 450, y: 420, button: "left", clickCount: 1 });
    await until(async () => { const e = (await evalIn(host, tab.id, "window.__ev")) as string[]; return e.includes("touchend") || e.includes("mouseup") ? e : undefined; }, 3000);
    await sleep(400); // a tap's own click (and the compatibility mouse events a page gets after a tap) come a moment later
    const events = (await evalIn(host, tab.id, "window.__ev")) as string[];
    // A touch first: a page sees the press as a touch, and whatever mouse events follow are the tap's own.
    return { ok: events[0] === "touchstart" && events.includes("touchend"), detail: { events, tapClicked: events.includes("click") } };
  });

  await step("the browser's webContents are its own from their making on, with its WebRTC policy, the network filter as their proxy and no spellchecker; the app's window's aren't", async () => {
    const tabWc = webContents.getAllWebContents().find((w) => isBrowserTab(w) && w.getURL().startsWith(`${origin}/page`));
    const ses = tabWc?.session;
    const proxy = ses !== undefined ? await ses.resolveProxy("https://example.com/") : undefined;
    const own = created.find((c) => c.id === appWindow.webContents.id);
    const others = created.filter((c) => c.id !== appWindow.webContents.id);
    const vp = viewport;
    const ok = tabWc !== undefined && own !== undefined && !own.contents && others.length >= 2 && others.every((c) => c.contents)
      && tabWc.getWebRTCIPHandlingPolicy() === BROWSER_WEBRTC_POLICY && /^SOCKS5 127\.0\.0\.1:\d+$/.test(proxy ?? "") && ses?.isSpellCheckerEnabled() === false
      && vp !== undefined && isBrowserContents(vp.webContents) && !isBrowserTab(vp.webContents) && vp.webContents.session.isSpellCheckerEnabled() === false;
    return { ok, detail: { created, webrtc: tabWc?.getWebRTCIPHandlingPolicy(), proxy, spellchecker: ses?.isSpellCheckerEnabled() } };
  });

  await step("hidden again: back to 1280×800, the same document", async () => {
    await host.command(tab.id, { kind: "place", place: "headless", viewport: { width: 1280, height: 800 } });
    const size = await until(async () => { const s = await evalIn(host, tab.id, "innerWidth + 'x' + innerHeight"); return s === "1280x800" ? s : undefined; });
    const same = await evalIn(host, tab.id, "window.__t.token");
    return { ok: size === "1280x800" && same === token, detail: { size, sameDocument: same === token } };
  });

  await step("out of the view, the device preview is undone: the browser's own user agent, no touch, and a bot's click is a mouse click", async () => {
    const back = await until(async () => { const n = JSON.parse(await presentingNow()) as { ua: string; touchPoints: number; coarse: boolean }; return desktop !== undefined && n.ua === desktop.ua && n.touchPoints === desktop.touchPoints && n.coarse === desktop.coarse ? n : undefined; }, 5000);
    await evalIn(host, tab.id, PRESENTED_EVENTS);
    for (const type of ["mousePressed", "mouseReleased"]) await host.command(tab.id, { kind: "cdp", method: "Input.dispatchMouseEvent", params: { type, x: 450, y: 420, button: "left", clickCount: 1 } });
    const events = await until(async () => { const e = (await evalIn(host, tab.id, "window.__ev")) as string[]; return e.includes("mouseup") || e.includes("touchend") ? e : undefined; }, 3000);
    return { ok: back !== undefined && events !== undefined && events.includes("mousedown") && !events.includes("touchstart"), detail: { now: back ?? JSON.parse(await presentingNow()), desktop: desktop ?? null, events: events ?? null } };
  });

  await step("resting: no frames, but a picture still comes (the compositor's copy)", async () => {
    await host.command(tab.id, { kind: "place", place: "resting", viewport: { width: 1280, height: 800 } });
    const shot = (await host.command(tab.id, { kind: "screenshot", format: "png" })) as { data: string };
    await host.command(tab.id, { kind: "place", place: "headless", viewport: { width: 1280, height: 800 } });
    const px = pngSize(shot.data);
    return { ok: px.w === 1280 && px.h === 800, detail: { png: px } };
  });

  await step("a page's alert never puts up a window", async () => {
    const before = visibleWindows([appWindow]);
    await evalIn(host, tab.id, "alert('hello'); confirm('sure?'); 1");
    await sleep(800);
    const after = visibleWindows([appWindow]);
    return { ok: before === 0 && after === 0, detail: { before, after } };
  });

  await step("a cross-site window the page opens becomes an offscreen tab of the same bot, opener kept", async () => {
    const count = reports.length;
    await evalIn(host, tab.id, `window.open('http://localhost:${port}/popup', 'p1', 'width=480,height=360'); 1`);
    const popup = await until(() => reports.slice(count).find((e) => e.kind === "changed" && e.tab.id !== tab.id && e.tab.url.includes("localhost")), 10_000);
    const msgs = await until(async () => { const m = await evalIn(host, tab.id, "(window.__t.msgs || []).join(',')"); return String(m).includes("popup:hello") ? m : undefined; });
    const id = popup && popup.kind === "changed" ? popup.tab.id : undefined;
    const shot = id !== undefined ? ((await host.command(id, { kind: "screenshot", format: "png" }).catch(() => undefined)) as { data: string } | undefined) : undefined;
    return { ok: id !== undefined && popup?.kind === "changed" && popup.tab.owner.kind === "bot" && msgs !== undefined && shot !== undefined && visibleWindows([appWindow]) === 0, detail: { id, msgs, picture: shot !== undefined } };
  });

  await step("a same-site window while the bot is alone opens as a new tab, without its opener", async () => {
    const count = reports.length;
    await evalIn(host, tab.id, `window.open('${origin}/popup?same', 'p2'); 1`);
    const popup = await until(() => reports.slice(count).find((e) => e.kind === "changed" && e.tab.url.includes("/popup?same")), 10_000);
    return { ok: popup !== undefined && visibleWindows([appWindow]) === 0, detail: { popup: popup?.kind === "changed" ? popup.tab.url : undefined } };
  });

  await step("closing a tab reports it closed", async () => {
    await host.command(tab.id, { kind: "close" });
    const closed = await until(() => reports.find((e) => e.kind === "closed" && e.id === tab.id));
    return { ok: closed !== undefined && !host.list().some((t) => t.id === tab.id), detail: { closed } };
  });

  // The hybrid: with a screen reader on, a NEW tab starts as a real view in the hidden host window.
  const reader = createBrowserHost({ ...hostOpts, newId: () => `tab_r${++n}`, screenReader: { override: true } });
  await reader.start();
  await step("with a screen reader on, a new tab is a real view in the hidden host window, and draws", async () => {
    const t = await reader.open({ id: "tab_reader", owner: alpha, url: `${origin}/page`, place: "headless" });
    const tok = await until(() => evalIn(reader, t.id, "window.__t && window.__t.token"), 10_000);
    const visibility = await evalIn(reader, t.id, "document.visibilityState");
    const raf = await evalIn(reader, t.id, RAF_PER_SECOND);
    const shot = (await reader.command(t.id, { kind: "screenshot", format: "png" })) as { data: string };
    const hostWindows = BrowserWindow.getAllWindows().length; // BaseWindows aren't listed; the host isn't a BrowserWindow
    // Once the host has taken its pixel away again (Linux), the page goes on drawing.
    await sleep(3200);
    const rafLater = await evalIn(reader, t.id, RAF_PER_SECOND);
    return { ok: tok !== undefined && Number(raf) >= 5 && Number(rafLater) >= 5 && pngSize(shot.data).w > 0, detail: { visibility, rafPerSecond: raf, rafLater, png: pngSize(shot.data), browserWindows: hostWindows } };
  });

  await step("the screen reader's tab shows in the view as a real view, with no reload", async () => {
    const before = await evalIn(reader, "tab_reader", "window.__t.token");
    reader.setView("browser", viewTarget);
    await reader.command("tab_reader", { kind: "place", place: "shown", view: "browser", viewport: { width: 900, height: 600 } });
    const size = await until(async () => { const s = await evalIn(reader, "tab_reader", "innerWidth + 'x' + innerHeight"); return s === "900x600" ? s : undefined; });
    const after = await evalIn(reader, "tab_reader", "window.__t.token");
    await reader.command("tab_reader", { kind: "place", place: "headless", viewport: { width: 1280, height: 800 } });
    const back = await until(async () => { const s = await evalIn(reader, "tab_reader", "innerWidth + 'x' + innerHeight"); return s === "1280x800" ? s : undefined; });
    return { ok: size === "900x600" && back === "1280x800" && before === after, detail: { size, back, sameDocument: before === after } };
  });
  await step("the screen reader's tab at the text size Large says the size its page is laid out at, and so do its pictures", async () => {
    reader.setView("browser", { ...viewTarget, scale: 1.125 });
    await reader.command("tab_reader", { kind: "place", place: "shown", view: "browser", viewport: { width: 800, height: 480 } });
    const size = await until(async () => { const s = await evalIn(reader, "tab_reader", "innerWidth + 'x' + innerHeight"); return s === "900x540" ? s : undefined; }, 5_000);
    const said = reader.list().find((t) => t.id === "tab_reader")?.viewport;
    const shot = (await reader.command("tab_reader", { kind: "screenshot", format: "webp" })) as { width: number; height: number };
    // Its panel is hidden and shown again: the page isn't laid out anew.
    await evalIn(reader, "tab_reader", "(window.__sized = 0, addEventListener('resize', () => { window.__sized++; }), 0)");
    reader.setView("browser", undefined);
    await sleep(500);
    const hidden = await evalIn(reader, "tab_reader", "innerWidth + 'x' + innerHeight");
    reader.setView("browser", { ...viewTarget, scale: 1.125 });
    await sleep(500);
    const sized = await evalIn(reader, "tab_reader", "window.__sized");
    await reader.command("tab_reader", { kind: "place", place: "headless", viewport: { width: 1280, height: 800 } });
    reader.setView("browser", viewTarget);
    const back = reader.list().find((t) => t.id === "tab_reader")?.viewport;
    const detail = { size, said, shot: [shot.width, shot.height], hidden, sized, back };
    return { ok: size === "900x540" && hidden === "900x540" && sized === 0 && said?.width === 900 && said.height === 540 && shot.width === 900 && shot.height === 540 && back?.width === 1280 && back.height === 800, detail };
  });

  await step("a still page gives its picture at once in each size the panel takes, a real view or not, in a window that is shown or hidden", async () => {
    const took: string[] = [];
    let ok = true;
    for (const [name, h] of [["reader", reader], ["offscreen", host]] as const) {
      const t = await h.open({ id: `tab_still_${name}`, owner: alpha, url: `${origin}/still`, place: "headless" });
      await until(() => evalIn(h, t.id, "document.title === 'still' && document.readyState === 'complete'"), 15_000);
      h.setView("still", viewTarget);
      for (const shown of [true, false]) {
        if (shown) appWindow.showInactive(); else appWindow.hide();
        for (const [width, height] of [[900, 600], [608, 693], [608, 738], [390, 667]] as const) {
          await h.command(t.id, { kind: "place", place: "shown", view: "still", viewport: { width, height } });
          const at = Date.now();
          const said = await h.command(t.id, { kind: "screenshot", format: "png" }).then((r) => { const s = pngSize((r as { data: string }).data); return s.w === width && s.h === height ? "" : `${s.w}x${s.h}`; }, (e: Error) => e.message);
          if (said !== "") ok = false;
          took.push(`${name} ${shown ? "shown" : "hidden"} ${width}x${height}: ${said === "" ? `${Date.now() - at} ms` : said}`);
        }
      }
      // Shown again, it stands in its own window as before.
      appWindow.showInactive();
      const back = await evalIn(h, t.id, "innerWidth + 'x' + innerHeight");
      if (back !== "390x667") { ok = false; took.push(`${name} back in its window: ${back}`); }
      if (name === "reader" && !appWindow.contentView.children.some((v) => (v as unknown as { webContents?: { getURL(): string } }).webContents?.getURL().endsWith("/still") === true)) { ok = false; took.push("the view didn't come back to its window"); }
      await h.command(t.id, { kind: "close" });
    }
    return { ok, detail: took };
  });

  // R13 with the real policies, under `--no-proxy-server` as the app runs (lane E): every tab's fixed proxy, the
  // network filter, still wins.
  const strict = createBrowserHost({ ...hostOpts, newId: () => `tab_s${++n}`, screenReader: { override: false }, network: { log: netLog } });
  await strict.start();
  await step("a panel of the app's own, drawn out of sight, is watched and used as a tab: its size, a press and typing in the frame inside it, and no address", async () => {
    const window = new BrowserWindow({ show: false, width: 780, height: 1200, useContentSize: true, frame: false, webPreferences: { sandbox: true, offscreen: { useSharedTexture: false, deviceScaleFactor: 1 } } });
    const inner = "<body style='margin:0;background:#fff'><input id=f style='position:fixed;left:20px;top:20px;width:300px;height:40px'><script>onclick=()=>parent.postMessage('press','*');f.oninput=()=>parent.postMessage(f.value,'*')</script>";
    const tab = host.draw({ id: "panel_1", owner: { kind: "plugin", plugin: "acme" }, window, title: "Charts", viewport: { width: 780, height: 1200 } });
    await window.loadURL(`data:text/html,${encodeURIComponent(`<body style="margin:0"><script>said=[];onmessage=(e)=>said.push(e.data)</script><iframe style="border:0;width:100vw;height:100vh" srcdoc="${inner.replaceAll('"', "&quot;")}"></iframe>`)}`);
    const shot = (await host.command("panel_1", { kind: "screenshot", format: "png" })) as { data: string };
    const at = { x: 60, y: 40 };
    host.input("panel_1", [{ kind: "mouse", type: "down", ...at, button: "left", clicks: 1 }, { kind: "mouse", type: "up", ...at, button: "left", clicks: 1 }]);
    const said = () => window.webContents.executeJavaScript("said") as Promise<string[]>;
    const pressed = await until(async () => ((await said()).includes("press") ? true : undefined));
    host.input("panel_1", [{ kind: "ime", text: "hello" }]);
    const typed = await until(async () => ((await said()).includes("hello") ? true : undefined));
    const went = await host.command("panel_1", { kind: "navigate", url: "https://example.com/" }).then(() => true, () => false);
    const resized = host.resize("panel_1", { width: 900, height: 700 });
    const second = (await host.command("panel_1", { kind: "screenshot", format: "png" })) as { data: string };
    const idle = host.idle("panel_1");
    await host.command("panel_1", { kind: "close" });
    const size = pngSize(shot.data), next = pngSize(second.data);
    return {
      ok: tab.title === "Charts" && tab.url === "about:blank" && size.w === 780 && size.h === 1200 && pressed === true && typed === true && !went && resized.viewport.width === 900 && next.w === 900 && next.h === 700 && idle < 5_000 && window.isDestroyed(),
      detail: { tab, size, pressed, typed, went, next, idle, gone: window.isDestroyed(), said: window.isDestroyed() ? undefined : await said() },
    };
  });

  await step("a public read gets a temporary offscreen tab of its own, outside the browser panel", async () => {
    const id = "tab_read", page = await strict.open({ id, owner: { kind: "plugin", plugin: "moss/trigger-page" }, place: "headless", publicPage: [] });
    try {
      const fixture = "<body><script>document.body.innerHTML = '<h2>Tickets</h2><p>12 left</p>'</script>";
      await strict.command(id, { kind: "navigate", url: "data:text/html," + encodeURIComponent(fixture) });
      const words = await until(() => evalIn(strict, id, "document.querySelector('p')?.innerText"));
      const temporary = page.partition === "page-tab_read" && !session.fromPartition(page.partition).isPersistent();
      const hidden = visibleWindows([appWindow]) === 0 && !strict.list().some((t) => t.id === id);
      return { ok: words === "12 left" && temporary && hidden, detail: { words, temporary, hidden } };
    } finally { await strict.command(id, { kind: "close" }); }
  });
  await step("a signed watch shares the bot’s profile without appearing on its panel or closing its tab", async () => {
    const owner = { kind: "bot" as const, bot: "watcher" };
    const own = await strict.open({ id: "tab_watcher", owner, place: "headless" });
    const read = await strict.open({ id: "tab_watch", owner, place: "headless", publicPage: [] });
    try {
      const shared = own.partition === read.partition && session.fromPartition(read.partition).isPersistent();
      const hidden = !strict.list().some(t => t.id === read.id);
      await strict.command(read.id, { kind: "close" });
      const kept = strict.list().some(t => t.id === own.id);
      return { ok: shared && hidden && kept, detail: { shared, hidden, kept } };
    } finally { await strict.command(own.id, { kind: "close" }); }
  });
  await step("R13: a bot's tab reaches no loopback address, by number or by name; a coding session's does; neither reaches the metadata address (its proxy wins over --no-proxy-server)", async () => {
    // A refused load ends at once in an error page, so 4 s is plenty to see it stay refused. A load that should work
    // gets 20 s: the coding session's tab is the first in a new persistent partition, and on a busy Windows runner
    // that partition's first connection can take longer than 4 s (merge-group run 42377725559: no error, just late).
    const loaded = async (h: BrowserHost, id: string, ms = 4000) => (await until(() => evalIn(h, id, "window.__t ? 'page' : undefined"), ms)) === "page";
    const bot = await strict.open({ id: "tab_s_bot", owner: { kind: "bot", bot: "beta" }, url: `${origin}/page`, place: "headless" });
    const botByNumber = await loaded(strict, bot.id);
    await strict.command(bot.id, { kind: "navigate", url: `http://localhost:${port}/page` }).catch(() => undefined);
    const botByName = await loaded(strict, bot.id);
    const code = await strict.open({ id: "tab_s_code", owner: { kind: "session", session: "sess_fixture" }, url: `http://localhost:${port}/page`, place: "headless" });
    const codeLoopback = await loaded(strict, code.id, 20_000);
    const t0 = Date.now();
    await strict.command(code.id, { kind: "navigate", url: "http://169.254.169.254/latest/meta-data/" }).catch(() => undefined);
    const metadataUrl = await until(async () => { const u = String(await evalIn(strict, code.id, "location.href")); return u.includes("169.254.169.254") || u.startsWith("chrome-error") ? u : undefined; }, 4000);
    const metadataPage = await evalIn(strict, code.id, "document.body ? document.body.innerText.slice(0, 80) : ''");
    const refusedFast = Date.now() - t0 < 4000;
    const ok = !botByNumber && !botByName && codeLoopback && !String(metadataPage).includes("select and copy") && refusedFast;
    return { ok, detail: { botByNumber, botByName, codeLoopback, metadataUrl, metadataPage, refusedFast } };
  });

  // R14: the proxy setting, chained behind the filter, under `--no-proxy-server`. A local HTTP proxy plays the
  // person's proxy; "proxied.test" resolves (in the filter) to a public address, which only the proxy can reach (it
  // joins it to the fixture's server), and "nas.test" to a LAN address. No connection leaves this machine: a direct
  // dial to either address goes to a closed loopback port.
  const PUBLIC = "93.184.216.34";
  const LAN = "192.168.77.7";
  const asked: string[] = [];
  const proxyServer = createNetServer((client) => {
    client.on("error", () => undefined);
    let head = "";
    client.on("data", function onData(chunk: Buffer) {
      head += chunk.toString("latin1");
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      client.removeListener("data", onData);
      const target = /^CONNECT (\S+) HTTP/.exec(head)?.[1] ?? "";
      asked.push(target);
      const ip = target.slice(0, target.lastIndexOf(":"));
      if (ip !== PUBLIC && ip !== LAN) {
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      const up = netConnect(Number(target.slice(target.lastIndexOf(":") + 1)), "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        const rest = head.slice(end + 4);
        if (rest.length > 0) up.write(Buffer.from(rest, "latin1"));
        up.pipe(client);
        client.pipe(up);
      });
      up.on("error", () => client.destroy());
      // A tunnel ended on the page's side, however hard, ends on the other: a proxy holds none open alone.
      client.on("close", () => up.destroy());
    });
  });
  await new Promise<void>((r) => proxyServer.listen(0, "127.0.0.1", () => r()));
  const proxyPort = (proxyServer.address() as AddressInfo).port;
  const direct: string[] = [];
  /** Whether a direct dial to the public address is answered (by the fixture's servers), for the steps that go on after the proxy is off. */
  let publicAnswers = false;
  const proxied = createBrowserHost({
    ...hostOpts, newId: () => `tab_p${++n}`, screenReader: { override: false },
    network: {
      log: netLog,
      writeWaitMs: 4_000,
      lookup: async (h: string) => (h === "proxied.test" || h === "other.test" ? [PUBLIC] : h === "nas.test" ? [LAN] : h === "localhost" ? ["127.0.0.1"] : []),
      dial: (p: number, ip: string) => {
        if (ip === PUBLIC) {
          direct.push(`${ip}:${p}`);
          return netConnect(publicAnswers ? p : 1, "127.0.0.1");
        }
        if (ip === LAN) {
          // The LAN is reached directly, never through the proxy (owner's ruling on the #260 review): the "LAN" here is
          // the fixture's own server.
          direct.push(`${ip}:${p}`);
          return netConnect(port, "127.0.0.1");
        }
        return netConnect({ port: p, host: ip });
      },
    },
  });
  await proxied.start();
  // As above: 20 s for a load that should work, 4 s to see a refused one stay refused.
  const loadedP = async (id: string, ms = 4000) => (await until(() => evalIn(proxied, id, "window.__t ? 'page' : undefined"), ms)) === "page";
  const go = async (id: string, url: string, ms = 4000) => { await proxied.command(id, { kind: "navigate", url }).catch(() => undefined); return loadedP(id, ms); };
  let gamma: TabView | undefined;

  await step("R14: with an explicit proxy, a bot's tab loads a public name through it, the proxy asked for the checked address and never the name (under --no-proxy-server); the LAN and loopback stay refused", async () => {
    await proxied.configure({ proxy: { mode: "explicit", url: `http://127.0.0.1:${proxyPort}` }, lanBots: [] });
    gamma = await proxied.open({ id: "tab_p_gamma", owner: { kind: "bot", bot: "gamma" }, url: `http://proxied.test:${port}/page`, place: "headless" });
    const viaProxy = await loadedP(gamma.id, 20_000);
    const askedPublic = asked.includes(`${PUBLIC}:${port}`);
    const askedName = asked.some((a) => a.startsWith("proxied.test"));
    const lan = await go(gamma.id, `http://nas.test:${port}/page`);
    const loop = await go(gamma.id, `http://localhost:${port}/page`);
    const ok = viaProxy && askedPublic && !askedName && !lan && !loop && !asked.some((a) => a.startsWith(LAN)) && direct.length === 0;
    return { ok, detail: { viaProxy, asked: [...asked], lan, loop, direct: [...direct] } };
  });

  await step("the bot's LAN setting: its tabs reach the LAN directly (never through the proxy), still never loopback or the metadata address", async () => {
    if (gamma === undefined) return { ok: false, detail: "no tab" };
    await proxied.configure({ proxy: { mode: "explicit", url: `http://127.0.0.1:${proxyPort}` }, lanBots: ["gamma"] });
    const lan = await go(gamma.id, `http://nas.test:${port}/page`, 20_000);
    const askedLan = asked.includes(`${LAN}:${port}`);
    const loop = await go(gamma.id, `http://localhost:${port}/page`);
    const meta = await go(gamma.id, "http://169.254.169.254/latest/meta-data/");
    const ok = lan && !askedLan && direct.includes(`${LAN}:${port}`) && !direct.some((d) => d.startsWith(PUBLIC)) && !loop && !meta;
    return { ok, detail: { lan, askedLan, loop, meta, asked: [...asked], direct: [...direct] } };
  });

  await step("a page that is open when the proxy setting changes asks its next thing the new way, over no kept connection, and never loads again", async () => {
    if (gamma === undefined) return { ok: false, detail: "no tab" };
    const there = await go(gamma.id, `http://proxied.test:${port}/page?open`, 20_000);
    const ask = async (what: string) => String(await evalIn(proxied, gamma!.id, `fetch("/page?${what}", { cache: "no-store" }).then((r) => "answered " + r.status, () => "failed")`));
    await evalIn(proxied, gamma.id, "window.__kept = 'the same page'");
    const over = await ask("over");
    const [askedBefore, directBefore] = [asked.length, direct.length];
    await proxied.configure({ proxy: { mode: "off" }, lanBots: ["gamma"] });
    const after = await ask("after");
    const kept = await evalIn(proxied, gamma.id, "window.__kept");
    const wentDirect = direct.slice(directBefore).some((d) => d.startsWith(PUBLIC));
    const ok = there && over === "answered 200" && after === "failed" && wentDirect && asked.length === askedBefore && kept === "the same page";
    await proxied.configure({ proxy: { mode: "explicit", url: `http://127.0.0.1:${proxyPort}` }, lanBots: ["gamma"] });
    direct.length = 0;
    return { ok, detail: { there, over, after, wentDirect, askedMore: asked.length - askedBefore, kept } };
  });

  /** Has the page hold one of the two open under `name`, counting what it hears, and saying something itself ten times a second where it can. */
  const HOLDS = {
    "a WebSocket": (at: string, name: string) => `(() => { const h = window.${name} = { got: 0, over: false }, s = new WebSocket("ws://${at}/socket?${name}"); s.onmessage = () => { h.got++; }; s.onclose = () => { h.over = true; }; setInterval(() => { if (s.readyState === 1) s.send("hi"); }, 100); return 0; })()`,
    "an event stream": (at: string, name: string) => `(() => { const h = window.${name} = { got: 0, over: false }, s = new EventSource("http://${at}/events?${name}"); s.onmessage = () => { h.got++; }; s.onerror = () => { h.over = true; }; return 0; })()`,
  };
  const got = async (id: string, name: string) => JSON.parse(String(await evalIn(proxied, id, `JSON.stringify(window.${name})`))) as { got: number; over: boolean };
  /** What the page held open under `name` came to, where the server here never saw it: said instead of a look at what isn't there. */
  const neverCame = async (id: string, kind: string, name: string) => `waited 5 s for ${kind} "${name}" of ${id}: it never reached the fixture's server. The page says ${JSON.stringify(await got(id, name))} (got: what it heard; over: whether it was told of an end)`;
  for (const [kind, holds] of Object.entries(HOLDS)) {
    await step(`${kind} a bot's page holds with a device on the local network ends as the bot's local network is switched off; another bot's, still on, goes on`, async () => {
      if (gamma === undefined) return { ok: false, detail: "no tab" };
      const explicit = { mode: "explicit" as const, url: `http://127.0.0.1:${proxyPort}` };
      await proxied.configure({ proxy: explicit, lanBots: ["gamma", "delta"] });
      const delta = await proxied.open({ id: `tab_p_delta_${kind === "a WebSocket" ? "w" : "e"}`, owner: { kind: "bot", bot: "delta" }, place: "headless" });
      const there = [await go(gamma.id, `http://nas.test:${port}/page?hold`, 20_000), await go(delta.id, `http://nas.test:${port}/page?hold`, 20_000)];
      const [mine, other] = kind === "a WebSocket" ? ["ws_gamma", "ws_delta"] : ["es_gamma", "es_delta"];
      await evalIn(proxied, gamma.id, holds(`nas.test:${port}`, mine!));
      await evalIn(proxied, delta.id, holds(`nas.test:${port}`, other!));
      const heard = await until(async () => ((await got(gamma!.id, mine!)).got > 2 && (await got(delta.id, other!)).got > 2) || undefined);
      const connected = held.get(mine!);
      if (connected === undefined) {
        const missing = await neverCame(gamma.id, kind, mine!);
        await proxied.command(delta.id, { kind: "close" });
        return { ok: false, detail: { there, heard, missing } };
      }
      await proxied.configure({ proxy: explicit, lanBots: ["delta"] });
      await sleep(200);
      const page = await got(gamma.id, mine!), others = await got(delta.id, other!);
      // The page is told at once. The server is another end, which a busy computer lets know a moment later: its own word is waited for, and nothing comes after it.
      await until(() => !connected.open || undefined);
      const at = { ...connected };
      await sleep(1_000);
      const later = { ...connected }, pageLater = await got(gamma.id, mine!), othersLater = await got(delta.id, other!);
      const again = held.get(mine!) !== connected;
      await proxied.command(delta.id, { kind: "close" });
      await proxied.configure({ proxy: explicit, lanBots: ["gamma"] });
      // Nothing goes either way from the first look on, and the page is told by then; the device may learn of the end a moment after.
      const ended = !later.open && later.said === at.said && later.heard === at.heard && page.over && pageLater.got === page.got && !again;
      return { ok: there.every(Boolean) && heard === true && ended && othersLater.got > others.got && !othersLater.over, detail: { there, heard, at, later, page, pageLater, again, others, othersLater } };
    });
  }

  // A person's order, sent once: the connection it goes over is one the page used before, as a page's is. Over plain http and over HTTP/2.
  const secure = secureServer((req, res) => { if (!paid(req, res)) { res.setHeader("content-type", "text/html"); res.end(PAGE); } });
  for (const change of ["the proxy setting", "the bot's local network"] as const) for (const over of ["http", "https"] as const) {
    await step(`a post on its way as ${change} changes is never sent a second time (${over})`, async () => {
      if (gamma === undefined) return { ok: false, detail: "no tab" };
      if (over === "https" && secure === undefined) return { ok: false, detail: "no openssl here to make a certificate" };
      const at = over === "http" ? port : await secure!.port;
      const s = session.fromPartition(gamma.partition);
      s.setCertificateVerifyProc((_request, answer) => answer(0));
      await proxied.configure({ proxy: { mode: "explicit", url: `http://127.0.0.1:${proxyPort}` }, lanBots: ["gamma"] });
      const there = await go(gamma.id, `${over}://proxied.test:${at}/page?pay`, 20_000);
      const evaluate = (code: string) => evalIn(proxied, gamma!.id, code);
      await evaluate(`fetch("/page?warm", { cache: "no-store" }).then((r) => r.text()).then(() => 0)`);
      posts.length = 0;
      publicAnswers = true;
      await evaluate(`window.__paid = fetch("/pay", { method: "POST", body: "order=1" }).then((r) => r.text(), (e) => "failed: " + e.message); 0`);
      await until(() => posts.length > 0 || undefined);
      const [toProxy, explicit] = [change === "the proxy setting", { mode: "explicit" as const, url: `http://127.0.0.1:${proxyPort}` }];
      await proxied.configure(toProxy ? { proxy: { mode: "off" }, lanBots: ["gamma"] } : { proxy: explicit, lanBots: [] });
      const [before, askedBefore] = [direct.length, asked.length];
      const said = String(await evaluate("window.__paid"));
      // What the page asks for next goes the new way.
      const next = String(await evaluate(`fetch("/page?next", { cache: "no-store" }).then((r) => "answered " + r.status, () => "failed")`));
      const wentDirect = direct.slice(before).some((d) => d.startsWith(PUBLIC)), protocol = String(await evaluate(`performance.getEntriesByName(location.origin + "/page?warm")[0]?.nextHopProtocol`));
      await sleep(500);
      const sent = [...posts];
      publicAnswers = false;
      s.setCertificateVerifyProc(null);
      await proxied.configure({ proxy: { mode: "explicit", url: `http://127.0.0.1:${proxyPort}` }, lanBots: ["gamma"] });
      direct.length = 0;
      return { ok: there && sent.length === 1 && next === "answered 200" && (!toProxy || (said === "paid" && wentDirect && asked.length === askedBefore)), detail: { there, sent, said, next, wentDirect, askedMore: asked.length - askedBefore, protocol } };
    });
  }
  for (const over of ["http", "https"] as const) {
    await step(`a post that is never answered holds its own old connection for a while only, and no other page's: it fails, once sent (${over})`, async () => {
      if (gamma === undefined) return { ok: false, detail: "no tab" };
      if (over === "https" && secure === undefined) return { ok: false, detail: "no openssl here to make a certificate" };
      const at = over === "http" ? port : await secure!.port;
      const s = session.fromPartition(gamma.partition);
      s.setCertificateVerifyProc((_request, answer) => answer(0));
      await proxied.configure({ proxy: { mode: "explicit", url: `http://127.0.0.1:${proxyPort}` }, lanBots: ["gamma"] });
      const there = await go(gamma.id, `${over}://proxied.test:${at}/page?hang`, 20_000);
      const other = await proxied.open({ id: `tab_p_other_${over}`, owner: { kind: "bot", bot: "other" }, url: `http://other.test:${port}/page`, place: "headless" });
      const otherThere = await loadedP(other.id, 20_000);
      const name = `ws_other_${over}`;
      await evalIn(proxied, other.id, HOLDS["a WebSocket"](`other.test:${port}`, name));
      await until(async () => (await got(other.id, name)).got > 2 || undefined);
      const connected = held.get(name);
      // (Looked at before anything is changed: what this step would leave behind made the steps after it fail too.)
      if (connected === undefined) {
        const missing = await neverCame(other.id, "a WebSocket", name);
        s.setCertificateVerifyProc(null);
        await proxied.command(other.id, { kind: "close" });
        return { ok: false, detail: { there, otherThere, missing } };
      }
      const evaluate = (code: string) => evalIn(proxied, gamma!.id, code);
      await evaluate(`fetch("/page?warm", { cache: "no-store" }).then((r) => r.text()).then(() => 0)`);
      posts.length = 0;
      publicAnswers = true;
      await evaluate(`window.__hung = undefined; fetch("/hang", { method: "POST", body: "order=1" }).then((r) => r.text(), (e) => "failed: " + e.message).then((t) => { window.__hung = t; }); 0`);
      await until(() => posts.length > 0 || undefined);
      const t0 = Date.now(), [before, askedBefore] = [direct.length, asked.length];
      await proxied.configure({ proxy: { mode: "off" }, lanBots: ["gamma"] });
      const serverTold = until(() => !connected.open || undefined);
      await sleep(300);
      const others = { page: (await got(other.id, name)).over, server: false }, stillOnItsWay = (await evaluate("window.__hung")) === undefined;
      const said = await until(() => evaluate("window.__hung"), 12_000), took = Date.now() - t0;
      // The server's own word of the end, which a busy computer brings a moment after the page's.
      others.server = (await serverTold) === true;
      const otherEnded = others.page && others.server && held.get(name) === connected;
      await sleep(1_500);
      const next = String(await evaluate(`fetch("/page?next", { cache: "no-store" }).then((r) => "answered " + r.status, () => "failed")`));
      // Nothing has been asked of the proxy since the change, and what came after it went directly.
      const [directly, proxiedStill] = [direct.slice(before), asked.slice(askedBefore)], wentDirect = directly.includes(`${PUBLIC}:${at}`) && proxiedStill.length === 0;
      const sent = [...posts];
      publicAnswers = false;
      s.setCertificateVerifyProc(null);
      await proxied.command(other.id, { kind: "close" });
      await proxied.configure({ proxy: { mode: "explicit", url: `http://127.0.0.1:${proxyPort}` }, lanBots: ["gamma"] });
      direct.length = 0;
      const ok = there && otherThere && otherEnded && stillOnItsWay && String(said).startsWith("failed") && took >= 3_500 && took < 8_000 && sent.length === 1 && next === "answered 200" && wentDirect;
      return { ok, detail: { there, otherThere, others, stillOnItsWay, said, took, sent, next, directly, proxiedStill } };
    });
  }
  secure?.close();

  await step("a page whose connection to the filter wasn't made is loaded once more, at once, and the tab says no failure", async () => {
    if (gamma === undefined) return { ok: false, detail: "no tab" };
    // The bot's partition is pointed at a port nobody listens on until its page has failed there; then a proxy is there (it joins the page to the
    // fixture's server). The next step's change of the bot's LAN setting points the partition at the filter again.
    let joined = 0;
    const late = createNetServer((c) => {
      c.on("error", () => undefined);
      c.once("data", () => {
        c.write(Buffer.from([5, 0]));
        c.once("data", () => {
          joined++;
          const up = netConnect(port, "127.0.0.1", () => { c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); up.pipe(c); c.pipe(up); });
          up.on("error", () => c.destroy());
        });
      });
    });
    const latePort = await new Promise<number>((r) => late.listen(0, "127.0.0.1", () => { const p = (late.address() as AddressInfo).port; late.close(() => r(p)); }));
    const s = session.fromPartition(gamma.partition);
    await s.setProxy({ mode: "fixed_servers", proxyRules: `socks5://127.0.0.1:${latePort}`, proxyBypassRules: "<-loopback>" });
    await s.closeAllConnections();
    const failures: string[] = [];
    const contents = webContents.getAllWebContents().find((c) => c.session === s)!;
    contents.once("did-fail-load", (_e, _code, words) => { failures.push(words); late.listen(latePort, "127.0.0.1"); });
    const [seen, logged] = [reports.length, netLogs.length], id = gamma.id;
    let asks = 0, pages = 0;
    const counts = (req: IncomingMessage): void => { if (req.url === "/page?again") asks++; }, arrived = (): void => { pages++; };
    server.on("request", counts);
    contents.on("did-navigate", arrived);
    await proxied.command(id, { kind: "navigate", url: `http://nas.test:${port}/page?again` }).catch(() => undefined);
    // A look that is under way as the page is loaded again ends with that word: it is made anew, and the page must be there in the end.
    const look = (code: string) => evalIn(proxied, id, code).catch((e: unknown) => { if (!String(e).includes("Inspected target navigated")) throw e; });
    const loaded = (await until(() => look("window.__t && location.search === '?again' ? 'page' : undefined"), 20_000)) === "page";
    // Once, and no more: what is typed in it stays, in the same page.
    const typed = loaded ? await evalIn(proxied, id, "document.getElementById('field').value = 'two lamps'; window.__t.token") : undefined;
    await sleep(1_500);
    const kept = loaded && (await evalIn(proxied, id, "document.getElementById('field').value + ' ' + window.__t.token")) === `two lamps ${typed}`;
    server.off("request", counts);
    contents.off("did-navigate", arrived);
    const said = reports.slice(seen).flatMap((e) => ("tab" in e && e.tab.id === gamma!.id && e.tab.failed !== undefined ? [e.tab.failed] : []));
    const once = netLogs.slice(logged).filter((l) => l.includes("is loaded once more")).length;
    late.close();
    return { ok: loaded && failures[0] === "ERR_PROXY_CONNECTION_FAILED" && joined > 0 && said.length === 0 && once === 1 && asks === 1 && pages === 1 && kept, detail: { loaded, failures, joined, said, once, asks, pages, kept } };
  });

  await step("the proxy setting off: the next connection goes direct (the public address is never reached here), and the proxy is asked nothing more", async () => {
    if (gamma === undefined) return { ok: false, detail: "no tab" };
    await proxied.configure({ proxy: { mode: "off" }, lanBots: [] });
    const before = asked.length;
    const loaded = await go(gamma.id, `http://proxied.test:${port}/page?off`);
    const ok = !loaded && asked.length === before && direct.some((d) => d.startsWith(PUBLIC));
    return { ok, detail: { loaded, asked: [...asked], direct: [...direct] } };
  });

  await step("the filter takes connections only from the app's own network process: one from another process (this main process) is closed unanswered, and its ports are listed for lane C", async () => {
    const ports = proxied.filterPorts;
    const answered = await Promise.all(ports.slice(0, 3).map((p) => new Promise<string>((resolve) => {
      const s = netConnect(p, "127.0.0.1", () => s.write(Buffer.from([5, 1, 0])));
      const t = setTimeout(() => { s.destroy(); resolve("no answer"); }, 4000);
      s.on("data", (d: Buffer) => { clearTimeout(t); s.destroy(); resolve(`answered ${[...d].join(",")}`); });
      s.on("close", () => { clearTimeout(t); resolve("closed"); });
      s.on("error", () => { clearTimeout(t); resolve("closed"); });
    })));
    return { ok: ports.length >= 3 && answered.every((a) => a === "closed"), detail: { ports, answered } };
  });

  proxied.shutdown();
  proxyServer.close();
  strict.shutdown();
  reader.shutdown();
  host.shutdown();
  server.close();
  writeFileSync(out, JSON.stringify({ platform: process.platform, electron: process.versions.electron, steps, reports: reports.length, holds, netLogs }, null, 2));
}

app.on("window-all-closed", () => undefined);
void app.whenReady().then(async () => {
  try {
    await main();
  } catch (e) {
    writeFileSync(out, JSON.stringify({ fatal: e instanceof Error ? `${e.message}\n${e.stack}` : String(e), steps }));
  }
  // A clean quit, so the net log (`--log-net-log`) is written out whole; exit anyway if it hangs.
  setTimeout(() => app.exit(0), 5000).unref();
  app.quit();
});
