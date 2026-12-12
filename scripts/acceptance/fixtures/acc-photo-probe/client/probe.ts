// The photo probe: PhotoCraft's web build started in this document in its "page host mode" (a canvas of ours, `data-host="page"`, its
// events heard on the window in the capture phase), and what it can do printed as facts. The editor's API is not known beforehand: it is
// looked for (window.<id>, the canvas, any window property named like the editor), and every door the family's other editors have is tried
// (`execute` / `commands()` / `docInspect()` / `openFile()` / `captureDownloads()` / `files()` / `readFile()`, and `request("ui.*")`).
// Everything is bounded and every fact is its own try: a step that fails says so (`<fact>=ERROR: why`) and the rest goes on. The acceptance
// step (scripts/acceptance/photocraft-probe-step.ts) starts a pass with `run(options)`, reads `snapshot(from)` every few seconds and prints
// each new line, so a hang still leaves what came before it. Loosely typed on purpose: it only reads what the editor hands back.
/* eslint-disable @typescript-eslint/no-explicit-any */

export interface AppCfg {
  /** The editor's own id: its global (`window.<id>`) and its events' prefix (`<id>:ready`). */
  id: "photocraft";
  kind: "photo";
  /** The manifest's download name. */
  download: string;
  canvasId: string;
}

export const APPS: Record<"photo", AppCfg> = {
  photo: { id: "photocraft", kind: "photo", download: "photocraft", canvasId: "photocraft" },
};

export interface RunOptions {
  /** Add `control` to this document's query before the editor starts. */
  control?: boolean;
  /** Wrap `Worker` and `fetch` so a relative URL resolves against the download's base (otherwise they only log). */
  shim?: boolean;
  /** The names the step read off the runner's disk (used when this half's own read of index.html gave none). */
  names?: { glue?: string; wasm?: string };
  /** The canvas id the step read off the page's own index.html. */
  canvasId?: string;
  /** Small files to read through the host half, and files to ask the layer's own server for with a one-byte range. */
  read?: string[];
  serve?: string[];
  /** The picture the step generated (a PNG), as base64, and its name. */
  open: { name: string; b64: string };
  /** More pictures of other types the step generated (BMP, TIFF), each opened and saved back as its own type. */
  samples?: { name: string; b64: string }[];
  /** Whether to run the file-type matrix (the first pass does; the others only tell what they were run for). */
  formats?: boolean;
}

/** What a file's first bytes say it is ("" when it is none of the types known here). */
export function magicOf(b: Uint8Array): string {
  const s = (i: number, str: string): boolean => str.split("").every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0x89 && s(1, "PNG")) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (s(0, "RIFF") && s(8, "WEBP")) return "webp";
  if (s(0, "BM")) return "bmp";
  if (s(0, "GIF8")) return "gif";
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 0x2a)) return "tiff";
  if (s(0, "8BPS")) return "psd";
  if (s(0, "%PDF")) return "pdf";
  if (s(0, "gimp xcf")) return "xcf";
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return "ico";
  if (s(4, "ftyp")) return s(8, "avif") || s(8, "avis") ? "avif" : s(8, "heic") || s(8, "heix") || s(8, "mif1") ? "heic" : "isobmff";
  if (s(0, "#?RADIANCE") || s(0, "#?RGBE")) return "hdr";
  if (b[0] === 0x76 && b[1] === 0x2f && b[2] === 0x31 && b[3] === 0x01) return "exr";
  if ((b[0] === 0xff && b[1] === 0x0a) || (b[0] === 0 && b[1] === 0 && b[2] === 0 && b[3] === 0x0c && s(4, "JXL "))) return "jxl";
  if (s(0, "PK")) return "zip";
  if (/^\s*(<\?xml|<svg)/.test(new TextDecoder().decode(b.subarray(0, 64)))) return "svg";
  return "";
}

/** What an inspect or state answer says about the open document: its title, size and layers (looked for by name, a few levels down), and the answer's start. */
export function summarize(x: unknown): string {
  if (typeof x === "string") return clip(x, 220);
  const find = (v: any, re: RegExp, d = 0): any => {
    if (v === null || typeof v !== "object" || d > 3) return undefined;
    for (const k of Object.keys(v)) if (re.test(k)) return v[k];
    for (const k of Object.keys(v)) {
      const f = find(v[k], re, d + 1);
      if (f !== undefined) return f;
    }
    return undefined;
  };
  const layers = find(x, /^layers$/i);
  return `title=${json(find(x, /^(fileInfoTitle|title|name|file_name|filename)$/i), 80)} size=${json(find(x, /^(width|w)$/i), 20)}x${json(find(x, /^(height|h)$/i), 20)} layers=${Array.isArray(layers) ? layers.length : layers === undefined ? "?" : json(layers, 40)} raw=${json(x, 240)}`;
}

/** The saving doors, built once the editor's API is known. */
interface SaveTools {
  files(): Promise<string[]>;
  read(name: string): Promise<Uint8Array | undefined>;
  attempt(cmd: string, params: Record<string, unknown>): Promise<{ answer: string; bytes?: Uint8Array; where?: string }>;
  capture(on: boolean): void;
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
  if (w.__photoProbe === undefined) w.__photoProbe = { nonce: Math.random().toString(36).slice(2, 8), bornAt: Date.now(), apps: {}, started: {} };
  return w.__photoProbe;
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
  canvasId = "photocraft";
  #nudge: ReturnType<typeof setInterval> | undefined;

  /** Keeps an egui editor drawing: it takes a frame when it gets input, and its UI queries wait for a frame. */
  #startNudge(first: HTMLCanvasElement): void {
    let i = 0;
    this.#nudge = setInterval(() => {
      i++;
      const c = document.getElementById(this.canvasId) ?? first;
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
      this.fact("files.index_canvases", (x.canvases as string[] | undefined)?.join(" ") ?? "none");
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
    if (!w.__photoProbeWrapped) {
      w.__photoProbeWrapped = true;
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
    // `?control`: added to this document's query before the editor starts, when the pass asks (an editor may read it at start).
    {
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
    const canvasId = (fromHost?.canvases as string[] | undefined)?.map((c) => c.replace(/\[.*$/, "")).find((c) => c !== "" && c !== "(no id)") ?? o.canvasId ?? cfg.canvasId;
    this.canvasId = canvasId;
    this.fact("start.canvas_id", `${canvasId} (page's own canvases: ${(fromHost?.canvases as string[] | undefined)?.join(" ") ?? "none"})`);
    let canvas = doc.createElement("canvas");
    canvas.id = canvasId;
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
    // The API: an object with `request`, or with `execute` and `commands`, on window.<id>, on the canvas, or on any window property named like the editor.
    const looksLikeApi = (a: any): boolean => a !== null && a !== undefined && (typeof a === "object" || typeof a === "function") && (typeof a.request === "function" || (typeof a.execute === "function" && typeof a.commands === "function"));
    const findApi = (): { ed: any; where: string } | undefined => {
      for (const [where, a] of [[`window.${id}`, w[id]], [`canvas#${canvasId}`, doc.getElementById(canvasId)]] as [string, any][]) if (looksLikeApi(a)) return { ed: a, where };
      for (const k of Object.keys(w)) {
        try { if (/craft|photo/i.test(k) && looksLikeApi(w[k])) return { ed: w[k], where: `window.${k}` }; } catch { /* a getter */ }
      }
      return undefined;
    };
    const readyEvent = started && (await waitFor("ready", 30_000, () => seen.ready > 0 || seen.failed.length > 0)) && seen.ready > 0;
    const ready = readyEvent || (started && (await waitFor("api", 45_000, () => findApi() !== undefined)));
    r.readyEvent = readyEvent;
    r.ready = ready;
    this.fact("start.ready_event", `${readyEvent} (the editor's own ${id}:ready on the window in the capture phase)`);
    this.fact("start.ready", `${ready}${!readyEvent && ready ? " (by its API alone: no ready event)" : ""} ms=${Math.round(performance.now() - t0)} failed_events=[${seen.failed.join(" | ")}] ready_on_canvas_listener=${seen.readyOnCanvas}`);
    this.fact("start.canvas_in_document", `${doc.getElementById(canvasId) === firstCanvas ? "same canvas" : "REPLACED"} size=${firstCanvas.width}x${firstCanvas.height} client=${firstCanvas.clientWidth}x${firstCanvas.clientHeight}`);
    const ticks = await new Promise<number>((res) => { let n = 0; const stop = performance.now() + 1000; const f = () => { n++; if (performance.now() < stop) requestAnimationFrame(f); else res(n); }; requestAnimationFrame(f); setTimeout(() => res(n), 1500); });
    this.fact("start.raf_ticks_in_1s", ticks);
    this.fact("document.hidden_after_start", doc.hidden);
    this.fact("diag.window_keys", Object.keys(w).filter((k) => /photo|craft|wasm|egui|eframe/i.test(k)).join(",") || "none");
    this.fact("diag.canvases", [...doc.querySelectorAll("canvas")].map((c) => `${c.id || "(no id)"}:${(c as HTMLCanvasElement).width}x${(c as HTMLCanvasElement).height}`).join(" "));

    // The API.
    await waitFor("api", 5_000, () => findApi() !== undefined);
    const found = findApi();
    const ed: any = found?.ed;
    r.apiPresent = ed !== undefined;
    this.fact("api.present", `${ed !== undefined}${found ? ` at ${found.where}` : ""} (typeof window.${id}=${typeof w[id]}${w[id] instanceof HTMLElement ? " [the canvas element, by its id]" : ""})`);
    if (ed === undefined) {
      this.#tail(r, net, seen);
      return;
    }
    this.fact("api.keys", keysOf(ed).join(","));
    this.fact("api.version", `appVersion=${json(ed.appVersion, 80)} version=${json(ed.version, 80)}`);
    const has = (n: string) => typeof ed[n] === "function";
    this.fact("api.shape", ["request", "execute", "commands", "docInspect", "uiInspect", "screenshot", "inspect", "openFile", "captureDownloads", "files", "readFile"].map((n) => `${n}:${has(n)}`).join(" "));
    const call = (method: string, params?: unknown): Promise<any> => within(ed.request(method, params), 15_000, method);
    // A command: the editor's own `execute`, else a UI request.
    const exec = (cmd: string, params?: unknown, ms = 30_000): Promise<any> => within(has("execute") ? ed.execute(cmd, params) : has("request") ? ed.request("ui.command", { id: cmd, ...(params as object) }) : Promise.reject(new Error("no execute and no request")), ms, cmd);

    // Whether it draws frames by itself: its UI queries answered with no help, with `resize` events only, and with pointer input.
    if (has("request")) {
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
    } else this.fact("api.frame", "no request(): the frame experiment is not run");
    this.#startNudge(firstCanvas);
    this.fact("api.frame_nudge", "on: a pointermove and a mousemove are sent to the canvas every 250 ms from here to the end of the pass");
    if (has("request")) {
      for (const [what, f] of [["ui.state", () => ed.request("ui.state")], ["ui.screenshot", () => ed.request("ui.screenshot")]] as [string, () => Promise<any>][]) {
        const t = performance.now();
        try { const x = await within(f(), 10_000, what); const b = what === "ui.screenshot" ? toBytes(x) : undefined; this.fact(`api.frame.pointer_nudge.${what}`, `ANSWERED in ${Math.round(performance.now() - t)} ms${b ? ` bytes=${b.length}` : ""}`); } catch (e) { this.fact(`api.frame.pointer_nudge.${what}`, `NO ANSWER in ${Math.round(performance.now() - t)} ms (${errText(e)})`); }
      }
    }

    // The command list: asked both ways, the longer one used.
    const lists: Record<string, string[]> = {};
    if (has("commands")) await this.guard("api.commands.fn", async () => { lists["commands()"] = commandIds(await within(Promise.resolve(ed.commands()), 15_000, "commands()")); });
    if (has("request")) await this.guard("api.commands.ui", async () => { lists["ui.commands"] = commandIds(await call("ui.commands")); });
    this.fact("api.commands_by_route", Object.entries(lists).map(([k, v]) => `${k}=${v.length}`).join(" ") || "none asked");
    const ids = Object.values(lists).sort((a, b) => b.length - a.length)[0] ?? [];
    this.fact("api.commands_count", ids.length);
    for (let i = 0; i < ids.length; i += 40) this.fact(`api.commands[${i}]`, ids.slice(i, i + 40).join(" "));
    const related = ids.filter((c) => /format|export|save|open|import|place|layer|flatten|crop|resize|canvas|history|undo/i.test(c));
    this.fact("api.commands.related", related.slice(0, 120).join(" ") || "none");

    // What a state looks like: the editor's own inspect and its UI state, each its own way.
    const inspectDoc = async (): Promise<any> => (has("docInspect") ? within(Promise.resolve(ed.docInspect()), 25_000, "docInspect") : has("request") ? call("ui.state") : Promise.reject(new Error("no docInspect and no request")));
    const stateJson = async (): Promise<string> => {
      const parts: Record<string, unknown> = {};
      if (has("docInspect")) parts.doc = await within(Promise.resolve(ed.docInspect()), 25_000, "docInspect").catch((e: unknown) => `ERROR ${errText(e)}`);
      if (has("request")) parts.ui = await call("ui.state").catch((e: unknown) => `ERROR ${errText(e)}`);
      return json(parts, 20000);
    };
    await this.guard("api.inspect", async () => {
      const x = await inspectDoc().catch((e: unknown) => `ERROR ${errText(e)}`);
      this.fact("api.inspect_keys", typeof x === "string" ? x.slice(0, 200) : keysOf(x).join(","));
      this.fact("api.inspect", json(x, 500));
    });
    if (has("inspect")) await this.guard("api.inspect_alias", async () => this.fact("api.uiinspect_keys", keysOf(await within(Promise.resolve(ed.inspect()), 25_000, "inspect")).join(",")));
    for (const m of ["document.formats", "file.formats", "file.supportedFormats", "app.formats"]) {
      await this.guard(`api.formats.${m}`, async () => { try { this.fact(`api.formats.${m}`, json(await within(has("request") ? ed.request(m) : Promise.reject(new Error("no request")), 6_000, m), 700)); } catch (e) { this.fact(`api.formats.${m}`, `ERROR ${errText(e)}`); } });
    }
    await this.guard("api.formatOptions", async () => { try { this.fact("api.formatOptions", json(await exec("file.formatOptions", {}, 10_000), 700)); } catch (e) { this.fact("api.formatOptions", `ERROR ${errText(e)}`); } });

    // A picture.
    await this.guard("picture", async () => {
      const tries: [string, () => Promise<any>][] = [
        ["screenshot", () => has("screenshot") ? within(Promise.resolve(ed.screenshot()), 30_000, "screenshot") : Promise.reject(new Error("no screenshot()"))],
        ["ui.screenshot", () => call("ui.screenshot")],
        ["ui.render", () => call("ui.render")],
      ];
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

    // Open: the document the step generated, through `openFile` when there is one, else `<app>:open` on the canvas found by its id.
    const openAny = async (name: string, bytes: Uint8Array): Promise<string> => {
      if (has("openFile")) return `openFile -> ${json(await within(Promise.resolve(ed.openFile(name, bytes)), 30_000, "openFile"), 160)}`;
      (doc.getElementById(canvasId) ?? firstCanvas).dispatchEvent(new CustomEvent(`${id}:open`, { detail: { name, bytes } }));
      return `${id}:open event on the canvas`;
    };
    const beforeState = await this.guard("open.before", stateJson);
    await sleep(300);
    const noisy = (await this.guard("open.before2", stateJson)) !== beforeState;
    const bytes = b64ToBytes(o.open.b64);
    const live = doc.getElementById(canvasId);
    this.fact("open.canvas", live === null ? "NO CANVAS BY ID" : live === firstCanvas ? "the first canvas (not replaced)" : "a REPLACEMENT canvas (the editor cloned it)");
    this.fact("open.route", await this.guard("open.call", () => openAny(o.open.name, bytes)) ?? "failed");
    const waitShown = async (): Promise<string | undefined> => {
      let after: string | undefined;
      const end = performance.now() + 20_000;
      do {
        await sleep(1000);
        after = await this.guard("open.after", stateJson);
      } while (performance.now() < end && !/probe/i.test(after ?? "") && after === beforeState);
      return after;
    };
    let afterState = await waitShown();
    if (!/probe/i.test(afterState ?? "") && afterState === beforeState && has("openFile")) {
      // The other door: the page-host event.
      this.fact("open.second_route", `${id}:open event on the canvas (openFile showed nothing)`);
      (doc.getElementById(canvasId) ?? firstCanvas).dispatchEvent(new CustomEvent(`${id}:open`, { detail: { name: o.open.name, bytes } }));
      afterState = await waitShown();
    }
    const mark = /probe/i.test(afterState ?? "");
    r.docShown = mark || (!noisy && afterState !== undefined && afterState !== beforeState);
    this.fact("open.shown", `name_or_mark_in_state=${mark} state_changed=${afterState !== beforeState} state_noisy_without_us=${noisy} dirty_events=[${seen.dirty.join(",")}]`);
    this.fact("open.state_after", (afterState ?? "").slice(0, 700));
    this.fact("open.summary", summarize(await inspectDoc().catch((e: unknown) => `ERROR ${errText(e)}`)));

    // Edit: one command picked at run time from the editor's own list.
    const edit = pick(ids, [/invert/i, /(flip|mirror).*(horiz)/i, /^(image|filter|adjust)\.(brightness|contrast|blur|sharpen)/i, /rotate.*(cw|right|90)/i, /rotate/i, /(brightness|contrast|blur)/i, /^layer\.(new|add)/i, /^(shape|draw)\.(rect|ellipse)/i]);
    this.fact("edit.chosen", edit ?? "none (no command of the list matched)");
    if (edit !== undefined) {
      const dirtyBefore = seen.dirty.length;
      const variants: unknown[] = [{}, { amount: 20 }, { value: 20 }, { x: 20, y: 20, width: 30, height: 20 }];
      let changed = false;
      const val: Record<string, unknown> = { x: 20, y: 20, left: 20, top: 20, width: 30, height: 20, w: 30, h: 20, amount: 20, value: 20, radius: 3, angle: 90, degrees: 90, percent: 20, strength: 0.5, name: "probe layer" };
      const mapped = (err: string): Record<string, unknown> | undefined => {
        const m = /the command takes: ([^;.]*)/.exec(err);
        if (m === null) return undefined;
        const out: Record<string, unknown> = {};
        for (const n of m[1]!.split(",").map((x) => x.trim())) if (n in val) out[n] = val[n];
        return Object.keys(out).length > 0 ? out : undefined;
      };
      for (let vi = 0; vi < variants.length; vi++) {
        const v = variants[vi];
        const pre = await this.guard("edit.before", stateJson);
        try {
          const res = await exec(edit, v, 25_000);
          await sleep(800);
          const post = await this.guard("edit.after", stateJson);
          changed = post !== pre || seen.dirty.length > dirtyBefore;
          this.fact("edit.try", `${edit} ${json(v, 100)} -> ${json(res, 200)} state_changed=${post !== pre} dirty_events_now=[${seen.dirty.join(",")}]`);
        } catch (e) {
          this.fact("edit.try", `${edit} ${json(v, 100)} -> ERROR ${errText(e)}`);
          const next = mapped(errText(e));
          if (next !== undefined && !variants.some((x) => json(x) === json(next))) variants.push(next);
        }
        if (changed) break;
      }
      r.edited = changed;
    }

    // Save: the primary row's save (PNG, the format that was opened), then the file types.
    const saveUtil = this.saveTools(ed, exec, seen, has);
    await this.#savePrimary(saveUtil, seen, r);
    if (o.formats === false) this.fact("fmt", "not run in this pass (the first pass runs the file-type matrix)");
    else await this.#formats(ed, exec, saveUtil, openAny, inspectDoc, ids, o, bytes, has);
    this.#tail(r, net, seen);
  }

  /** The saving doors: where a save lands (`files()` + `readFile` while captured, or the editor's own save event), and how to read it. */
  saveTools(ed: any, exec: (cmd: string, params?: unknown, ms?: number) => Promise<any>, seen: { saves: { name: string; bytes: Uint8Array; saveAs: unknown }[]; dirty: string[] }, has: (n: string) => boolean) {
    const files = async (): Promise<string[]> => {
      if (!has("files")) return [];
      const list: any = await within(Promise.resolve(ed.files()), 15_000, "files()");
      return Array.isArray(list) ? list.map((f: any) => (typeof f === "string" ? f : f?.name ?? f?.path ?? "")).filter(Boolean) : [];
    };
    const read = async (n: string): Promise<Uint8Array | undefined> => {
      if (!has("readFile")) return undefined;
      return toBytes(await within(Promise.resolve(ed.readFile(n)), 15_000, "readFile"));
    };
    /** One save attempt: the command, then whatever the editor handed back (a captured file, else a save event). */
    const attempt = async (cmd: string, params: Record<string, unknown>): Promise<{ answer: string; bytes?: Uint8Array; where?: string }> => {
      const nSaves = seen.saves.length;
      const known = new Set(await files().catch(() => [] as string[]));
      let answer: string;
      try { answer = json(await exec(cmd, params, 30_000), 220); } catch (e) { return { answer: `ERROR ${errText(e)}` }; }
      await sleep(1000);
      const want = String(params.path ?? "");
      const names = await files().catch(() => [] as string[]);
      const hit = names.find((n) => n === want) ?? names.find((n) => !known.has(n));
      if (hit !== undefined) {
        const b = await read(hit).catch(() => undefined);
        if (b !== undefined) return { answer, bytes: b, where: `readFile(${hit})` };
      }
      if (seen.saves.length > nSaves) { const s = seen.saves[seen.saves.length - 1]!; return { answer, bytes: s.bytes, where: `save event ${s.name} saveAs=${String(s.saveAs)}` }; }
      return { answer: `${answer} (no file in files()=[${names.slice(0, 6).join(",")}] and no save event)` };
    };
    return { files, read, attempt, capture: (on: boolean) => { if (has("captureDownloads")) ed.captureDownloads(on); } };
  }

  async #savePrimary(t: SaveTools, seen: { saves: { name: string; bytes: Uint8Array; saveAs: unknown }[]; dirty: string[] }, r: Record<string, unknown>): Promise<void> {
    await this.guard("save", async () => {
      t.capture(true);
      const tries: [string, Record<string, unknown>][] = [["file.saveAs", { path: "probe-out.png" }], ["file.saveAs", { path: "probe-out.png", png: {} }], ["file.save", {}], ["file.saveCopy", { path: "probe-copy.png" }], ["document.export", { path: "probe-export.png", format: "png" }], ["file.export", { path: "probe-export.png" }], ["file.exportAs", { path: "probe-export.png" }]];
      for (const [cmd, params] of tries) {
        const a = await t.attempt(cmd, params);
        const magic = a.bytes === undefined ? "" : magicOf(a.bytes);
        this.fact("save.try", `${cmd} ${json(params, 80)} -> ${a.answer}${a.bytes ? ` | ${a.where}: size=${a.bytes.length} magic=${JSON.stringify(ascii(a.bytes, 16))} format=${magic || "unknown"}` : ""}`);
        if (a.bytes !== undefined && magic !== "") { r.saveOk = true; r.saveRoute = `${cmd} + ${a.where}`; r.saveBytes = a.bytes.length; r.saveFormat = magic; break; }
      }
      if (r.saveOk !== true) {
        // Capture off: the editor's own save event.
        t.capture(false);
        seen.saves.length = 0;
        const a = await t.attempt("file.saveAs", { path: "probe-event.png" });
        this.fact("save.event_route", `${a.answer}${a.bytes ? ` | ${a.where}: size=${a.bytes.length} format=${magicOf(a.bytes) || "unknown"}` : ""}`);
        if (a.bytes !== undefined && magicOf(a.bytes) !== "") { r.saveOk = true; r.saveRoute = `file.saveAs with capture off + ${a.where}`; r.saveBytes = a.bytes.length; r.saveFormat = magicOf(a.bytes); }
      }
      this.fact("save.dirty_events", `[${seen.dirty.join(",")}]`);
    });
  }

  /** The file types: each sample opened and saved back as its own type (pixels and layers compared), then each type the editor is asked to write. Facts only. */
  async #formats(ed: any, exec: (cmd: string, params?: unknown, ms?: number) => Promise<any>, t: SaveTools, openAny: (name: string, bytes: Uint8Array) => Promise<string>, inspectDoc: () => Promise<any>, ids: string[], o: RunOptions, png: Uint8Array, has: (n: string) => boolean): Promise<void> {
    const deadline = performance.now() + 5 * 60_000;
    const left = () => deadline - performance.now() > 20_000;
    t.capture(true);
    const pixels = async (b: Uint8Array): Promise<{ w: number; h: number; px: Uint8ClampedArray } | undefined> => {
      try {
        const bmp = await createImageBitmap(new Blob([b as BlobPart]));
        if (bmp.width * bmp.height > 4_000_000) return undefined;
        const c = document.createElement("canvas");
        c.width = bmp.width; c.height = bmp.height;
        const g = c.getContext("2d", { willReadFrequently: true })!;
        g.drawImage(bmp, 0, 0);
        return { w: bmp.width, h: bmp.height, px: g.getImageData(0, 0, bmp.width, bmp.height).data };
      } catch { return undefined; }
    };
    const compare = (a: { w: number; h: number; px: Uint8ClampedArray } | undefined, b: { w: number; h: number; px: Uint8ClampedArray } | undefined): string => {
      if (a === undefined) return "source not decodable here";
      if (b === undefined) return "saved file not decodable here (not an image the browser reads)";
      if (a.w !== b.w || a.h !== b.h) return `SIZE differs ${a.w}x${a.h} -> ${b.w}x${b.h}`;
      let max = 0; let diff = 0; let alphaDiff = 0;
      for (let i = 0; i < a.px.length; i += 4) {
        let d = 0;
        for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(a.px[i + k]! - b.px[i + k]!));
        if (d > 0) diff++;
        if (a.px[i + 3] !== b.px[i + 3]) alphaDiff++;
        max = Math.max(max, d);
      }
      return diff === 0 ? `identical (${a.w}x${a.h})` : `differs: ${diff}/${a.w * a.h} pixels, max channel diff ${max}, alpha differs in ${alphaDiff}`;
    };
    const canvasBlob = async (type: string): Promise<Uint8Array | undefined> => {
      try {
        const bmp = await createImageBitmap(new Blob([png as BlobPart]));
        const c = document.createElement("canvas");
        c.width = bmp.width; c.height = bmp.height;
        c.getContext("2d")!.drawImage(bmp, 0, 0);
        const blob: Blob | null = await new Promise((res) => c.toBlob(res, type, 0.92));
        return blob ? new Uint8Array(await blob.arrayBuffer()) : undefined;
      } catch { return undefined; }
    };
    const samples: { ext: string; name: string; bytes: Uint8Array }[] = [{ ext: "png", name: "sample.png", bytes: png }];
    for (const [ext, type] of [["jpg", "image/jpeg"], ["webp", "image/webp"]] as const) {
      const b = await canvasBlob(type);
      if (b !== undefined && magicOf(b) !== "" && magicOf(b) !== "png") samples.push({ ext, name: `sample.${ext}`, bytes: b });
      else this.fact(`fmt.${ext}.sample`, "the browser cannot make one here");
    }
    for (const s of o.samples ?? []) samples.push({ ext: s.name.replace(/^.*\./, "").toLowerCase(), name: s.name, bytes: b64ToBytes(s.b64) });
    const srcPx = await pixels(png);
    const keyOf = (ext: string): string => (ext === "jpg" ? "jpeg" : ext === "tif" ? "tiff" : ext);
    const saveAs = async (name: string, ext: string): Promise<{ answer: string; bytes?: Uint8Array; where?: string }> => {
      let last: { answer: string; bytes?: Uint8Array; where?: string } = { answer: "not tried" };
      for (const params of [{ path: name }, { path: name, [keyOf(ext)]: {} }] as Record<string, unknown>[]) {
        last = await t.attempt("file.saveAs", params);
        if (last.bytes !== undefined) return last;
      }
      return last;
    };

    // Each sample: opened, then saved back as its own type.
    for (const s of samples) {
      if (!left()) { this.fact(`fmt.${s.ext}.inplace`, "NOT MEASURED: out of time"); continue; }
      await this.guard(`fmt.${s.ext}`, async () => {
        this.fact(`fmt.${s.ext}.sample`, `${s.name} bytes=${s.bytes.length} magic=${JSON.stringify(ascii(s.bytes, 8))} format=${magicOf(s.bytes) || "unknown"}`);
        let opened = "";
        try { opened = await openAny(s.name, s.bytes); } catch (e) { this.fact(`fmt.${s.ext}.open`, `ERROR ${errText(e)}`); return; }
        await sleep(2500);
        const sum = summarize(await inspectDoc().catch((e: unknown) => `ERROR ${errText(e)}`));
        this.fact(`fmt.${s.ext}.open`, `${opened} | ${sum}`);
        const out = await saveAs(`out-${s.ext}.${s.ext}`, s.ext);
        this.fact(`fmt.${s.ext}.save_same_type`, `${out.answer}${out.bytes ? ` | ${out.where}: size=${out.bytes.length} format=${magicOf(out.bytes) || "unknown"}` : ""}`);
        if (out.bytes === undefined) { this.fact(`fmt.${s.ext}.inplace`, "no: the editor wrote no file of this type"); return; }
        const cmp = compare(await pixels(s.bytes), await pixels(out.bytes));
        this.fact(`fmt.${s.ext}.pixels_source_vs_saved`, cmp);
        let after = "";
        try { await openAny(`re-${s.ext}.${s.ext}`, out.bytes); await sleep(2500); after = summarize(await inspectDoc().catch((e: unknown) => `ERROR ${errText(e)}`)); } catch (e) { after = `ERROR ${errText(e)}`; }
        this.fact(`fmt.${s.ext}.reopened_saved`, after);
        this.fact(`fmt.${s.ext}.inplace`, `${magicOf(out.bytes) === magicOf(s.bytes) ? "same type written back" : `DIFFERENT type written (${magicOf(out.bytes) || "unknown"})`}; pixels ${cmp.startsWith("identical") ? "identical" : cmp}`);
      });
    }

    // Each type the editor is asked to write, from a document with a second layer when the editor can add one.
    if (!left()) { this.fact("fmt.export", "NOT MEASURED: out of time"); return; }
    await this.guard("fmt.export", async () => {
      await openAny("layers.png", png);
      await sleep(2500);
      const before = summarize(await inspectDoc().catch((e: unknown) => `ERROR ${errText(e)}`));
      const addLayer = pick(ids, [/^layer\.new$/, /^layer\.add$/, /^layer\.(create|newLayer)/i, /layer.*(new|add|create)/i]);
      let layered = "none";
      if (addLayer !== undefined) {
        try { await exec(addLayer, {}, 20_000); await sleep(1500); layered = `${addLayer} ran`; } catch (e) { layered = `${addLayer} ERROR ${errText(e)}`; }
      }
      const withLayers = summarize(await inspectDoc().catch((e: unknown) => `ERROR ${errText(e)}`));
      this.fact("fmt.export.document", `opened: ${before} | added layer: ${layered} | now: ${withLayers}`);
      for (const ext of ["png", "jpg", "webp", "bmp", "tiff", "gif", "psd", "ora", "xcf", "svg", "pdf", "avif", "heic", "ico", "tga", "exr", "hdr", "jxl", "photocraft", "pcraft"]) {
        if (!left()) { this.fact(`fmt.export.${ext}`, "NOT MEASURED: out of time"); continue; }
        await this.guard(`fmt.export.${ext}`, async () => {
          const out = await saveAs(`layers-out.${ext}`, ext);
          if (out.bytes === undefined) { this.fact(`fmt.export.${ext}`, `not written: ${out.answer}`); return; }
          const magic = magicOf(out.bytes);
          const cmp = await pixels(out.bytes).then((p) => compare(srcPx, p));
          let reopened = "";
          try { const how = await openAny(`re-layers.${ext}`, out.bytes); await sleep(2500); reopened = `${how} | ${summarize(await inspectDoc().catch((e: unknown) => `ERROR ${errText(e)}`))}`; } catch (e) { reopened = `ERROR ${errText(e)}`; }
          this.fact(`fmt.export.${ext}`, `written size=${out.bytes.length} magic=${JSON.stringify(ascii(out.bytes, 8))} format=${magic || "unknown"} | pixels vs source: ${cmp} | reopened: ${reopened}`);
        });
      }
    });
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
