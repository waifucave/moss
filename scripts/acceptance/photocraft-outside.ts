// PhotoCraft OUTSIDE MOSS: the pinned, checksummed web build (the files the engine unpacked from the verified zip, copied into a new empty
// folder) served by a plain local static server and loaded in the runner's own headless Chrome. No MOSS code is involved: the page
// is what its authors ship. What it does there is PhotoCraft's own contract: whether it says ready, whether it has a JS API, what
// open and save do with a real file chooser and a real download, and, per file type, whether a save in place keeps the file's
// content. Runs on GitHub's runners only (the caller checks); nothing is downloaded here, the Chrome is the runner's own.
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { Cdp } from "./cdp";
import { comparePx, magicOf, oraLayerFiles, pixelsOf, psdLayerCount, zipNames } from "./fixtures/acc-photo-probe/client/probe";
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
  /** The picture to open first, and the other files whose in-place save is measured. */
  open: { name: string; bytes: Uint8Array };
  samples: { name: string; bytes: Uint8Array }[];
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

export async function outsideMoss(inp: OutsideInput): Promise<void> {
  const { emit } = inp;
  const f = (k: string, v: unknown): void => emit(`outside.${k}=${clip(v, 900)}`);
  f("mode", "OUTSIDE MOSS: plain static server (Bun.serve on 127.0.0.1) + the runner's own headless Chrome; no MOSS code; the page is the build as shipped");
  if (!existsSync(inp.root)) { f("start", "NOT MEASURED: the unpacked build is not on disk"); return; }
  const chrome = findChrome(inp.platform);
  if (chrome.path === undefined) { f("start", `NOT MEASURED: no Chrome on this runner (looked at ${chrome.tried.join(", ") || "nothing"})`); return; }
  const tmp = mkdtempSync(join(tmpdir(), "pc-outside-"));
  const site = join(tmp, "site"), dl = join(tmp, "downloads"), inDir = join(tmp, "in"), profile = join(tmp, "profile");
  for (const d of [dl, inDir]) mkdirSync(d, { recursive: true });
  let child: ChildProcess | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let cdp: Cdp | undefined;
  try {
    cpSync(inp.root, site, { recursive: true });
    const headers = existsSync(join(site, "_headers")) ? readFileSync(join(site, "_headers"), "utf8") : "";
    f("site.headers_file", headers ? headers.replace(/\s+/g, " ").slice(0, 500) : "none (the plain server sends no extra headers either way)");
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
    await send("Page.enable"); await send("DOM.enable"); await send("Network.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
    await send("Page.setInterceptFileChooserDialog", { enabled: true });
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: dl, eventsEnabled: true });
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

    // Events: file choosers (answered with the file queued), downloads (name, then done), failed or refused network answers.
    let chooser: { backendNodeId: number; mode: string } | undefined;
    const choosers: string[] = [];
    const downloads: { name: string; guid: string; done: boolean }[] = [];
    const bad: string[] = [];
    cdp.listeners.push((m) => {
      if (m.method === "Page.fileChooserOpened") { chooser = { backendNodeId: m.params.backendNodeId, mode: m.params.mode }; choosers.push(`mode=${m.params.mode}`); }
      else if (m.method === "Browser.downloadWillBegin") downloads.push({ name: m.params.suggestedFilename, guid: m.params.guid, done: false });
      else if (m.method === "Browser.downloadProgress" && m.params.state === "completed") { const d = downloads.find((x) => x.guid === m.params.guid); if (d) d.done = true; }
      else if (m.method === "Network.responseReceived" && m.params.response.status >= 400 && bad.length < 20) bad.push(`${String(m.params.response.url).replace(origin, "")}:${m.params.response.status}`);
      else if (m.method === "Network.loadingFailed" && bad.length < 20) bad.push(`${clip(m.params.errorText, 60)}`);
    });

    const t0 = Date.now();
    await send("Page.navigate", { url: `${origin}/index.html` });
    let ready = false;
    for (let i = 0; i < 240 && !ready; i++) {
      await sleep(500);
      ready = (await ev(`document.getElementById("photocraft_loading") === null && document.querySelector("canvas") !== null`).catch(() => false)) === true;
    }
    f("start.ready", `${ready} after_ms=${Date.now() - t0} (ready = the page's own loading note removed by the app; the web build documents no ready event)`);
    f("start.loading_text", ready ? "(gone)" : clip(await ev(`document.getElementById("photocraft_loading") && document.getElementById("photocraft_loading").textContent`).catch(() => "?")));
    f("net.served", served.slice(0, 30).join(" "));
    f("net.bad_answers", bad.join(" | ") || "none");
    const info = await ev(`(async () => {
      const w = window; const o = {};
      o.keys = Object.keys(w).filter((k) => /photo|craft|wasm|egui|eframe/i.test(k)).join(",") || "none";
      o.photocraft = typeof w.photocraft;
      o.events = w.__pc.events.join(" ") || "none";
      o.workers = w.__pc.workers.join(" ") || "never constructed";
      o.fetches = w.__pc.fetches.join(" | ").slice(0, 700);
      o.canvases = [...document.querySelectorAll("canvas")].map((c) => c.id + ":" + c.width + "x" + c.height).join(" ");
      o.isolated = w.crossOriginIsolated; o.hidden = document.hidden;
      o.storage = Object.keys(localStorage).join(",") || "none";
      try { const a = navigator.gpu ? await navigator.gpu.requestAdapter() : null; o.webgpu = navigator.gpu ? (a ? "adapter ok" : "no adapter") : "no navigator.gpu"; } catch (e) { o.webgpu = "ERROR " + e; }
      try { const c = document.createElement("canvas"); const g = c.getContext("webgl2"); const x = g && g.getExtension("WEBGL_debug_renderer_info"); o.webgl2 = g ? (x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : "yes") : "no"; } catch (e) { o.webgl2 = "ERROR " + e; }
      return o; })()`).catch((e: unknown) => ({ error: String((e as Error).message) }));
    for (const [k, v] of Object.entries(info)) f(`page.${k}`, v);
    f("page.api", `window.photocraft is ${info.photocraft ?? "?"}; a page with no JS API has no command list: api.commands/ui.commands NOT PRESENT`);
    if (info.photocraft && info.photocraft !== "undefined") {
      f("page.api_shape", await ev(`(() => { const a = window.photocraft; return Object.keys(a).join(",") + " | commands=" + (typeof a.commands === "function" ? JSON.stringify(a.commands()).slice(0, 400) : typeof a.commands); })()`).catch((e: unknown) => String(e)));
    }
    if (!ready) { f("inplace", "NOT MEASURED: the editor never finished starting here"); return; }

    // Real input: a click on the canvas for focus, real key presses for the shortcuts, a real file chooser answered with a file on disk.
    const mod = inp.platform === "darwin" ? 4 : 2;
    const key = async (k: string, code: string, vk: number, shift = false): Promise<void> => {
      const modifiers = mod | (shift ? 8 : 0);
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", modifiers, key: k, code, windowsVirtualKeyCode: vk });
      await send("Input.dispatchKeyEvent", { type: "keyUp", modifiers, key: k, code, windowsVirtualKeyCode: vk });
    };
    const enter = async (): Promise<void> => {
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    };
    const click = async (x: number, y: number): Promise<void> => {
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 });
    };
    let last: Buffer | undefined;
    const shot = async (label: string): Promise<{ text: string; changed: number }> => {
      const r = await send<{ data: string }>("Page.captureScreenshot", { format: "png" });
      const png = Buffer.from(r.data, "base64");
      const s = shotSummary(png, last);
      last = png;
      f(`photo.${label}`, s.text);
      return s;
    };
    await sleep(1500);
    await shot("started");
    await click(640, 400);
    await sleep(500);
    const openFile = async (name: string, bytes: Uint8Array): Promise<boolean> => {
      const path = join(inDir, name);
      writeFileSync(path, bytes);
      chooser = undefined;
      await key("o", "KeyO", 79);
      for (let i = 0; i < 40 && chooser === undefined; i++) await sleep(200);
      if (chooser === undefined) return false;
      await send("DOM.setFileInputFiles", { files: [path], backendNodeId: (chooser as { backendNodeId: number }).backendNodeId });
      await sleep(3500);
      return true;
    };
    /** Ctrl+S (or Ctrl+Shift+S): the next download's name and bytes, Enter pressed up to twice for a dialog. */
    const save = async (shift: boolean): Promise<{ name: string; bytes: Uint8Array } | undefined> => {
      const n = downloads.length;
      await click(640, 400).catch(() => undefined);
      await key("s", "KeyS", 83, shift);
      for (let t = 0; t < 3 && downloads.length === n; t++) {
        for (let i = 0; i < 25 && downloads.length === n; i++) await sleep(200);
        if (downloads.length === n && t < 2) await enter();
      }
      const d = downloads[n];
      if (d === undefined) return undefined;
      for (let i = 0; i < 50 && !d.done; i++) await sleep(200);
      try { return { name: d.name, bytes: new Uint8Array(readFileSync(join(dl, d.guid))) }; } catch { return { name: d.name, bytes: new Uint8Array() }; }
    };
    const pixelsExpr = (a: Uint8Array, bb: Uint8Array): string => `(async () => { const px = ${pixelsOf.toString()}; const cmp = ${comparePx.toString()}; const un = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); return cmp(await px(un("${b64(a)}")), await px(un("${b64(bb)}"))); })()`;
    const compare = async (a: Uint8Array, bb: Uint8Array): Promise<string> => ev(pixelsExpr(a, bb)).catch((e: unknown) => `ERROR ${String((e as Error).message)}`);

    const o1 = await openFile(`pc0-${inp.open.name}`, inp.open.bytes);
    f("open.ctrl_o", `file chooser asked=${o1} choosers=[${choosers.join(" ")}]`);
    const s1 = await shot("after_open");
    f("open.result", o1 ? `chooser answered; window changed=${s1.changed}` : "NOT MEASURED: Ctrl+O never opened a file chooser");
    const first = await save(false);
    if (first === undefined) f("save.ctrl_s", `no download (events: ${(await ev("window.__pc.events.join(' ')").catch(() => "?")) || "none"})`);
    else f("save.ctrl_s", `download name=${first.name} size=${first.bytes.length} magic=${JSON.stringify(Buffer.from(first.bytes.subarray(0, 8)).toString("latin1").replace(/[^\x20-\x7e]/g, "."))} format=${magicOf(first.bytes) || "unknown"} | pixels vs the opened ${inp.open.name}: ${await compare(inp.open.bytes, first.bytes)}`);
    const sa = await save(true);
    const sh = await shot("after_save_as");
    f("save_as.ctrl_shift_s", sa === undefined ? `no download; ${sh.text}` : `download name=${sa.name} size=${sa.bytes.length} format=${magicOf(sa.bytes) || "unknown"}`);
    f("save.events", await ev("window.__pc.events.join(' ')").catch(() => "?") || "none");

    // Per type, in place.
    const items = [...inp.samples];
    for (const [ext, type] of [["jpg", "image/jpeg"], ["webp", "image/webp"]] as const) {
      const got = await ev(`(async () => { const un = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); const bmp = await createImageBitmap(new Blob([un("${b64(inp.open.bytes)}")])); const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height; c.getContext("2d").drawImage(bmp, 0, 0); const b = await new Promise((r) => c.toBlob(r, "${type}", 0.92)); if (!b || b.type !== "${type}") return ""; const a = new Uint8Array(await b.arrayBuffer()); let s = ""; for (const x of a) s += String.fromCharCode(x); return btoa(s); })()`).catch(() => "");
      if (got) items.unshift({ name: `sample.${ext}`, bytes: new Uint8Array(Buffer.from(got, "base64")) });
      else f(`inplace.sample.${ext}`, "NOT MEASURED: this Chrome cannot encode one to open");
    }
    items.unshift({ name: inp.open.name.replace(/^.*(\.[^.]+)$/, "sample$1"), bytes: inp.open.bytes });
    const deadline = Date.now() + 6 * 60_000;
    let i = 0;
    for (const it of items) {
      i++;
      if (Date.now() > deadline) { f(`inplace.${it.name}`, "NOT MEASURED: out of time"); continue; }
      const as = `pc${i}-${it.name}`;
      try {
        const opened = await openFile(as, it.bytes);
        const back = await save(false);
        const inExt = it.name.replace(/^.*\./, "").toLowerCase();
        if (!opened) { f(`inplace.${it.name}`, "NOT MEASURED: no file chooser for this open"); continue; }
        if (back === undefined) { f(`inplace.${it.name}`, "NOT SAVED: no download after Ctrl+S"); continue; }
        if (!back.name.toLowerCase().startsWith(`pc${i}-`)) { f(`inplace.${it.name}`, `NOT MEASURED: the download is named ${back.name}, not after ${as} (a save of another document, or this file did not open)`); continue; }
        const outExt = back.name.replace(/^.*\./, "").toLowerCase();
        let layers = "";
        if (inExt === "ora") layers = ` | layer pictures in: ${oraLayerFiles(it.bytes)?.length ?? "?"} out: ${oraLayerFiles(back.bytes)?.length ?? "n/a (not a ZIP)"} [${(zipNames(back.bytes) ?? []).join(",").slice(0, 200)}]`;
        if (inExt === "psd") {
          const text = Buffer.from(back.bytes).toString("latin1");
          layers = ` | layers in: ${psdLayerCount(it.bytes) ?? "?"} out: ${psdLayerCount(back.bytes) ?? "n/a (not a PSD)"} names Back/Front kept=${text.includes("Back") && text.includes("Front")} (text layers: NOT MEASURED, the fixture has none)`;
        }
        const px = ["png", "jpg", "webp", "bmp", "tiff", "tif", "gif"].includes(outExt) ? ` | pixels vs the file opened: ${await compare(it.bytes, back.bytes)}` : "";
        f(`inplace.${it.name}`, `saved as ${back.name} size=${back.bytes.length} format=${magicOf(back.bytes) || "unknown"} same_extension=${outExt === inExt || (inExt === "jpg" && outExt === "jpeg") || (inExt === "tiff" && outExt === "tif")}${layers}${px}`);
      } catch (e) {
        f(`inplace.${it.name}`, `ERROR ${clip((e as Error).message, 200)}`);
      }
    }
    f("page.console", cdp.console.filter((c) => /error|exception|warn/i.test(c.level)).slice(0, 8).map((c) => `${c.level}: ${clip(c.text, 160)}`).join(" | ") || "none");
    f("downloads.names", downloads.map((d) => d.name).join(" "));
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

