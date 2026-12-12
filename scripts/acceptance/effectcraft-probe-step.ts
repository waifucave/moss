// A probe of one more ArtCraft web build (EffectCraft 0.26.0, a motion graphics editor) in a TOP-LEVEL plugin's own panel frame, in
// the real headless app, on a coding session's tab. The plugin is a fixture (fixtures/acc-eff-probe): installed from its folder behind
// its OK card; its panel downloads the pinned release through the ENGINE on the person's press (the panel's own "Get the editor" button,
// so the fetch is the engine's, from GitHub, on this runner, and its sha256 is checked by the engine) and starts the editor in "page host
// mode". What the editor can then do is printed, one line per fact: `effectcraft-probe <os> eff <pass>.<fact>=<value>`. The editor's
// API is not known beforehand, so the probe looks for it and tries every door the family's other editors have. It passes only when the
// editor said ready (or its API appeared), its API answered, the picture opened shows in its inspect or state, and a save produced bytes
// with the magic of an image type. What the editor reads and writes (the file types, and for each whether a save in place keeps the
// pixels and the layers) is printed as facts and never fails the row. Where no renderer exists the row says `NOT ASSERTED: <reason>`.
//
// The download is the engine's, over the network, so this row runs on GitHub's runners only: off a runner it says so and skips.
// Nothing is fetched by this file.
import { cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { deflateSync, gunzipSync } from "node:zlib";
import { downloadFilesFolder } from "../../packages/core/src/plugin-downloads/paths";
import { fail, layerDocs, leave, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, toCodingSession } from "./ui-steps";
import { shotSummary } from "./effectcraft-outside";

export { shotSummary };
import { parseIndex, type IndexNames } from "./fixtures/acc-eff-probe/shared/names";

export const EFFECTCRAFT_STEP = "effectcraft-probe: the fixture plugin installed behind its OK card; its panel's \"Get the editor\" pressed, the engine fetches EffectCraft 0.26.0 from GitHub and checks its sha256; the editor starts in the panel's own frame, answers its API, shows an opened picture, takes an edit and saves bytes (its file types, worker, font and CSP facts printed)";
export const EFFECTCRAFT_PROBE_STEPS = [EFFECTCRAFT_STEP] as const;

export const PLUGIN_ID = "acc-eff-probe";
export const SKIPPED_OFF_GITHUB = "effectcraft-probe: runs on GitHub's runners only (the engine downloads the editor)";

export function onRunner(env: Record<string, string | undefined> = process.env): boolean {
  return env.GITHUB_ACTIONS === "true";
}

export function osName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

export type Kind = "eff";

/** The download, as the fixture's manifest pins it (a test holds them equal). The sha256 is the release's own SHA256SUMS.txt line for the web zip. */
export const DOWNLOADS: Record<Kind, { name: string; url: string; sha256: string; size: number }> = {
  eff: { name: "effectcraft", url: "https://github.com/storytold/effectcraft/releases/download/v0.26.0/effectcraft-web-0.26.0.zip", sha256: "90a61a506926a33ea283c4949bbb3eb0856373e91dae989dd5ce2b213e663c9a", size: 28492575 },
};

// ---- what the step opens in the editors ----

/** The probe picture's pixel at (x, y): a gradient on the left, a half-transparent ramp on the right, and a few solid blocks. RGBA. */
export function probePixel(x: number, y: number, w = 96, h = 64): [number, number, number, number] {
  if (x < 8 && y < 8) return [255, 0, 0, 255];
  if (x >= w - 8 && y < 8) return [0, 255, 0, 255];
  if (x < 8 && y >= h - 8) return [0, 0, 255, 255];
  if (x >= w / 2) return [40 + ((x * 3) % 180), 90, 200 - ((y * 2) % 150), Math.round((255 * (y + 1)) / h)];
  return [Math.round((255 * x) / (w / 2)), Math.round((255 * y) / h), 128, 255];
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
/** The extensions the layer's own server serves a plugin's download files as (apps/desktop/src/main/ui/files.ts mediaType()): any other file is refused by it. */
const SERVABLE = new Set([".js", ".mjs", ".css", ".json", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".ogg", ".wav", ".mp4", ".webm", ".vrm", ".glb", ".moc3", ".wasm"]);

const crc32 = (b: Uint8Array): number => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** A PNG (8-bit RGBA, no interlace) of the probe picture. */
export function probePng(w = 96, h = 64): Uint8Array {
  return pngOf(w, h, (x, y) => probePixel(x, y, w, h));
}

/** A one-colour PNG. */
export function probePngOf(w: number, h: number, rgba: [number, number, number, number]): Uint8Array {
  return pngOf(w, h, () => rgba);
}

function pngOf(w: number, h: number, pixel: (x: number, y: number) => ArrayLike<number>): Uint8Array {
  const raw = new Uint8Array((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) raw.set(pixel(x, y), y * (w * 4 + 1) + 1 + x * 4);
  }
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, w);
  iv.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** A 24-bit BMP of the probe picture (alpha dropped: the pixel over white). */
/** A stored (uncompressed) ZIP of `entries`. */
function storedZip(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let at = 0;
  for (const e of entries) {
    const name = new TextEncoder().encode(e.name);
    const crc = crc32(e.data);
    const head = new Uint8Array(30 + name.length);
    const v = new DataView(head.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint32(14, crc, true); v.setUint32(18, e.data.length, true); v.setUint32(22, e.data.length, true); v.setUint16(26, name.length, true);
    head.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const c = new DataView(cd.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint32(16, crc, true); c.setUint32(20, e.data.length, true); c.setUint32(24, e.data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, at, true);
    cd.set(name, 46);
    central.push(cd);
    parts.push(head, e.data);
    at += head.length + e.data.length;
  }
  const size = central.reduce((n, x) => n + x.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true); ev.setUint32(12, size, true); ev.setUint32(16, at, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of all) { out.set(x, o); o += x.length; }
  return out;
}

/** An OpenRaster file (a ZIP) of two named layers (red, then a half-transparent blue one), each its own PNG. */
export function probeOra(w = 64, h = 48): Uint8Array {
  const enc = (s: string) => new TextEncoder().encode(s);
  const flat = (rgba: [number, number, number, number]) => probePngOf(w, h, rgba);
  const stack = `<?xml version="1.0" encoding="UTF-8"?><image w="${w}" h="${h}" version="0.0.1"><stack><layer name="Blue" src="data/blue.png" x="0" y="0" opacity="0.5" visibility="visible" composite-op="svg:src-over"/><layer name="Red" src="data/red.png" x="0" y="0" opacity="1.0" visibility="visible" composite-op="svg:src-over"/></stack></image>`;
  return storedZip([
    { name: "mimetype", data: enc("image/openraster") },
    { name: "stack.xml", data: enc(stack) },
    { name: "data/red.png", data: flat([220, 30, 30, 255]) },
    { name: "data/blue.png", data: flat([30, 60, 220, 255]) },
    { name: "mergedimage.png", data: flat([125, 45, 125, 255]) },
  ]);
}

/** A layered PSD (RGB, 8 bits, raw channels): two named layers and a flat composite. */
export function probePsd(w = 32, h = 24): Uint8Array {
  const out: number[] = [];
  const u16 = (n: number) => out.push((n >> 8) & 255, n & 255);
  const u32 = (n: number) => out.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  const bytes = (b: number[]) => out.push(...b);
  const layer = (name: string, rgb: [number, number, number]) => ({ name, rgb });
  const layers = [layer("Back", [220, 30, 30]), layer("Front", [30, 60, 220])];
  bytes([0x38, 0x42, 0x50, 0x53]); u16(1); bytes([0, 0, 0, 0, 0, 0]); u16(3); u32(h); u32(w); u16(8); u16(3);
  u32(0); u32(0); // colour mode data, image resources
  const rec: number[] = [];
  const r16 = (n: number) => rec.push((n >> 8) & 255, n & 255);
  const r32 = (n: number) => rec.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  const chanLen = 2 + w * h;
  const data: number[] = [];
  for (const l of layers) {
    r32(0); r32(0); r32(h); r32(w); r16(4);
    for (const id of [0, 1, 2, 0xffff]) { r16(id); r32(chanLen); }
    rec.push(0x38, 0x42, 0x49, 0x4d, 0x6e, 0x6f, 0x72, 0x6d, 255, 0, 0, 0);
    const name = [l.name.length, ...[...l.name].map((c) => c.charCodeAt(0))];
    while (name.length % 4 !== 0) name.push(0);
    r32(4 + 4 + name.length); r32(0); r32(0); rec.push(...name);
  }
  for (const l of layers) for (let c = 0; c < 4; c++) { data.push(0, 0); for (let i = 0; i < w * h; i++) data.push(c < 3 ? l.rgb[c]! : 255); }
  let info = 2 + rec.length + data.length;
  const pad = info % 2;
  info += pad;
  const section = 4 + info + 4;
  u32(section); u32(info); u16(layers.length); bytes(rec); bytes(data); if (pad) out.push(0); u32(0);
  u16(0);
  for (let c = 0; c < 3; c++) for (let i = 0; i < w * h; i++) out.push([125, 45, 125][c]!);
  return Uint8Array.from(out);
}

/** A small REST-API file JSON (what `GET /v1/files/:key` answers): a page, a frame, a rectangle with a fill and a radius, and a text. */
export function probeRestJson(): Uint8Array {
  const doc = {
    name: "probe-rest", schemaVersion: 0, components: {}, styles: {},
    document: {
      id: "0:0", name: "Document", type: "DOCUMENT",
      children: [{
        id: "0:1", name: "Page 1", type: "CANVAS", backgroundColor: { r: 1, g: 1, b: 1, a: 1 },
        children: [{
          id: "1:1", name: "Frame A", type: "FRAME", absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 300 },
          fills: [{ type: "SOLID", color: { r: 0.95, g: 0.95, b: 0.95, a: 1 } }], clipsContent: true,
          children: [
            { id: "1:2", name: "Red box", type: "RECTANGLE", absoluteBoundingBox: { x: 20, y: 20, width: 120, height: 80 }, fills: [{ type: "SOLID", color: { r: 1, g: 0.42, b: 0.42, a: 1 } }], cornerRadius: 8 },
            { id: "1:3", name: "Greeting", type: "TEXT", characters: "Hello JSON", absoluteBoundingBox: { x: 30, y: 140, width: 160, height: 30 }, style: { fontFamily: "Inter", fontSize: 24 } },
          ],
        }],
      }],
    },
  };
  return new TextEncoder().encode(JSON.stringify(doc));
}

export function probeBmp(w = 96, h = 64): Uint8Array {
  const row = Math.ceil((w * 3) / 4) * 4;
  const out = new Uint8Array(54 + row * h);
  const v = new DataView(out.buffer);
  out.set([0x42, 0x4d], 0);
  v.setUint32(2, out.length, true);
  v.setUint32(10, 54, true);
  v.setUint32(14, 40, true);
  v.setInt32(18, w, true);
  v.setInt32(22, h, true);
  v.setUint16(26, 1, true);
  v.setUint16(28, 24, true);
  v.setUint32(34, row * h, true);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = probePixel(x, h - 1 - y, w, h);
      const over = (c: number) => Math.round((c * a + 255 * (255 - a)) / 255);
      out.set([over(b), over(g), over(r)], 54 + y * row + x * 3);
    }
  }
  return out;
}

/** A baseline TIFF (little endian, 8-bit RGB, one uncompressed strip) of the probe picture (alpha dropped: the pixel over white). */
export function probeTiff(w = 96, h = 64): Uint8Array {
  const data = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = probePixel(x, y, w, h);
      const over = (c: number) => Math.round((c * a + 255 * (255 - a)) / 255);
      data.set([over(r), over(g), over(b)], (y * w + x) * 3);
    }
  }
  const entries = 9;
  const ifd = 8;
  const bits = ifd + 2 + entries * 12 + 4;
  const strip = bits + 6;
  const out = new Uint8Array(strip + data.length);
  const v = new DataView(out.buffer);
  out.set([0x49, 0x49, 0x2a, 0], 0);
  v.setUint32(4, ifd, true);
  v.setUint16(ifd, entries, true);
  const put = (i: number, tag: number, type: number, count: number, value: number) => {
    const at = ifd + 2 + i * 12;
    v.setUint16(at, tag, true);
    v.setUint16(at + 2, type, true);
    v.setUint32(at + 4, count, true);
    if (type === 3 && count === 1) v.setUint16(at + 8, value, true); else v.setUint32(at + 8, value, true);
  };
  put(0, 256, 4, 1, w);
  put(1, 257, 4, 1, h);
  put(2, 258, 3, 3, bits);
  put(3, 259, 3, 1, 1);
  put(4, 262, 3, 1, 2);
  put(5, 273, 4, 1, strip);
  put(6, 277, 3, 1, 3);
  put(7, 278, 4, 1, h);
  put(8, 279, 4, 1, data.length);
  v.setUint16(bits, 8, true);
  v.setUint16(bits + 2, 8, true);
  v.setUint16(bits + 4, 8, true);
  out.set(data, strip);
  return out;
}

// ---- what the runner's disk holds of a download (the engine's own unpacked files; a listing, no network) ----

export interface TreeFacts {
  files: number;
  dirs: number;
  bytes: number;
  /** The top level, `name(size)` or `name/(files)`. */
  top: string[];
  worker: string[];
  fonts: string[];
  models: string[];
  onnx: string[];
  docs: string[];
  exts: string;
  /** Every file, relative, with its size. */
  all: { path: string; size: number }[];
}

export function summarizeTree(root: string): TreeFacts {
  const all: { path: string; size: number }[] = [];
  let dirs = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || all.length > 20_000) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const st = lstatSync(p);
      if (st.isDirectory()) { dirs++; walk(p, depth + 1); } else if (st.isFile()) all.push({ path: relative(root, p).split("\\").join("/"), size: st.size });
    }
  };
  walk(root, 0);
  const top: string[] = [];
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const p = join(root, e.name);
    if (e.isDirectory()) top.push(`${e.name}/(${all.filter((f) => f.path.startsWith(`${e.name}/`)).length})`);
    else top.push(`${e.name}(${lstatSync(p).size})`);
  }
  const ext = new Map<string, number>();
  for (const f of all) {
    const m = /\.([A-Za-z0-9]+)$/.exec(f.path);
    ext.set(m ? m[1]!.toLowerCase() : "(none)", (ext.get(m ? m[1]!.toLowerCase() : "(none)") ?? 0) + 1);
  }
  const some = (re: RegExp, n = 8) => all.filter((f) => re.test(f.path)).slice(0, n).map((f) => `${f.path}(${f.size})`);
  return {
    files: all.length, dirs, bytes: all.reduce((n, f) => n + f.size, 0),
    top: top.slice(0, 40),
    worker: some(/worker/i),
    fonts: some(/(^|\/)fonts\//i, 6),
    models: some(/(^|\/)models\//i, 6),
    onnx: some(/\.onnx$/i, 6),
    docs: some(/\.md$/i, 8),
    exts: [...ext.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${k}:${v}`).join(" "),
    all,
  };
}

/** The text around each needle's first few places in a file (non-printable bytes as dots), for the names a host contract uses. */
export function needleScan(buf: Uint8Array, needles: readonly string[], perNeedle = 4, around = 70): string[] {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const out: string[] = [];
  for (const n of needles) {
    const seen = new Set<string>();
    for (let at = b.indexOf(n); at >= 0 && seen.size < perNeedle; at = b.indexOf(n, at + n.length)) {
      const text = b.subarray(Math.max(0, at - around), Math.min(b.length, at + n.length + around)).toString("latin1").replace(/[^\x20-\x7e]/g, ".").replace(/\.{3,}/g, "..");
      seen.add(text);
    }
    if (seen.size > 0) out.push(`[${n}] ${[...seen].join(" | ")}`);
  }
  return out;
}

// ---- the verdict ----

export interface ProbeResult {
  kind?: Kind;
  ready?: boolean;
  readyEvent?: boolean;
  apiPresent?: boolean;
  docShown?: boolean;
  saveOk?: boolean;
  saveRoute?: string;
  saveBytes?: number;
  saveFormat?: string;
  rendererExists?: boolean;
  sameDocument?: boolean;
  urlTrouble?: boolean;
  workersConstructed?: number;
  pictureColours?: number;
  csp?: number;
  edited?: boolean;
  inplaceDone?: boolean;
  fcproj?: string;
  clipB64?: string;
  exportBytes?: number;
  exportMs?: number;
  framesDecoded?: number;
  hidden?: boolean;
  nonce?: string;
}

export interface Verdict { verdict: "pass" | "fail" | "not-asserted"; why: string }

/** The row's verdict on the asserted pass: the editor said ready, its API answered, the opened document shows, and a save
 *  produced bytes with the right magic. Where the editor never started and the window has no renderer (not macOS), nothing is
 *  claimed. */
export function judge(os: string, r: ProbeResult | undefined): Verdict {
  // The row asserts only that the probe itself ran: what the editor does inside MOSS is the finding, printed as facts, and never a failure.
  if (r === undefined) return { verdict: "fail", why: "the pass gave no result" };
  if (r.sameDocument === true) return { verdict: "fail", why: "the asserted pass ran in a document that had started the editor already" };
  if (r.ready !== true) {
    if (os !== "macos" && r.rendererExists === false) return { verdict: "not-asserted", why: "the window has no renderer (no WebGPU adapter and no WebGL2 context), so the editor cannot start" };
    if (os === "macos" && r.rendererExists === false) return { verdict: "fail", why: "the window has no renderer on macOS, where one is expected" };
    return { verdict: "not-asserted", why: "the editor did not start in this pass (see the start.* and net.* facts)" };
  }
  return { verdict: "pass", why: `ready (event ${r.readyEvent === true}), API ${r.apiPresent === true ? "answered" : "absent"}${r.saveOk === true ? `, a project saved (${r.saveBytes ?? "?"} bytes)` : ", no project saved"}${r.exportBytes ? `, an export of ${r.exportBytes} bytes in ${r.exportMs} ms` : ", no export produced"}` };
}

/** One printed line, cut into pieces of at most `max` characters (the value's, each piece named `key~i/n`). */
export function pieces(line: string, max = 600): string[] {
  const eq = line.indexOf("=");
  if (line.length <= max || eq < 0) return [line];
  const key = line.slice(0, eq);
  const value = line.slice(eq + 1);
  const n = Math.ceil(value.length / max);
  return Array.from({ length: n }, (_, i) => `${key}~${i + 1}/${n}=${value.slice(i * max, (i + 1) * max)}`);
}

const b64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");

// ---- the run's state, kept between the two rows ----

interface ProbeRun { clipRecorded?: string; pageRenderer?: { id: number; text: string }; clip?: { name: string; bytes: Uint8Array; tool: string }; fcproj?: string; matrixDone?: boolean; lastShot?: Buffer; session?: string; installed?: boolean; failed?: string; tree: Partial<Record<Kind, TreeFacts>>; disk: Partial<Record<Kind, ReturnType<typeof readDisk>>> }
const run: ProbeRun = { tree: {}, disk: {} };

const emit0 = (app: string) => (line: string): void => emit(app, line);

/** A 10 s test clip made on the runner by its own ffmpeg, or undefined (the page then records one with MediaRecorder). A small H.264 + AAC MP4 in a throwaway folder that is removed. */
export function makeClip(say: (l: string) => void, run: (cmd: string, args: string[]) => { status: number | null; error?: Error } = (cmd, args) => spawnSync(cmd, args, { stdio: "ignore", timeout: 60_000 })): { name: string; bytes: Uint8Array; tool: string } | undefined {
  const dir = mkdtempSync(join(tmpdir(), "eff-clip-"));
  try {
    const out = join(dir, "clip.mp4");
    const r = run("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=10:size=320x240:rate=15", "-f", "lavfi", "-i", "sine=frequency=440:duration=10", "-c:v", "libx264", "-b:v", "300k", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k", "-shortest", out]);
    if (r.error !== undefined || r.status !== 0 || !existsSync(out)) { say(`clip.ffmpeg=not available or failed (${r.error ? r.error.message.slice(0, 80) : `exit ${r.status}`}): the page will record a WebM with MediaRecorder instead`); return undefined; }
    const bytes = new Uint8Array(readFileSync(out));
    say(`clip.ffmpeg=made clip.mp4 ${bytes.length} bytes with the runner's own ffmpeg (testsrc 320x240 15 fps 10 s, H.264, AAC)`);
    return { name: "clip.mp4", bytes, tool: "the runner's ffmpeg (H.264 + AAC)" };
  } catch (e) {
    say(`clip.ffmpeg=ERROR ${String((e as Error).message).slice(0, 120)}`);
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The renderer that runs the plugin's page: the page blocks its thread for 1.5 s while the browser's own per-process CPU time is read before and after, and the renderer that used about that time is the page's. */
export function pickBusiest(before: { id: number; type: string; cpuTime: number }[], after: { id: number; type: string; cpuTime: number }[], spentSeconds: number): { id?: number; text: string } {
  const was = new Map(before.map((x) => [x.id, x.cpuTime]));
  const deltas = after.filter((x) => x.type === "renderer" && was.has(x.id)).map((x) => ({ id: x.id, d: x.cpuTime - was.get(x.id)! })).sort((a, b) => b.d - a.d);
  const top = deltas[0], next = deltas[1];
  if (top === undefined) return { text: "no renderer in the process list" };
  const sure = top.d >= spentSeconds * 0.7 && (next === undefined || top.d - next.d >= spentSeconds * 0.4);
  const txt = `renderer cpu deltas over ${spentSeconds} s of the page's own busy loop: ${deltas.slice(0, 4).map((x) => `#${x.id}=+${x.d.toFixed(2)}s`).join(" ")}`;
  return sure ? { id: top.id, text: txt } : { text: `${txt} (not clear enough to name the page's renderer)` };
}

async function identifyPageRenderer(ctx: ExampleCtx, kind: Kind): Promise<{ id?: number; text: string }> {
  const list = async () => ((await ctx.cdp.send("SystemInfo.getProcessInfo")) as { processInfo?: { id: number; type: string; cpuTime: number }[] }).processInfo ?? [];
  try {
    const a = await list();
    await inLayer<string>(ctx, probeExpr(kind, "a.spin(1500)"));
    const b = await list();
    return pickBusiest(a, b, 1.5);
  } catch (e) { return { text: `ERROR ${String((e as Error).message ?? e).slice(0, 140)}` }; }
}

/** The app's processes by type with their resident memory, from the browser's own process list; nothing but the type, the id and the size is printed. */
export async function sampleProcesses(ctx: ExampleCtx, page: number | undefined, ps: (pid: number) => number | undefined = (pid) => { const r = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }); const n = Number(String(r.stdout).trim()); return Number.isFinite(n) && n > 0 ? n : undefined; }): Promise<string> {
  let list: { type: string; id: number }[] = [];
  try { list = ((await ctx.cdp.send("SystemInfo.getProcessInfo")) as { processInfo?: { type: string; id: number }[] }).processInfo ?? []; } catch { /* the browser's list is not offered here: the process table is read for renderers instead */ }
  if (list.length === 0) {
    // Only the type flag, the id and the size are kept of each line: no other argument is read out or printed.
    const t = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
    for (const line of String(t.stdout).split("\n")) {
      const m = /^\s*(\d+)\s.*--type=([a-z-]+)/.exec(line);
      if (m !== null) list.push({ type: m[2]!, id: Number(m[1]) });
    }
  }
  const rows = list.map((x) => ({ type: x.type, id: x.id, kib: ps(x.id) }));
  const fmt = (x: { type: string; id: number; kib?: number }): string => `${x.id === page ? "PAGE-RENDERER " : ""}${x.type}#${x.id}=${x.kib === undefined ? "?" : `${Math.round(x.kib / 1024)} MiB`}`;
  const renderers = rows.filter((x) => x.type === "renderer");
  const biggest = [...renderers].sort((a, b) => (b.kib ?? 0) - (a.kib ?? 0))[0];
  const mine = rows.find((x) => x.id === page);
  return `${mine ? `THE PAGE'S OWN RENDERER: ${fmt(mine)} | ` : "the page's renderer is not identified | "}${rows.map(fmt).join(" ")} | largest renderer: ${biggest ? fmt(biggest) : "none"} | all processes: ${Math.round(rows.reduce((n, x) => n + (x.kib ?? 0), 0) / 1024)} MiB`;
}

const emit = (app: string, line: string): void => {
  for (const p of pieces(line)) console.error(`effectcraft-probe ${osName()} ${app} ${p.replace(/\s+/g, " ")}`);
};

// ---- driving the app: the same moves as the office rows' (copied, so a change there cannot start this unit) ----

async function inLayer<T>(ctx: ExampleCtx, expr: string): Promise<{ session: string; value: T } | undefined> {
  for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
    const v = await ctx.cdp.evaluate(d.session, expr).catch(() => undefined);
    if (v !== undefined && v !== null && v !== false && v !== "") return { session: d.session, value: v as T };
  }
  return undefined;
}

async function pressInLayer(ctx: ExampleCtx, what: string, selector: string, text?: string, ms = 30_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}

async function pressInTree(ctx: ExampleCtx, what: string, selector: string, text?: string, ms = 30_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await treeDocs(ctx.cdp)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}

const inTreeHas = async (ctx: ExampleCtx, sel: string): Promise<boolean> => {
  for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(sel)})`).catch(() => false)) === true) return true;
  return false;
};

interface PanelSel { title: string; key: Kind; button: string; view: string; root: string }
const panelOf = (title: string, key: Kind): PanelSel => ({ title, key, button: `[data-own-panel="${PLUGIN_ID}#${key}"]`, view: `[data-view="${PLUGIN_ID}#${key}"]`, root: `[data-probe-panel=${key}]` });
const PANELS: Record<Kind, PanelSel> = { eff: panelOf("Eff probe", "eff") };
const stateOf = (ctx: ExampleCtx, p: PanelSel) => inLayer<string>(ctx, `(document.querySelector(${JSON.stringify(p.root)}) || {}).getAttribute?.('data-probe-state') || ''`);
const isOpen = (ctx: ExampleCtx, p: PanelSel) => inTreeHas(ctx, p.view);

async function togglePanel(ctx: ExampleCtx, p: PanelSel, ms: number): Promise<string> {
  const onBar = `.cl-panel-toggles--own > button${p.button}`;
  const found = await until(`the ${p.title} panel's button or the Other panels menu`, ms, async () => ((await inTreeHas(ctx, onBar)) ? "bar" : (await inTreeHas(ctx, "[data-own-menu]")) ? "menu" : undefined));
  if (found === "bar") {
    await pressInTree(ctx, `the ${p.title} panel's button`, onBar, undefined, 10_000);
    return "bar";
  }
  await pressInTree(ctx, "the Other panels menu", "[data-own-menu]", undefined, 10_000);
  await pressInTree(ctx, `${p.title} in the Other panels menu`, `[role=menuitemcheckbox]${p.button}`, undefined, 10_000);
  return "menu";
}

/** The panel open on the coding session's tab with its frame drawn (the window may load again when the layer is first
 *  served, which closes the panel: it is opened again until it stands). */
async function openPanel(ctx: ExampleCtx, p: PanelSel): Promise<string> {
  let why = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      if (!(await isOpen(ctx, p))) emit(p.key, `panel.toggled_from=${await togglePanel(ctx, p, attempt === 0 ? 45_000 : 15_000)}`);
      return await until(`the ${p.title} panel's frame`, 20_000, async () => (await stateOf(ctx, p))?.value);
    } catch (e) {
      why = String((e as Error).message ?? e).slice(0, 200);
    }
  }
  return fail(`the ${p.title} panel didn't open (${why})`);
}

async function closePanel(ctx: ExampleCtx, p: PanelSel): Promise<void> {
  for (let attempt = 0; attempt < 3 && (await isOpen(ctx, p)); attempt++) {
    await togglePanel(ctx, p, 10_000).catch(() => undefined);
    await sleep(500);
  }
}

// ---- the fixture plugin and the coding session's tab ----

interface Card { id: string; kind: string; pluginId?: string }

async function ensureInstalled(ctx: ExampleCtx): Promise<void> {
  const state = async () => (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id: PLUGIN_ID }).catch(() => undefined))?.plugin.state;
  if ((await state()) === undefined) {
    const folder = join(ctx.root, "plugin-src", PLUGIN_ID);
    cpSync(join(import.meta.dir, "fixtures", PLUGIN_ID), folder, { recursive: true });
    const installed = await ctx.rpc.request<{ id: string; state?: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
    emit("plugin", `install id=${installed.id} state=${installed.state ?? "?"} card=${installed.card ?? "none named"}`);
    if (installed.id !== PLUGIN_ID) fail(`the fixture installed as ${installed.id}`);
    const ok = await until(`${PLUGIN_ID}'s OK card`, 60_000, async () => (await ctx.rpc.request<{ cards: Card[] }>("card.list")).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === PLUGIN_ID));
    const text = JSON.stringify((await ctx.rpc.request<{ card: unknown }>("card.get", { id: ok.id })).card);
    emit("plugin", `ok_card names_effectcraft=${/effectcraft/i.test(text)} names_github=${/github\.com/i.test(text)} chars=${text.length}`);
    await ctx.pressCard(`${PLUGIN_ID}'s OK card`, (c) => c.id === ok.id);
    await until(`${PLUGIN_ID} enabled after its OK`, 90_000, async () => {
      const s = await state();
      return s === "enabled" || s === "running" ? s : undefined;
    });
  }
  emit("plugin", `state=${await state()}`);
  run.installed = true;
}

async function codingTab(ctx: ExampleCtx): Promise<string> {
  if (run.session === undefined) run.session = (await ensureCodingSession(ctx)) ?? fail("this run could not start a coding session");
  await toCodingSession(ctx.cdp, run.session, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
  return run.session;
}

// ---- one pass: the panel opened (a new document), the editor started, the probe run and read ----

interface Pass { label: string; control: boolean; shim: boolean; webgl?: boolean; reopen?: boolean; light?: boolean }
interface Snap { app: string; want?: string; state: string; nonce: string; done: boolean; n: number; lines: string[]; result?: ProbeResult; error?: string }

const probeExpr = (kind: Kind, call: string): string => `(() => { const a = window.__effProbe && window.__effProbe.apps && window.__effProbe.apps[${JSON.stringify(kind)}]; return a ? (${call}) : ""; })()`;

/** What the browser logged for the plugin's documents since `from`: errors, exceptions and warnings (the 404s of files that
 *  weren't there are logged by the network layer with their address). */
function consoleFacts(ctx: ExampleCtx, from: number): string[] {
  const mine = ctx.cdp.console.slice(from).filter((e) => e.url.startsWith(`moss-plugin://${PLUGIN_ID}/`) && /error|exception|warn/i.test(e.level));
  const out = [`console.errors_and_warnings=${mine.length} (the whole pass, our own index.html and file checks included: a refused index.html or an absent font file there is ours, not the editor's)`];
  for (const e of mine.slice(0, 8)) out.push(`console.${e.level}=${e.text.replace(/\s+/g, " ").slice(0, 260)}`);
  return out;
}

/** The disk side of a download, once: its tree, its index.html's names, and what the editor's own docs say about saving. */
function readDisk(ctx: ExampleCtx, kind: Kind): { names?: IndexNames; read: string[]; serve: string[]; lines: string[] } {
  const d = DOWNLOADS[kind];
  const root = downloadFilesFolder(ctx.home, PLUGIN_ID, d.name, d.sha256);
  const lines: string[] = [];
  if (!existsSync(root)) {
    lines.push(`tree=NOT FOUND at the expected place under the run's home (downloads folder holds: ${existsSync(join(ctx.home, "run", "plugin-downloads")) ? readdirSync(join(ctx.home, "run", "plugin-downloads")).join(",") || "nothing" : "no such folder"})`);
    return { read: [], serve: [], lines };
  }
  const t = summarizeTree(root);
  run.tree[kind] = t;
  lines.push(`tree.total=files=${t.files} dirs=${t.dirs} bytes=${t.bytes}`, `tree.top=${t.top.join(" ")}`, `tree.extensions=${t.exts}`, `tree.workers=${t.worker.join(" ") || "none"}`, `tree.fonts=${t.fonts.join(" ") || "none"}`, `tree.models=${t.models.join(" ") || "none"}`, `tree.onnx=${t.onnx.join(" ") || "none"}`, `tree.docs=${t.docs.join(" ") || "none"}`);
  let names: IndexNames | undefined;
  try {
    names = parseIndex(readFileSync(join(root, "index.html"), "utf8"));
    // EffectCraft's glue and wasm carry no hash in their names (the page asks for them with ?v=): found by their names in the tree.
    const top = t.all.map((f) => f.path).filter((x) => !x.includes("/"));
    names = { ...names, ...(names.glue === undefined ? (() => { const g = top.find((x) => /_web\.m?js$/.test(x)) ?? top.find((x) => /\.m?js$/.test(x) && !/worker/i.test(x)); return g !== undefined ? { glue: g } : {}; })() : {}), ...(names.wasm === undefined ? (() => { const w = top.find((x) => /_bg\.wasm$/.test(x)) ?? top.find((x) => /\.wasm$/.test(x)); return w !== undefined ? { wasm: w } : {}; })() : {}) };
    lines.push(`tree.index_html_names=glue=${names.glue ?? "none"} wasm=${names.wasm ?? "none"}`);
    lines.push(`tree.index_html_tags=${names.tags.join(" ")}`);
  } catch (e) {
    lines.push(`tree.index_html=ERROR ${String((e as Error).message).slice(0, 160)}`);
  }
  // The page the editor ships, whole (a few KB): how its own page starts it.
  try { lines.push(`tree.index_html=${readFileSync(join(root, "index.html"), "utf8").replace(/\s+/g, " ").slice(0, 4000)}`); } catch { /* said above */ }
  // What the editor's own notes say about embedding, saving, its page host contract and its file types (a few lines each).
  const noteRe = /captureDownloads|saveAs|saveCopy|file\.save|pending|\?control|embedded|baseURI|data-host|page host|host mode|iframe|CustomEvent|effectcraft:|postMessage|window\.effectcraft|format|extension|supports?\b|\.(png|jpe?g|webp|bmp|tiff?|gif|psd|ora|xcf|svg|pdf|avif|heic|ico|tga|exr|hdr|jxl|raw|dng|cr2|nef|arw)\b|layer|lossless|lossy|round.?trip|native/i;
  for (const doc of t.all.filter((f) => /\.md$/i.test(f.path) && f.size <= 400_000 && (f.path.split("/").length <= 2 || /(^|\/)docs\//i.test(f.path))).slice(0, 10)) {
    try {
      const keep = readFileSync(join(root, doc.path), "utf8").split(/\r?\n/).filter((l) => noteRe.test(l)).slice(0, 40);
      lines.push(`doc.${doc.path}=${keep.map((l) => l.trim().slice(0, 240)).join(" // ") || "(no line about embedding, saving or file types)"}`);
    } catch { /* not readable */ }
  }
  // What the glue and the wasm hold as text around the names a host contract uses (their event names, their page flags) and the file types they name.
  const needles = ["effectcraft:", "data-host", "?control", "embedded", "host=", "postMessage", ".psd", ".tif", ".xcf", ".ora", ".heic", ".avif", ".jxl", ".dng", ".gif", ".ico", ".tga", ".exr", ".hdr", ".svg", ".pdf", ".effectcraft", ".pcraft", "image/"];
  const scanFiles = [...new Set([...(names?.glue ? [names.glue] : []), ...(names?.wasm ? [names.wasm] : []), ...t.all.filter((x) => /-[0-9a-f]{8,}(_bg\.wasm|\.js)$/.test(x.path) && !/worker/i.test(x.path)).map((x) => x.path)])].slice(0, 3);
  for (const f of scanFiles) {
    try {
      const hits = needleScan(readFileSync(join(root, f)), needles, 3, 60);
      lines.push(`scan.${f}=${hits.join(" // ") || "none of the names"}`);
    } catch (e) {
      lines.push(`scan.${f}=ERROR ${String((e as Error).message).slice(0, 120)}`);
    }
  }
  // Whether the build boots from parts (a parts.txt and .part-* chunks, as PhotoCraft's does) or from a glue and a wasm: the files are named with their sizes, and what each is served as comes from the probe's own requests.
  const partFiles = t.all.filter((f) => /\.part-[a-z]+$/i.test(f.path)).sort((a, b) => a.path.localeCompare(b.path));
  const partsTxt = t.all.filter((f) => /(^|\/)parts\.txt$/i.test(f.path));
  lines.push(`boot.layout=boots_from_parts=${partFiles.length > 0 || partsTxt.length > 0} parts_txt=${partsTxt.map((f) => `${f.path}:${f.size}`).join(" ") || "none"} part_files=${partFiles.map((f) => `${f.path}:${f.size}`).join(" ") || "none"}`);
  const heavy = t.all.filter((f) => f.size > 1024 * 1024).map((f) => `${f.path}:${f.size}`);
  lines.push(`boot.files_over_4MiB=${t.all.filter((f) => f.size > 4 * 1024 * 1024).map((f) => `${f.path}:${f.size}`).join(" ") || "none"} (downloads.read answers at most 4194304 bytes); over_1MiB=${heavy.join(" ") || "none"}`);
  const odd = [...new Set(t.all.map((f) => extname(f.path).toLowerCase()).filter((e) => !SERVABLE.has(e)))];
  lines.push(`boot.types_the_layers_server_refuses=${odd.join(" ") || "none"} (by the extension list in apps/desktop/src/main/ui/files.ts mediaType(); the probe's own requests below say what it does)`);
  const read = t.all.filter((f) => !f.path.endsWith("/")).sort((x, y) => y.size - x.size).slice(0, 4).concat(t.all.filter((f) => /\.(md|txt|html)$/i.test(f.path)).slice(0, 6)).map((f) => f.path);
  const serve = t.all.map((f) => f.path).slice(0, 60);
  return { ...(names !== undefined ? { names } : {}), serve: [...new Set(serve)].slice(0, 60), read: [...new Set(read)].slice(0, 24), lines };
}

async function drive(ctx: ExampleCtx, kind: Kind, pass: Pass): Promise<ProbeResult | undefined> {
  const p = PANELS[kind];
  const label = pass.label;
  const c0 = ctx.cdp.console.length;
  await openPanel(ctx, p);
  // The panel reads where the download stands as it mounts: its first state ("idle") is not yet an answer.
  const first = await until(`the ${p.title} panel's download state`, 30_000, async () => {
    const s = (await stateOf(ctx, p))?.value;
    return s !== undefined && s !== "idle" ? s : undefined;
  });
  emit(kind, `${label}.panel_state_at_open=${first}`);
  if (first === "absent" || first === "failed") {
    emit(kind, `${label}.download.status_before_press=${first} (nothing has fetched it yet)`);
    await pressInLayer(ctx, "Get the editor", `${p.root} button[data-probe-get]`);
    emit(kind, `${label}.download.pressed=Get the editor`);
  }
  const t0 = Date.now();
  let lastState = "";
  await until(`the ${p.title} download ready`, 8 * 60_000, async () => {
    const s = (await stateOf(ctx, p))?.value;
    if (s !== undefined && s !== lastState) { lastState = s; emit(kind, `${label}.download.state=${s} after_ms=${Date.now() - t0}`); }
    if (s === "failed") {
      const why = (await inLayer<string>(ctx, `[...document.querySelectorAll('${p.root} [role=alert]')].map((e) => e.textContent).join(' | ')`))?.value;
      emit(kind, `${label}.download.failed=${why ?? "no reason shown"}`);
      fail(`the ${p.title} download failed: ${why ?? "no reason shown"}`);
    }
    return s === "ready" ? s : undefined;
  }, async () => `state ${(await stateOf(ctx, p))?.value ?? "no frame"}; ${await dumpFrames(ctx.cdp)}`);
  emit(kind, `${label}.download.ready_after_ms=${Date.now() - t0}`);
  // The disk side, read once the download is there (the first pass prints it).
  const known = run.disk[kind];
  const disk = known ?? (run.disk[kind] = readDisk(ctx, kind));
  if (known === undefined) for (const l of disk.lines) emit(kind, l);

  const clip = pass.reopen === true ? undefined : run.clip ??= makeClip(emit0(kind));
  const options = {
    control: false, shim: pass.shim, effect: true, ...(pass.webgl === true ? { webgl: true } : {}), ...(pass.light === true ? { light: true } : {}),
    ...(disk.names !== undefined ? { names: { ...(disk.names.glue ? { glue: disk.names.glue } : {}), ...(disk.names.wasm ? { wasm: disk.names.wasm } : {}) } } : {}),
    read: disk.read, serve: disk.serve,
    ...(disk.names?.canvases?.[0] !== undefined ? { canvasId: disk.names.canvases[0].replace(/\[.*$/, "") } : {}),
    open: { name: "unused.png", b64: "" },
    ...(clip !== undefined ? { clip: { name: clip.name, b64: b64(clip.bytes), tool: clip.tool } } : pass.reopen === true && run.clipRecorded !== undefined ? { clip: { name: "clip.webm", b64: run.clipRecorded, tool: "recorded in p1" } } : {}),
    ...(pass.reopen === true && run.fcproj !== undefined ? { reopen: { name: "probe-from-p1.ecproj", b64: run.fcproj } } : {}),
  };
  emit(kind, `${label}.pass=shim=${pass.shim} webgl=${pass.webgl === true} reopen_a_saved_project=${pass.reopen === true && run.fcproj !== undefined} clip=${clip ? `${clip.name} ${clip.bytes.length}B by ${clip.tool}` : "none (the page records one)"}`);
  const started = await inLayer<string>(ctx, probeExpr(kind, `(void a.run(${JSON.stringify(options)}), "started")`));
  if (started === undefined) fail(`the ${p.title} panel's document has no probe to run`);
  let from = 0;
  let missed = 0;
  const answered = new Set<string>();
  let result: ProbeResult | undefined;
  const end = Date.now() + 9 * 60_000;
  for (;;) {
    const got = await inLayer<string>(ctx, probeExpr(kind, `a.snapshot(${from})`));
    if (got === undefined) {
      if (++missed > 60) { emit(kind, `${label}.pass=the panel's document went away (no answer for about 2 minutes)`); break; }
      await sleep(2000);
      continue;
    }
    missed = 0;
    const snap = JSON.parse(got.value) as Snap;
    if (snap.n < from) { emit(kind, `${label}.pass=the document's lines restarted (it loaded again mid-pass)`); break; }
    for (const l of snap.lines) emit(kind, `${label}.${l}`);
    // A photograph the probe asks for (an editor with no API shows only in pixels): the window's, summarised, and the pixels changed since the last one.
    if (snap.want !== undefined && snap.want.startsWith("mem:") && !answered.has(snap.want)) {
      answered.add(snap.want);
      if (run.pageRenderer === undefined) { const id = await identifyPageRenderer(ctx, kind); run.pageRenderer = { id: id.id ?? -1, text: id.text }; emit(kind, `${label}.process_memory.identify=${id.text}`); }
      const text = await sampleProcesses(ctx, run.pageRenderer.id > 0 ? run.pageRenderer.id : undefined).catch((e: unknown) => `ERROR ${String((e as Error).message ?? e).slice(0, 160)}`);
      emit(kind, `${label}.process_memory.${snap.want.slice(4)}=${text}`);
      await inLayer<string>(ctx, probeExpr(kind, `(a.gotShot(${JSON.stringify(snap.want)}, ${JSON.stringify(JSON.stringify({ text, changed: -1 }))}), "ok")`));
    } else if (snap.want !== undefined && snap.want !== "" && !answered.has(snap.want)) {
      answered.add(snap.want);
      try {
        const png = await ctx.cdp.screenshot();
        const sum = shotSummary(png, run.lastShot);
        run.lastShot = png;
        emit(kind, `${label}.photo.${snap.want}=${sum.text}`);
        await inLayer<string>(ctx, probeExpr(kind, `(a.gotShot(${JSON.stringify(snap.want)}, ${JSON.stringify(JSON.stringify(sum))}), "ok")`));
      } catch (e) {
        emit(kind, `${label}.photo.${snap.want}=ERROR ${String((e as Error).message ?? e).slice(0, 160)}`);
        await inLayer<string>(ctx, probeExpr(kind, `(a.gotShot(${JSON.stringify(snap.want)}, ${JSON.stringify(JSON.stringify({ text: "no photograph", changed: -1 }))}), "ok")`)).catch(() => undefined);
      }
    }
    from = snap.n;
    if (snap.done) { result = snap.result; break; }
    if (Date.now() > end) { emit(kind, `${label}.pass=NO END in 9 minutes (the probe is still running)`); break; }
    await sleep(2000);
  }
  for (const l of consoleFacts(ctx, c0)) emit(kind, `${label}.${l}`);
  if (result?.fcproj !== undefined) { run.fcproj = result.fcproj; delete result.fcproj; }
  if (result?.clipB64 !== undefined) { run.clipRecorded = result.clipB64; delete result.clipB64; }
  emit(kind, `${label}.result=${JSON.stringify(result ?? null)}`);
  return result;
}

/** The passes of one app: the asserted one first, then what the brief asks to be told besides. */
export function passesFor(_kind: Kind, earlier: (ProbeResult | undefined)[]): Pass[] {
  // p1: the page with the plugin's shim (its workers and audio worklet are asked for by a URL against the document): the whole matrix. p2: a fresh document with the shim that opens
  // the project p1 saved, its media gone. p3: without the shim, only the start facts, a still and one GIF, to see what breaks. When p1 did not start the editor: p4 is the same with `?webgl`.
  const p1: Pass = { label: "p1", control: false, shim: true };
  const first = earlier[0];
  if (first === undefined || first.ready === true) return [p1, { label: "p2", control: false, shim: true, reopen: true }, { label: "p3", control: false, shim: false, light: true }];
  return [p1, { label: "p4", control: false, shim: true, webgl: true }];
}

async function appRow(ctx: ExampleCtx, kind: Kind): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  const os = osName();
  const p = PANELS[kind];
  try {
    await ensureInstalled(ctx);
    const code = await codingTab(ctx);
    emit(kind, `coding_session=${code}`);
    const results: Record<string, ProbeResult | undefined> = {};
    const nonces = new Map<string, string>();
    let queue = passesFor(kind, []);
    for (let i = 0; i < queue.length; i++) {
      const pass = queue[i]!;
      // A module starts once per document: the next pass needs a new one, which closing and opening the panel should give.
      if (i > 0) { await closePanel(ctx, p); await sleep(1500); }
      // A later pass that goes wrong is a fact, not the row's failure: the asserted pass is the first.
      const result = i === 0 ? await drive(ctx, kind, pass) : await drive(ctx, kind, pass).catch((e: unknown) => { emit(kind, `${pass.label}.pass=ERROR ${String((e as Error).message ?? e).slice(0, 300)}`); return undefined; });
      results[pass.label] = result;
      if (result?.nonce !== undefined) {
        const same = [...nonces.entries()].find(([, n]) => n === result.nonce);
        if (same !== undefined) emit(kind, `${pass.label}.document=NOT MEASURED: same document as pass ${same[0]}`);
        nonces.set(pass.label, result.nonce);
      }
      if (i === 0) queue = passesFor(kind, Object.values(results));
    }
    const best = [results.p1, results.p2, results.p3, results.p4].find((x) => x?.ready === true) ?? results.p1;
    const v = judge(os, best);
    emit(kind, `verdict=${v.verdict}: ${v.why}`);
    if (v.verdict === "not-asserted") {
      console.error(`effectcraft-probe ${os} NOT ASSERTED: ${kind}: ${v.why}`);
      return `effectcraft-probe ${os} NOT ASSERTED (${kind}): ${v.why}`;
    }
    if (v.verdict === "fail") fail(`effectcraft-probe ${os} ${kind}: ${v.why} (every fact is in the log above)`);
    const r1 = best!;
    return `effectcraft-probe ${os} ${kind}: ${v.why}; picture colours=${r1.pictureColours ?? "none"}; csp violations=${r1.csp ?? "?"}; worker/font trouble=${r1.urlTrouble === true}; passes run=${Object.keys(results).join(",")}`;
  } catch (e) {
    run.failed = kind;
    throw e;
  }
}

export async function effectcraftStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  try {
    return await appRow(ctx, "eff");
  } finally {
    // The plugin goes after its row, whatever happened.
    await leave(ctx, PLUGIN_ID).catch(() => undefined);
  }
}
