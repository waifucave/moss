// The effectcraft probe: EffectCraft's web build started in this document in its "page host mode" (a canvas of ours, `data-host="page"`, its
// events heard on the window in the capture phase), and what it can do printed as facts. The editor's API is not known beforehand: it is
// looked for (window.<id>, the canvas, any window property named like the editor), and every door the family's other editors have is tried
// (`execute` / `commands()` / `docInspect()` / `openFile()` / `captureDownloads()` / `files()` / `readFile()`, and `request("ui.*")`).
// Everything is bounded and every fact is its own try: a step that fails says so (`<fact>=ERROR: why`) and the rest goes on. The acceptance
// step (scripts/acceptance/effectcraft-probe-step.ts) starts a pass with `run(options)`, reads `snapshot(from)` every few seconds and prints
// each new line, so a hang still leaves what came before it. Loosely typed on purpose: it only reads what the editor hands back.
/* eslint-disable @typescript-eslint/no-explicit-any */

export interface AppCfg {
  /** The editor's own id: its global (`window.<id>`) and its events' prefix (`<id>:ready`). */
  id: "effectcraft";
  kind: "eff";
  /** The manifest's download name. */
  download: string;
  canvasId: string;
}

export const APPS: Record<"eff", AppCfg> = {
  eff: { id: "effectcraft", kind: "eff", download: "effectcraft", canvasId: "effectcraft_canvas" },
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
  /** The motion graphics editor's matrix (load time, memory, a clip imported, a project saved, reopened and compared, one export). */
  effect?: boolean;
  /** `?webgl`: force the WebGL2 backend (the editor's own flag for a window with no WebGPU adapter). */
  webgl?: boolean;
  /** Only the start facts, a still and one GIF (a pass without the shim, to see what breaks). */
  light?: boolean;
  /** A test clip the step made on the runner (ffmpeg), as base64, and its name and tool. */
  clip?: { name: string; b64: string; tool: string };
  /** A project saved by an earlier pass, opened in this fresh document (its media are not here). */
  reopen?: { name: string; b64: string };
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


export interface Px { w: number; h: number; px: Uint8ClampedArray }

/** The pixels of an image file the browser can decode (a 2D canvas read-back: straight RGBA, with the usual rounding of partly transparent pixels). */
export async function pixelsOf(b: Uint8Array): Promise<Px | undefined> {
  try {
    const bmp = await createImageBitmap(new Blob([b as BlobPart]), { colorSpaceConversion: "none" });
    if (bmp.width * bmp.height > 4_000_000) return undefined;
    const c = document.createElement("canvas");
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(bmp, 0, 0);
    return { w: bmp.width, h: bmp.height, px: g.getImageData(0, 0, bmp.width, bmp.height).data };
  } catch { return undefined; }
}

/** Two pictures compared, opaque and partly transparent pixels apart (a read-back through a canvas rounds the colour of a pixel that is not opaque, so a difference there says little). */
export function comparePx(a: Px | undefined, b: Px | undefined): string {
  if (a === undefined) return "source not decodable here";
  if (b === undefined) return "saved file not decodable here (not an image the browser reads)";
  if (a.w !== b.w || a.h !== b.h) return `SIZE differs ${a.w}x${a.h} -> ${b.w}x${b.h}`;
  let opaque = 0, opaqueDiff = 0, opaqueMax = 0, soft = 0, softDiff = 0, softMax = 0, alphaDiff = 0;
  for (let i = 0; i < a.px.length; i += 4) {
    let d = 0;
    for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(a.px[i + k]! - b.px[i + k]!));
    const alpha = a.px[i + 3]!;
    const ad = Math.abs(alpha - b.px[i + 3]!);
    if (ad > 0) alphaDiff++;
    if (alpha === 255) { opaque++; if (d > 0) opaqueDiff++; opaqueMax = Math.max(opaqueMax, d); } else { soft++; if (d > 0) softDiff++; softMax = Math.max(softMax, d); }
  }
  return opaqueDiff === 0 && alphaDiff === 0 && softDiff === 0 ? `identical (${a.w}x${a.h})` : `opaque pixels: ${opaqueDiff}/${opaque} differ (max channel ${opaqueMax}); partly transparent: ${softDiff}/${soft} differ (max channel ${softMax}); alpha differs in ${alphaDiff}`;
}


/** The file names inside a ZIP (its central directory), or undefined when the bytes are no ZIP. */
export function zipNames(b: Uint8Array): string[] | undefined {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 70_000); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) return undefined;
  const n = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const out: string[] = [];
  for (let k = 0; k < n && at + 46 <= b.length; k++) {
    if (v.getUint32(at, true) !== 0x02014b50) return out;
    const nl = v.getUint16(at + 28, true), xl = v.getUint16(at + 30, true), cl = v.getUint16(at + 32, true);
    out.push(new TextDecoder().decode(b.subarray(at + 46, at + 46 + nl)));
    at += 46 + nl + xl + cl;
  }
  return out;
}

/** The layer pictures of an OpenRaster ZIP: its PNG entries other than the merged image and the thumbnail. */
export function oraLayerFiles(b: Uint8Array): string[] | undefined {
  return zipNames(b)?.filter((n) => /\.png$/i.test(n) && !/^(mergedimage\.png|thumbnail\/|Thumbnails\/)/i.test(n));
}

/** How many layers a PSD or PSB holds (the count in its layer information; negative means the first alpha is the merged result's), or undefined when it is none. */
export function psdLayerCount(b: Uint8Array): number | undefined {
  if (b.length < 34 || b[0] !== 0x38 || b[1] !== 0x42 || b[2] !== 0x50 || b[3] !== 0x53) return undefined;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const big = v.getUint16(4) === 2;
  let at = 26;
  at += 4 + v.getUint32(at);
  at += 4 + v.getUint32(at);
  if (at + 8 > b.length) return undefined;
  const sectionLen = big ? Number(v.getBigUint64(at)) : v.getUint32(at);
  at += big ? 8 : 4;
  if (sectionLen === 0) return 0;
  const infoLen = big ? Number(v.getBigUint64(at)) : v.getUint32(at);
  at += big ? 8 : 4;
  if (infoLen === 0 || at + 2 > b.length) return 0;
  return Math.abs(v.getInt16(at));
}


export interface TreeNode { path: string; type: string; props: Record<string, string> }

const SKIP_KEYS = new Set(["id", "children", "childCount", "uid", "absoluteBounds", "parent", "pageId", "key"]);
const rounded = (v: unknown): unknown => (typeof v === "number" ? Math.round(v * 100) / 100 : Array.isArray(v) ? v.map(rounded) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v as object).filter(([k]) => !SKIP_KEYS.has(k)).map(([k, x]) => [k, rounded(x)])) : v);

/** The layers of a document's inspect, in tree order: the pages first, each with its layers (ids and bounds' duplicates left out, numbers rounded to 2 places). */
export function treeNodes(x: unknown): TreeNode[] {
  const out: TreeNode[] = [];
  const walk = (n: any, path: string, isPage: boolean): void => {
    if (n === null || typeof n !== "object") return;
    const type = typeof n.type === "string" ? n.type : isPage ? "PAGE" : undefined;
    if (type !== undefined && out.length < 2000) {
      const props: Record<string, string> = {};
      for (const [k, v] of Object.entries(n)) {
        if (SKIP_KEYS.has(k) || v === undefined || v === null) continue;
        props[k] = clip(JSON.stringify(rounded(v)), 120);
      }
      out.push({ path, type, props });
    }
    const kids = Array.isArray(n.children) ? n.children : [];
    kids.forEach((c: any, i: number) => walk(c, `${path}/${i}`, false));
  };
  const root: any = x;
  const pages: any[] = Array.isArray(root?.pages) ? root.pages : [];
  pages.forEach((pg, i) => walk(pg, `p${i}`, true));
  if (pages.length === 0 && root !== null && typeof root === "object") walk(root, "root", false);
  return out;
}

/** Two layer lists compared in tree order: how many layers, how many unchanged, and which properties changed or were lost, with an example each. */
export function compareTrees(a: TreeNode[], b: TreeNode[]): { text: string; identical: boolean; same: number } {
  const n = Math.min(a.length, b.length);
  let same = 0, typeChanged = 0;
  const changed = new Map<string, { n: number; ex: string }>();
  const lost = new Map<string, number>();
  const gained = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const x = a[i]!, y = b[i]!;
    let diff = false;
    if (x.type !== y.type) { typeChanged++; diff = true; }
    for (const k of new Set([...Object.keys(x.props), ...Object.keys(y.props)])) {
      const u = x.props[k], v = y.props[k];
      if (u === v) continue;
      diff = true;
      if (u !== undefined && v === undefined) lost.set(k, (lost.get(k) ?? 0) + 1);
      else if (u === undefined && v !== undefined) gained.set(k, (gained.get(k) ?? 0) + 1);
      else { const c = changed.get(k) ?? { n: 0, ex: `${x.type} ${x.props.name ?? ""}: ${clip(u, 50)} -> ${clip(v, 50)}` }; c.n++; changed.set(k, c); }
    }
    if (!diff) same++;
  }
  const list = (m: Map<string, number>): string => [...m.entries()].map(([k, c]) => `${k}x${c}`).join(",") || "none";
  const text = `layers before=${a.length} after=${b.length} unchanged=${same}/${n}${a.length !== b.length ? ` (${Math.abs(a.length - b.length)} ${a.length > b.length ? "LOST" : "added"})` : ""}; type_changed=${typeChanged}; properties lost=[${list(lost)}] gained=[${list(gained)}] changed=[${[...changed.entries()].map(([k, c]) => `${k}x${c.n} e.g. ${c.ex}`).slice(0, 5).join(" | ") || "none"}]`;
  return { text, identical: a.length === b.length && same === n, same };
}

/** The first node of a command's answer that carries an id (`{id}`, `{ids:[…]}`, `{node:{id}}`), or undefined. */
export function idOf(res: any): number | string | undefined {
  const c = res?.id ?? res?.ids?.[0] ?? res?.node?.id ?? res?.result?.id;
  return typeof c === "number" || typeof c === "string" ? c : undefined;
}


/** A saved `.fcproj` (JSON) in a few numbers: schema, name, item counts by kind, the sequences' tracks and clips, and every media path it holds. */
export function fcprojFacts(bytes: Uint8Array): { ok: boolean; text: string; paths: string[]; clips: number; tracks: number; items: number } {
  let j: any;
  try { j = JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { return { ok: false, text: `not JSON (${errText(e)}) first=${JSON.stringify(ascii(bytes, 16))}`, paths: [], clips: 0, tracks: 0, items: 0 }; }
  const kinds = new Map<string, number>();
  const paths = new Set<string>();
  let clips = 0, tracks = 0;
  const arrays = new Map<string, number>();
  const clipSample: string[] = [];
  const walk = (v: any, key: string, depth: number): void => {
    if (depth > 40 || v === null || typeof v !== "object") {
      if (typeof v === "string" && /(^|_)(path|file|uri|url)$/i.test(key) && v.length < 400 && /[/\\]|\.[a-z0-9]{2,4}$/i.test(v)) paths.add(v);
      return;
    }
    if (Array.isArray(v)) {
      if (v.length > 0 && key !== "") arrays.set(key, (arrays.get(key) ?? 0) + v.length);
      if (/clip|track_?item/i.test(key) && clipSample.length < 3 && v[0] !== null && typeof v[0] === "object") clipSample.push(`${key}[0]=${clip(JSON.stringify(v[0]), 260)}`);
      if (/^tracks?$|^video_tracks$|^audio_tracks$/i.test(key)) tracks += v.length;
      if (/^clips?$|^track_?items?$|^items_on_track$|^video_clips$|^audio_clips$/i.test(key)) clips += v.length;
      v.forEach((x) => walk(x, key, depth + 1));
      return;
    }
    for (const [k, x] of Object.entries(v)) walk(x, k, depth + 1);
  };
  walk(j?.project ?? j, "", 0);
  const items = j?.project?.items && typeof j.project.items === "object" ? Object.values(j.project.items as Record<string, any>) : [];
  for (const it of items) { const k = typeof it === "object" && it !== null ? Object.keys(it as object)[0] ?? "?" : "?"; kinds.set(k, (kinds.get(k) ?? 0) + 1); }
  const sav = j?.project?.saved_media_paths;
  return {
    ok: true, paths: [...paths], clips, tracks, items: items.length,
    text: `format=${json(j?.format, 40)} schema=${json(j?.schema_version, 10)} name=${json(j?.project?.name, 60)} items=${items.length} by_kind={${[...kinds].map(([k, n]) => `${k}:${n}`).join(",")}} tracks=${tracks} clips=${clips} media_paths=[${[...paths].slice(0, 6).join(" | ")}] saved_media_paths=${sav === undefined ? "absent" : json(sav, 200)} arrays={${[...arrays].slice(0, 14).map(([k, n]) => `${k}:${n}`).join(",")}} clip_samples=[${clipSample.join(" ; ")}]`,
  };
}

/** Where two projects differ, as paths (each with both values), `generator` and `view` aside (they carry the writer's version and the open tabs, not the edit). */
export function fcprojDiff(a: Uint8Array, b: Uint8Array, max = 8): { same: boolean; text: string } {
  let x: any, y: any;
  try { x = JSON.parse(new TextDecoder().decode(a)); y = JSON.parse(new TextDecoder().decode(b)); } catch (e) { return { same: false, text: `not both JSON (${errText(e)})` }; }
  delete x.generator; delete y.generator; delete x.view; delete y.view;
  const out: string[] = [];
  let n = 0;
  const walk = (p: any, q: any, path: string): void => {
    if (out.length >= max && n > max) { n++; return; }
    if (JSON.stringify(p) === JSON.stringify(q)) return;
    if (p !== null && q !== null && typeof p === "object" && typeof q === "object" && Array.isArray(p) === Array.isArray(q)) {
      for (const k of new Set([...Object.keys(p), ...Object.keys(q)])) walk(p[k], q[k], `${path}/${k}`);
      return;
    }
    n++;
    if (out.length < max) out.push(`${path || "/"}: ${clip(JSON.stringify(p), 60)} -> ${clip(JSON.stringify(q), 60)}`);
  };
  walk(x, y, "");
  return { same: n === 0, text: n === 0 ? "identical (everything but generator and view)" : `${n} difference(s): ${out.join(" ; ")}` };
}

/** The saving doors, built once the editor's API is known. */
interface SaveTools {
  files(): Promise<string[]>;
  read(name: string): Promise<Uint8Array | undefined>;
  attempt(cmd: string, params: Record<string, unknown>): Promise<{ answer: string; bytes?: Uint8Array; where?: string; name?: string }>;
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
  if (w.__effProbe === undefined) w.__effProbe = { nonce: Math.random().toString(36).slice(2, 8), bornAt: Date.now(), apps: {}, started: {} };
  return w.__effProbe;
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
  canvasId = "effectcraft_canvas";
  /** What the editor's file picker, download link and file dialogs were asked (see the interceptors in `#run`), and files queued for its next picker. */
  cap: { downloads: { name: string; type: string; bytes: Uint8Array }[]; pickers: string[]; queue: File[] } = { downloads: [], pickers: [], queue: [] };
  /** A photograph of the window the probe asks the step for (the page of an editor with no API shows only in pixels), and the answers. */
  want = "";
  shots: Record<string, string> = {};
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
    return JSON.stringify({ app: this.cfg.kind, want: this.want, state: this.state, nonce: docRecord().nonce, done: this.done, n: this.lines.length, lines: this.lines.slice(from), result: this.done ? this.result : undefined, error: this.error });
  }

  /** Blocks this page's thread for `ms`: the step reads the process table around it, and the renderer that spent the time is the page's own. */
  spin(ms: number): string {
    const t = performance.now();
    while (performance.now() - t < ms) { /* busy on purpose */ }
    return "ok";
  }

  /** The step's answer to a photograph asked for with `shot`. */
  gotShot(label: string, text: string): void {
    this.shots[label] = text;
  }

  /** Asks the step for a photograph of the window and waits (up to 25 s) for its summary: `{"text": …, "changed": <pixels that differ from the last photograph>}`. */
  async shot(label: string): Promise<{ text: string; changed: number }> {
    this.want = label;
    const got = await waitFor(`shot ${label}`, 25_000, () => this.shots[label] !== undefined);
    this.want = "";
    if (!got) return { text: "no answer from the step in 25 s", changed: -1 };
    try {
      const x = JSON.parse(this.shots[label]!) as { text: string; changed: number };
      return x;
    } catch {
      return { text: this.shots[label]!, changed: -1 };
    }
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
    this.fact("document.isolation", `crossOriginIsolated=${String((window as any).crossOriginIsolated)} SharedArrayBuffer=${typeof (window as any).SharedArrayBuffer} (the manifest's client.isolated asks the app for isolation)`);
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
        const refused = out.filter((x) => !/:20[06]/.test(x));
        this.fact("files.refused_by_the_layers_server", refused.length === 0 ? "none (every file asked for was served)" : `${refused.length} of ${out.length}: ${refused.map((x) => x.replace(/\(.*$/, "")).join(" ")} (a refused file is one a page's relative fetch cannot get from the download)`);
      });
    }
    if (glue === undefined || wasm === undefined) throw new Error("no glue or wasm name: neither the host half nor the step found them");

    // The editor's events, on the window in the capture phase (it sees an event sent to the canvas, the document or itself) (a canvas it replaces takes its own listeners with it).
    const seen: { ready: number; readyAt?: number; failed: string[]; saveIds: string[]; dirty: string[]; saves: { name: string; bytes: Uint8Array; saveAs: unknown }[]; readyOnCanvas: boolean } = { ready: 0, failed: [], saveIds: [], dirty: [], saves: [], readyOnCanvas: false };
    const t00 = performance.now();
    const at = () => Math.round(performance.now() - t00);
    const hear = (type: string, fn: (d: any) => void) => window.addEventListener(`${id}:${type}`, (e: Event) => fn((e as CustomEvent).detail), true);
    hear("ready", () => { seen.ready++; seen.readyAt ??= performance.now(); });
    hear("failed", (d) => { seen.failed.push(clip(`${d?.id !== undefined ? `id=${d.id} ` : ""}${d?.error ?? d ?? "failed"}`, 200)); });
    hear("dirty", (d) => { seen.dirty.push(`${d?.dirty === true}@${at()}`); });
    hear("save", (d) => {
      const raw = d?.bytes;
      const bytes = toBytes(raw) ?? new Uint8Array();
      seen.saves.push({ name: String(d?.name ?? "untitled"), bytes, saveAs: d?.saveAs });
      seen.saveIds.push(d?.id === undefined ? "" : String(d.id));
    });

    // URL resolution: loggers (and, only when asked, the shim) before the editor starts.
    const net: { workers: any[]; fetches: any[]; shimmed: number } = { workers: [], fetches: [], shimmed: 0 };
    const isRel = (s: string) => !/^[a-z][a-z0-9+.-]*:/i.test(s) && !s.startsWith("/");
    // A URL the editor already resolved against the document (`new URL("worker.js", location.href)`): a file in the document's own top folder, moved to the download.
    const sameDoc = (s: string): string | undefined => { try { const u = new URL(s, location.href); if (u.protocol === location.protocol && u.host === location.host && !u.pathname.startsWith("/_x/") && u.pathname.split("/").length === 2) return new URL(u.pathname.slice(1) + u.search, new URL(this.base!, location.href).href).href; } catch { /* not a URL */ } return undefined; };
    const w = window as any;
    const dispatched: string[] = [];
    (net as any).dispatched = dispatched;
    if (!w.__effProbeWrapped) {
      w.__effProbeWrapped = true;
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
            // A file the layer's server refuses by its type (a .txt, a .part-aa) is asked of the host half's own read: text as text, bytes as base64 (the host's read stops at its size cap, which is the fact).
            if (/\.(txt|part-[a-z]+)$/i.test(s.split(/[?#]/)[0]!)) {
              const rel = s.split(/[?#]/)[0]!.replace(/^(?:\.{0,2}\/)+/, "");
              const p0 = (async (): Promise<Response> => {
                const first: Response = await origFetch.call(w, arg, init);
                rec.status = first.status;
                if (first.ok) return first;
                try {
                  const asText = /\.txt$/i.test(rel);
                  const x: any = await within(api.host.call("read", { name: cfg.download, path: rel, ...(asText ? { utf8: true } : {}) }), 60_000, `host read ${rel}`);
                  rec.hostRead = `ok size=${x.size}`;
                  return new Response(asText ? x.utf8 : (b64ToBytes(x.b64) as BlobPart), { status: 200 });
                } catch (e) {
                  rec.hostRead = `ERROR ${errText(e)}`;
                  return first;
                }
              })();
              if (net.fetches.length < 400) net.fetches.push(rec);
              return p0;
            }
          }
        } else rec.url = String(input?.url ?? input);
        const p = origFetch.call(this ?? w, arg, init);
        p.then((res: Response) => { rec.status = res.status; }, (e: unknown) => { rec.error = errText(e); });
        if (net.fetches.length < 400) net.fetches.push(rec);
        return p;
      };
      if (o.shim === true && typeof w.AudioWorklet === "function") {
        // The audio worklet is loaded by a relative URL against the document: with the shim it resolves against the download.
        const orig = w.AudioWorklet.prototype.addModule;
        w.AudioWorklet.prototype.addModule = function (this: unknown, url: any, opts?: any) {
          const sUrl = String(url);
          const to = isRel(sUrl) ? new URL(sUrl, base).href : sameDoc(sUrl) ?? sUrl;
          net.shimmed += to === sUrl ? 0 : 1;
          return orig.call(this, to, opts);
        };
      }
      const OrigWorker = w.Worker;
      w.Worker = new Proxy(OrigWorker, {
        construct(target: any, args: any[], newTarget: any): object {
          const rec: any = { url: clip(String(args[0]), 200), relative: typeof args[0] === "string" ? isRel(args[0]) : false };
          let a = args;
          if (o.shim === true && (typeof args[0] === "string" || args[0] instanceof URL) && (isRel(String(args[0])) || sameDoc(String(args[0])) !== undefined)) {
            a = [isRel(String(args[0])) ? new URL(String(args[0]), base).href : sameDoc(String(args[0]))!, ...args.slice(1)];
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

    if (o.webgl === true) {
      u.searchParams.set("webgl", "");
      history.replaceState(history.state, "", `${u.pathname}${u.search}${u.hash}`);
      this.fact("control.webgl", `?webgl added; query_keys=[${[...new URL(location.href).searchParams.keys()].join(",")}]`);
    }

    // Canvas and start-up. What the browser's resource timing holds from here on is the editor's own doing (the checks above are ours).
    this.#mark = performance.now();
    const stage = this.#stage();
    if (stage === null) throw new Error("the panel's stage isn't there");
    const canvasId = (fromHost?.canvases as string[] | undefined)?.map((c) => c.replace(/\[.*$/, "")).find((c) => c !== "" && c !== "(no id)") ?? o.canvasId ?? cfg.canvasId;
    this.canvasId = canvasId;
    this.fact("start.canvas_id", `${canvasId} (page's own canvases: ${(fromHost?.canvases as string[] | undefined)?.join(" ") ?? "none"})`);
    // The elements the editor's page has around its canvas: the boot module replaces the loading one with its failure message, the app removes it once it runs.
    const cap = this.cap;
    if (!w.__effIntercepts) {
      w.__effIntercepts = true;
      // The editor has no JS API: it opens through a file picker (an <input type=file> it clicks), saves as a blob download (an <a download> it clicks) and takes files dropped on its canvas.
      // The probe answers the picker with queued files and keeps the download's bytes; neither is passed on, so no dialog opens and nothing is written on the runner.
      const urls = new Map<string, Blob>();
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (obj: Blob | MediaSource): string => {
        const u = origCreate(obj);
        if (obj instanceof Blob) urls.set(u, obj);
        return u;
      };
      const origAClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement): void {
        const blob = urls.get(this.href);
        if (this.hasAttribute("download") && blob !== undefined) {
          const name = this.getAttribute("download") ?? "";
          void blob.arrayBuffer().then((ab) => { cap.downloads.push({ name, type: blob.type, bytes: new Uint8Array(ab) }); });
          return;
        }
        origAClick.call(this);
      };
      const origIClick = HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click = function (this: HTMLInputElement): void {
        if (this.type !== "file") { origIClick.call(this); return; }
        cap.pickers.push(`accept=${clip(this.accept, 80)} multiple=${this.multiple} queued=${cap.queue.length}`);
        const files = cap.queue.splice(0, this.multiple ? cap.queue.length : 1);
        if (files.length === 0) return;
        const dt = new DataTransfer();
        for (const f of files) dt.items.add(f);
        this.files = dt.files;
        this.dispatchEvent(new Event("input", { bubbles: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
      };
      for (const n of ["showOpenFilePicker", "showSaveFilePicker", "showDirectoryPicker"]) {
        if (typeof w[n] === "function") w[n] = (): Promise<never> => { cap.pickers.push(`${n} called`); return Promise.reject(new DOMException("not here", "AbortError")); };
      }
    }
    let canvas = doc.createElement("canvas");
    canvas.id = canvasId;
    canvas.setAttribute("data-host", "page");
    if (o.control === true) canvas.setAttribute("data-control", "");
    canvas.tabIndex = 0;
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
    canvas.addEventListener(`${id}:ready`, () => { seen.readyOnCanvas = true; });
    stage.append(canvas);
    const loading = doc.createElement("div");
    loading.id = "loading";
    loading.style.cssText = "position:absolute;inset:0;pointer-events:none;color:#aaa;font:12px system-ui";
    loading.innerHTML = "<p>Loading EffectCraft...</p>";
    const stopped = doc.createElement("div");
    stopped.id = "effectcraft_stopped";
    stopped.hidden = true;
    stopped.innerHTML = '<p><strong>EffectCraft stopped.</strong></p><p id="effectcraft_stopped_detail"></p>';
    stage.append(loading, stopped);
    const firstCanvas = canvas;
    await sleep(100);
    const t0 = performance.now();
    let started = false;
    const startState: { settled?: number; error?: string } = {};
    try {
      const mod: any = await within(api.downloads.import(cfg.download, glue), 90_000, "downloads.import");
      this.fact("start.import_ms", Math.round(performance.now() - t0));
      const wasmUrl = new URL(wasm, base).href;
      // EffectCraft's page (index.html) compiles the module once (the render workers get the same compiled module), builds `window.effectcraft` from the glue's exports, and calls `start(canvasId)`; this does the same.
      let module: WebAssembly.Module;
      const tc = performance.now();
      try { module = await within(WebAssembly.compileStreaming(fetch(wasmUrl)), 120_000, "compileStreaming"); this.fact("start.compile", `compileStreaming ok in ${Math.round(performance.now() - tc)} ms`); }
      catch (e) { this.fact("start.compile", `compileStreaming failed (${errText(e)}); compiled from bytes`); module = await within(fetch(wasmUrl).then((x) => x.arrayBuffer()).then((ab) => WebAssembly.compile(ab)), 120_000, "compile"); }
      w.effectcraftModule = module;
      w.effectcraftLoad = {};
      await within(mod.default({ module_or_path: module }), 120_000, "init");
      w.effectcraftLoad.wasmMs = performance.now() - t0;
      this.fact("start.init_ms", Math.round(performance.now() - t0));
      const ec: any = mod;
      const call = (m: string, p2?: unknown) => ec.request(m, p2 ?? {});
      w.effectcraft = {
        request: (m: string, p2?: unknown) => call(m, p2), execute: (c: string, p2?: unknown) => call("engine.execute", { command: c, params: p2 ?? {} }), commands: () => call("engine.commands"),
        inspect: () => call("ui.inspect"), screenshot: (p2?: unknown) => call("ui.screenshot", p2), renderFrame: (p2?: unknown) => call("render.frame", { base64: true, ...((p2 as object) ?? {}) }),
        files: () => ec.files(), readFile: (p2: string) => ec.readFile(p2),
        addFile: async (x: any, name?: string) => { const bytes = x instanceof Uint8Array ? x : new Uint8Array(await (typeof x === "string" ? (await fetch(x)).arrayBuffer() : x.arrayBuffer())); return ec.addFile(name ?? (typeof x === "string" ? x.split("/").pop() : x.name), bytes); },
        info: () => ({ ...ec.info(), crossOriginIsolated: self.crossOriginIsolated, webgpu: !!(navigator as any).gpu, load: w.effectcraftLoad }),
        saveToBrowser: (p2?: string) => ec.saveToBrowser(p2 ?? undefined), listStored: () => ec.listStored(), removeStored: (p2: string) => ec.removeStored(p2), flush: () => ec.flush(),
      };
      started = true;
      // `start(canvasId)` resolves once the app runs; there is no ready event, so what a poll can watch is measured (below).
      const ts = performance.now();
      startState.settled = undefined;
      void Promise.resolve(ec.start(canvasId)).then(() => { startState.settled = Math.round(performance.now() - t0); w.effectcraftLoad.readyMs = performance.now() - t0; this.fact("start.start_ms", `start("${canvasId}") resolved after ${Math.round(performance.now() - ts)} ms`); }, (e: unknown) => { startState.settled = -1; startState.error = errText(e); this.fact("start.start", `ERROR: ${errText(e)}`); });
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
    // EffectCraft has no ready event. What a poll can watch is timed instead: each signal's first moment true, from the start of the import of the glue.
    const polled: Record<string, number> = {};
    if (o.effect === true && started) {
      const tp = performance.now();
      let inspecting = false;
      const canvasEl = (): HTMLCanvasElement | null => doc.getElementById(canvasId) as HTMLCanvasElement | null;
      const mark = (k: string, cond: boolean): void => { if (cond && polled[k] === undefined) polled[k] = Math.round(performance.now() - t0); };
      while (performance.now() - tp < 120_000) {
        mark("start_promise_settled", startState.settled !== undefined);
        mark("effectcraftLoad.readyMs_set", w.effectcraftLoad?.readyMs !== undefined);
        mark("loading_note_removed", doc.getElementById("loading") === null);
        mark("canvas_resized_from_300x150", (canvasEl()?.width ?? 300) !== 300);
        mark("window.effectcraft_exists", typeof w.effectcraft === "object");
        if (polled.inspect_answers === undefined && !inspecting && typeof w.effectcraft?.inspect === "function") {
          inspecting = true;
          void Promise.race([w.effectcraft.inspect().then(() => true, () => false), sleep(1500).then(() => false)]).then((ok) => { inspecting = false; mark("ui_inspect_answers", ok === true); mark("inspect_answers", ok === true); });
        }
        if (polled.start_promise_settled !== undefined && polled.inspect_answers !== undefined) break;
        if (startState.settled === -1) break;
        await sleep(50);
      }
      this.fact("start.poll", `first moment each signal was true (ms from the glue's import): ${Object.entries(polled).map(([k, v]) => `${k}=${v}`).join(" ") || "none became true"}${startState.error ? ` | start() failed: ${startState.error}` : ""}`);
      this.fact("start.poll.never_true", ["start_promise_settled", "effectcraftLoad.readyMs_set", "loading_note_removed", "canvas_resized_from_300x150", "ui_inspect_answers"].filter((k) => polled[k] === undefined).join(" ") || "every signal turned true");
    }
    const readyEvent = o.effect === true ? false : started && (await waitFor("ready", o.control === true ? 30_000 : 10_000, () => seen.ready > 0 || seen.failed.length > 0)) && seen.ready > 0;
    // With ?control the editor installs window.<id> itself: it is waited for, whatever else says the editor is running.
    if (started && o.control === true) await waitFor("api", 60_000, () => findApi() !== undefined);
    // No ready event is documented for this build: it is running when its API appears, or when its page's loading note is gone (the app removes it) or its canvas has been sized.
    const isRunning = (): boolean => doc.getElementById("loading") === null || (doc.getElementById(canvasId) as HTMLCanvasElement | null)?.width !== 300 || (doc.getElementById(canvasId) as HTMLCanvasElement | null)?.height !== 150;
    // EffectCraft installs window.effectcraft before its runner starts: for it only the ready event says the app is running.
    const ready = o.effect === true ? (startState.settled ?? -1) > 0 && polled.inspect_answers !== undefined : readyEvent || findApi() !== undefined || (started && o.control !== true && (await waitFor("api", 60_000, () => findApi() !== undefined || isRunning())));
    this.fact("start.running", `loading_note_removed=${doc.getElementById("loading") === null} canvas=${(doc.getElementById(canvasId) as HTMLCanvasElement | null)?.width}x${(doc.getElementById(canvasId) as HTMLCanvasElement | null)?.height} api=${findApi() !== undefined}`);
    this.fact("start.page_notes", `loading=${JSON.stringify(clip(doc.getElementById("loading")?.textContent ?? "(gone)", 300))} stopped_hidden=${(doc.getElementById("effectcraft_stopped") as HTMLElement | null)?.hidden} detail=${JSON.stringify(clip(doc.getElementById("effectcraft_stopped_detail")?.textContent ?? "", 300))}`);
    r.readyEvent = readyEvent;
    r.ready = ready;
    this.fact("start.ready_from_import_start_ms", seen.readyAt === undefined ? "no ready event" : Math.round(seen.readyAt - t0));
    this.fact("start.ready_event", `${readyEvent} count=${seen.ready} (the editor's own ${id}:ready on the window in the capture phase)`);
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
      // No JS API (the web build documents none): what the editor does with a dropped file, a file picker and a download is looked at instead.
      if (ready) await this.guard("nobridge", () => this.#viaInterception(firstCanvas, canvasId, o, r, seen));
      else this.fact("nobridge", "NOT MEASURED: the editor never ran, so there is nothing to drop a file on");
      r.pickers = cap.pickers.length;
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

    if (o.effect === true) {
      await this.guard("eff", () => this.#effect(ed, exec, has, ids, seen, o, r, doc.getElementById(canvasId) ?? firstCanvas));
      this.#tail(r, net, seen);
      return;
    }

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
    await this.#savePrimary(saveUtil, seen, r, ids);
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
    const attempt = async (cmd: string, params: Record<string, unknown>): Promise<{ answer: string; bytes?: Uint8Array; where?: string; name?: string }> => {
      const nSaves = seen.saves.length;
      const known = new Set(await files().catch(() => [] as string[]));
      let answer: string;
      try {
        const res: any = await exec(cmd, params, 30_000);
        // A command with no path answers with the file itself as base64 `data` (the browser build has no file system): the bytes are taken from there.
        if (res !== null && typeof res === "object" && typeof res.data === "string" && res.data.length > 0) {
          const bytes = b64ToBytes(res.data);
          const shown = { ...res, data: `<base64 ${res.data.length} chars = ${bytes.length} bytes>` };
          return { answer: json(shown, 900), bytes, where: "the command's own answer (base64 data)", ...(typeof res.name === "string" ? { name: res.name } : {}) };
        }
        answer = json(res, 900);
      } catch (e) { return { answer: `ERROR ${errText(e)}` }; }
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

  async #savePrimary(t: SaveTools, seen: { saves: { name: string; bytes: Uint8Array; saveAs: unknown }[]; dirty: string[] }, r: Record<string, unknown>, ids: string[]): Promise<void> {
    await this.guard("save", async () => {
      t.capture(true);
      const tries: [string, Record<string, unknown>][] = [["file.saveAs", { path: "probe-out.png" }], ["file.saveAs", { path: "probe-out.png", png: {} }], ["file.save", {}], ["file.saveCopy", { path: "probe-copy.png" }], ["document.export", { path: "probe-export.png", format: "png" }], ["file.export", { path: "probe-export.png" }], ["file.exportAs", { path: "probe-export.png" }]];
      // The editor's own command ids for saving and exporting, when it lists any (the names above are the family's: an `unknown command` answer here says the name is wrong, not that the type is refused).
      for (const id of ids.filter((c) => /(^|[._-])(save|export)/i.test(c)).slice(0, 6)) tries.unshift([id, {}], [id, { path: "probe-out.png" }]);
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
    const srcPx = await pixelsOf(png);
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
        const cmp = comparePx(await pixelsOf(s.bytes), await pixelsOf(out.bytes));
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
      // Every type is written first and its bytes kept: reopening a file makes it the active document, which would change what the next type is written from.
      const written: { ext: string; bytes: Uint8Array }[] = [];
      for (const ext of ["png", "jpg", "webp", "bmp", "tiff", "gif", "psd", "ora", "xcf", "svg", "pdf", "avif", "heic", "ico", "tga", "exr", "hdr", "jxl", "pcraft", "effectcraft"]) {
        if (!left()) { this.fact(`fmt.export.${ext}`, "NOT MEASURED: out of time"); continue; }
        await this.guard(`fmt.export.${ext}`, async () => {
          const out = await saveAs(`layers-out.${ext}`, ext);
          if (out.bytes === undefined) { this.fact(`fmt.export.${ext}`, `not written: ${out.answer}`); return; }
          written.push({ ext, bytes: out.bytes });
          const cmp = await pixelsOf(out.bytes).then((p) => comparePx(srcPx, p));
          this.fact(`fmt.export.${ext}`, `written size=${out.bytes.length} magic=${JSON.stringify(ascii(out.bytes, 8))} format=${magicOf(out.bytes) || "unknown"} | pixels vs source: ${cmp}`);
        });
      }
      for (const w of written) {
        if (!left()) { this.fact(`fmt.reopen.${w.ext}`, "NOT MEASURED: out of time"); continue; }
        await this.guard(`fmt.reopen.${w.ext}`, async () => {
          const how = await openAny(`re-layers.${w.ext}`, w.bytes);
          await sleep(2500);
          this.fact(`fmt.reopen.${w.ext}`, `${how} | ${summarize(await inspectDoc().catch((e: unknown) => `ERROR ${errText(e)}`))} (layers before the writes: ${withLayers.replace(/ raw=.*$/, "")})`);
        });
      }
    });
  }



  /** EffectCraft's matrix: load time and memory, the project that opens, saved to browser storage, reopened and compared, and the renders that work in the browser. */
  async #effect(ed: any, exec: (cmd: string, params?: unknown, ms?: number) => Promise<any>, has: (n: string) => boolean, ids: string[], seen: { saves: { name: string; bytes: Uint8Array; saveAs: unknown }[]; saveIds: string[]; failed: string[]; dirty: string[] }, o: RunOptions, r: Record<string, unknown>, _canvas: HTMLElement): Promise<void> {
    const f = (k: string, v: unknown): void => this.fact(`eff.${k}`, v);
    const mem = async (label: string): Promise<void> => {
      const pm = (performance as any).memory;
      f(`memory.${label}.page`, pm ? `performance.memory used=${Math.round(pm.usedJSHeapSize / 1048576)} MiB total=${Math.round(pm.totalJSHeapSize / 1048576)} MiB limit=${Math.round(pm.jsHeapSizeLimit / 1048576)} MiB` : "performance.memory does not exist here");
      const x = await this.shot(`mem:${label}`);
      f(`memory.${label}.processes`, x.text);
    };
    const info = async (label: string): Promise<any> => { try { const v = await Promise.resolve(ed.info()); f(`info.${label}`, json(v, 1400)); return v; } catch (e) { f(`info.${label}`, `ERROR ${errText(e)}`); return undefined; } };
    const ex = async (cmd: string, params: Record<string, unknown> = {}, ms2 = 30_000): Promise<{ ok: boolean; res?: any; err?: string }> => {
      try { return { ok: true, res: await exec(cmd, params, ms2) }; } catch (e) { return { ok: false, err: errText(e) }; }
    };
    const req = async (m: string, p: Record<string, unknown> = {}, ms2 = 30_000): Promise<{ ok: boolean; res?: any; err?: string }> => {
      try { return { ok: true, res: await within(Promise.resolve(ed.request(m, p)), ms2, m) }; } catch (e) { return { ok: false, err: errText(e) }; }
    };
    const show = (x: { ok: boolean; res?: any; err?: string }, n = 600): string => (x.ok ? json(x.res, n) : `ERROR ${x.err}`);
    const fileBytes = async (path: string): Promise<Uint8Array | undefined> => { try { return toBytes(await Promise.resolve(ed.readFile(path))); } catch { return undefined; } };
    const listing = async (): Promise<{ path: string; size: number }[]> => { try { const l: any = await Promise.resolve(ed.files()); return Array.isArray(l) ? l : []; } catch { return []; } };
    f("api.shape", ["request", "execute", "commands", "inspect", "screenshot", "renderFrame", "addFile", "files", "readFile", "info", "saveToBrowser", "listStored", "flush"].map((n) => `${n}:${has(n)}`).join(" "));
    f("api.commands.related", ids.filter((c) => /^(file|project|comp|layer|renderQueue|render|export|footage|prop|keyframe|ui\.menu)/i.test(c)).slice(0, 200).join(" ") || "none");
    const inf0 = await info("at_ready");
    f("storage", `backend=${json(inf0?.storage?.backend, 40)} persisted=${json(inf0?.storage?.persisted, 10)} workers=${json(inf0?.workers, 200)} frameWorkers=${json(inf0?.frameWorkers, 200)} gpu=${json(inf0?.gpu, 80)} webgpu=${json(inf0?.webgpu, 10)} serviceWorker=${json(inf0?.serviceWorker, 10)}`);
    await mem("ready");

    // A fresh document asked to open the project an earlier pass saved. With the clip added first (as in a session that has its media), or not.
    if (o.reopen !== undefined) {
      const bytes = b64ToBytes(o.reopen.b64);
      f("reopen.facts", fcprojFacts(bytes).text);
      const flags = async (label: string): Promise<void> => {
        const sx = await ex("project.summary");
        const it = (sx.ok && Array.isArray(sx.res?.items) ? sx.res.items : []).filter((i: any) => /clip2?\.webm/i.test(String(i?.name)));
        f(`reopen.flag.${label}`, it.length ? it.map((i: any) => `${i.name}#${i.id} missing=${i.missing}`).join(" ") : "no clip item in the summary");
      };
      const inTable = async (): Promise<string> => (await listing()).map((x) => `${x.path}:${x.size}`).join(" | ") || "empty";
      f("reopen.table_at_start", await inTable());
      if (o.clip !== undefined) {
        const cb = b64ToBytes(o.clip.b64);
        for (const nm of ["clip.webm", "clip2.webm"]) { try { f(`reopen.addFile.${nm}`, json(await within(Promise.resolve(ed.addFile(new File([cb as BlobPart], nm), nm)), 30_000, "addFile"), 100)); } catch (e) { f(`reopen.addFile.${nm}`, `ERROR ${errText(e)}`); } await sleep(1200); }
      }
      f("reopen.table_after_clip", await inTable());
      const t = performance.now();
      try { f("reopen.addFile", `${json(await within(Promise.resolve(ed.addFile(new File([bytes as BlobPart], o.reopen.name), o.reopen.name)), 60_000, "addFile"), 200)} after ${Math.round(performance.now() - t)} ms`); } catch (e) { f("reopen.addFile", `ERROR ${errText(e)}`); }
      await flags("at_open");
      await sleep(4000);
      await flags("after_4s");
      f("reopen.jobs.list", show(await ex("jobs.list"), 500));
      const ck = await ex("footage.check", { wait: true }, 60_000); f("reopen.footage_check", show(ck, 400));
      await flags("after_check");
      const stills: Record<string, Uint8Array | undefined> = {};
      for (const comp of ["FlaggedClip", "OnlineClip"]) {
        const x = await req("render.frame", { comp, time: 1, base64: true }, 60_000);
        stills[comp] = x.ok && typeof x.res?.png === "string" ? b64ToBytes(x.res.png) : undefined;
        f(`reopen.still.${comp}`, x.ok ? `PNG ${stills[comp]?.length ?? "none"} ${x.res?.width}x${x.res?.height}` : `ERROR ${x.err}`);
      }
      if (stills.FlaggedClip && stills.OnlineClip) f("reopen.same_picture", comparePx(await pixelsOf(stills.FlaggedClip), await pixelsOf(stills.OnlineClip)));
      f("reopen.project.summary", show(await ex("project.summary"), 700));
      await info("after_reopen");
      return;
    }

    if (o.light === true) {
      await this.guard("eff.still", async () => {
        const t = performance.now();
        const x = await req("render.frame", { base64: true, max_side: 480 }, 60_000);
        f("light.still", x.ok ? `render.frame ok in ${Math.round(performance.now() - t)} ms (${x.res?.width}x${x.res?.height})` : `ERROR ${x.err}`);
      });
      await this.guard("eff.light.gif", async () => {
        const add = await req("ui.menu.invoke", { id: "renderQueue.add", params: { format: "gif", resolution: 0.25 } }, 30_000);
        f("light.gif.add", show(add, 300));
        const go = await ex("renderQueue.render", { wait: false }, 30_000);
        f("light.gif.start", show(go, 300));
        const t0r = performance.now();
        let last = "";
        while (performance.now() - t0r < 60_000) { await sleep(500); const ql = await ex("renderQueue.list", {}, 10_000); const txt = show(ql, 400); if (txt !== last) { f("light.gif.queue", `${Math.round(performance.now() - t0r)}ms ${txt}`); last = txt; } if (/"status"\s*:\s*"(done|failed|error|finished)/i.test(txt) || this.cap.downloads.length > 0 || (await listing()).some((x) => /\.gif$/i.test(x.path))) break; }
        f("light.gif.files", (await listing()).map((x) => `${x.path}:${x.size}`).slice(0, 8).join(" | ") || "none");
      });
      await info("light_at_end");
      return;
    }

    // The project that is open (the demo project of a first visit): what it holds.
    const sum = await ex("project.summary"); f("project.summary", show(sum, 1200));
    const st = await ex("editor.state"); f("editor.state", show(st, 600));
    const cap = await ex("app.capabilities"); f("app.capabilities", show(cap, 1200));

    // Media: a clip recorded here (MediaRecorder) added through the page API, as a drop does.
    let clip: { name: string; bytes: Uint8Array; tool: string } | undefined;
    if (o.clip !== undefined) clip = { name: o.clip.name, bytes: b64ToBytes(o.clip.b64), tool: o.clip.tool };
    else {
      await this.guard("eff.clip.record", async () => {
        const c = document.createElement("canvas"); c.width = 320; c.height = 240;
        const g = c.getContext("2d")!;
        const type = ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm"].find((t2) => (window as any).MediaRecorder?.isTypeSupported?.(t2));
        if (type === undefined) { f("clip.record", "NOT MEASURED as made: no MediaRecorder type for webm in this window"); return; }
        const rec = new (window as any).MediaRecorder(c.captureStream(15), { mimeType: type, videoBitsPerSecond: 300_000 });
        const chunks: Blob[] = [];
        rec.ondataavailable = (e: any) => { if (e.data?.size) chunks.push(e.data); };
        const done = new Promise<void>((res) => { rec.onstop = () => res(); });
        rec.start(500);
        const tStart = performance.now();
        while (performance.now() - tStart < 4_000) {
          const tt = (performance.now() - tStart) / 1000;
          g.fillStyle = `hsl(${Math.round(tt * 90) % 360} 70% 50%)`; g.fillRect(0, 0, 320, 240);
          g.fillStyle = "#fff"; g.fillRect(20 + (tt * 60) % 240, 100, 40, 40);
          await sleep(66);
        }
        rec.stop(); await done;
        clip = { name: "clip.webm", bytes: new Uint8Array(await new Blob(chunks, { type: "video/webm" }).arrayBuffer()), tool: `the page's own MediaRecorder (${type}, 4 s)` };
      });
    }
    if (clip !== undefined) {
      f("clip", `${clip.name} ${clip.bytes.length} bytes made by ${clip.tool}`);
      if (clip.bytes.length < 200_000) r.clipB64 = btoa(Array.from(clip.bytes).reduce((acc, b) => acc + String.fromCharCode(b), ""));
      const t = performance.now();
      try { f("addFile.media", `${json(await within(Promise.resolve(ed.addFile(new File([clip.bytes as BlobPart], clip.name), clip.name)), 60_000, "addFile"), 200)} after ${Math.round(performance.now() - t)} ms`); } catch (e) { f("addFile.media", `ERROR ${errText(e)}`); }
      await sleep(3000);
    } else f("clip", "NOT MEASURED: no test clip");
    f("files.after_media", (await listing()).slice(0, 12).map((x) => `${x.path}:${x.size}`).join(" | ") || "none");
    const sum2 = await ex("project.summary"); f("project.summary.after_media", show(sum2, 900));
    await mem("project_with_media");

    // Save to browser storage (the page API's own route: no download), then read it back from the file table.
    const t1 = performance.now();
    let savedInfo: any;
    try { savedInfo = await within(Promise.resolve(ed.saveToBrowser("/probe.ecproj")), 60_000, "saveToBrowser"); f("save.saveToBrowser", `${json(savedInfo, 300)} after ${Math.round(performance.now() - t1)} ms`); } catch (e) { f("save.saveToBrowser", `ERROR ${errText(e)}`); }
    await sleep(800);
    const saved = await fileBytes("/probe.ecproj");
    if (saved === undefined) { f("save", "NOT MEASURED: readFile gave no bytes for /probe.ecproj"); }
    else {
      const facts = fcprojFacts(saved);
      f("save.facts", `${saved.length} bytes: ${facts.text}`);
      r.saveOk = facts.ok; r.saveBytes = saved.length; r.saveFormat = "ecproj"; r.saveRoute = "saveToBrowser + readFile";
      if (saved.length < 400_000) r.fcproj = btoa(Array.from(saved).reduce((acc, b) => acc + String.fromCharCode(b), ""));
      // Persistence in the plugin origin's own storage.
      try { await within(Promise.resolve(ed.flush()), 20_000, "flush"); const ls: any = await within(Promise.resolve(ed.listStored()), 20_000, "listStored"); f("storage.listStored", json(ls, 600)); } catch (e) { f("storage.listStored", `ERROR ${errText(e)}`); }

      // In place: the saved project added again (it opens), saved again to its own path, and the two compared.
      const t2 = performance.now();
      let rePath = "";
      try { rePath = String(await within(Promise.resolve(ed.addFile(new File([saved as BlobPart], "probe-reopen.ecproj"), "probe-reopen.ecproj")), 60_000, "addFile")); f("reopen.addFile", `opened at ${rePath} after ${Math.round(performance.now() - t2)} ms`); } catch (e) { f("reopen.addFile", `ERROR ${errText(e)}`); }
      await sleep(3000);
      const sum3 = await ex("project.summary"); f("reopen.project.summary", show(sum3, 900));
      const t3 = performance.now();
      try { const x = await within(Promise.resolve(ed.saveToBrowser()), 60_000, "saveToBrowser"); f("reopen.save_in_place", `saveToBrowser() with no path -> ${json(x, 300)} after ${Math.round(performance.now() - t3)} ms`); } catch (e) { f("reopen.save_in_place", `ERROR ${errText(e)}`); }
      await sleep(800);
      const again = (await fileBytes(rePath || "/probe-reopen.ecproj")) ?? undefined;
      if (again !== undefined) {
        const d = fcprojDiff(saved, again);
        f("inplace.after_open_and_save", `${again.length} bytes against ${saved.length}: ${d.text}`);
        f("inplace.bytes_equal", again.length === saved.length && again.every((b, i) => b === saved[i]) ? "byte for byte equal" : "bytes differ (the compare above is the project's JSON)");
        f("inplace.facts_after", fcprojFacts(again).text);
        f("inplace.verdict", d.same ? "SAFE here: open then save wrote the same project (layers, keyframes and times are the same JSON)" : "NOT identical: see the differences above");
      } else f("inplace.after_open_and_save", "NOT MEASURED: no bytes after the second save");
    }

    // The media flag: the reopened project's clip item says missing although /clip.webm is in the table. Does a check, a render or a relink change that?
    const clipItem = async (label: string): Promise<any> => {
      const sx = await ex("project.summary");
      const it = (sx.ok && Array.isArray(sx.res?.items) ? sx.res.items : []).filter((i: any) => /clip2?\.webm/i.test(String(i?.name)));
      f(`media.flag.${label}`, it.length ? it.map((i: any) => `${i.name}#${i.id} missing=${i.missing}`).join(" ") : "no clip item in the summary");
      return it;
    };
    const stillOf = async (comp: string, label: string): Promise<Uint8Array | undefined> => {
      const x = await req("render.frame", { comp, time: 1, base64: true }, 60_000);
      const png = x.ok && typeof x.res?.png === "string" ? b64ToBytes(x.res.png) : undefined;
      f(`media.still.${label}`, x.ok ? `${comp}: ${png ? `PNG ${png.length} bytes ${x.res.width}x${x.res.height}` : json(x.res, 200)}` : `${comp}: ERROR ${x.err}`);
      return png;
    };
    const colours = async (png: Uint8Array | undefined): Promise<string> => {
      const px = png ? await pixelsOf(png) : undefined;
      if (px === undefined) return "not decodable";
      const seen2 = new Map<number, number>();
      for (let i = 0; i < px.px.length; i += 4) { const k = (px.px[i]! >> 4) << 8 | (px.px[i + 1]! >> 4) << 4 | (px.px[i + 2]! >> 4); seen2.set(k, (seen2.get(k) ?? 0) + 1); }
      const tot = px.w * px.h;
      return `${[...seen2.values()].filter((n) => n > tot * 0.01).length} colours over 1% (16 levels per channel), ${px.w}x${px.h}`;
    };
    /** Two comps, one using each of two clip items, rendered at the same time: the same picture means the render read the clip. */
    const mediaTest = async (tag: string, a: { item: string; comp: string }, b?: { item: string; comp: string }): Promise<void> => {
      for (const side of [a, ...(b ? [b] : [])]) {
        const c = await ex("comp.new", { name: side.comp, width: 320, height: 240, frameRate: 15, duration: 4 });
        const l = await ex("layer.addItem", { item: side.item });
        f(`media.${tag}.${side.comp}`, `comp.new -> ${show(c, 160)}; layer.addItem {item:"${side.item}"} -> ${show(l, 200)}`);
        const used = await ex("project.usedIn", { item: side.item }); f(`media.${tag}.${side.comp}.usedIn`, show(used, 300));
      }
      const pa = await stillOf(a.comp, `${tag}_${a.comp}`);
      f(`media.${tag}.${a.comp}.picture`, await colours(pa));
      if (b) {
        const pb = await stillOf(b.comp, `${tag}_${b.comp}`);
        f(`media.${tag}.${b.comp}.picture`, await colours(pb));
        if (pa && pb) f(`media.${tag}.same_picture`, `${comparePx(await pixelsOf(pa), await pixelsOf(pb))} (the same picture means a render of the flagged item read the clip; a different one means it drew the offline slate)`);
      }
    };
    const mediaExperiment = async (tag: string): Promise<void> => {
      await clipItem(`${tag}_start`);
      const ff = await ex("file.findMissing", { what: "footage" }); f(`media.${tag}.findMissing`, show(ff, 500));
      const ck = await ex("footage.check", { wait: true }, 60_000); f(`media.${tag}.footage_check`, show(ck, 400));
      const jl = await ex("jobs.list"); f(`media.${tag}.jobs`, show(jl, 400));
      await clipItem(`${tag}_after_check`);
      // A second item of the same bytes, added now: the online reference.
      if (clip !== undefined) {
        try { f("media.addFile.clip2", json(await within(Promise.resolve(ed.addFile(new File([clip.bytes as BlobPart], "clip2.webm"), "clip2.webm")), 30_000, "addFile"), 100)); } catch (e) { f("media.addFile.clip2", `ERROR ${errText(e)}`); }
        await sleep(2500);
      }
      await clipItem(`${tag}_with_clip2`);
      await mediaTest(tag, { item: "clip.webm", comp: "FlaggedClip" }, { item: "clip2.webm", comp: "OnlineClip" });
      // Reload the flagged item from the table, as Relink / Reload would.
      const rl = ids.filter((c) => /relink|reload|replaceFootage|findMissing/i.test(c)).slice(0, 8);
      f(`media.${tag}.relink_commands`, rl.join(" ") || "none in the list");
      for (const c of rl.filter((x) => /reload|relink/i.test(x)).slice(0, 3)) { const x = await ex(c, {}, 30_000); f(`media.${tag}.${c}`, show(x, 300)); }
      await clipItem(`${tag}_after_relink`);
      // The project as it stands, saved for a fresh document.
      try { await within(Promise.resolve(ed.saveToBrowser("/probe-final.ecproj")), 60_000, "saveToBrowser"); const fb = await fileBytes("/probe-final.ecproj"); if (fb !== undefined && fb.length < 1_500_000) { r.fcproj = btoa(Array.from(fb).reduce((acc, b) => acc + String.fromCharCode(b), "")); f(`media.${tag}.saved_final`, `${fb.length} bytes`); } } catch (e) { f(`media.${tag}.saved_final`, `ERROR ${errText(e)}`); }
    };

    // Renders that work in the browser build: a still, then each output of the Render Queue (worker or page), each timed and read back from the file table or the intercepted download.
    const still = async (): Promise<void> => {
      const t = performance.now();
      const x = await req("render.frame", { base64: true, max_side: 480 }, 60_000);
      const took = Math.round(performance.now() - t);
      const png = x.ok && typeof x.res?.png === "string" ? b64ToBytes(x.res.png) : undefined;
      f("render.still", x.ok ? `render.frame -> ${png ? `PNG ${png.length} bytes magic=${JSON.stringify(ascii(png, 8))} ${x.res.width}x${x.res.height}` : json(x.res, 300)} in ${took} ms` : `render.frame ERROR ${x.err} after ${took} ms`);
    };
    await this.guard("eff.still", still);
    const scalars = (o2: any): string => json(Object.fromEntries(Object.entries(o2 ?? {}).filter(([k, v]) => k !== "output" && k !== "settings" && (typeof v !== "object" || v === null || k === "last_timing"))), 900);
    const renderOne = async (label: string, params: Record<string, unknown>, ext: RegExp, maxMs: number): Promise<void> => {
      const before = new Set((await listing()).map((x) => x.path));
      const downloadsBefore = this.cap.downloads.length;
      const tAdd = performance.now();
      const add = await req("ui.menu.invoke", { id: "renderQueue.add", params }, 30_000);
      f(`render.${label}.add`, `${json(params, 120)} -> item ${json(add.res?.id, 10)} comp ${json(add.res?.compName, 40)} frames ${json(add.res?.frames, 10)} ${add.ok ? "" : `ERROR ${add.err}`}`);
      if (!add.ok) { f(`render.${label}`, `NOT rendered: the queue refused the item (${add.err})`); return; }
      const itemId = add.res?.id;
      const t0r = performance.now();
      const go = await ex("renderQueue.render", { wait: false }, 30_000);
      if (!go.ok) { f(`render.${label}`, `NOT rendered: ${go.err}`); return; }
      // Done is the queue's own: the item carries `last_timing` (or a status that says done, failed or stopped).
      let me: any, done = false, lastFrameAt = 0, fileAt: number | undefined, outPath = "";
      let lastDl = this.cap.downloads.length, shown = 0;
      while (performance.now() - t0r < maxMs && !done) {
        await sleep(200);
        const ql = await ex("renderQueue.list", {}, 10_000);
        me = (ql.ok && Array.isArray(ql.res?.items) ? ql.res.items : []).find((i: any) => i?.id === itemId);
        if (this.cap.downloads.length !== lastDl) { lastDl = this.cap.downloads.length; lastFrameAt = Math.round(performance.now() - t0r); }
        const fresh = (await listing()).find((x) => !before.has(x.path) && ext.test(x.path));
        if (fresh !== undefined && fileAt === undefined) { fileAt = Math.round(performance.now() - t0r); outPath = fresh.path; }
        if (me !== undefined && performance.now() - t0r > shown + 15_000) { shown += 15_000; f(`render.${label}.progress`, `${Math.round(performance.now() - t0r)}ms ${scalars(me)}`); }
        done = me !== undefined && (me.last_timing !== undefined || /done|finish|fail|error|cancel|stopp/i.test(String(me.status ?? me.state ?? "")));
      }
      const tDone = Math.round(performance.now() - t0r);
      await sleep(1500);
      f(`render.${label}.queue_item_at_end`, `${done ? "the queue's own done state" : "NOT done"} at ${tDone} ms; ${scalars(me)}`);
      const mine = this.cap.downloads.slice(downloadsBefore);
      const frames = mine.filter((d) => /_\d{3,}\.[a-z]+$/i.test(d.name));
      f(`render.${label}.downloads`, `${mine.length} downloads: ${frames.length} frame files${frames.length ? ` (first ${frames[0]!.name}, last ${frames[frames.length - 1]!.name})` : ""}, ${mine.filter((d) => /\.zip$/i.test(d.name)).length} zips; the last download arrived at ${lastFrameAt} ms; names ${[...new Set(mine.map((d) => d.name.replace(/\d+/g, "#")))].slice(0, 8).join(" ")}`);
      const log = mine.find((d) => /RenderLog\.txt$/i.test(d.name)) ?? undefined;
      const logText = log ? new TextDecoder().decode(log.bytes) : me?.logPath ? await fileBytes(String(me.logPath)).then((b) => (b ? new TextDecoder().decode(b) : undefined)) : undefined;
      if (logText !== undefined) f(`render.${label}.render_log`, logText.replace(/\s+/g, " ").slice(0, 1400));
      let out = outPath ? await fileBytes(outPath) : undefined;
      const dl = mine.find((d) => ext.test(d.name));
      if (out === undefined && dl !== undefined) out = dl.bytes;
      if (label === "gif" && out !== undefined) { r.exportBytes = out.length; r.exportMs = Math.round((me?.last_timing?.wall_seconds ?? tDone / 1000) * 1000); }
      f(`render.${label}`, out !== undefined ? `PRODUCED ${out.length} bytes (${outPath || dl?.name}) magic=${JSON.stringify(ascii(out, 12))}; the queue finished the item at ${tDone} ms after renderQueue.render (its own wall_seconds ${json(me?.last_timing?.wall_seconds, 12)}); setup ${Math.round(t0r - tAdd)} ms; first file seen at ${fileAt ?? "the download"} ms` : `NOT produced; the queue ${done ? "finished the item" : "did not finish it"} at ${tDone} ms`);
      if (!done) await ex("renderQueue.stop");
    };
    await this.guard("eff.render.gif", () => renderOne("gif", { format: "gif", resolution: 0.25 }, /\.gif$/i, 120_000));
    await mem("after_gif");
    await this.guard("eff.render.png", () => renderOne("png_sequence", { format: "png", resolution: 0.25 }, /\.(zip|png)$/i, 120_000));
    await this.guard("eff.render.webm", () => renderOne("webm", { format: "webm", resolution: 0.25 }, /\.webm$/i, 120_000));
    await this.guard("eff.render.h264", () => renderOne("h264", { format: "h264", resolution: 0.25 }, /\.(mp4|mov)$/i, 60_000));
    f("export_formats", (cap.ok ? json(cap.res?.exportFormats ?? cap.res?.export_formats ?? cap.res, 600) : "app.capabilities failed"));
    await info("at_end");
    await this.guard("eff.media", () => mediaExperiment("p1"));
    await sleep(2000);
    await mem("idle_at_end");
  }

  /** An editor with no JS API: what it does with a file given to its picker (or dropped on its canvas) and with its own save is measured through the page's doors. */
  async #viaInterception(first: HTMLCanvasElement, canvasId: string, o: RunOptions, r: Record<string, unknown>, seen: { saves: { name: string }[]; dirty: string[] }): Promise<void> {
    const cap = this.cap;
    const canvas = (): HTMLCanvasElement => (document.getElementById(canvasId) as HTMLCanvasElement | null) ?? first;
    this.#startNudge(first);
    this.fact("nobridge.mode", "the editor has no JS API here: files go in through its own file picker (answered with queued files, no dialog opens) and its Ctrl+O, a drop on its canvas, and come out as its own downloads (kept, nothing written to disk)");
    const focus = (): void => {
      const c = canvas();
      c.focus();
      c.dispatchEvent(new FocusEvent("focus"));
      c.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    };
    const key = (k: string, code: string, mods: { shift?: boolean } = {}): void => {
      const init = { key: k, code, bubbles: true, cancelable: true, ctrlKey: true, metaKey: true, shiftKey: mods.shift === true };
      canvas().dispatchEvent(new KeyboardEvent("keydown", init));
      canvas().dispatchEvent(new KeyboardEvent("keyup", init));
    };
    const plain = (k: string, code: string): void => {
      canvas().dispatchEvent(new KeyboardEvent("keydown", { key: k, code, bubbles: true, cancelable: true }));
      canvas().dispatchEvent(new KeyboardEvent("keyup", { key: k, code, bubbles: true, cancelable: true }));
    };
    const dropOn = (f: File): void => {
      const dt = new DataTransfer();
      dt.items.add(f);
      const c = canvas();
      for (const t of ["dragenter", "dragover", "drop"]) c.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 150, clientY: 150 }));
    };
    const doc = (bytes: Uint8Array, name: string): File => new File([bytes as BlobPart], name, { type: "" });
    const open = o.open === undefined ? undefined : { name: o.open.name, bytes: b64ToBytes(o.open.b64) };
    if (open === undefined) { this.fact("nobridge.open", "NOT MEASURED: the step gave no picture"); return; }

    // Open: the picker first, then a drop when the picker was never asked.
    const shotBefore = await this.shot("before_open");
    focus();
    const pickers0 = cap.pickers.length;
    cap.queue.push(doc(open.bytes, open.name));
    key("o", "KeyO");
    const asked = await waitFor("picker", 8_000, () => cap.pickers.length > pickers0);
    this.fact("nobridge.open.ctrl_o", `picker asked=${asked} ${cap.pickers.slice(pickers0).join(" | ") || "(not asked)"}`);
    await sleep(3500);
    let opened = await this.shot("after_open_picker");
    this.fact("nobridge.open.picker_photo", `${opened.text} (window before the open: ${shotBefore.text})`);
    let openedBy = opened.changed > 0 && asked ? "picker" : "";
    if (!openedBy) {
      cap.queue.length = 0;
      dropOn(doc(open.bytes, open.name));
      await sleep(3500);
      opened = await this.shot("after_open_drop");
      this.fact("nobridge.open.drop_photo", opened.text);
      if (opened.changed > 0) openedBy = "drop";
    }
    this.fact("nobridge.open.result", openedBy ? `something changed on the screen after the open by ${openedBy} (a change is not proof of the picture: the save below is)` : "NOT MEASURED as opened: no change on the screen after the picker and the drop");
    r.openedBy = openedBy;

    // Save: Ctrl+S on the opened document; a dialog the editor shows is answered with Enter (a default).
    // A save is of the document that is active: the download must carry the opened file's own name (its stem), or it is of some other document and says nothing about this one.
    const save = async (shift: boolean, label: string, stem?: string): Promise<{ name: string; type: string; bytes: Uint8Array; other?: boolean } | undefined> => {
      const n = cap.downloads.length;
      focus();
      key("s", "KeyS", { shift });
      await waitFor(`${label} download`, 6_000, () => cap.downloads.length > n);
      for (let i = 0; i < 2 && cap.downloads.length === n; i++) {
        plain("Enter", "Enter");
        await waitFor(`${label} download after Enter`, 5_000, () => cap.downloads.length > n);
      }
      const d = cap.downloads[n];
      if (d !== undefined && stem !== undefined && !d.name.toLowerCase().startsWith(stem.toLowerCase())) return { ...d, other: true };
      return d;
    };
    const srcPx = await pixelsOf(open.bytes);
    const out = await save(false, "save", open.name.replace(/\.[^.]*$/, ""));
    if (out === undefined) this.fact("nobridge.save.ctrl_s", `NOT MEASURED: no download after Ctrl+S (and Enter twice); pickers=[${cap.pickers.join(" | ")}] dirty=[${seen.dirty.join(",")}]`);
    else if (out.other === true) this.fact("nobridge.save.ctrl_s", `NOT MEASURED: the download is named ${out.name}, not after ${open.name} (the save was of another document, or the editor names its saves its own way)`);
    else {
      this.fact("nobridge.save.ctrl_s", `download name=${out.name} type=${out.type} size=${out.bytes.length} magic=${JSON.stringify(ascii(out.bytes, 8))} format=${magicOf(out.bytes) || "unknown"} | pixels vs the opened ${open.name}: ${comparePx(srcPx, await pixelsOf(out.bytes))}`);
      r.saveOk = magicOf(out.bytes) !== "";
      r.saveBytes = out.bytes.length;
      r.saveFormat = magicOf(out.bytes);
      r.saveRoute = "Ctrl+S download";
    }
    const saveAs = await save(true, "save-as");
    const sh = await this.shot("after_save_as");
    this.fact("nobridge.save_as.ctrl_shift_s", saveAs === undefined ? `no download; ${sh.text}` : `download name=${saveAs.name} type=${saveAs.type} size=${saveAs.bytes.length} format=${magicOf(saveAs.bytes) || "unknown"}; ${sh.text}`);

    if (o.formats === false) return;
    // In place, per type: each sample opened through the picker, then saved with Ctrl+S. What comes back is judged by its own bytes: the type it writes, the pixels, and for a layered type the layers.
    const draw = async (type: string): Promise<Uint8Array | undefined> => {
      const bmp = await createImageBitmap(new Blob([open.bytes as BlobPart]));
      const c = document.createElement("canvas");
      c.width = bmp.width; c.height = bmp.height;
      c.getContext("2d")!.drawImage(bmp, 0, 0);
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res, type, 0.92));
      return blob === null || blob.type !== type ? undefined : new Uint8Array(await blob.arrayBuffer());
    };
    const items: { name: string; bytes: Uint8Array }[] = [];
    for (const [ext, type] of [["jpg", "image/jpeg"], ["webp", "image/webp"]] as const) {
      const b = await draw(type).catch(() => undefined);
      if (b !== undefined) items.push({ name: `sample.${ext}`, bytes: b });
      else this.fact(`inplace.sample.${ext}`, "NOT MEASURED: this window cannot encode one to open");
    }
    for (const sm of o.samples ?? []) items.push({ name: sm.name, bytes: b64ToBytes(sm.b64) });
    // Each file its own stem (pc1-sample.bmp ...): the save's download name then says which document it is of.
    const named = items.map((it, i) => ({ ...it, as: `pc${i + 1}-${it.name}`, stem: `pc${i + 1}-` }));
    const deadline = performance.now() + 6 * 60_000;
    for (const it of named) {
      if (performance.now() > deadline) { this.fact(`inplace.${it.name}`, "NOT MEASURED: out of time"); continue; }
      await this.guard(`inplace.${it.name}`, async () => {
        const p0 = cap.pickers.length;
        let got = true;
        if (openedBy === "drop") dropOn(doc(it.bytes, it.as));
        else {
          focus();
          cap.queue.push(doc(it.bytes, it.as));
          key("o", "KeyO");
          got = await waitFor("picker", 8_000, () => cap.pickers.length > p0);
        }
        await sleep(3500);
        const back = await save(false, it.name, it.stem);
        if (back?.other === true) { this.fact(`inplace.${it.name}`, `NOT MEASURED: the download is named ${back.name}, not after ${it.as} (the save was of another document, or the open of this file failed; open by ${openedBy || "picker"}, picker asked=${got})`); return; }
        const inExt = it.name.replace(/^.*\./, "").toLowerCase();
        if (back === undefined) { this.fact(`inplace.${it.name}`, `NOT SAVED: no download after Ctrl+S (picker asked=${got})`); return; }
        const outExt = back.name.replace(/^.*\./, "").toLowerCase();
        const same = outExt === inExt || (inExt === "jpg" && outExt === "jpeg") || (inExt === "tiff" && outExt === "tif");
        let layers = "";
        if (inExt === "ora") layers = ` | layer pictures in: ${oraLayerFiles(it.bytes)?.length ?? "?"} out: ${oraLayerFiles(back.bytes)?.length ?? "n/a (not a ZIP)"} [${(zipNames(back.bytes) ?? []).join(",").slice(0, 200)}]`;
        if (inExt === "psd") layers = ` | layers in: ${psdLayerCount(it.bytes) ?? "?"} out: ${psdLayerCount(back.bytes) ?? "n/a (not a PSD)"}`;
        const px = ["png", "jpg", "webp", "bmp", "tiff", "tif", "gif"].includes(outExt) ? ` | pixels vs the file opened: ${comparePx(await pixelsOf(it.bytes), await pixelsOf(back.bytes))}` : "";
        this.fact(`inplace.${it.name}`, `saved as ${back.name} (${back.type || "no type"}) size=${back.bytes.length} format=${magicOf(back.bytes) || "unknown"} same_extension=${same}${layers}${px}`);
      });
    }
    r.inplaceDone = true;
  }

  #tail(r: Record<string, unknown>, net: { workers: any[]; fetches: any[]; shimmed: number }, seen: { dirty: string[] }): void {
    // URL resolution, from what the loggers and the browser's own resource timing saw.
    const failed = net.fetches.filter((f) => f.error !== undefined || (typeof f.status === "number" && f.status >= 400));
    const relative = net.fetches.filter((f) => typeof f.url === "string" && !/^[a-z][a-z0-9+.-]*:/i.test(f.url) && !f.url.startsWith("/"));
    this.fact("urls.workers", net.workers.length === 0 ? "never constructed" : net.workers.map((w) => `${w.url}${w.to ? ` -> ${w.to}` : ""} resolved=${w.resolved ?? "?"} error=${w.error ?? "none"}`).slice(0, 6).join(" | "));
    this.fact("urls.fetches", `total=${net.fetches.length} relative=${relative.length} failed=${failed.length} shimmed=${net.shimmed}`);
    this.fact("urls.relative_fetches", relative.slice(0, 8).map((f) => `${f.url}${f.to ? ` -> ${f.to}` : ""}:${f.status ?? f.error ?? "pending"}${f.hostRead ? ` (host read: ${f.hostRead})` : ""}`).join(" | ") || "none");
    this.fact("urls.failed_fetches", failed.slice(0, 6).map((f) => `${clip(f.url, 120)}:${f.status ?? f.error}`).join(" | ") || "none");
    const res = (performance.getEntriesByType("resource") as any[]).filter((e) => e.startTime >= this.#mark);
    this.fact("urls.all_resources", res.slice(0, 40).map((e) => `${clip(String(e.name).replace(location.origin, ""), 90)}:${e.responseStatus ?? "?"}/${e.initiatorType}`).join(" | ") || "none");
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
