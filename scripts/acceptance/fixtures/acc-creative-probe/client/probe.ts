// The probe: one web build started in this document in its "page host mode" (a canvas of ours, `data-host="page"`, its
// events heard on the window in the capture phase), and what it can do printed as facts. Everything is bounded and
// every fact is its own try: a step that fails says so (`<fact>=ERROR: why`) and the rest goes on. The acceptance step
// (scripts/acceptance/creative-probe-step.ts) starts a pass with `run(options)`, reads `snapshot(from)` every few
// seconds and prints each new line, so a hang still leaves what came before it. Loosely typed on purpose: it only reads
// what the two editors hand back and says what it found.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { dataImages, diffTags, showCounts, tagCounts } from "../shared/svg";

export interface AppCfg {
  /** The editor's own id: its global (`window.<id>`) and its events' prefix (`<id>:ready`). */
  id: "vectorcraft" | "pdfcraft";
  kind: "vector" | "pdf";
  /** The manifest's download name. */
  download: string;
  canvasId: string;
}

export const APPS: Record<"vector" | "pdf", AppCfg> = {
  vector: { id: "vectorcraft", kind: "vector", download: "vectorcraft", canvasId: "vectorcraft_canvas" },
  pdf: { id: "pdfcraft", kind: "pdf", download: "pdfcraft", canvasId: "pdfcraft" },
};

export interface RunOptions {
  /** PdfCraft: add `control` to this document's query before the editor starts (its API exists only with it). */
  control?: boolean;
  /** Wrap `Worker` and `fetch` so a relative URL resolves against the download's base (otherwise they only log). */
  shim?: boolean;
  /** The names the step read off the runner's disk (used when this half's own read of index.html gave none). */
  names?: { glue?: string; wasm?: string };
  /** Small files to read through the host half, and files to ask the layer's own server for with a one-byte range. */
  read?: string[];
  serve?: string[];
  /** The document the step generated, as base64, and its name and the format's magic. */
  open: { name: string; b64: string };
  /** VectorCraft: a second document of another format, opened last through `openFile`. */
  extra?: { name: string; b64: string };
  /** VectorCraft: a hand-written SVG opened and saved back as SVG, its elements counted before and after (facts only). */
  roundtrip?: { name: string; b64: string };
}

const clip = (s: unknown, n = 480): string => String(s).replace(/\s+/g, " ").slice(0, n);
const errText = (e: unknown): string => clip(e instanceof Error ? `${e.name}: ${e.message}` : e, 300);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function within<T>(p: Promise<T> | T, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([Promise.resolve(p), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms)))]).finally(() => clearTimeout(timer));
}

async function waitFor(what: string, ms: number, cond: () => boolean): Promise<boolean> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return true;
    await sleep(100);
  }
  return cond();
}

const keysOf = (o: any): string[] => {
  if (o === null || o === undefined) return [];
  const own = Object.keys(o);
  const proto = Object.getPrototypeOf(o);
  const inherited = proto !== null && proto !== Object.prototype && proto !== HTMLElement.prototype ? Object.getOwnPropertyNames(proto).filter((k) => k !== "constructor") : [];
  return [...new Set([...own, ...inherited])];
};

const json = (v: unknown, n = 600): string => {
  try {
    return clip(JSON.stringify(v), n);
  } catch {
    return clip(v, n);
  }
};

const b64ToBytes = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/** The bytes in whatever an editor hands back: bytes, an ArrayBuffer, a number list, a base64 string or data URL, or an
 *  object holding one of those under a usual name. */
export function toBytes(x: unknown, depth = 0): Uint8Array | undefined {
  if (x instanceof Uint8Array) return x;
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  if (ArrayBuffer.isView(x)) return new Uint8Array((x as ArrayBufferView).buffer, (x as ArrayBufferView).byteOffset, (x as ArrayBufferView).byteLength);
  if (Array.isArray(x) && x.length > 0 && x.every((n) => typeof n === "number")) return Uint8Array.from(x as number[]);
  if (typeof x === "string" && x.length > 0) {
    const m = /^data:[^,]*;base64,(.*)$/s.exec(x);
    try {
      return b64ToBytes((m ? m[1]! : x).replace(/\s+/g, ""));
    } catch {
      return undefined;
    }
  }
  if (x !== null && typeof x === "object" && depth < 2) {
    const o = x as Record<string, unknown>;
    for (const k of ["bytes", "data", "base64", "b64", "png", "image", "dataUrl", "dataURL", "url", "contents", "content", "result"]) {
      if (o[k] !== undefined) {
        const b = toBytes(o[k], depth + 1);
        if (b !== undefined) return b;
      }
    }
  }
  return undefined;
}

const ascii = (b: Uint8Array, n: number): string => Array.from(b.subarray(0, n)).map((c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : `\\x${c.toString(16).padStart(2, "0")}`)).join("");

/** The ids in a command listing, whatever shape it has (strings, or objects with an id, name or command). */
export function commandIds(list: unknown): string[] {
  const arr = Array.isArray(list) ? list : list !== null && typeof list === "object" ? ((list as any).commands ?? (list as any).items ?? Object.keys(list as object)) : [];
  if (!Array.isArray(arr)) return [];
  return arr.map((c: any) => (typeof c === "string" ? c : c?.id ?? c?.name ?? c?.command ?? c?.key ?? "")).filter((s: unknown): s is string => typeof s === "string" && s !== "");
}

export function pick(ids: readonly string[], prefer: readonly RegExp[]): string | undefined {
  for (const re of prefer) {
    const hit = ids.find((id) => re.test(id));
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** What a picture is: its bytes' size and kind, its pixels' size, and how many distinct colours it holds (capped). */
async function pictureFacts(bytes: Uint8Array): Promise<string> {
  const kind = bytes[0] === 0x89 && bytes[1] === 0x50 ? "png" : bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpeg" : bytes[0] === 0x52 && bytes[1] === 0x49 ? "webp" : `unknown(${ascii(bytes, 8)})`;
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart]));
  const scale = Math.min(1, Math.sqrt(2_000_000 / (bmp.width * bmp.height)));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0, w, h);
  const px = new Uint32Array(g.getImageData(0, 0, w, h).data.buffer);
  const colours = new Set<number>();
  for (let i = 0; i < px.length && colours.size < 5000; i++) colours.add(px[i]!);
  return `${kind} bytes=${bytes.length} ${bmp.width}x${bmp.height} distinct_colours=${colours.size}${colours.size >= 5000 ? "+" : ""}`;
}

async function graphicsFacts(): Promise<{ text: string; renderer: boolean }> {
  let gpu = "no navigator.gpu";
  let renderer = false;
  if ("gpu" in navigator) {
    try {
      const a: any = await Promise.race([(navigator as any).gpu.requestAdapter(), new Promise((r) => setTimeout(() => r("timeout"), 8000))]);
      gpu = a === "timeout" ? "requestAdapter timed out" : a ? `adapter ${[a.info?.vendor, a.info?.architecture].filter(Boolean).join("/")}${a.isFallbackAdapter ? " (fallback)" : ""}` : "no adapter";
      if (a && a !== "timeout") renderer = true;
    } catch (e) {
      gpu = `error ${errText(e)}`;
    }
  }
  let gl = "no webgl2";
  try {
    const c = document.createElement("canvas");
    const g: any = c.getContext("webgl2");
    if (g) {
      const d = g.getExtension("WEBGL_debug_renderer_info");
      gl = `webgl2 ${d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER)}`;
      renderer = true;
      g.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch (e) {
    gl = `webgl2 error ${errText(e)}`;
  }
  return { text: `webgpu: ${gpu}; ${gl}`, renderer };
}

// The security-policy refusals of this document, from the first script on.
const csp: { count: number; first: { uri: string; directive: string }[] } = { count: 0, first: [] };
if (typeof document !== "undefined") {
  document.addEventListener("securitypolicyviolation", (e: any) => {
    csp.count++;
    if (csp.first.length < 3) csp.first.push({ uri: clip(e.blockedURI, 160), directive: clip(e.violatedDirective, 80) });
  }, true);
}

/** This document's one record: a nonce that says whether two passes ran in the same document, and each app's probe. */
export function docRecord(): { nonce: string; bornAt: number; apps: Record<string, Probe>; started: Record<string, number> } {
  const w = window as any;
  if (w.__creativeProbe === undefined) w.__creativeProbe = { nonce: Math.random().toString(36).slice(2, 8), bornAt: Date.now(), apps: {}, started: {} };
  return w.__creativeProbe;
}

export interface Api { downloads: any; host: any }

export class Probe {
  state: "idle" | "absent" | "fetching" | "ready" | "failed" | "running" | "done" = "idle";
  lines: string[] = [];
  done = false;
  result: Record<string, unknown> = {};
  base?: string;
  error?: string;
  #stage: () => HTMLElement | null;
  #mark = 0;
  #nudge: ReturnType<typeof setInterval> | undefined;

  /** Keeps an egui editor drawing: it takes a frame when it gets input, and its UI queries wait for a frame. */
  #startNudge(first: HTMLCanvasElement): void {
    let i = 0;
    this.#nudge = setInterval(() => {
      i++;
      const c = document.getElementById(this.cfg.canvasId) ?? first;
      const o = { bubbles: true, clientX: 120 + (i % 9), clientY: 120 + (i % 7) };
      c.dispatchEvent(new PointerEvent("pointermove", { ...o, pointerType: "mouse" }));
      c.dispatchEvent(new MouseEvent("mousemove", o));
    }, 250);
  }

  constructor(readonly cfg: AppCfg, readonly api: Api, stage: () => HTMLElement | null) {
    this.#stage = stage;
    docRecord().apps[cfg.kind] = this;
  }

  fact(k: string, v: unknown): void {
    this.lines.push(`${k}=${clip(v, 900)}`);
  }

  /** One fact, from `fn`; its failure is the fact. */
  async guard<T>(k: string, fn: () => Promise<T> | T): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      this.fact(k, `ERROR: ${errText(e)}`);
      return undefined;
    }
  }

  snapshot(from: number): string {
    return JSON.stringify({ app: this.cfg.kind, state: this.state, nonce: docRecord().nonce, done: this.done, n: this.lines.length, lines: this.lines.slice(from), result: this.done ? this.result : undefined, error: this.error });
  }

  /** Where the download stands (the panel reads it on open and while it fetches). */
  async refresh(): Promise<void> {
    const s = await this.api.downloads.status(this.cfg.download);
    if (s.state === "ready" && s.base !== undefined) {
      this.base = s.base;
      if (this.state !== "running" && this.state !== "done") this.state = "ready";
    } else if (s.state === "fetching") this.state = "fetching";
    else if (s.state === "failed") {
      this.state = "failed";
      this.error = s.error;
    } else if (this.state === "idle" || this.state === "fetching" || this.state === "failed") this.state = "absent";
  }

  /** The person's press: the engine fetches the pinned release. */
  async get(): Promise<void> {
    const t0 = performance.now();
    this.state = "fetching";
    try {
      const r = await this.api.downloads.fetch(this.cfg.download);
      this.base = r.base;
      this.state = "ready";
      this.fact("download.fetch_ms", Math.round(performance.now() - t0));
      this.fact("download.base", r.base);
    } catch (e) {
      this.state = "failed";
      this.error = errText(e);
      this.fact("download.fetch", `ERROR: ${this.error}`);
    }
  }

  async run(o: RunOptions): Promise<void> {
    if (this.state === "running") return;
    const rec = docRecord();
    this.done = false;
    this.result = {};
    this.state = "running";
    try {
      if (rec.started[this.cfg.id] !== undefined) {
        this.fact("run", "NOT MEASURED: this document already started the editor once (a module starts once per document)");
        this.result = { sameDocument: true };
        return;
      }
      rec.started[this.cfg.id] = Date.now();
      await this.#run(o);
    } catch (e) {
      this.fact("run", `ERROR: ${errText(e)}`);
    } finally {
      if (this.#nudge !== undefined) clearInterval(this.#nudge);
      this.done = true;
      this.state = "done";
    }
  }

  async #run(o: RunOptions): Promise<void> {
    const { cfg, api } = this;
    const id = cfg.id;
    const doc = document;
    const r: Record<string, unknown> = (this.result = { kind: cfg.kind, nonce: docRecord().nonce });
    if (this.base === undefined) throw new Error("the download isn't ready");
    const base = new URL(this.base, location.href).href;
    this.fact("document.nonce", docRecord().nonce);
    this.fact("document.hidden", `${doc.hidden} visibility=${doc.visibilityState} focus=${doc.hasFocus()}`);
    r.hidden = doc.hidden;
    const u = new URL(location.href);
    this.fact("document.url", `${u.origin}${u.pathname} query_keys=[${[...u.searchParams.keys()].join(",")}]`);
    const gfx = await graphicsFacts();
    this.fact("graphics", gfx.text);
    r.rendererExists = gfx.renderer;

    // Files: the host half's own read of index.html, and what the layer's server serves.
    const fromHost: any = await this.guard("files.index_html", async () => {
      const x: any = await within(api.host.call("index", { name: cfg.download }), 30_000, "host index");
      this.fact("files.index_html", `read ok length=${x.length} ms=${x.ms} glue=${x.glue ?? "none"} wasm=${x.wasm ?? "none"}`);
      this.fact("files.index_tags", x.tags.join(" "));
      this.fact("files.index_names", (x.files as string[]).join(" "));
      return x;
    });
    const glue: string | undefined = fromHost?.glue ?? o.names?.glue;
    const wasm: string | undefined = fromHost?.wasm ?? o.names?.wasm;
    this.fact("files.names_used", `glue=${glue ?? "none"} wasm=${wasm ?? "none"} from=${fromHost?.glue !== undefined ? "host index.html" : "the step's disk read"}`);
    if (o.read !== undefined && o.read.length > 0) {
      await this.guard("files.host_read", async () => {
        const x: any = await within(api.host.call("probe", { name: cfg.download, paths: ["index.html", ...o.read!] }), 30_000, "host probe");
        this.fact("files.host_read", (x.files as any[]).map((f) => `${f.path}:${f.size ?? `refused(${f.error})`}`).join(" "));
      });
    }
    if (o.serve !== undefined && o.serve.length > 0) {
      await this.guard("files.served", async () => {
        const out: string[] = [];
        for (const p of ["index.html", ...o.serve!]) {
          try {
            const res = await fetch(new URL(p, base).href, { headers: { Range: "bytes=0-0" } });
            out.push(`${p}:${res.status}${res.headers.get("content-type") ? `(${res.headers.get("content-type")!.split(";")[0]})` : ""}`);
          } catch (e) {
            out.push(`${p}:ERROR(${errText(e)})`);
          }
        }
        this.fact("files.served", out.join(" "));
      });
    }
    if (glue === undefined || wasm === undefined) throw new Error("no glue or wasm name: neither the host half nor the step found them");

    // The editor's events, on the window in the capture phase (it sees an event sent to the canvas, the document or itself) (a canvas it replaces takes its own listeners with it).
    const seen: { ready: number; failed: string[]; dirty: string[]; saves: { name: string; bytes: Uint8Array; saveAs: unknown }[]; readyOnCanvas: boolean } = { ready: 0, failed: [], dirty: [], saves: [], readyOnCanvas: false };
    const t00 = performance.now();
    const at = () => Math.round(performance.now() - t00);
    const hear = (type: string, fn: (d: any) => void) => window.addEventListener(`${id}:${type}`, (e: Event) => fn((e as CustomEvent).detail), true);
    hear("ready", () => { seen.ready++; });
    hear("failed", (d) => { seen.failed.push(clip(d?.error ?? d ?? "failed", 200)); });
    hear("dirty", (d) => { seen.dirty.push(`${d?.dirty === true}@${at()}`); });
    hear("save", (d) => {
      const raw = d?.bytes;
      const bytes = toBytes(raw) ?? new Uint8Array();
      seen.saves.push({ name: String(d?.name ?? "untitled"), bytes, saveAs: d?.saveAs });
    });

    // URL resolution: loggers (and, only when asked, the shim) before the editor starts.
    const net: { workers: any[]; fetches: any[]; shimmed: number } = { workers: [], fetches: [], shimmed: 0 };
    const isRel = (s: string) => !/^[a-z][a-z0-9+.-]*:/i.test(s) && !s.startsWith("/");
    const w = window as any;
    const dispatched: string[] = [];
    (net as any).dispatched = dispatched;
    if (!w.__creativeProbeWrapped) {
      w.__creativeProbeWrapped = true;
      // A logger of the events the page sends (their names and targets), forwarding every one unchanged.
      const origDispatch = EventTarget.prototype.dispatchEvent;
      EventTarget.prototype.dispatchEvent = function (this: EventTarget, ev: Event) {
        try {
          if (dispatched.length < 40 && /:|ready|save|dirty|open|fail/i.test(ev.type) && !/^(pointer|mouse|key|focus|blur|wheel|touch|click|input|change|resize|scroll|visibility)/i.test(ev.type)) {
            const t: any = this;
            dispatched.push(`${ev.type}@${t?.tagName ?? t?.constructor?.name ?? "?"}${t?.id ? `#${t.id}` : ""}`);
          }
        } catch { /* a logger's own */ }
        return origDispatch.call(this, ev);
      };
      const origFetch = w.fetch;
      w.fetch = function (this: unknown, input: any, init?: any) {
        let arg = input;
        const rec: any = {};
        if (typeof input === "string" || input instanceof URL) {
          const s = String(input);
          rec.url = s;
          if (o.shim === true && isRel(s)) {
            arg = new URL(s, base).href;
            net.shimmed++;
            rec.to = arg;
          }
        } else rec.url = String(input?.url ?? input);
        const p = origFetch.call(this ?? w, arg, init);
        p.then((res: Response) => { rec.status = res.status; }, (e: unknown) => { rec.error = errText(e); });
        if (net.fetches.length < 400) net.fetches.push(rec);
        return p;
      };
      const OrigWorker = w.Worker;
      w.Worker = new Proxy(OrigWorker, {
        construct(target: any, args: any[], newTarget: any): object {
          const rec: any = { url: clip(String(args[0]), 200), relative: typeof args[0] === "string" ? isRel(args[0]) : false };
          let a = args;
          if (o.shim === true && (typeof args[0] === "string" || args[0] instanceof URL) && isRel(String(args[0]))) {
            a = [new URL(String(args[0]), base).href, ...args.slice(1)];
            net.shimmed++;
            rec.to = a[0];
          }
          try { rec.resolved = new URL(String(a[0]), doc.baseURI).href; } catch { /* not a URL */ }
          const wk: any = Reflect.construct(target, a, newTarget);
          wk.addEventListener("error", (e: any) => { rec.error = clip(e?.message || "error event", 160); });
          if (net.workers.length < 50) net.workers.push(rec);
          return wk;
        },
      });
    }
    this.fact("net.mode", o.shim === true ? "SHIM: relative Worker and fetch URLs resolve against the download's base" : "no shim (loggers only: nothing is rewritten)");

    if (cfg.kind === "pdf") {
      const before = [...u.searchParams.keys()].join(",");
      if (o.control === true) {
        await this.guard("control.replaceState", () => {
          u.searchParams.set("control", "");
          history.replaceState(history.state, "", `${u.pathname}${u.search}${u.hash}`);
          this.fact("control.replaceState", `ok query_keys_before=[${before}] after=[${[...new URL(location.href).searchParams.keys()].join(",")}]`);
        });
      } else this.fact("control.replaceState", `not done (this pass is without ?control) query_keys=[${before}]`);
    }

    // Canvas and start-up. What the browser's resource timing holds from here on is the editor's own doing (the checks above are ours).
    this.#mark = performance.now();
    const stage = this.#stage();
    if (stage === null) throw new Error("the panel's stage isn't there");
    let canvas = doc.createElement("canvas");
    canvas.id = cfg.canvasId;
    canvas.setAttribute("data-host", "page");
    canvas.tabIndex = 0;
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
    canvas.addEventListener(`${id}:ready`, () => { seen.readyOnCanvas = true; });
    stage.append(canvas);
    const firstCanvas = canvas;
    await sleep(100);
    const t0 = performance.now();
    let started = false;
    try {
      const mod: any = await within(api.downloads.import(cfg.download, glue), 90_000, "downloads.import");
      this.fact("start.import_ms", Math.round(performance.now() - t0));
      await within(mod.default({ module_or_path: new URL(wasm, base).href }), 120_000, "init");
      this.fact("start.init_ms", Math.round(performance.now() - t0));
      started = true;
    } catch (e) {
      this.fact("start.init", `ERROR: ${errText(e)}`);
    }
    const isFn = (a: any) => typeof (cfg.kind === "pdf" ? a?.request : a?.commands) === "function";
    const apiHere = (): any => (isFn(w[id]) ? w[id] : undefined);
    const vec = cfg.kind === "vector";
    const readyEvent = started && (await waitFor("ready", vec ? 15_000 : 60_000, () => seen.ready > 0 || seen.failed.length > 0)) && seen.ready > 0;
    // VectorCraft 0.25.3 has no page-host mode and sends no ready event: its own API appearing is its start.
    const ready = readyEvent || (vec && started && (await waitFor("api", 45_000, () => apiHere() !== undefined)));
    r.readyEvent = readyEvent;
    r.ready = ready;
    this.fact("start.ready_event", `${readyEvent} (the editor's own ${id}:ready on the window in the capture phase)`);
    this.fact("start.ready", `${ready}${!readyEvent && ready ? " (by its API alone: no ready event)" : ""} ms=${Math.round(performance.now() - t0)} failed_events=[${seen.failed.join(" | ")}] ready_on_canvas_listener=${seen.readyOnCanvas}`);
    this.fact("start.canvas_in_document", `${doc.getElementById(cfg.canvasId) === firstCanvas ? "same canvas" : "REPLACED"} size=${firstCanvas.width}x${firstCanvas.height} client=${firstCanvas.clientWidth}x${firstCanvas.clientHeight}`);
    const ticks = await new Promise<number>((res) => { let n = 0; const stop = performance.now() + 1000; const f = () => { n++; if (performance.now() < stop) requestAnimationFrame(f); else res(n); }; requestAnimationFrame(f); setTimeout(() => res(n), 1500); });
    this.fact("start.raf_ticks_in_1s", ticks);
    this.fact("document.hidden_after_start", doc.hidden);
    if (!ready) {
      // No ready event: what the page does hold, then the API is looked for all the same.
      this.fact("diag.window_keys", Object.keys(w).filter((k) => /vector|pdf|craft|wasm|egui|eframe/i.test(k)).join(",") || "none");
      this.fact("diag.canvases", [...doc.querySelectorAll("canvas")].map((c) => `${c.id || "(no id)"}:${(c as HTMLCanvasElement).width}x${(c as HTMLCanvasElement).height}`).join(" "));
      for (const kind of ["webgpu", "webgl2"]) {
        try { this.fact(`diag.canvas_context_${kind}`, (firstCanvas.getContext(kind) as unknown) === null ? "null (not this kind)" : "exists"); } catch (e) { this.fact(`diag.canvas_context_${kind}`, `ERROR ${errText(e)}`); }
      }
    }

    // The API.
    await waitFor("api", cfg.kind === "pdf" ? 20_000 : 5_000, () => apiHere() !== undefined);
    const ed: any = apiHere();
    r.apiPresent = ed !== undefined;
    this.fact("api.present", `${ed !== undefined} (typeof window.${id}=${typeof w[id]}${w[id] instanceof HTMLElement ? " [the canvas element, by its id]" : ""})`);
    if (ed === undefined) {
      this.#tail(r, net, seen);
      return;
    }
    this.fact("api.keys", keysOf(ed).join(","));
    this.fact("api.version", `appVersion=${json(ed.appVersion, 80)} version=${json(ed.version, 80)}`);
    const call = (method: string, params?: unknown): Promise<any> => within(ed.request(method, params), 15_000, method);
    if (!vec) {
      // The editor answers a UI query on a frame, and an idle one draws none. Three conditions, each told: after 3 s of quiet
      // with no help; with only a `resize` event sent to the window (a repaint's nearest honest ask); with synthetic pointer input.
      const ask = async (label: string, ms: number) => {
        for (const [what, f] of [["ui.state", () => ed.request("ui.state")], ["ui.screenshot", () => ed.request("ui.screenshot")]] as [string, () => Promise<any>][]) {
          const t = performance.now();
          try {
            const x = await within(f(), ms, `${what} ${label}`);
            const b = what === "ui.screenshot" ? toBytes(x) : undefined;
            this.fact(`api.frame.${label}.${what}`, `ANSWERED in ${Math.round(performance.now() - t)} ms${b ? ` bytes=${b.length}` : ""}`);
          } catch (e) {
            this.fact(`api.frame.${label}.${what}`, `NO ANSWER in ${Math.round(performance.now() - t)} ms (${errText(e)})`);
          }
        }
      };
      await sleep(3000);
      await ask("no_help", 6000);
      const rz = setInterval(() => window.dispatchEvent(new Event("resize")), 250);
      await ask("resize_events_only", 6000);
      clearInterval(rz);
      this.#startNudge(firstCanvas);
      this.fact("api.frame_nudge", "on: a pointermove and a mousemove are sent to the canvas every 250 ms from here to the end of the pass");
      await ask("pointer_nudge", 10_000);
    }
    const listing = await this.guard("api.commands", async () => (vec ? ed.commands() : call("ui.commands")));
    const ids = commandIds(listing);
    this.fact("api.commands_count", ids.length);
    for (let i = 0; i < ids.length; i += 40) this.fact(`api.commands[${i}]`, ids.slice(i, i + 40).join(" "));
    if (ids.length === 0) this.fact("api.commands_raw", json(listing, 700));
    const inspectOnce = async (): Promise<any> => (vec ? within(ed.docInspect(), 25_000, "docInspect") : call("ui.state"));
    const stateJson = async (): Promise<string> => json(await inspectOnce(), 20000);
    await this.guard("api.inspect", async () => {
      const x = await inspectOnce();
      this.fact(vec ? "api.docInspect_keys" : "api.ui_state_keys", keysOf(x).join(","));
      this.fact(vec ? "api.docInspect" : "api.ui_state", json(x, 500));
    });
    if (vec) {
      await this.guard("api.inspect_alias", async () => { if (typeof ed.inspect === "function") this.fact("api.inspect_keys", keysOf(await within(ed.inspect(), 25_000, "inspect")).join(",")); else this.fact("api.inspect_keys", "no inspect()"); });
      await this.guard("api.document_formats", async () => this.fact("api.document_formats", json(await call("document.formats"), 700)));
    }

    // A picture.
    await this.guard("picture", async () => {
      const tries: [string, () => Promise<any>][] = vec
        ? [["screenshot", () => within(ed.screenshot(), 30_000, "screenshot")], ["ui.render", () => call("ui.render", { artboard: 0, scale: 1, data: true })], ["ui.render(no params)", () => call("ui.render")]]
        : [["ui.screenshot", () => call("ui.screenshot")], ["screenshot", () => within(ed.screenshot(), 30_000, "screenshot")]];
      for (const [name, f] of tries) {
        try {
          const res = await f();
          const bytes = toBytes(res);
          this.fact(`picture.${name}.answer`, `${typeof res}${res && typeof res === "object" ? ` keys=[${keysOf(res).join(",")}]` : ""} ${bytes === undefined ? "no bytes found" : `bytes=${bytes.length}`}`);
          if (bytes !== undefined) {
            const facts = await pictureFacts(bytes);
            this.fact("picture", `${name} ${facts}`);
            r.pictureColours = Number(/distinct_colours=(\d+)/.exec(facts)?.[1] ?? 0);
            return;
          }
        } catch (e) {
          this.fact(`picture.${name}`, `ERROR: ${errText(e)}`);
        }
      }
    });

    // Open: the document the step generated, through `<app>:open` on the canvas found by its id.
    const beforeState = await this.guard("open.before", stateJson);
    await sleep(300);
    // A state that changes by itself (a clock, a frame count) says nothing about the document: then only its name counts.
    const noisy = (await this.guard("open.before2", stateJson)) !== beforeState;
    const bytes = b64ToBytes(o.open.b64);
    const live = doc.getElementById(cfg.canvasId);
    this.fact("open.canvas", live === null ? "NO CANVAS BY ID" : live === firstCanvas ? "the first canvas (not replaced)" : "a REPLACEMENT canvas (the editor cloned it)");
    if (live !== null) canvas = live as HTMLCanvasElement;
    if (vec) {
      // Its own door: `openFile(name, bytes)`; the page-host `vectorcraft:open` event is not understood by this build.
      await this.guard("open.openFile", async () => this.fact("open.openFile", `answered ${json(await within(Promise.resolve(ed.openFile(o.open.name, bytes)), 30_000, "openFile"), 200)}`));
      await this.guard("open.files", async () => this.fact("open.files", json(await within(Promise.resolve(ed.files()), 10_000, "files()"), 300)));
    } else canvas.dispatchEvent(new CustomEvent(`${id}:open`, { detail: { name: o.open.name, bytes } }));
    // The editor takes the document on its next frames: its state is read again until it names it or changes, up to 20 s.
    let afterState: string | undefined;
    const openEnd = performance.now() + 20_000;
    do {
      await sleep(1000);
      afterState = await this.guard("open.after", stateJson);
    } while (performance.now() < openEnd && !/probe/i.test(afterState ?? "") && afterState === beforeState);
    const mark = /probe/i.test(afterState ?? "");
    r.docShown = mark || (!noisy && afterState !== undefined && afterState !== beforeState);
    this.fact("open.shown", `name_or_mark_in_state=${mark} state_changed=${afterState !== beforeState} state_noisy_without_us=${noisy} dirty_events=[${seen.dirty.join(",")}]`);
    this.fact("open.state_after", (afterState ?? "").slice(0, 700));

    // Edit: one command picked at run time from the editor's own list.
    const prefer = vec
      ? [/^shape\.rectangle$/, /^shape\.ellipse$/, /^shape\.(polygon|star|line)$/, /^(artboard|layer)\.new$/]
      : [/rotate.*(right|cw|clockwise)/i, /rotate/i, /(add|insert).*(blank|page)/i];
    const edit = pick(ids, prefer);
    this.fact("edit.chosen", edit ?? "none (no command of the list matched)");
    if (edit !== undefined) {
      const dirtyBefore = seen.dirty.length;
      const variants: unknown[] = vec ? [{}, { x: 20, y: 20, width: 60, height: 40 }, { bounds: { x: 20, y: 20, width: 60, height: 40 } }, { x: 20, y: 20, w: 60, h: 40 }, { left: 20, top: 20, right: 80, bottom: 60 }] : [{}];
      let changed = false;
      const mapped = (err: string): Record<string, unknown> | undefined => {
        const m = /the command takes: ([^;.]*)/.exec(err);
        if (m === null) return undefined;
        const val: Record<string, unknown> = { x: 20, y: 20, left: 20, top: 20, width: 60, height: 40, w: 60, h: 40, right: 80, bottom: 60, cx: 50, cy: 40, rx: 30, ry: 20, r: 20, radius: 20, sides: 5 };
        const out: Record<string, unknown> = {};
        for (const n of m[1]!.split(",").map((x) => x.trim())) if (n in val) out[n] = val[n];
        return Object.keys(out).length > 0 ? out : undefined;
      };
      for (let vi = 0; vi < variants.length; vi++) {
        const v = variants[vi];
        const pre = await this.guard("edit.before", stateJson);
        try {
          const res = await within(vec ? ed.execute(edit, v) : call("ui.command", { id: edit, ...(v as object) }), 25_000, edit);
          await sleep(800);
          const post = await this.guard("edit.after", stateJson);
          changed = post !== pre || seen.dirty.length > dirtyBefore;
          this.fact("edit.try", `${edit} ${json(v, 100)} -> ${json(res, 200)} state_changed=${post !== pre} dirty_events_now=[${seen.dirty.join(",")}]`);
        } catch (e) {
          this.fact("edit.try", `${edit} ${json(v, 100)} -> ERROR ${errText(e)}`);
          const next = vec ? mapped(errText(e)) : undefined;
          if (next !== undefined && !variants.some((x) => json(x) === json(next))) variants.push(next);
        }
        if (changed) break;
      }
      r.edited = changed;
    }

    // Save.
    if (vec) {
      await this.#saveVector(ed, seen, r);
      if (o.roundtrip !== undefined) await this.#roundTrip(ed, o.roundtrip);
      if (o.extra !== undefined) await this.#openOther(ed, o.extra);
    }
    else {
      await this.#savePdf(ed, ids, call, seen, r);
      // Last: an `ui.inspect` that never answers holds the queries after it (the first run's did).
      await this.guard("api.ui_inspect", async () => { const x = await call("ui.inspect"); this.fact("api.ui_inspect_keys", keysOf(x).join(",")); this.fact("api.ui_inspect", json(x, 500)); });
    }
    this.#tail(r, net, seen);
  }

  /** A hand-written SVG opened, saved as SVG (captureDownloads + file.saveAs + readFile) and counted by tag before and after. Facts only: a loss never fails the row. */
  async #roundTrip(ed: any, rt: { name: string; b64: string }): Promise<void> {
    const src = b64ToBytes(rt.b64);
    const before = tagCounts(new TextDecoder().decode(src));
    this.fact("roundtrip.before", `${rt.name} bytes=${src.length} elements ${showCounts(before)} data_images=[${dataImages(new TextDecoder().decode(src)).join(",")}]`);
    await this.guard("roundtrip", async () => {
      this.fact("roundtrip.openFile", `${rt.name} answered ${json(await within(Promise.resolve(ed.openFile(rt.name, src)), 30_000, "openFile"), 200)}`);
      await sleep(3000);
      const x: any = await within(ed.docInspect(), 25_000, "docInspect");
      this.fact("roundtrip.docInspect", `title=${json(x?.fileInfoTitle, 80)} artboards=${json(x?.artboards, 200)} ${json(x, 400)}`);
      ed.captureDownloads(true);
      const out = `${rt.name.replace(/\.svg$/i, "")}-out.svg`;
      const res: any = await within(ed.execute("file.saveAs", { path: out, svg: {} }), 30_000, "file.saveAs");
      this.fact("roundtrip.saveAs", `${out} -> ${json(res, 700)}`);
      await sleep(1000);
      const got = toBytes(await within(Promise.resolve(ed.readFile(out)), 15_000, "readFile"));
      if (got === undefined) { this.fact("roundtrip.after", "readFile gave no bytes"); return; }
      const text = new TextDecoder().decode(got);
      const after = tagCounts(text);
      const d = diffTags(before, after);
      this.fact("roundtrip.after", `${out} bytes=${got.length} elements ${showCounts(after)} data_images=[${dataImages(text).join(",")}]`);
      this.fact("roundtrip.lost", `tags_lost=[${d.lost.join(",")}] tags_added=[${d.added.join(",")}] counts_changed=[${d.changed.join(", ")}]`);
      this.fact("roundtrip.text_kept", `source_text_found=${text.includes("Round trip text")} gradient_stops_before=${before.stop ?? 0} after=${after.stop ?? 0} image_kept=${dataImages(text).length > 0} path_d_kept=${/<path\b[^>]*\bd="/.test(text)}`);
      this.fact("roundtrip.warnings", json(res?.warnings, 600));
      this.fact("roundtrip.saved_markup~1/2", text.replace(/data:[^"']{40,}/g, "data:…").replace(/\s+/g, " ").slice(0, 600));
    });
  }

  /** Another format through `openFile`: whether it is taken, what `document.inspect` says after, and whether Save writes it back. */
  async #openOther(ed: any, extra: { name: string; b64: string }): Promise<void> {
    const bytes = b64ToBytes(extra.b64);
    await this.guard("other.open", async () => {
      this.fact("other.openFile", `${extra.name} answered ${json(await within(Promise.resolve(ed.openFile(extra.name, bytes)), 30_000, "openFile"), 200)}`);
      await sleep(3000);
      const x = await within(ed.docInspect(), 25_000, "docInspect");
      this.fact("other.docInspect", `${extra.name}: ${json(x, 600)}`);
      this.fact("other.files", json(await within(Promise.resolve(ed.files()), 10_000, "files()"), 300));
    });
    await this.guard("other.save", async () => {
      ed.captureDownloads(true);
      for (const [cmd, params] of [["file.save", {}], ["file.saveAs", { path: "probe-other.svg", svg: {} }]] as [string, Record<string, unknown>][]) {
        try {
          const res = await within(ed.execute(cmd, params), 30_000, cmd);
          this.fact("other.save.try", `${cmd} ${json(params, 80)} -> ${json(res, 200)}`);
        } catch (e) {
          this.fact("other.save.try", `${cmd} ${json(params, 80)} -> ERROR ${errText(e)}`);
        }
      }
      this.fact("other.save.files", json(await within(Promise.resolve(ed.files()), 10_000, "files()"), 300));
    });
  }

  async #saveVector(ed: any, seen: { saves: { name: string; bytes: Uint8Array; saveAs: unknown }[]; dirty: string[] }, r: Record<string, unknown>): Promise<void> {
    const svgOk = (b: Uint8Array) => /<svg/i.test(new TextDecoder().decode(b.subarray(0, 4000)));
    const files = async (): Promise<any> => (typeof ed.files === "function" ? within(Promise.resolve(ed.files()), 15_000, "files()") : undefined);
    // Route 1: while captureDownloads is on, a save stays in the page and `readFile` reads it.
    await this.guard("save.capture_on", async () => {
      ed.captureDownloads(true);
      const attempts: [string, Record<string, unknown>][] = [["file.saveAs", { path: "probe.svg", svg: {} }], ["file.save", {}], ["file.saveCopy", { path: "probe-copy.svg", svg: {} }], ["file.saveAs", { path: "probe.svg" }], ["document.export", { path: "probe-export.svg", format: "svg" }]];
      for (const [cmd, params] of attempts) {
        let res: unknown;
        try {
          res = await within(ed.execute(cmd, params), 30_000, cmd);
        } catch (e) {
          this.fact("save.capture.try", `${cmd} ${json(params, 80)} -> ERROR ${errText(e)}`);
          continue;
        }
        await sleep(1000);
        const list = await this.guard("save.files", files);
        this.fact("save.capture.try", `${cmd} ${json(params, 80)} -> ${json(res, 200)} files()=${json(list, 300)} save_events=${seen.saves.length}`);
        const names: string[] = Array.isArray(list) ? list.map((f: any) => (typeof f === "string" ? f : f?.name ?? f?.path ?? "")).filter(Boolean) : [];
        for (const n of names.length > 0 ? names : [String((params as any).path ?? "probe.svg")]) {
          try {
            const got = await within(Promise.resolve(ed.readFile(n)), 15_000, "readFile");
            const b = toBytes(got);
            if (b === undefined) { this.fact("save.capture.readFile", `${n}: ${typeof got} not bytes: ${json(got, 120)}`); continue; }
            this.fact("save.capture.bytes", `name=${n} size=${b.length} magic=${JSON.stringify(ascii(b, 24))} svg=${svgOk(b)} readFile_returned=${got instanceof Uint8Array ? "Uint8Array" : typeof got} save_events_while_captured=${seen.saves.length}`);
            if (svgOk(b)) { r.saveOk = true; r.saveRoute = `captureDownloads + ${cmd} + readFile`; r.saveBytes = b.length; return; }
          } catch (e) {
            this.fact("save.capture.readFile", `${n}: ERROR ${errText(e)}`);
          }
        }
      }
    });
    // Route 2: capture off, the editor's own `vectorcraft:save` event.
    await this.guard("save.event", async () => {
      ed.captureDownloads(false);
      seen.saves.length = 0;
      let res: unknown;
      try { res = await within(ed.execute("file.saveAs", { path: "probe-event.svg", svg: {} }), 30_000, "file.saveAs"); } catch (e) { res = `ERROR ${errText(e)}`; }
      await waitFor("save event", 10_000, () => seen.saves.length > 0);
      const s = seen.saves[0];
      this.fact("save.event", s === undefined ? `no vectorcraft:save event in 10 s (execute answered ${json(res, 160)})` : `name=${s.name} size=${s.bytes.length} magic=${JSON.stringify(ascii(s.bytes, 24))} svg=${svgOk(s.bytes)} saveAs=${String(s.saveAs)} execute_answered=${json(res, 120)}`);
      if (s !== undefined && svgOk(s.bytes) && r.saveOk !== true) { r.saveOk = true; r.saveRoute = "file.saveAs with capture off + the vectorcraft:save event"; r.saveBytes = s.bytes.length; }
      r.saveEventSeen = s !== undefined;
    });
    this.fact("save.dirty_events", `[${seen.dirty.join(",")}]`);
  }

  async #savePdf(_ed: any, ids: string[], call: (m: string, p?: unknown) => Promise<any>, seen: { saves: { name: string; bytes: Uint8Array; saveAs: unknown }[]; dirty: string[] }, r: Record<string, unknown>): Promise<void> {
    const candidates = [...new Set([...ids.filter((i) => /^(file\.)?save$/i.test(i)), ...ids.filter((i) => /save/i.test(i) && !/as|copy|export/i.test(i)), ...ids.filter((i) => /save/i.test(i))])].slice(0, 6);
    this.fact("save.candidates", candidates.join(" ") || "none: no command of the list has 'save' in it");
    for (const cmd of candidates) {
      seen.saves.length = 0;
      let res: unknown;
      try { res = await call("ui.command", { id: cmd }); } catch (e) { res = `ERROR ${errText(e)}`; }
      await waitFor("save event", 10_000, () => seen.saves.length > 0);
      const s = seen.saves[0];
      this.fact("save.try", s === undefined ? `${cmd} -> ${json(res, 160)}: no pdfcraft:save event in 10 s` : `${cmd} -> ${json(res, 120)} event name=${s.name} size=${s.bytes.length} magic=${JSON.stringify(ascii(s.bytes, 12))} pdf=${ascii(s.bytes, 5) === "%PDF-"} saveAs=${String(s.saveAs)}`);
      if (s !== undefined && ascii(s.bytes, 5) === "%PDF-") {
        r.saveOk = true;
        r.saveRoute = `ui.command ${cmd} + the pdfcraft:save event`;
        r.saveBytes = s.bytes.length;
        break;
      }
      if (s === undefined) this.fact("save.state_after", await this.guard("save.state", async () => json(await call("ui.state"), 400)) ?? "");
    }
    this.fact("save.dirty_events", `[${seen.dirty.join(",")}]`);
  }

  #tail(r: Record<string, unknown>, net: { workers: any[]; fetches: any[]; shimmed: number }, seen: { dirty: string[] }): void {
    // URL resolution, from what the loggers and the browser's own resource timing saw.
    const failed = net.fetches.filter((f) => f.error !== undefined || (typeof f.status === "number" && f.status >= 400));
    const relative = net.fetches.filter((f) => typeof f.url === "string" && !/^[a-z][a-z0-9+.-]*:/i.test(f.url) && !f.url.startsWith("/"));
    this.fact("urls.workers", net.workers.length === 0 ? "never constructed" : net.workers.map((w) => `${w.url}${w.to ? ` -> ${w.to}` : ""} resolved=${w.resolved ?? "?"} error=${w.error ?? "none"}`).slice(0, 6).join(" | "));
    this.fact("urls.fetches", `total=${net.fetches.length} relative=${relative.length} failed=${failed.length} shimmed=${net.shimmed}`);
    this.fact("urls.relative_fetches", relative.slice(0, 8).map((f) => `${f.url}${f.to ? ` -> ${f.to}` : ""}:${f.status ?? f.error ?? "pending"}`).join(" | ") || "none");
    this.fact("urls.failed_fetches", failed.slice(0, 6).map((f) => `${clip(f.url, 120)}:${f.status ?? f.error}`).join(" | ") || "none");
    const res = (performance.getEntriesByType("resource") as any[]).filter((e) => e.startTime >= this.#mark);
    const interesting = res.filter((e) => /worker|\/fonts\/|\/models\/|\.onnx|\.ttf|\.otf|\.woff/i.test(e.name));
    this.fact("urls.resource_timing", interesting.slice(0, 10).map((e) => `${clip(String(e.name).replace(location.origin, ""), 120)}:${e.responseStatus ?? "?"}/${e.initiatorType}`).join(" | ") || "none requested (no worker, font or model entry)");
    const badEntries = res.filter((e) => typeof e.responseStatus === "number" && e.responseStatus >= 400);
    this.fact("urls.resource_errors", badEntries.slice(0, 6).map((e) => `${clip(String(e.name).replace(location.origin, ""), 120)}:${e.responseStatus}`).join(" | ") || "none");
    r.urlTrouble = failed.length > 0 || net.workers.some((w) => w.error !== undefined) || badEntries.length > 0;
    r.workersConstructed = net.workers.length;
    r.csp = csp.count;
    this.fact("events.dispatched", ((net as any).dispatched as string[] | undefined)?.join(" ") || "none");
    this.fact("csp.violations", `count=${csp.count}${csp.first.map((v, i) => ` #${i + 1} ${v.directive} blocked=${v.uri}`).join("")}`);
    this.fact("end.dirty_events", `[${seen.dirty.join(",")}]`);
  }
}
