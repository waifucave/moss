// The files a reply names. A bot's or coding agent's finished reply may link a file or show a picture in ordinary Markdown:
// `![what](/path/pic.png)`, `[report.pdf](/path/report.pdf)`. This reads those links out of the text (only Markdown ones,
// never a bare path; never an http(s) address), checks each file as THAT session (its read fence, its read rules, its key
// files), then by stat, then by size, and answers the entries the reply record carries (`files` on `assistant_message`,
// `ReplyFile` in the protocol). It opens nothing for anyone: a door (open, show in folder, a phone's fetch) checks again
// when it is used.
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { REPLY_FILE_SEND_MAX, REPLY_FILES_MAX, type ReplyFile } from "@waifucave/moss-protocol";

/** How long a reply with links is held while its files are checked; an entry not finished by then is `unchecked`. */
export const REPLY_FILES_CHECK_MS = 2_000;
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

/** Whether the text names any local file, by the scan above (what decides that a reply is held for the check). */
export function hasLocalFileTargets(text: string): boolean {
  if (!text.includes("](")) return false;
  return scanReplyTargets(text).length > 0;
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

const REASONS = {
  missing: "The file isn't there.",
  folder: "That is a folder, not a file.",
  offline: "The computer holding it can't be reached now.",
  tooLarge: "Too large to send to a phone.",
  unchecked: "Not checked yet.",
  unnamed: "That isn't a place MOSS can name.",
} as const;

/** The entries for a finished reply's text, or undefined when it names no local file. Checks run together, bounded by
 *  `timeoutMs`: an entry not finished by then is `unchecked`. Never throws. */
export async function replyFilesOf(text: string, deps: ReplyFilesDeps): Promise<ReplyFile[] | undefined> {
  const targets = scanReplyTargets(text);
  if (targets.length === 0) return undefined;
  // One entry per place (the same written target, or the same real path, twice is one), in order of appearance.
  const entries: { written: string; image: boolean; place: Written | undefined }[] = [];
  const seen = new Set<string>();
  for (const t of targets) {
    const place = writtenPlace(t.written);
    const key = place === undefined ? `w:${t.written}` : "path" in place ? `p:${place.path}` : `t:${place.tree}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ written: t.written, image: t.image, place });
    if (entries.length === REPLY_FILES_MAX) break;
  }
  const out: ReplyFile[] = entries.map((e, i) => {
    const name = nameOf(e.written, e.place);
    return {
      n: i + 1, written: e.written.slice(0, 1024), name: name === "" ? "file" : name,
      kind: e.image && isPictureName(name) ? "picture" : "file",
      state: "unchecked", reason: REASONS.unchecked,
    } satisfies ReplyFile;
  });
  const sendMax = deps.sendMax ?? REPLY_FILE_SEND_MAX;
  const run = async (i: number): Promise<void> => {
    const e = entries[i]!;
    const base = out[i]!;
    const done = (r: Pick<ReplyFile, "state"> & { size?: number; reason?: string; treePath?: string }): void => {
      const { reason, size, treePath, state } = r;
      out[i] = { n: base.n, written: base.written, name: base.name, kind: base.kind, state,
        ...(treePath === undefined ? {} : { treePath }), ...(size === undefined ? {} : { size }), ...(reason === undefined ? {} : { reason }) };
    };
    try {
      if (e.place === undefined) return done({ state: "refused", reason: REASONS.unnamed });
      let real: string | undefined;
      let tree: string | undefined;
      let remote = false;
      if ("path" in e.place) {
        real = e.place.path;
        tree = deps.treePathOf(real);
      } else {
        const at = deps.locateTree(e.place.tree);
        if (at === undefined) return done({ state: "refused", reason: REASONS.unnamed });
        tree = e.place.tree;
        if (at.local && at.path !== undefined) real = at.path;
        else remote = true;
      }
      const common = tree === undefined ? {} : { treePath: tree.slice(0, 1024) };
      // 1. THAT session's own read rules, on this computer's files. A file on another computer is judged there when it is used.
      if (real !== undefined) {
        const why = await deps.refusal(real);
        if (why !== undefined) return done({ state: "refused", reason: why.slice(0, 200), ...common });
      }
      // 2. Stat.
      const st = remote
        ? deps.statTree === undefined ? "offline" as const : await deps.statTree(tree!)
        : await (deps.statLocal ?? diskStat)(real!);
      if (st === "missing") return done({ state: "missing", reason: REASONS.missing, ...common });
      if (st === "folder") return done({ state: "missing", reason: REASONS.folder, ...common });
      if (st === "offline") return done({ state: "unchecked", reason: REASONS.offline, ...common });
      // 3. Size.
      if (st.size > sendMax) return done({ state: "too_large", size: st.size, reason: REASONS.tooLarge, ...common });
      return done({ state: "ok", size: st.size, ...common });
    } catch {
      // A check that fails says nothing more than that it didn't finish.
    }
  };
  const all = Promise.all(entries.map((_, i) => run(i)));
  const set = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const clear = deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let timer: unknown;
  await Promise.race([all, new Promise<void>((resolve) => { timer = set(resolve, deps.timeoutMs ?? REPLY_FILES_CHECK_MS); })]);
  clear(timer);
  // What finished after the bound doesn't change the entries handed on (a late `done` writes a slot nobody reads).
  return out.map((x) => ({ ...x }));
}
