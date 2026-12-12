// FigCraft OUTSIDE MOSS: the pinned, checksummed web build (the files the engine unpacked from the verified zip, copied into a new empty
// folder) served by a plain local static server and loaded in the runner's own headless Chrome. No MOSS code is involved: the page
// is what its authors ship. What it does there is FigCraft's own contract: whether it says ready, whether it has a JS API, what
// open and save do with a real file chooser and a real download, and, per file type, whether a save in place keeps the file's
// content. Runs on GitHub's runners only (the caller checks); nothing is downloaded here, the Chrome is the runner's own.
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { Cdp } from "./cdp";
import { distinctColours, readPng } from "./ui-steps";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".css": "text/css", ".json": "application/json",
  ".txt": "text/plain; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff", ".woff2": "font/woff2",
};

/** Chrome's own binary on the runner: an environment override, else the usual places. */
export function findChrome(platform: string, exists: (p: string) => boolean = existsSync, env: Record<string, string | undefined> = process.env): { path?: string; tried: string[] } {
  const tried: string[] = [];
  const cands = [env.CHROME_BIN, ...(platform === "darwin"
    ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
    : platform === "win32"
      ? ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"])];
  for (const c of cands) {
    if (c === undefined || c === "") continue;
    tried.push(c);
    if (exists(c)) return { path: c, tried };
  }
  return { tried };
}

export interface OutsideInput {
  /** The unpacked, checksummed build's folder (read only: copied first). */
  root: string;
  platform: string;
  emit: (line: string) => void;
  /** A REST-API file JSON to open. */
  rest: Uint8Array;
}

const b64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");
const clip = (s: unknown, n = 400): string => String(s).replace(/\s+/g, " ").slice(0, n);

/** In-page instrumentation, installed before the page's own scripts: the events it sends (named with a colon), the workers it makes, its fetches and their answers. */
const INSTRUMENT = `(() => {
  const w = window; w.__pc = { events: [], workers: [], fetches: [] };
  const d = EventTarget.prototype.dispatchEvent;
  EventTarget.prototype.dispatchEvent = function (ev) { try { if (/:/.test(ev.type) && w.__pc.events.length < 60) w.__pc.events.push(ev.type + "@" + (this && (this.tagName || this.constructor && this.constructor.name) || "?")); } catch (e) {} return d.call(this, ev); };
  const f = w.fetch;
  w.fetch = function (i, n) { const u = String(i && i.url || i); const p = f.call(this, i, n); p.then((r) => { if (w.__pc.fetches.length < 80) w.__pc.fetches.push(u.replace(location.origin, "") + ":" + r.status); }, (e) => { if (w.__pc.fetches.length < 80) w.__pc.fetches.push(u.replace(location.origin, "") + ":ERROR " + e); }); return p; };
  const W = w.Worker; w.Worker = new Proxy(W, { construct(t, a, nt) { w.__pc.workers.push(String(a[0]).replace(location.origin, "")); return Reflect.construct(t, a, nt); } });
})()`;

/** The page-side measurement (an async function body): the editor's own API, a document built by commands, each type written, reopened and its layer count compared. Returns the printed lines. */
const MEASURE = (restB64: string): string => `(async () => {
  const out = []; const say = (k, v) => out.push(k + "=" + String(v).replace(/\\s+/g, " ").slice(0, 700));
  const ed = window.figcraft;
  if (!ed) return ["api=window.figcraft is undefined (the page was loaded with ?control)"];
  const un = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const magic = (b) => { const h = Array.from(b.subarray(0, 8)); const t = String.fromCharCode(...h); if (h[0] === 0x89 && t.slice(1, 4) === "PNG") return "png"; if (t.startsWith("PK")) return "zip"; if (t.startsWith("%PDF")) return "pdf"; if (/^\\s*<(svg|\\?xml)/.test(String.fromCharCode(...Array.from(b.subarray(0, 40))))) return "svg"; if (h[0] === 0xff && h[1] === 0xd8) return "jpeg"; return "unknown"; };
  const count = (n) => { let c = 0; const w = (x) => { if (x && typeof x === "object") { if (typeof x.type === "string") c++; (x.children || []).forEach(w); } }; ((n && n.pages) || [n]).forEach(w); return c; };
  const layers = async () => count(await ed.docInspect({ depth: 12, allPages: true, fields: ["name", "type"] }).catch(() => ed.docInspect({ depth: 12, allPages: true })));
  say("api.keys", Object.keys(ed).join(","));
  let ids = []; try { const c = await ed.commands(); ids = (Array.isArray(c) ? c : c.commands || []).map((x) => typeof x === "string" ? x : x.id || x.name); } catch (e) { say("api.commands", "ERROR " + e); }
  say("api.commands_count", ids.length); say("api.commands.file_related", ids.filter((x) => /file\\.|export|save|open|import/i.test(x)).join(" "));
  const ex = async (c, p) => { try { return await ed.execute(c, p); } catch (e) { say("cmd." + c, "ERROR " + e); return undefined; } };
  const idOf = (r) => r && (r.id ?? (r.ids && r.ids[0]));
  await ex("file.new", {});
  const fr = await ex("frame.create", { width: 400, height: 300, x: 0, y: 0 });
  const fid = idOf(fr); const wp = (p) => fid === undefined ? p : { ...p, parent: fid };
  const rc = await ex("shape.rectangle", wp({ x: 20, y: 20, width: 120, height: 80 })); if (idOf(rc) !== undefined) await ex("node.set", { ids: [idOf(rc)], props: { fill: "#FF6B6B", cornerRadius: 8, name: "Red box" } });
  await ex("shape.ellipse", wp({ x: 170, y: 20, width: 80, height: 80 }));
  const built = await layers(); say("build.layers", built);
  ed.captureDownloads(true);
  const grab = async (label, cmd, params) => { const before = new Set((await ed.files()).map((f) => f.path)); try { await ed.execute(cmd, params); } catch (e) { say("write." + label, "NOT WRITTEN: " + cmd + " -> " + e); return undefined; } await new Promise((r) => setTimeout(r, 800)); const fl = await ed.files(); const hit = fl.find((f) => f.path === params.path) || fl.find((f) => !before.has(f.path)); if (!hit) { say("write." + label, "NOT WRITTEN: no file kept"); return undefined; } const b = await ed.readFile(hit.path); say("write." + label, cmd + " -> " + hit.path + " size=" + b.length + " format=" + magic(b)); return b; };
  const files = {};
  files.figcraft = await grab("figcraft", "file.saveAs", { path: "probe-doc.figcraft" });
  files.fig = await grab("fig", "file.export", { format: "fig", path: "probe-doc.fig" });
  files.png = await grab("png", "file.export", { format: "png", path: "probe-export.png" });
  files.svg = await grab("svg", "file.export", { format: "svg", path: "probe-export.svg" });
  files.pdf = await grab("pdf", "file.export", { format: "pdf", path: "probe-export.pdf" });
  const nm = async () => { try { const x = await ed.docInspect({ depth: 1 }); return String(x && x.name); } catch (e) { return "?"; } };
  for (const k of ["figcraft", "fig", "svg", "png"]) { if (!files[k]) { say("inplace." + k, "NOT MEASURED: not written"); continue; } try { const prev = await nm(); await ed.openFile("re-" + k + "." + k, files[k]); await new Promise((r) => setTimeout(r, 2500)); const now = await nm(); const n = await layers(); if (now === prev) { say("inplace." + k, "NOT MEASURED: the active document did not change after the open (" + prev + ")"); continue; } say("inplace." + k, "opened as " + now + "; layers before=" + built + " after=" + n + (n === built ? " (count kept; properties not compared outside MOSS)" : " (COUNT DIFFERS)")); } catch (e) { say("inplace." + k, "reopen ERROR " + e); } }
  try { const prev = await nm(); await ed.openFile("rest-file.json", un(${JSON.stringify(restB64)})); await new Promise((r) => setTimeout(r, 2500)); const now = await nm(); say("json.open", (now === prev ? "NOT counted as opened (active document unchanged) " : "opened as " + now + " ") + "layers=" + await layers()); } catch (e) { say("json.open", "ERROR " + e); }
  return out; })()`;

export async function outsideMoss(inp: OutsideInput): Promise<void> {
  const { emit } = inp;
  const f = (k: string, v: unknown): void => emit(`outside.${k}=${clip(v, 900)}`);
  f("mode", "OUTSIDE MOSS: plain static server (Bun.serve on 127.0.0.1) + the runner's own headless Chrome; no MOSS code; the page is the build as shipped, loaded with ?control&webgl");
  if (!existsSync(inp.root)) { f("start", "NOT MEASURED: the unpacked build is not on disk"); return; }
  const chrome = findChrome(inp.platform);
  if (chrome.path === undefined) { f("start", `NOT MEASURED: no Chrome on this runner (looked at ${chrome.tried.join(", ") || "nothing"})`); return; }
  const tmp = mkdtempSync(join(tmpdir(), "fc-outside-"));
  const site = join(tmp, "site"), profile = join(tmp, "profile");
  let child: ChildProcess | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let cdp: Cdp | undefined;
  try {
    cpSync(inp.root, site, { recursive: true });
    const served: string[] = [];
    server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(req) {
        const path = decodeURIComponent(new URL(req.url).pathname);
        const file = normalize(join(site, path === "/" ? "index.html" : path));
        const ok = file.startsWith(site) && existsSync(file) && !readdirOrNull(file);
        if (served.length < 60) served.push(`${path}:${ok ? 200 : 404}`);
        if (!ok) return new Response("not found", { status: 404 });
        return new Response(Bun.file(file), { headers: { "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream" } });
      },
    });
    const origin = `http://127.0.0.1:${server.port}`;
    const args = ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--window-size=1280,800", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
      "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl", ...(inp.platform === "linux" ? ["--no-sandbox", "--disable-dev-shm-usage"] : []), "about:blank"];
    child = spawn(chrome.path, args, { stdio: "ignore" });
    let port = 0;
    for (let i = 0; i < 100 && port === 0; i++) {
      await sleep(300);
      try { port = Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]); } catch { /* not yet */ }
    }
    if (!(port > 0)) { f("start", "NOT MEASURED: Chrome never opened its debugging port in 30 s"); return; }
    cdp = await Cdp.connect(port);
    const ver = await cdp.send<{ product: string }>("Browser.getVersion").catch(() => ({ product: "?" }));
    f("browser", `${ver.product} headless, ${inp.platform}`);
    const made = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    let session = "";
    for (let i = 0; i < 50 && session === ""; i++) {
      await sleep(200);
      session = [...cdp.frames.values()].find((x) => x.targetId === made.targetId)?.session ?? "";
    }
    if (session === "") { f("start", "NOT MEASURED: no page target"); return; }
    const send = <T = any>(m: string, p: object = {}) => cdp!.send<T>(m, p, session);
    const ev = async (expression: string): Promise<any> => {
      const r: any = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(clip(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text, 300));
      return r.result.value;
    };
    await send("Page.enable"); await send("Network.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    const bad: string[] = [];
    cdp.listeners.push((m) => {
      if (m.method === "Network.responseReceived" && m.params.response.status >= 400 && bad.length < 20) bad.push(`${String(m.params.response.url).replace(origin, "")}:${m.params.response.status}`);
      else if (m.method === "Network.loadingFailed" && bad.length < 20) bad.push(`${clip(m.params.errorText, 60)}`);
    });
    const t0 = Date.now();
    await send("Page.navigate", { url: `${origin}/index.html?control&webgl` });
    let ready = false;
    for (let i = 0; i < 240 && !ready; i++) {
      await sleep(500);
      ready = (await ev(`typeof window.figcraft === "object" && window.figcraft !== null`).catch(() => false)) === true;
    }
    f("start.ready", `${ready} after_ms=${Date.now() - t0} (ready = window.figcraft installed by ?control)`);
    f("net.served", served.slice(0, 30).join(" "));
    f("net.bad_answers", bad.join(" | ") || "none");
    const info = await ev(`(() => ({ events: window.__pc.events.join(" ") || "none", fetches: window.__pc.fetches.join(" | ").slice(0, 600), workers: window.__pc.workers.join(" ") || "never constructed", loading: document.getElementById("figcraft_loading") ? document.getElementById("figcraft_loading").textContent : "(gone)" }))()`).catch((e: unknown) => ({ error: String((e as Error).message) }));
    for (const [k, v] of Object.entries(info)) f(`page.${k}`, v);
    if (!ready) { f("matrix", "NOT MEASURED: the editor never finished starting here"); return; }
    const lines = (await ev(MEASURE(b64(inp.rest))).catch((e: unknown) => [`ERROR=${String((e as Error).message)}`])) as string[];
    for (const l of lines) f(`measure.${l.slice(0, l.indexOf("="))}`, l.slice(l.indexOf("=") + 1));
    f("page.console", cdp.console.filter((c) => /error|exception|warn/i.test(c.level)).slice(0, 8).map((c) => `${c.level}: ${clip(c.text, 160)}`).join(" | ") || "none");
  } catch (e) {
    f("ERROR", clip((e as Error).message ?? e, 300));
  } finally {
    try { cdp?.close(); } catch { /* gone */ }
    try { child?.kill(); } catch { /* gone */ }
    try { server?.stop(true); } catch { /* gone */ }
    await sleep(500);
    rmSync(tmp, { recursive: true, force: true });
  }
}

function readdirOrNull(p: string): boolean {
  try { readdirSync(p); return true; } catch { return false; }
}

/** A photograph of the window in a few numbers: its size, its distinct colours (those covering at least 0.2% of it), and how many of its pixels differ from the last photograph. */
export function shotSummary(png: Uint8Array, prev: Uint8Array | undefined): { text: string; changed: number } {
  const now = readPng(Buffer.from(png));
  const colours = distinctColours(Buffer.from(png)).colours;
  let changed = -1;
  if (prev !== undefined) {
    const was = readPng(Buffer.from(prev));
    if (was.width === now.width && was.height === now.height) {
      changed = 0;
      for (let y = 0; y < now.height; y++) {
        const a = now.rows[y]!, b = was.rows[y]!;
        for (let x = 0; x < now.width; x++) {
          const o = x * now.bpp;
          if (a[o] !== b[o] || a[o + 1] !== b[o + 1] || a[o + 2] !== b[o + 2]) changed++;
        }
      }
    }
  }
  return { text: `${now.width}x${now.height} colours=${colours} changed_since_last=${changed < 0 ? "no earlier photograph" : changed}`, changed };
}

