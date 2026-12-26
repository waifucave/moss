// The MOSS home for a bot's own file tools (lane C's fence). Owner: lane A. A bot's Read, Glob, Grep and writes are
// judged here by the same fence the other runners' real-path checks use (`Fence.forCaller(…).check`), and a read of a
// file that carries keys is refused on top (`botReadDenied`). Every path is judged as it really is: a link from a bot's
// folder is judged where it points, and a pattern's `..` like a path's. The bot's Bash meets the same fence through its
// sandbox (lane C's `sandboxSettingsOf`).
import { lstatSync } from "node:fs";
import { isAbsolute, join, resolve, win32 } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { BOT_READ_DENIED, type FenceOp, type FenceVerdict } from "../../contracts/fence";
import { grantedForms, homeReach, NETWORK_DRIVE_SAID, opaqueWindowsPath, realPathOf, uncPath, windowsPathRefused } from "../../agents/memory";
import { liveMounts, type LiveMounts } from "../../fence/live-mounts";
import { SECRET_FILE_SEGMENTS } from "../../secrets/secret-files";
import { pathKey, pathWithin } from "../../fence/fold";
import { CONFIG_COPY_FILES } from "./home-deny";
import { RESUME_STAGING_PREFIX } from "../host/vendor-paths";
import { placesOf, secretPlaceOf, secretPlacesUnder, secretReadRefusal, SKIPPED_NOTE, type SecretReadOptions } from "../../fence/secret-reads";

/** The file tools this check judges: what each does, and whether it searches. */
const FILE_TOOLS: Readonly<Record<string, { op: "read" | "write"; search: boolean }>> = {
  Read: { op: "read", search: false },
  Glob: { op: "read", search: true },
  Grep: { op: "read", search: true },
  Write: { op: "write", search: false },
  Edit: { op: "write", search: false },
  MultiEdit: { op: "write", search: false },
  NotebookEdit: { op: "write", search: false },
};

/** The fixed folder a glob pattern starts in, against `base` for a relative one (`../x/**` is `<base>/../x`): a
 *  pattern's `..` is judged like a path's. */
function globRoot(pattern: string, base: string): string {
  const fixed: string[] = [];
  for (const part of pattern.split(/[\\/]/)) {
    if (/[*?[{]/.test(part)) break;
    fixed.push(part);
  }
  const at = fixed.join("/");
  return isAbsolute(pattern) ? at || "/" : resolve(base, at);
}

/** What a bot never reads in the MOSS home, relative to it: lane C's `BOT_READ_DENIED` (#355), the one list (its
 *  `*` patterns match no literal path here; the provider-state files are judged below). */
export const BOT_KEY_PATHS: readonly (readonly string[])[] = BOT_READ_DENIED;

/** The fence's read-denied kinds in the home (the run folder, the secret store's files): refused here too, so a link to
 *  them is refused whatever the fence says of the link. */
const READ_DENIED_KIND_PATHS: readonly (readonly string[])[] = [["run"], ...SECRET_FILE_SEGMENTS];

/** The runtime stores whose provider state files (`*.provider-state.jsonl`, at any depth) carry a provider's session. */
const PROVIDER_STATE_STORES: readonly (readonly string[])[] = [["projects"], ["sdk", "projects"]];
const PROVIDER_STATE_SUFFIX = ".provider-state.jsonl";
/** Agent SDK 0.0.77's review: the permission classifier's per-session cache beside each transcript, same stores. */
const AUTO_STATE_SUFFIX = ".auto-state.json";
/** The store files a bot never reads, by suffix, in `PROVIDER_STATE_STORES`. */
export const RUNTIME_STATE_SUFFIXES: readonly string[] = [PROVIDER_STATE_SUFFIX, AUTO_STATE_SUFFIX];
export const RUNTIME_STATE_STORES = PROVIDER_STATE_STORES;

/** Whether a path, as written or as it really is, carries keys: in `BOT_KEY_PATHS` or the read-denied kinds, a
 *  provider state file in a runtime store, or a config copy (a `.moss.json`, `.claude.json` or `.credentials.json`
 *  in the home or a staging root, or a staging root's `backups/`). */
export function botReadDenied(home: string, path: string, cwd: string): boolean {
  for (const p of new Set([isAbsolute(path) ? resolve(path) : resolve(cwd, path), realPathOf(path, cwd)])) {
    const segs = p.split(/[\\/]/);
    if ([...BOT_KEY_PATHS, ...READ_DENIED_KIND_PATHS].some((rel) => homeReach(join(home, ...rel), p, cwd) === "inside")) return true;
    if (RUNTIME_STATE_SUFFIXES.some((suffix) => (segs.at(-1) ?? "").endsWith(suffix)) && PROVIDER_STATE_STORES.some((rel) => homeReach(join(home, ...rel), p, cwd) === "inside")) return true;
    if (segs.some((s) => (CONFIG_COPY_FILES as readonly string[]).includes(s)) && homeReach(home, p, cwd) === "inside") return true;
    if (segs.some((s) => s.startsWith(RESUME_STAGING_PREFIX)) && segs.some((s) => (CONFIG_COPY_FILES as readonly string[]).includes(s) || s === "backups")) return true;
  }
  return false;
}

export interface FileFence {
  /** The fence as the session meets it (`Fence.forCaller(ctx.caller).check`). */
  check(op: FenceOp): FenceVerdict;
  /** The MOSS home. */
  home: string;
  os?: Os;
  /** The user's home: its secret places (`SECRET_READ_PLACES`) are never read, and a search from above skips them. */
  userHome?: string;
  /** The roots the session was granted: on Windows a share (`\\server\share`) is reached only inside one of these. */
  roots?: () => readonly string[];
  /** Tests: the engine's record of the live folders (otherwise the engine's one, `liveMounts`). */
  live?: Pick<LiveMounts, "holding">;
}

/** Windows: whether `path`, as written, is under a live folder in the session's OWN scratch folder's `home\` (the
 *  engine's record of the mounts it made, never anything a bot writes). Such a path resolves through the folder's
 *  junction to the WinFsp volume's own name (`\\?\Volume{…}\…`, no drive letter), which is the session's live folder. */
function ownLiveFolder(path: string, fence: FileFence, ownScratch: string): boolean {
  const asWritten = win32.isAbsolute(path) ? win32.resolve(path) : win32.resolve(ownScratch, path);
  const m = (fence.live ?? liveMounts).holding(asWritten, "windows");
  return m !== undefined && pathWithin(m.point, win32.join(ownScratch, "home"), "windows") && pathKey(m.point, "windows") !== pathKey(win32.join(ownScratch, "home"), "windows");
}

/** Why the bots' file fence refuses `path` on Windows before anything else (`windowsPathRefused`): "network", a share
 *  outside every granted share root (a mapped drive's letter is its share: `Z:\x` resolves to `\\server\share\x`), or
 *  "device", a device path no comparison can place; undefined when it is neither. Judged as written and as it resolves.
 *  Its granted roots: the session's folder and its policy's roots (a bot's are never a share). The session's own live
 *  folder resolves to its volume's own name: judged as written there (its place in the scratch folder). */
export function windowsRefusal(path: string, fence: FileFence, cwd: string, real?: string): "network" | "device" | undefined {
  const os = fence.os ?? hostOs();
  if (os !== "windows") return undefined;
  // The granted roots as written and as they resolve, worked out only when a share is asked about, and once.
  let forms: string[] | undefined;
  const granted = () => (forms ??= grantedForms([cwd, ...(fence.roots?.() ?? [])], cwd));
  if (windowsPathRefused(path, granted, os)) return uncPath(path, os) ? "network" : "device";
  const resolved = real ?? realPathOf(path, cwd);
  if (opaqueWindowsPath(resolved, os) && ownLiveFolder(path, fence, cwd)) return undefined;
  if (windowsPathRefused(resolved, granted, os)) return uncPath(resolved, os) ? "network" : "device";
  return undefined;
}

/** What a refused network or device path is told, in the words the grant flow uses too (`NETWORK_DRIVE_SAID`). */
function windowsRefusalSentence(name: string, raw: string, kind: "network" | "device"): string {
  return kind === "network"
    ? `${name} was not run: ${raw} ${NETWORK_DRIVE_SAID}`
    : `${name} was not run: ${raw} is a device path; use the drive-letter form of the path.`;
}

/** The secret-place options for this fence, or undefined without a user's home. */
function secretsOf(fence: FileFence, cwd: string): SecretReadOptions | undefined {
  return fence.userHome === undefined ? undefined : { userHome: fence.userHome, os: fence.os ?? hostOs(), cwd };
}

function hostOs(): Os {
  return process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
}

/** Why a bot's file tool call may not run, or undefined: a path the fence refuses, a config copy that carries keys,
 *  one of the user's secret places (`SECRET_READ_PLACES`: read or written), or a pattern that climbs out after a
 *  wildcard. A path is judged as the runtime opens it (trimmed, relative ones the session's folder's, no `~`
 *  expansion) and, for the secret places, with a leading `~` expanded too (`askedForms`). */
export function fileToolFenceRefusal(name: string, input: unknown, fence: FileFence, cwd: string): string | undefined {
  const tool = FILE_TOOLS[name];
  if (tool === undefined) return undefined;
  const args = (input ?? {}) as Record<string, unknown>;
  const paths: string[] = [];
  for (const key of ["file_path", "notebook_path", "path"]) if (typeof args[key] === "string" && args[key].trim() !== "") paths.push(args[key] as string);
  if (tool.search && paths.length === 0) paths.push(cwd);
  // Glob's pattern and Grep's `glob` start in a fixed folder, absolute or against the search's own (Grep's `pattern` is
  // a regex): that folder is searched, so it is judged too, `..` and all.
  const searchBase = opened(paths[0] ?? cwd, cwd);
  for (const g of [name === "Glob" ? args["pattern"] : undefined, name === "Grep" ? args["glob"] : undefined]) {
    if (typeof g !== "string" || g === "") continue;
    // A `..` past the pattern's first wildcard climbs from wherever the wildcard matched: no fixed folder says where.
    const parts = g.split(/[\\/]/);
    const wild = parts.findIndex((p) => /[*?[{]/.test(p));
    if (wild !== -1 && parts.slice(wild).includes("..")) return `${name} was not run: its pattern climbs out with \`..\` after a wildcard.`;
    paths.push(globRoot(g, searchBase));
  }
  const secrets = secretsOf(fence, cwd);
  const places = secrets === undefined ? undefined : placesOf(secrets.userHome, secrets.os);
  const mounts = fence.live ?? liveMounts;
  const os = fence.os ?? hostOs();
  for (const raw of paths) {
    // A path in one of the engine's live folders (by its text: the mount it made, `holding`) is another computer's
    // file: the router sends the call there, where that computer's holder judges it (its fence, its read-denied items, the
    // person's read rules: tree/holder.ts). Nothing here looks at it on this disk, where every look waits on that computer.
    if (mounts.holding(opened(raw, cwd), os) !== undefined) continue;
    // A path in the device namespace that no comparison can place (a volume GUID path and the like): refused, never
    // judged as outside every deny (lane WS8).
    const unplaced = windowsRefusal(raw.trim(), fence, cwd);
    if (unplaced !== undefined) return windowsRefusalSentence(name, raw, unplaced);
    const path = opened(raw, cwd);
    // Condition 26: another scratch's `home/` (another bot's live folders), judged LIVE here by its place, whatever
    // the session's drawn read denies list (a scratch made after the draw is in none of them).
    const live = otherScratchHomeRefusal(name, raw, path, fence, cwd, tool.search);
    if (live !== undefined) return live;
    // The engine is the only maker of a scratch folder: a write that would make a new one is refused.
    if (tool.op === "write") {
      const fresh = newScratchEntryRefusal(name, raw, path, fence, cwd);
      if (fresh !== undefined) return fresh;
    }
    // A session without a bot keeps its work in `scratch/_/<id>`, and only that session writes it.
    if (tool.op === "write") {
      const botless = botlessScratchWriteRefusal(name, raw, path, fence, cwd);
      if (botless !== undefined) return botless;
    }
    let verdict = fence.check({ op: tool.op, path });
    // On Windows the path is judged where it really is too: a junction or a directory link the session's own folder holds leads out of it, and the tool opens what the link points at.
    // `realPathOf` is the final path of what exists (the disk's own spelling, links followed in order) and the rest as written, so a file not made yet is judged by its folder.
    if (verdict.allowed && (fence.os ?? hostOs()) === "windows") {
      const real = realPathOf(path, cwd);
      if (real !== path) { const there = fence.check({ op: tool.op, path: real }); if (!there.allowed) verdict = there; }
    }
    if (verdict.allowed && tool.op === "read" && botReadDenied(fence.home, path, cwd)) return `${name} was not run: ${raw} holds secrets or keys, which bots never read.`;
    const cls = secrets === undefined ? undefined : secretPlaceOf(raw, secrets, places);
    if (cls !== undefined) return secretReadRefusal(name, raw, cls);
    if (!verdict.allowed) return `${name} was not run: ${raw} is in MOSS's folder, outside what this session may ${tool.op === "read" ? "read" : "write"}.`;
  }
  return undefined;
}

/** CONDITION 26, the file tools' half: a call into ANOTHER scratch folder's `home/` (`<MOSS home>/scratch/<x>/home`,
 *  `scratch/_/<x>/home`: another bot's or another session's live folders) is refused by a live check of the place, as
 *  written and as it resolves (a link in the session's own folder pointing there counts as there). A search is refused
 *  too when its base HOLDS another scratch's `home/` inside the MOSS home (the MOSS home, its scratch folder, the
 *  botless folder, a scratch folder not the session's own), since it would walk in: search a narrower folder. A search
 *  from above the MOSS home runs (the person's own searches) and its result shows no hit inside another scratch's
 *  `home/` (`fenceSearchOutput`). The session's own `home/` stays open.
 *  A backstop beside the drawn denies: this check runs in the engine, while the tool's open and walk run in the runtime's
 *  Worker, which resolves the path again. On macOS the drawn denies and the runtime's pattern form for scratch folders
 *  made later hold too; on Linux a mount lives only in its own command's namespace. */
export function otherScratchHomeRefusal(name: string, raw: string, path: string, fence: FileFence, ownScratch: string, search: boolean): string | undefined {
  const os = fence.os ?? hostOs();
  const key = (p: string) => pathKey(p, os);
  const written = join(fence.home, "scratch");
  // The scratch folder and the session's own, each as written and as it resolves (a temp folder behind a link).
  const roots = [...new Set([key(written), key(realPathOf(written, ownScratch))])];
  const owns = new Set([key(ownScratch), key(realPathOf(ownScratch, ownScratch))]);
  const refusal = `${name} was not run: ${raw} is in another scratch folder's home/, which belongs to another bot or session and which this session never reads.`;
  for (const p of new Set([key(path), key(realPathOf(path, ownScratch))])) {
    for (const root of roots) {
      // A search from the MOSS home or its scratch folder walks into every scratch. One from above the MOSS home (the
      // person's home) runs, and `fenceSearchOutput` drops any hit inside another scratch's `home/`.
      if (search && (root === p || p === root.slice(0, -"/scratch".length))) return `${name} was not run: searching ${raw} would walk into other scratch folders' home/ (other bots' live folders); search a narrower folder.`;
      if (!p.startsWith(`${root}/`)) continue;
      const s = p.slice(root.length + 1).split("/");
      // The scratch folder this path is in (`<x>` or `_/<x>`), and what follows it.
      const botless = s[0] === "_";
      if (botless && s.length === 1) { if (search) return refusal; continue; }
      const folder = botless ? `${root}/_/${s[1]}` : `${root}/${s[0]}`;
      if (owns.has(folder)) continue;
      const rest = s.slice(botless ? 2 : 1);
      if (rest.length === 0 ? search : rest[0] === "home") return refusal;
    }
  }
  return undefined;
}

/** A write through a file tool into `scratch/_/…` (a session without a bot's scratch folder: MOSS Code's sockets and working files) that is
 *  not the session's own: refused with a plain sentence. Only that session writes there; reads are not touched. Judged as written and as it
 *  resolves (a link or junction in the session's own folder pointing there counts as there; on Windows by the final path of what exists). */
export function botlessScratchWriteRefusal(name: string, raw: string, path: string, fence: FileFence, ownScratch: string): string | undefined {
  const os = fence.os ?? hostOs();
  const key = (p: string) => pathKey(p, os);
  const roots = [...new Set([key(join(fence.home, "scratch", "_")), key(realPathOf(join(fence.home, "scratch", "_"), ownScratch))])];
  const owns = [key(ownScratch), key(realPathOf(ownScratch, ownScratch))];
  for (const p of new Set([key(path), key(realPathOf(path, ownScratch))])) {
    for (const root of roots) {
      if (p !== root && !p.startsWith(`${root}/`)) continue;
      if (owns.some((o) => p === o || p.startsWith(`${o}/`))) continue;
      return `${name} was not run: ${raw} is in a session's scratch folder (scratch/_/…), which only that session writes; write in your own scratch folder instead.`;
    }
  }
  return undefined;
}

/** A write through a file tool that would make a NEW top-level folder in `scratch/` or `scratch/_/` (`scratch/<x>/…` with no
 *  `scratch/<x>`, `scratch/_/<y>/…` with no `scratch/_/<y>`): refused. Only the engine makes the entries (a bot's with its
 *  record, a session's with the session), each with the `home/` the live folders go in; a folder a bot made there is in no
 *  record and gets no deny and no mount, and could hold the name a later bot or session is given. The session's own folder is
 *  never refused. Judged as written and as it resolves. */
export function newScratchEntryRefusal(name: string, raw: string, path: string, fence: FileFence, ownScratch: string): string | undefined {
  const os = fence.os ?? hostOs();
  // On Windows the names are compared by `pathKey` (drive-letter case, `\\?\`, trailing dots and spaces, either separator); the entry is then looked up by the folded names, which the disk reads
  // case-blind. Elsewhere a path is compared as it is.
  const win = os === "windows";
  const key = (p: string) => (win ? pathKey(p, os) : p);
  const sep = "/";
  const written = join(fence.home, "scratch");
  const roots = [...new Set([written, realPathOf(written, ownScratch)])];
  const owns = [...new Set([key(ownScratch), key(realPathOf(ownScratch, ownScratch))])];
  const there = (p: string) => { try { lstatSync(p); return true; } catch { return false; } };
  for (const p of new Set([path, realPathOf(path, ownScratch)])) {
    const kp = key(p);
    for (const root of roots) {
      const kr = key(root);
      if (!kp.startsWith(`${kr}${sep}`)) continue;
      if (owns.some((o) => kp === o || kp.startsWith(`${o}${sep}`))) continue;
      const s = kp.slice(kr.length + 1).split(sep);
      const entry = s[0] === "_" ? (s.length >= 2 ? join(root, "_", s[1]!) : undefined) : join(root, s[0]!);
      if (entry !== undefined && !there(entry)) return `${name} was not run: ${raw} would make a new folder in scratch/. Only MOSS makes those (a bot's, or a session's); write inside one that is there.`;
    }
  }
  return undefined;
}

/** A path as the runtime's Read, Grep and Glob open it: trimmed, and resolved against the session's folder. */
function opened(raw: string, cwd: string): string {
  const t = raw.trim();
  return isAbsolute(t) ? resolve(t) : resolve(cwd, t);
}

/** Whether a search's hit may be shown: the fence lets the session read it, as it really is, it carries no keys, and
 *  it is in none of the user's secret places. A relative hit is the search's folder's. */
function hitShown(hit: string, fence: FileFence, root: string, cwd: string, places: ReturnType<typeof placesOf> | undefined, hidden?: (path: string) => boolean): boolean {
  const path = isAbsolute(hit) ? resolve(hit) : resolve(root, hit);
  const real = realPathOf(path, root);
  if (windowsRefusal(path, fence, cwd, real) !== undefined) return false;
  for (const p of new Set([path, real])) {
    if (!fence.check({ op: "read", path: p }).allowed) return false;
  }
  if (botReadDenied(fence.home, path, root)) return false;
  // A search from above the MOSS home can walk into another bot's `home/`: the search runs in the Worker as the person, so a hit in one is dropped here, by the place, as a Read
  // of it is refused (on macOS the drawn denies hold it back too; on Windows there are none).
  for (const p of new Set([path, real])) if (otherScratchHomeRefusal("Glob", hit, p, fence, cwd, false) !== undefined) return false;
  // The person's read rules (`hidden`): a hit they rule out is never shown, whatever the runtime's own matcher did.
  if (hidden !== undefined && (hidden(path) || hidden(real))) return false;
  const secrets = secretsOf(fence, cwd);
  return secrets === undefined || secretPlaceOf(path, secrets, places) === undefined;
}

/** The runtime's "[Truncated to N of M total matches …]" line, once a hit has been dropped from the list: no count that would give the dropped ones away. */
const TRUNCATED_NOTE = "[Truncated: there are more matches than are shown. Narrow the pattern or path for a smaller result.]";

/** What a search's result is replaced with when it isn't in the runtime's own form, so it can't be checked. */
export const UNCHECKED_SEARCH = "The search's result wasn't in the form MOSS checks, so it isn't shown. Search again with a narrower path.";

/** The runtime's one-line error for a search (`Error: path not found: …`, `Error: invalid pattern: …`): its own text,
 *  which names only what the call asked. */
const SEARCH_ERROR = /^Error: [^\n]*$/;

/** A Glob or Grep result with every hit the session may not read dropped, or undefined when nothing changes. The
 *  search starts in a folder the session reads, but a link there may lead out (to `run/` or a file in it): each hit is
 *  judged by its real path, a relative one against the search's folder. The runtime's forms (0.0.76's glob.ts and
 *  grep.ts, pinned in file-fence.test): Glob's result is one absolute path a line, a blank line and a `[Truncated …]`
 *  note at the end when there are more; Grep's is JSON with `files`, `counts` or `content` rows' `file`. A result in
 *  neither form, but the runtime's one-line error, is replaced (`UNCHECKED_SEARCH`), never passed. When the search's
 *  folder holds any of the user's secret places, the result says some were skipped (`SKIPPED_NOTE`), naming none. */
export function fenceSearchOutput(name: string, output: unknown, fence: FileFence, cwd: string, input?: unknown, hidden?: (path: string) => boolean, open = false): string | undefined {
  if (name !== "Glob" && name !== "Grep") return undefined;
  // A session with no sandbox (`fence/open-level.ts`): only the person's read rules drop a hit.
  if (open && hidden === undefined) return undefined;
  if (typeof output !== "string") return UNCHECKED_SEARCH;
  if (SEARCH_ERROR.test(output)) return undefined;
  const args = (input ?? {}) as Record<string, unknown>;
  const base = typeof args["path"] === "string" && args["path"].trim() !== "" ? opened(args["path"], cwd) : cwd;
  const pattern = name === "Glob" && typeof args["pattern"] === "string" ? args["pattern"] : undefined;
  const root = pattern !== undefined && isAbsolute(pattern) ? globRoot(pattern, base) : base;
  const secrets = open ? undefined : secretsOf(fence, cwd);
  const places = secrets === undefined ? undefined : placesOf(secrets.userHome, secrets.os);
  const skipped = secrets !== undefined && secretPlacesUnder(root, secrets, places);
  const shownHere = (f: string) => open ? !hidden!(opened(f, base)) : hitShown(f, fence, base, cwd, places, hidden);
  if (name === "Glob") {
    const lines = output.split("\n");
    const note = (l: string) => /^\[Truncated to \d+ of \d+ total matches/.test(l);
    const kept = lines.filter((l) => l === "" || note(l) || shownHere(l));
    // The runtime's note counts every match, the ones dropped here too: once a hit is dropped it says only that there are more.
    const dropped = kept.length < lines.length;
    const shownLines = dropped ? kept.map((l) => (note(l) ? TRUNCATED_NOTE : l)) : kept;
    if (skipped) shownLines.push(SKIPPED_NOTE);
    return !dropped && !skipped ? undefined : shownLines.join("\n");
  }
  let r: { files?: unknown; counts?: unknown; content?: unknown; skippedOversized?: unknown; total?: unknown };
  try {
    r = JSON.parse(output) as typeof r;
  } catch {
    return UNCHECKED_SEARCH;
  }
  if (r === null || typeof r !== "object" || Array.isArray(r)) return UNCHECKED_SEARCH;
  const forms = [Array.isArray(r.files), r.counts !== null && typeof r.counts === "object" && !Array.isArray(r.counts), Array.isArray(r.content)].filter(Boolean).length;
  if (forms !== 1) return UNCHECKED_SEARCH;
  let dropped = false;
  // Fails closed: an entry that names no file (or not as a string) can't be checked, so it's dropped too.
  const shown = (f: unknown) => {
    const ok = typeof f === "string" && shownHere(f);
    if (!ok) dropped = true;
    return ok;
  };
  if (Array.isArray(r.files)) r.files = r.files.filter(shown);
  // The files Grep skipped as too large: a list of names is filtered as `files` is. The runtime of agent SDK 0.0.75 reports a COUNT
  // here, taken before any path check: it may count a file in a place dropped from the result, so once a hit is dropped it is left
  // out, as the total of a Glob is (the result still says it was truncated).
  if (Array.isArray(r.skippedOversized)) r.skippedOversized = r.skippedOversized.filter(shown);
  if (r.counts !== null && typeof r.counts === "object" && !Array.isArray(r.counts)) r.counts = Object.fromEntries(Object.entries(r.counts).filter(([f]) => shown(f)));
  if (Array.isArray(r.content)) r.content = r.content.filter((row: unknown) => shown((row as { file?: unknown } | null)?.file));
  if (dropped) {
    // Like Glob, never give the unfiltered total alongside a filtered page.
    delete r.total;
    if (typeof r.skippedOversized === "number") delete r.skippedOversized;
  }
  if (skipped) (r as Record<string, unknown>)["note"] = SKIPPED_NOTE;
  return dropped || skipped ? JSON.stringify(r) : undefined;
}
