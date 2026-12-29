// The files a reply shows the person. Two doors, one set of entries (`files` on `assistant_message`, a
// `reply_files` event; `ReplyFile` in the protocol):
//
// * the `send_file` tool (`send-file-tool.ts`): any file, at the call, mid-turn too — the main door.
// * a Markdown picture in a reply's finished text (`![what](/path/pic.png)`): agents write those anyway, so the
//   engine still draws them. A Markdown link to a file is left as text; the tool is the way to attach a file.
//
// Either way each file is checked as THAT session (its read fence, its read rules, its key files), then by stat,
// then by size. A file that is refused, missing, a folder or unnameable gets NO entry (the reply's text stands as
// written; the tool answers the model in a plain line). A picture shown inline also gets a small JPEG preview
// (longest side 640, at most `REPLY_PREVIEW_MAX_BYTES`, at most `REPLY_PREVIEWS_MAX` per group), kept in the entry
// itself so it syncs and is deleted with the conversation's record. Nothing here is copied for opening: a door
// (open, show in folder, a phone's fetch) resolves and checks again when it is used. The engine never deletes,
// runs or loads a path taken from what a bot wrote; for a preview it only reads the file, after the read rules
// allowed it.
import { execFile } from "node:child_process";
import { mkdtemp, open, readFile, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { REPLY_FILE_SEND_MAX, REPLY_FILES_MAX, REPLY_PREVIEWS_MAX, REPLY_PREVIEW_MAX_BYTES, type ReplyFile } from "@waifucave/moss-protocol";
import type { ById } from "./file-by-id";
import { filmStill, isFilmName } from "./film-still";
import { shrinkPicture } from "./picture-shrink";

/** How long a reply with pictures is held while its files are checked; an entry not finished by then is `unchecked`. */
export const REPLY_FILES_CHECK_MS = 2_000;
/** How long one `send_file` call's checks may take (the model waits on its own tool, unlike a reply being recorded). */
export const SEND_FILE_CHECK_MS = 10_000;
/** The most characters of a link's text the scan looks back over for its `[`, and of one target. */
const LABEL_LOOKBACK = 600;
const TARGET_MAX = 1_024;

/** What the driver event of a finished reply says: its whole text. An ACP agent's `agent_text_end` (the whole joined reply)
 *  or an `agent_text` with no `reply` id (a reply that came whole); the runtime's `assistant_message`. Never an `agent_text`
 *  that carries a `reply`: that is one piece of a reply still being told (its end says the whole). */
export function finalReplyText(event: { type: string; [key: string]: unknown }): string | undefined {
  const text = event["text"];
  if (typeof text !== "string" || text === "") return undefined;
  if (event.type === "assistant_message" || event.type === "agent_text_end") return text;
  if (event.type === "agent_text" && event["reply"] === undefined) return text;
  return undefined;
}

export interface ReplyTarget {
  /** The target as the reply wrote it (angle brackets and any title taken off). */
  written: string;
  /** Written with the picture syntax `![…](…)`. */
  image: boolean;
}

/** A target that names a place on a disk or in the folder tree: `/abs`, `~/…`, `file:`, a drive path, `home/<Computer>/…`. */
export function isLocalTarget(t: string): boolean {
  if (t === "" || t.length > TARGET_MAX) return false;
  if (/^file:/i.test(t)) return true;
  if (/^[A-Za-z]:[\\/]/.test(t)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return false;
  return t.startsWith("/") || t.startsWith("~/") || /^home\/[^/]+\/./.test(t) || /^(disk|bots)\/[^/]+\/./.test(t);
}

/** The text with fenced code blocks and inline code taken out (a link written as code is code). */
function withoutCode(text: string): string {
  const out: string[] = [];
  let fence: string | undefined;
  for (const line of text.split("\n")) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === undefined && m !== null) { fence = m[1]![0]!; out.push(""); continue; }
    if (fence !== undefined) {
      if (m !== null && m[1]![0] === fence) fence = undefined;
      out.push("");
      continue;
    }
    out.push(line.replace(/`[^`\n]*`/g, (c) => " ".repeat(c.length)));
  }
  return out.join("\n");
}

/** Every Markdown link or image in the text, in the order it appears, whose target names a local file. Tolerant: a path
 *  with spaces raw (`[a](/my docs/a b.pdf)`) or inside `<…>`, a path with parentheses in it, a trailing `"title"`. */
export function scanReplyTargets(text: string): ReplyTarget[] {
  const src = withoutCode(text);
  const found: ReplyTarget[] = [];
  for (let i = src.indexOf("]("); i >= 0; i = src.indexOf("](", i + 1)) {
    // The `[` this `]` closes (a link's text may hold brackets in pairs).
    let depth = 0;
    let open = -1;
    for (let j = i; j >= 0 && i - j <= LABEL_LOOKBACK; j--) {
      const c = src[j];
      if (c === "]") depth++;
      else if (c === "[") { depth--; if (depth === 0) { open = j; break; } }
    }
    if (open < 0) continue;
    const image = open > 0 && src[open - 1] === "!";
    let k = i + 2;
    while (k < src.length && (src[k] === " " || src[k] === "\t")) k++;
    let target: string | undefined;
    if (src[k] === "<") {
      const end = src.indexOf(">", k + 1);
      const nl = src.indexOf("\n", k + 1);
      if (end > 0 && (nl < 0 || end < nl)) target = src.slice(k + 1, end);
    } else {
      // Up to the parenthesis that closes the link, counting pairs inside; one line.
      let d = 0;
      let e = k;
      for (; e < src.length && src[e] !== "\n"; e++) {
        if (src[e] === "(") d++;
        else if (src[e] === ")") { if (d === 0) break; d--; }
      }
      if (e < src.length && src[e] === ")") target = src.slice(k, e).replace(/\s+("[^"]*"|'[^']*')\s*$/, "").trim();
    }
    if (target === undefined) continue;
    target = target.replace(/\\([()<>\[\] ])/g, "$1");
    if (isLocalTarget(target)) found.push({ written: target, image });
  }
  return found;
}

/** The Markdown pictures in a reply's text: the only targets the scan turns into entries. */
export function replyImageTargets(text: string): ReplyTarget[] {
  if (!text.includes("](")) return [];
  return scanReplyTargets(text).filter((t) => t.image);
}

/** Whether the text names a local picture, by the scan above (what decides that a reply is held for the check). */
export function hasLocalFileTargets(text: string): boolean {
  return replyImageTargets(text).length > 0;
}

const PICTURE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".heic", ".heif", ".avif", ".svg"]);

/** Whether a file name ends as a picture's. */
export function isPictureName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot >= 0 && PICTURE_EXT.has(name.slice(dot).toLowerCase());
}

/** Where a written target is, once its own spelling is undone: a real path on a disk (a computer's own, whichever it is), or a
 *  folder-tree path. `~/` is the session's computer's home. */
export type Written = { path: string } | { tree: string };

export function writtenPlace(written: string, userHome: string = homedir()): Written | undefined {
  if (/^file:/i.test(written)) {
    try {
      return { path: fileURLToPath(written) };
    } catch {
      return undefined;
    }
  }
  if (written.startsWith("~/")) return { path: `${userHome.replace(/[\\/]+$/, "")}/${written.slice(2)}` };
  if (written.startsWith("/") || /^[A-Za-z]:[\\/]/.test(written)) return { path: written };
  return { tree: written };
}

/** `as`: the id it was promised under. `once`: content given before keeps its id. */
export interface Keeping { as?: string; once?: true }

/** Where a place is and what the session may do there: the engine's own seams, made per session. */
export interface ReplyFilesDeps {
  /** A tree path as a place: whether it is on this computer (then `path` is real), or on another (`computer`). Undefined: not a place. */
  locateTree(tree: string): { computer: string; local: boolean; path?: string } | undefined;
  /** A real path on this computer as its folder-tree path, for the entry; undefined when it has none. */
  treePathOf(realPath: string): string | undefined;
  /** Whether THAT session's own Read may read this real path here (its read fence, its read rules, its key files): the reason when
   *  not, in plain words that never say what the file is. */
  refusal(realPath: string): string | undefined | Promise<string | undefined>;
  /** What a file is: the size of a file, `"folder"`, `"missing"`; for a file on another computer through the link (`"offline"` when
   *  that computer can't be reached). Defaults to this computer's disk. */
  statLocal?(realPath: string): Promise<{ size: number } | "folder" | "missing">;
  statTree?(tree: string): Promise<{ size: number } | "folder" | "missing" | "offline">;
  /** A picture's preview: base64 JPEG (`REPLY_PREVIEW_MAX_BYTES` bytes at most), or undefined when none could be made
   *  (an unreadable picture, a platform with no way to shrink it): the entry then draws as a card. Defaults to
   *  `makePreview`. Only ever called for a local picture that passed the checks. */
  preview?(realPath: string): Promise<string | undefined>;
  /** The library's copy of a file that passed the checks, as it is now (`kept-files/`): its id, or why it isn't taken. `real`: here;
   *  `tree`: on another environment, read there as this session reads it. */
  keep?(at: { real: string } | { tree: string }, f: { name: string; size: number }, o?: Keeping): Promise<{ id: string } | { why: "large" | "full" | "missing" }>;
  /** A file of this session's by the library's id, as it is shown again (`file-by-id.ts`). None: there is no library here. */
  byId?(id: string): Promise<ById>;
  /** A tool of this conversation named the id beside a file it saved, and nothing is kept under it yet: that path. */
  promised?(id: string): Promise<string | undefined>;
  /** A file was put into the library to be sent later: the person then opens the original while it is what was put there. */
  madeFrom?(id: string, entry: ReplyFile): void;
  /** The same for a file or picture the person attached, by the path in their message: its id at once, or none. */
  attach?(path: string): string | undefined;
  /** The most a file may be and still be sent over the link. */
  sendMax?: number;
  /** How long the whole check may take. */
  timeoutMs?: number;
  /** Timer seam for tests. */
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (t: unknown) => void;
}

async function diskStat(path: string): Promise<{ size: number } | "folder" | "missing"> {
  try {
    const st = await stat(path);
    return st.isFile() ? { size: st.size } : st.isDirectory() ? "folder" : "missing";
  } catch {
    return "missing";
  }
}

/** A picture's declared size from its header (PNG, JPEG, GIF, WebP, BMP), for the preview's pixel check and the
 *  as-is path: `undefined` when the header gives none. Header bytes only; nothing is decoded. */
export function headerDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  const u16be = (o: number) => (bytes[o]! << 8) | bytes[o + 1]!;
  const u16le = (o: number) => bytes[o]! | (bytes[o + 1]! << 8);
  const u32be = (o: number) => ((bytes[o]! << 24) | (bytes[o + 1]! << 16) | (bytes[o + 2]! << 8) | bytes[o + 3]!) >>> 0;
  const i32le = (o: number) => bytes[o]! | (bytes[o + 1]! << 8) | (bytes[o + 2]! << 16) | (bytes[o + 3]! << 24);
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52) {
    return { width: u32be(16), height: u32be(20) };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    let pos = 2;
    while (pos + 3 < bytes.length) {
      if (bytes[pos] !== 0xff) { pos++; continue; }
      let mp = pos + 1;
      while (bytes[mp] === 0xff && mp + 1 < bytes.length) mp++;
      const marker = bytes[mp]!;
      if (marker === 0xd9 || marker === 0xda) return undefined;
      if (marker >= 0xd0 && marker <= 0xd7) { pos = mp + 1; continue; }
      if (mp + 3 >= bytes.length) return undefined;
      const len = u16be(mp + 1);
      if (SOF.has(marker)) return mp + 7 < bytes.length ? { height: u16be(mp + 4), width: u16be(mp + 6) } : undefined;
      pos = mp + 1 + len;
    }
    return undefined;
  }
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return { width: u16le(6), height: u16le(8) };
  if (bytes.length >= 30 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (chunk === "VP8 ") return bytes[23] === 0x9d ? { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff } : undefined;
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = (bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)) >>> 0;
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") return { width: 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)), height: 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) };
    return undefined;
  }
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) return { width: i32le(18), height: Math.abs(i32le(22)) };
  return undefined;
}

/** The most pixels a preview will decode: the runtime Read tool's own declared-size limit (100 megapixels). */
const PREVIEW_MAX_PIXELS = 100_000_000;

function execFileAsync(file: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 10_000, maxBuffer: 1024 * 1024 }, (err) => resolve(err === null));
  });
}

/**
 * A small JPEG preview of a local picture file: longest side 640, at most `REPLY_PREVIEW_MAX_BYTES` bytes, base64.
 * A JPEG already within both caps rides as it is (on every platform). Anything else is shrunk through macOS's own
 * `sips` on a Mac and the runtime's own decoder elsewhere (`picture-shrink.ts`). The file is only
 * read (by `sips` or here), never written; the shrink's output is a fresh temp file, removed after. `undefined`
 * when no preview could be made within the caps, or of a film where the system can't make a still (the entry then draws as a card). Never throws. `limits`: a smaller
 * picture than a reply's (`picture-previews.ts`). `name`: what the file is called, where its path doesn't say it (the library's copies).
 */
export async function makePreview(realPath: string, limits: { side: number; maxBytes: number } = { side: 640, maxBytes: REPLY_PREVIEW_MAX_BYTES }, name = realPath): Promise<string | undefined> {
  try {
    const st = await stat(realPath);
    if (!st.isFile()) return undefined;
    // A film: a still of it, made as small as any picture.
    if (isFilmName(name)) {
      const dir = await mkdtemp(join(tmpdir(), "moss-film-still-"));
      try {
        const still = await filmStill(realPath, name, dir, limits.side);
        return still === undefined ? undefined : await makePreview(still, limits);
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    // A JPEG already within the caps rides as it is, on every platform: header first for the pixel check.
    let head: Buffer | undefined;
    {
      const h = await open(realPath, "r");
      try {
        const buf = Buffer.alloc(64 * 1024);
        const { bytesRead } = await h.read(buf, 0, buf.length, 0);
        head = buf.subarray(0, bytesRead);
      } finally {
        await h.close();
      }
    }
    const dims = headerDimensions(head);
    const tooManyPixels = dims !== undefined && dims.width * dims.height > PREVIEW_MAX_PIXELS;
    if (tooManyPixels) return undefined;
    const isJpeg = head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    if (isJpeg && st.size <= limits.maxBytes && dims !== undefined && Math.max(dims.width, dims.height) <= limits.side) {
      const bytes = await readFile(realPath);
      return bytes.length <= limits.maxBytes ? bytes.toString("base64") : undefined;
    }
    if (process.platform !== "darwin") {
      const bytes = await shrinkPicture(realPath, { ...limits, maxPixels: PREVIEW_MAX_PIXELS });
      return bytes === undefined ? undefined : Buffer.from(bytes).toString("base64");
    }
    const dir = await mkdtemp(join(tmpdir(), "moss-reply-preview-"));
    try {
      for (const quality of [70, 45, 25]) {
        const out = join(dir, `p${quality}.jpg`);
        const ok = await execFileAsync("/usr/bin/sips", ["-Z", String(limits.side), "-s", "format", "jpeg", "-s", "formatOptions", String(quality), realPath, "--out", out]);
        if (!ok) continue;
        const bytes = await readFile(out).catch(() => undefined);
        if (bytes === undefined) continue;
        const served = headerDimensions(bytes);
        if (served === undefined || Math.max(served.width, served.height) > limits.side) continue;
        if (bytes.length <= limits.maxBytes) return bytes.toString("base64");
      }
      return undefined;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch {
    return undefined;
  }
}

const NAME_MAX = 255;

function nameOf(written: string, place: Written | undefined): string {
  const raw = place !== undefined && "path" in place ? place.path : written;
  const last = basename(raw.replace(/\\/g, "/")) || raw;
  try {
    return (decodeURIComponent(last) || last).slice(0, NAME_MAX);
  } catch {
    return last.slice(0, NAME_MAX);
  }
}

export const REASONS = {
  missing: "The file isn't there.",
  folder: "That is a folder, not a file.",
  offline: "The environment holding it can't be reached now.",
  tooLarge: "Too large to send to a phone.",
  unchecked: "Not checked yet.",
  unnamed: "That isn't a place MOSS can name.",
} as const;

/** One file to check, as a door resolved it: what was given, where it is, and how it should draw. */
export interface ReplyCheck {
  /** The path as given (a reply's written target, a `send_file` call's path): carried on the entry, never opened from. */
  written: string;
  /** Where the file is: a real path on this computer, or a folder-tree path (any computer). */
  place: Written | undefined;
  /** Given with the picture syntax, or a picture's name: eligible for the inline drawing and a preview. */
  picture: boolean;
  /** `attach`: never drawn inline, whatever the type (no preview made). Left out: by type. */
  attach?: boolean;
  /** How the library keeps it. */
  keeping?: Keeping;
}

export type Checked =
  | { entry: ReplyFile; /** It is shown, but the library couldn't take it. */ notKept?: "large" | "full" }
  /** No entry: the reason the door answers with (a tool line, or silence for the scan). */
  | { drop: string };

/** What `made` brings within so long, else nothing. */
async function within<T>(made: Promise<T>, ms: number, deps: ReplyFilesDeps): Promise<T | undefined> {
  const set = deps.setTimeout ?? ((fn, wait) => setTimeout(fn, wait)), clear = deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let timer: unknown;
  try {
    return await Promise.race([made, new Promise<undefined>((done) => { timer = set(() => done(undefined), ms); })]);
  } finally { clear(timer); }
}

async function checkOne(n: number, c: ReplyCheck, deps: ReplyFilesDeps, wantPreview: boolean): Promise<Checked> {
  const name = nameOf(c.written, c.place);
  const kind: ReplyFile["kind"] = c.picture && c.attach !== true && isPictureName(name) ? "picture" : "file";
  const base = { n, written: c.written.slice(0, 1024), name: name === "" ? "file" : name, kind };
  const film = c.attach !== true && isFilmName(name);
  try {
    if (c.place === undefined) return { drop: REASONS.unnamed };
    let real: string | undefined;
    let tree: string | undefined;
    let remote = false;
    if ("path" in c.place) {
      real = c.place.path;
      tree = deps.treePathOf(real);
    } else {
      const at = deps.locateTree(c.place.tree);
      if (at === undefined) return { drop: REASONS.unnamed };
      tree = c.place.tree;
      if (at.local && at.path !== undefined) real = at.path;
      else remote = true;
    }
    const common = tree === undefined ? {} : { treePath: tree.slice(0, 1024) };
    // 1. THAT session's own read rules, on this computer's files. A file on another computer is judged there when it is used.
    if (real !== undefined) {
      const why = await deps.refusal(real);
      if (why !== undefined) return { drop: why.slice(0, 200) };
    }
    // 2. Stat.
    const st = remote
      ? deps.statTree === undefined ? "offline" as const : await deps.statTree(tree!)
      : await (deps.statLocal ?? diskStat)(real!);
    if (st === "missing") return { drop: REASONS.missing };
    if (st === "folder") return { drop: REASONS.folder };
    if (st === "offline") return { entry: { ...base, state: "unchecked", reason: REASONS.offline, ...common } };
    // 3. Size.
    const sendMax = deps.sendMax ?? REPLY_FILE_SEND_MAX;
    const keeping = deps.keep?.(real !== undefined ? { real } : { tree: tree! }, { name: base.name, size: st.size }, c.keeping).catch(() => undefined);
    const kept = async (entry: ReplyFile): Promise<Checked> => {
      const k = await keeping;
      if (k === undefined || ("why" in k && k.why === "missing")) return { entry };
      return "id" in k ? { entry: { ...entry, file: k.id } } : { entry, notKept: k.why as "large" | "full" };
    };
    if (st.size > sendMax) return await kept({ ...base, state: "too_large", size: st.size, reason: REASONS.tooLarge, ...common });
    const entry: ReplyFile = { ...base, state: "ok", size: st.size, ...common };
    // 4. A preview for a picture drawn inline, here on this computer only (its bytes are read, never the original's), and a still for a
    // film: it isn't waited for longer than the check may take, and whoever shows the film later asks the library for it (`library.preview`).
    if ((kind === "picture" || film) && wantPreview && real !== undefined) {
      const making = (deps.preview ?? makePreview)(real).catch(() => undefined);
      const preview = film ? await within(making, (deps.timeoutMs ?? REPLY_FILES_CHECK_MS) * 0.7, deps) : await making;
      if (preview !== undefined && preview !== "") entry.preview = preview;
    }
    return await kept(entry);
  } catch {
    // A check that fails says nothing more than that it didn't finish.
    return { entry: { ...base, state: "unchecked", reason: REASONS.unchecked } };
  }
}

/** Checks a group of files together, bounded by `timeoutMs` (an entry not finished by then is `unchecked`), and
 *  numbers the entries that remain from 1 in order. Previews are made for at most the first `REPLY_PREVIEWS_MAX`
 *  pictures drawn inline and films. Never throws. */
async function checkGroup(checks: ReplyCheck[], deps: ReplyFilesDeps): Promise<Checked[]> {
  let previews = 0;
  const runs = checks.map((c, i) => {
    const name = nameOf(c.written, c.place), picture = c.attach !== true && ((c.picture && isPictureName(name)) || isFilmName(name));
    const want = picture && previews < REPLY_PREVIEWS_MAX;
    if (want) previews++;
    return checkOne(i + 1, c, deps, want);
  });
  const set = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const clear = deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let timer: unknown;
  const timed = new Promise<undefined>((resolve) => { timer = set(() => resolve(undefined), deps.timeoutMs ?? REPLY_FILES_CHECK_MS); });
  const raced = await Promise.race([Promise.all(runs).then((r) => r as Checked[] | undefined), timed]);
  clear(timer);
  if (timed !== undefined && raced === undefined) {
    // What finished after the bound doesn't change the entries handed on (a late check writes a slot nobody reads):
    // each unfinished place still becomes an unchecked entry, so the person sees the file was named.
    return checks.map((c, i) => {
      const name = nameOf(c.written, c.place);
      const kind: ReplyFile["kind"] = c.picture && c.attach !== true && isPictureName(name) ? "picture" : "file";
      return { entry: { n: i + 1, written: c.written.slice(0, 1024), name: name === "" ? "file" : name, kind, state: "unchecked", reason: REASONS.unchecked } } satisfies Checked;
    });
  }
  return raced ?? [];
}

/** The entries for a finished reply's Markdown pictures, or undefined when it names none that passed the checks.
 *  One entry per place (the same picture twice is one), in order of appearance, at most `REPLY_FILES_MAX`. */
export async function replyFilesOf(text: string, deps: ReplyFilesDeps): Promise<ReplyFile[] | undefined> {
  const targets = replyImageTargets(text);
  if (targets.length === 0) return undefined;
  const checks: ReplyCheck[] = [];
  const seen = new Set<string>();
  for (const t of targets) {
    const place = writtenPlace(t.written);
    const key = place === undefined ? `w:${t.written}` : "path" in place ? `p:${place.path}` : `t:${place.tree}`;
    if (seen.has(key)) continue;
    seen.add(key);
    checks.push({ written: t.written, place, picture: true });
    if (checks.length === REPLY_FILES_MAX) break;
  }
  const done = await checkGroup(checks, deps);
  const entries = renumber(done);
  return entries.length === 0 ? undefined : entries;
}

/** One `send_file` file's outcome, for the tool's answer to the model. */
export interface SentFileOutcome {
  given: string;
  /** The entry, when the file went. */
  entry?: ReplyFile;
  /** Why it didn't go, in one plain line fragment (no entry). */
  refused?: string;
  /** It went, but the library couldn't take it. */
  notKept?: "large" | "full";
}

/** The entries for one `send_file` call, with an outcome per given path (in order). `display` left out draws by
 *  type; `"show"` is the same (a PDF still draws as a card: no preview is made for it); `"attach"` never inline. */
export async function sendFileEntries(
  givens: readonly { given: string; check: Omit<ReplyCheck, "written"> }[],
  display: "show" | "attach" | undefined,
  deps: ReplyFilesDeps,
): Promise<{ entries: ReplyFile[]; outcomes: SentFileOutcome[] }> {
  const checks: ReplyCheck[] = givens.map((g) => ({ written: g.given, ...g.check, ...(display === "attach" ? { attach: true as const } : {}) }));
  const done = await checkGroup(checks, { ...deps, timeoutMs: deps.timeoutMs ?? SEND_FILE_CHECK_MS });
  const entries: ReplyFile[] = [];
  const outcomes: SentFileOutcome[] = givens.map((g, i) => {
    const d = done[i]!;
    if ("entry" in d) {
      const entry = { ...d.entry, n: entries.length + 1 };
      entries.push(entry);
      return { given: g.given, entry, ...(d.notKept === undefined ? {} : { notKept: d.notKept }) };
    }
    return { given: g.given, refused: d.drop };
  });
  return { entries, outcomes };
}

/** The entries that remain, numbered from 1 in order (a dropped place leaves no gap). */
function renumber(done: readonly Checked[]): ReplyFile[] {
  const out: ReplyFile[] = [];
  for (const d of done) {
    if (!("entry" in d)) continue;
    out.push({ ...d.entry, n: out.length + 1 });
  }
  return out;
}
