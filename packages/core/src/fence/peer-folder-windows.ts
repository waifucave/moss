// Windows: another computer's command that was given its folder (step 3b), under Linux's rule checked by identity (lane
// PW, docs/windows-peer-folder.md, the approved design). The command runs under the Windows fence as any peer command
// does (`winFencedSpawner` over `peerFence`); this file adds what makes the folder safe to hand it:
//
//  * Before the run (§2.2): one walk of the folder, never through a link, records the identity (volume serial, NTFS file
//    index: `lstat(p, { bigint: true })`'s `dev` and `ino`, proven on the runner by the probe) of every held entry (each
//    path a deny pattern matches: exactly what the fence stamps there, `identityChecked`), every folder on the way to one
//    (the chain), every link the walk met, and every folder it read (the known-folder table). Past its budget the
//    folders it didn't read are held whole, as rule 4 does. More than `RECORD_CAP` records, a folder on another volume,
//    a volume that isn't NTFS, a deny pattern the walk can't hold: the call gets no folder.
//  * After the run (§2.3, §3): the folder is walked again, the person's (known) folders first, never through a link.
//    A link the start didn't see is moved aside (the link itself, never its target). A held path whose identity changed
//    is moved aside ("replaced while held": the stamps should have refused it). A held identity at another path is the
//    person's original moved by the command (said, left where it is) or, while the original is still there, a hard link
//    to it (the new name moved aside). Any other match is new and moved aside, the shallowest first. A held file whose
//    link count grew has its other names looked for and moved aside. New folders the walk couldn't read are moved
//    aside whole; past the known folders' ceiling the folder goes on the unchecked list instead (the person's own
//    folders are never moved for that). A held entry the command moved into its own temp folder (which is removed after
//    the call) is moved into the quarantine, never deleted.
//  * The quarantine (§3b) is on the folder's own volume, so a move aside is one rename, never a copy: the MOSS home's
//    `quarantine` when it is on that volume, else `<drive>:\.moss-quarantine\<user SID>`, made by the engine (never in
//    the sandbox) with a protected DACL for the user and SYSTEM alone, the user its owner, checked at every use. A
//    move that fails, for any reason, puts the folder on the unchecked list (peer-roots-windows.ts): no later peer call
//    gets it until the person has looked.
//
// What the bot reads of it comes back as data (`note`, `endProblems`), never in the command's output.
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { win32 } from "node:path";
import { foldedSpelling, UNJUDGEABLE, type SpellingOptions } from "./spelling";
import { pathWithin } from "./fold";
import type { EndProblems } from "./spawn";
import { fileNames, finalPathOf } from "./win-close";

/** One entry as lstat reads it on Windows, never following a link (a junction and a symbolic link both read as `link`). */
export interface WinEntry { readonly dev: bigint; readonly ino: bigint; readonly nlink: bigint; readonly kind: "file" | "folder" | "link" | "other" }

/** The file system calls the walks make (the real ones by default; tests pass fakes). */
export interface WinFs {
  lstat(path: string): WinEntry | undefined;
  /** A folder's entries with their kinds as the listing gives them, or undefined when it can't be read. */
  list(dir: string): readonly { name: string; kind: WinEntry["kind"] }[] | undefined;
  rename(from: string, to: string): void;
  mkdir(path: string): void;
  /** Every name of a file on its volume, full paths; undefined when they can't be read (the after-walk then fails closed). */
  names?(path: string): readonly string[] | undefined;
  /** A folder's path as the volume names it (links, 8.3 spellings and `\\?\` resolved; `GetFinalPathNameByHandleW`), or
   *  undefined when it can't be read. */
  finalPath?(path: string): string | undefined;
}

const kindOf = (s: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }): WinEntry["kind"] =>
  s.isSymbolicLink() ? "link" : s.isDirectory() ? "folder" : s.isFile() ? "file" : "other";

export const REAL_WIN_FS: WinFs = {
  lstat(p) {
    try { const s = lstatSync(p, { bigint: true }); return { dev: s.dev, ino: s.ino, nlink: s.nlink, kind: kindOf(s) }; } catch { return undefined; }
  },
  list(d) {
    try { return readdirSync(d, { withFileTypes: true }).map((e) => ({ name: e.name, kind: kindOf(e) })); } catch { return undefined; }
  },
  rename: (a, b) => renameSync(a, b),
  mkdir: (p) => mkdirSync(p),
  names: (p) => (process.platform === "win32" ? fileNames(p) : undefined),
  finalPath: (p) => (process.platform === "win32" ? finalPathOf(p) : undefined),
};

/** The key an identity is compared by. */
export const idOf = (e: Pick<WinEntry, "dev" | "ino">): string => `${e.dev}:${e.ino}`;
const fold = (p: string) => win32.normalize(p).replace(/[\\/]+$/, "").toLowerCase();
const under = (p: string, root: string) => pathWithin(p, root, "windows");

/** The design's numbers (§2.2, §3): records at the start, entries the start walk and the walk of new folders read, and
 *  the known folders' own ceiling after the run. */
export const RECORD_CAP = 10_000;
export const WALK_BUDGET = 200_000;
export const KNOWN_CEILING = 2_000_000;
/** Folders past the start's budget held whole, at most (rule 4's `UNWALKED_DENY_LIMIT`). */
export const WHOLE_LIMIT = 256;
/** The most entries one after-walk moves aside (the security reviewer's item 2): past it the folder goes on the unchecked
 *  list and the walk stops moving (millions of planted junctions would hold the folder's queue for hours). */
export const MOVE_CAP = 10_000;

// ── the held patterns ─────────────────────────────────────────────────────────────────────────────────────────────

const GLOB = /[*?[\]{}]/;
/** One glob name as a case-insensitive expression (win-fenced.ts's `segmentRe`: `*` any run of a name, `?` one
 *  character, `[..]` a class). */
const segRe = (seg: string) => new RegExp(`^${seg.replace(/[.+^$()|\\{}]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");

/** A deny pattern as it applies inside the folder: names from the folder down (`lead` are the folder's own names below
 *  the pattern's base when the base is above it; `inside` the names from the folder to the base when it is below), and
 *  the names the pattern matches (`deep`: at any depth, the last names; else exactly these). */
interface Held { readonly lead: readonly string[]; readonly inside: readonly string[]; readonly deep: boolean; readonly segs: readonly RegExp[] }

export interface HeldMatcher {
  /** Whether the entry at these names below the folder is held. */
  matches(names: readonly string[]): boolean;
  readonly literals: ReadonlySet<string>;
}

/** The folder's held patterns from a write deny list (the peer policy's `denyWrite`), or why the folder can't be held:
 *  a pattern that would hold the folder itself. A pattern whose names before `**` are globs is held wider (from the
 *  folder, by its last names): a wider hold, never a narrower one. */
export function heldMatcher(folder: string, denyWrite: readonly string[]): HeldMatcher | { why: string } {
  const pats: Held[] = [];
  const literals = new Set<string>();
  const folderNames = win32.normalize(folder).split("\\").filter((n) => n !== "");
  for (const p of denyWrite) {
    if (!GLOB.test(p)) { if (under(p, folder) && fold(p) !== fold(folder)) literals.add(fold(win32.relative(folder, p))); else if (fold(p) === fold(folder)) return { why: `${folder} is itself a place the sandbox holds` }; continue; }
    const parts = win32.normalize(p).split("\\").filter((n) => n !== "");
    const first = parts.findIndex((x) => GLOB.test(x));
    const prefix = parts.slice(0, first);
    const prefixPath = prefix.join("\\");
    const rest = parts.slice(first);
    const star = rest.indexOf("**");
    const deep = star >= 0;
    const tail = deep ? rest.slice(rest.lastIndexOf("**") + 1) : rest;
    if (!under(prefixPath, folder) && !under(folder, prefixPath)) continue; // a pattern for another place
    if (tail.length === 0) return { why: `a deny pattern (${p}) holds every name, so ${folder} can't be checked` };
    const segs = tail.map(segRe);
    if (under(prefixPath, folder)) {
      // Below the folder: names before `**` that are globs are dropped (held from the base by the last names: wider).
      pats.push({ lead: [], inside: prefix.slice(folderNames.length), deep, segs });
      continue;
    }
    const lead = folderNames.slice(prefix.length);
    if (deep) {
      // Names before `**` that the folder's own names can't satisfy exactly are dropped: held wider, from the base.
      pats.push({ lead, inside: [], deep: true, segs });
    } else {
      // Fixed depth from a base above the folder: the folder's names must match the first ones.
      if (lead.length >= rest.length) continue;
      if (!lead.every((n, i) => segRe(rest[i]!).test(n))) continue;
      pats.push({ lead: [], inside: [], deep: false, segs: rest.slice(lead.length).map(segRe) });
    }
  }
  const matchOne = (h: Held, names: readonly string[]): boolean => {
    let full: readonly string[];
    if (h.inside.length > 0) {
      if (names.length < h.inside.length || !h.inside.every((n, i) => n.toLowerCase() === names[i]!.toLowerCase())) return false;
      full = names.slice(h.inside.length);
    } else full = [...h.lead, ...names];
    if (h.deep) {
      if (full.length < h.segs.length) return false;
      const end = full.slice(full.length - h.segs.length);
      return h.segs.every((re, i) => re.test(end[i]!));
    }
    return full.length === h.segs.length && h.segs.every((re, i) => re.test(full[i]!));
  };
  // The folder itself held (a deep pattern whose last names are the folder's): never handed out.
  if (pats.some((h) => h.inside.length === 0 && h.lead.length > 0 && matchOne(h, []))) return { why: `${folder} is itself a place the sandbox holds` };
  return {
    literals,
    matches: (names) => (names.length > 0 && literals.has(fold(names.join("\\")))) || pats.some((h) => matchOne(h, names)),
  };
}

// ── the start record (§2.2) ──────────────────────────────────────────────────────────────────────────────────────

export interface Recorded { readonly path: string; readonly id: string; readonly kind: WinEntry["kind"]; readonly nlink: bigint }

export interface StartRecord {
  readonly root: string;
  readonly rootId: string;
  readonly dev: bigint;
  /** Held entries by folded path: the matches, and the folders held whole past the budget. */
  readonly held: ReadonlyMap<string, Recorded>;
  /** The held patterns the walk matched (the after-walk matches the same). */
  readonly matcher: HeldMatcher;
  /** The held identities, to the path they were at. */
  readonly heldIds: ReadonlyMap<string, string>;
  /** The folders held whole past the start's budget (a subset of `held`): checked by identity, not walked. */
  readonly whole: ReadonlySet<string>;
  /** Every folder on the way from the root down to a held entry, by folded path (`verifyStart` reads them again). */
  readonly chain: ReadonlyMap<string, Recorded>;
  /** Every link the walk saw, by folded path, to its identity. */
  readonly links: ReadonlyMap<string, string>;
  /** Every plain file the walk read, by folded path, to its identity: a name a command adds to a file (a hard link) is a
   *  path that wasn't there with that identity. */
  readonly files: ReadonlyMap<string, string>;
  /** The known-folder table: every folder the walk read, by identity, to its path (§2.2; not under the record cap). */
  readonly known: ReadonlyMap<string, string>;
  /** What the fence stamps in the folder for the run (`identityChecked.stamped`): the held entries' paths. */
  readonly stamped: readonly string[];
  /** The root as the volume names it (`WinFs.finalPath`): a file's other names come back in this spelling. */
  readonly final?: string;
}

/** The after-walk's time budget: past it the walk stops and the folder goes on the unchecked list (the security
 *  reviewer's item 3: the uncounted kinds, held names by the thousand, have no count cap). Two minutes, the default time a
 *  command gets (`BASH_DEFAULT_TIMEOUT_MS`): a peer's command can hold its folder's queue at most one more default
 *  command's time after it ends, while the walk and the moves of an ordinary command (seconds, measured on the runner)
 *  stay far inside it. */
export const AFTER_TIME_BUDGET_MS = 120_000;

/** The held moves' own bound (the security reviewer's blocker on the time budget): past `AFTER_TIME_BUDGET_MS` the walk
 *  and the bulk moves stop, but everything held the walk found before it (links at held names, the matches, other names
 *  for held files, held entries moved out) is still moved, uncounted, until this bound from the walk's start; past it
 *  the folder goes on the unchecked list. Ten minutes: the moves are a rename each, and a planted hook left in place
 *  runs at the person's next `git commit`. */
export const HELD_TIME_BUDGET_MS = 600_000;

export interface WalkLimits { budget?: number; knownCeiling?: number; recordCap?: number; wholeLimit?: number; moveCap?: number; timeBudgetMs?: number; heldTimeBudgetMs?: number }

/** The start's walk of `folder` (§2.2), or why the call gets no folder. */
export function recordStart(folder: string, held: HeldMatcher, fs: WinFs = REAL_WIN_FS, lim: WalkLimits = {}): StartRecord | { why: string } {
  const budgetMax = lim.budget ?? WALK_BUDGET;
  const cap = lim.recordCap ?? RECORD_CAP;
  const top = fs.lstat(folder);
  if (top === undefined || top.kind !== "folder") return { why: `${folder} isn't a plain folder (it is gone, or a link)` };
  const heldMap = new Map<string, Recorded>();
  const heldIds = new Map<string, string>();
  const links = new Map<string, string>();
  const files = new Map<string, string>();
  const known = new Map<string, string>([[idOf(top), folder]]);
  const folders = new Map<string, Recorded>([[fold(folder), { path: folder, id: idOf(top), kind: "folder", nlink: top.nlink }]]);
  const whole = new Set<string>();
  let budget = budgetMax;
  const queue: { dir: string; names: string[] }[] = [{ dir: folder, names: [] }];
  let head = 0;
  while (head < queue.length && budget > 0) {
    const { dir, names } = queue[head++]!;
    const listed = fs.list(dir);
    if (listed === undefined) return { why: `${dir} can't be read, so ${folder} can't be checked` };
    for (const e of listed) {
      budget--;
      const p = win32.join(dir, e.name);
      const n = [...names, e.name];
      const isMatch = held.matches(n);
      if (e.kind === "file" && !isMatch) {
        // A plain file's link count, so a name a command adds to any file (one inside a held folder too) is seen after.
        const st = fs.lstat(p);
        if (st !== undefined && st.kind === "file") files.set(fold(p), idOf(st));
        continue;
      }
      if (e.kind === "link" || e.kind === "folder" || isMatch) {
        const st = fs.lstat(p);
        if (st === undefined) return { why: `${p} changed while ${folder} was being checked` };
        if (st.kind === "folder" && st.dev !== top.dev) return { why: `${p} is on another volume, so ${folder} can't be checked` };
        if (st.kind === "link") links.set(fold(p), idOf(st));
        if (st.kind === "folder") { known.set(idOf(st), p); folders.set(fold(p), { path: p, id: idOf(st), kind: "folder", nlink: st.nlink }); }
        if (isMatch) { heldMap.set(fold(p), { path: p, id: idOf(st), kind: st.kind, nlink: st.nlink }); heldIds.set(idOf(st), p); }
        // A held folder isn't walked: the stamp holds it whole. Nor is a link: never followed.
        if (st.kind === "folder" && !isMatch) queue.push({ dir: p, names: n });
      }
    }
  }
  if (head < queue.length) {
    // Past the budget: the folders not read are held whole (collapsed to their parents within the limit), as rule 4.
    let left = queue.slice(head).map((q) => q.dir);
    while (left.length > (lim.wholeLimit ?? WHOLE_LIMIT)) {
      const up = [...new Map(left.map((d) => { const u = fold(d) === fold(folder) ? d : win32.dirname(d); return [fold(u), u] as const; })).values()];
      if (up.length === left.length) break;
      left = up;
    }
    if (left.some((d) => fold(d) === fold(folder))) return { why: `${folder} holds more than MOSS can check before a command (${budgetMax} entries)` };
    for (const d of left) {
      const st = fs.lstat(d);
      if (st === undefined || st.kind !== "folder") return { why: `${d} changed while ${folder} was being checked` };
      heldMap.set(fold(d), { path: d, id: idOf(st), kind: "folder", nlink: st.nlink });
      heldIds.set(idOf(st), d);
      whole.add(fold(d));
    }
  }
  // The chain (every folder from the root down to each held entry, each once) counts toward the cap: the after-walk
  // reads each of them again by identity (as a known folder) before it trusts what is below.
  const chain = new Map<string, Recorded>();
  for (const h of heldMap.values()) {
    for (let at = win32.dirname(h.path); under(at, folder); at = win32.dirname(at)) {
      const f = folders.get(fold(at));
      if (f === undefined) return { why: `${at} wasn't read by the walk, so ${folder} can't be checked` };
      chain.set(fold(at), f);
      if (fold(at) === fold(folder)) break;
    }
  }
  const records = heldMap.size + chain.size + links.size;
  if (records > cap) return { why: `${folder} has more held places than MOSS can record before a command (${records}, at most ${cap})` };
  const final = fs.finalPath?.(folder);
  return { root: folder, rootId: idOf(top), dev: top.dev, held: heldMap, matcher: held, heldIds, whole, chain, links, files, known, stamped: [...heldMap.values()].map((h) => h.path), ...(final === undefined ? {} : { final }) };
}

/** After the held entries are stamped and before the command starts (win-fenced.ts `identityChecked.verify`): every held
 *  entry and every folder on the way to one read again, from the root down and never through a link, must still be the
 *  object the record holds. Anything renamed or swapped between the record and the stamps (a local command writing the
 *  same folder) would have left the person's object unstamped and a decoy stamped: the command is refused instead. */
export function verifyStart(s: StartRecord, fs: WinFs = REAL_WIN_FS): string | undefined {
  const top = fs.lstat(s.root);
  if (top === undefined || top.kind !== "folder" || idOf(top) !== s.rootId) return `${s.root} changed before the command started`;
  for (const r of [...s.chain.values(), ...s.held.values()]) {
    for (let at = win32.dirname(r.path); under(at, s.root) && fold(at) !== fold(s.root); at = win32.dirname(at)) {
      const st = fs.lstat(at);
      if (st === undefined || st.kind !== "folder") return `${at} changed before the command started`;
    }
    const st = fs.lstat(r.path);
    if (st === undefined || idOf(st) !== r.id) return `${r.path} changed before the command started`;
  }
  return undefined;
}

// ── the quarantine (§3b) ─────────────────────────────────────────────────────────────────────────────────────────

/** The move aside: one rename into `qdir`, the path checked first from the root down (every folder on its way a plain
 *  folder with the identity the walk read, never a link), the entry itself still the one decided on. */
export function moveAside(path: string, expect: string, o: { root: string; qdir: string; fs: WinFs; ok?: (folder: string) => string | undefined; qok?: () => string | undefined }): { to: string } | { why: string } {
  const { fs } = o;
  for (let at = win32.dirname(path); ; at = win32.dirname(at)) {
    const st = fs.lstat(at);
    if (st === undefined || st.kind !== "folder") return { why: `${at} on its way is ${st === undefined ? "gone" : "a link or not a folder"}` };
    const bad = o.ok?.(at);
    if (bad !== undefined) return { why: bad };
    if (fold(at) === fold(o.root) || win32.dirname(at) === at) break;
  }
  const now = fs.lstat(path);
  if (now === undefined || idOf(now) !== expect) return { why: "it changed after the check" };
  const q = fs.lstat(o.qdir);
  if (q === undefined || q.kind !== "folder") return { why: `the quarantine ${o.qdir} isn't a plain folder` };
  // The quarantine's own check, right before the rename (a drive-root one: each level still the folder it was).
  const qbad = o.qok?.();
  if (qbad !== undefined) return { why: qbad };
  for (let i = 0; i < 4; i++) {
    const to = win32.join(o.qdir, `${win32.basename(path)}.quarantined-${randomBytes(8).toString("hex")}`);
    if (fs.lstat(to) !== undefined) continue; // a rename replaces a file at its target: never over one
    try { fs.rename(path, to); return { to }; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // Across volumes a rename can't: never copied (§3b).
      return { why: code === "EXDEV" ? "the quarantine is on another volume" : `the rename failed (${code ?? (e as Error).message.slice(0, 80)})` };
    }
  }
  return { why: "no free name in the quarantine" };
}

// ── the after-walk (§2.3, §3) ────────────────────────────────────────────────────────────────────────────────────

export interface AfterResult {
  /** What was moved aside, with why and where to. */
  readonly moved: readonly { path: string; why: string; to: string }[];
  /** What couldn't be moved aside (the folder then goes on the unchecked list). */
  readonly notMoved: readonly { path: string; why: string }[];
  /** What couldn't be checked (the folder then goes on the unchecked list). */
  readonly unchecked: readonly string[];
  /** Plain lines for the bot: a held original moved by the command, a fence fault. */
  readonly said: readonly string[];
}

export interface AfterOptions extends WalkLimits {
  readonly qdir: string;
  /** The quarantine's own check right before each rename (`moveAside`'s `qok`). */
  readonly qok?: () => string | undefined;
  readonly fs?: WinFs;
  /** The call's own temp folder (removed after the call): a held entry the command moved there is moved to the quarantine. */
  readonly tempRoot?: string;
  /** What is moved aside is closed to every other account (its owner and access list made the person's,
   *  win-close.ts), or why it couldn't be; the folder then goes on the unchecked list. */
  readonly close?: (path: string) => string | undefined;
  /** The clock the time budget is read on (tests). */
  readonly now?: () => number;
}

/** The after-walk of a peer's folder against its start record. */
export function checkAfter(s: StartRecord, o: AfterOptions): AfterResult {
  const fs = o.fs ?? REAL_WIN_FS;
  const moved: { path: string; why: string; to: string }[] = [];
  const notMoved: { path: string; why: string }[] = [];
  const unchecked: string[] = [];
  const said: string[] = [];
  const movedPaths: string[] = [];
  const tried = new Set<string>();
  let movesLeft = o.moveCap ?? MOVE_CAP;
  const now = o.now ?? Date.now;
  const started = now();
  const deadline = started + (o.timeBudgetMs ?? AFTER_TIME_BUDGET_MS);
  const heldDeadline = started + Math.max(o.heldTimeBudgetMs ?? HELD_TIME_BUDGET_MS, o.timeBudgetMs ?? AFTER_TIME_BUDGET_MS);
  let timedOut = false;
  let heldTimedOut = false;
  /** Past the time budget: said once (the folder goes on the unchecked list); the walk and the BULK moves stop. */
  const late = (): boolean => {
    if (timedOut) return true;
    if (now() < deadline) return false;
    timedOut = true;
    unchecked.push(`the check after the command took longer than ${Math.round((o.timeBudgetMs ?? AFTER_TIME_BUDGET_MS) / 1000)} s: MOSS stopped checking ${s.root}`);
    return true;
  };
  /** Past the held moves' own bound: said once; the held moves stop too. */
  const lateHeld = (): boolean => {
    if (heldTimedOut) return true;
    if (now() < heldDeadline) return false;
    heldTimedOut = true;
    unchecked.push(`moving aside what the command made at held names in ${s.root} took longer than ${Math.round((heldDeadline - started) / 1000)} s: MOSS stopped`);
    return true;
  };
  const closed = (to: string): void => {
    const bad = o.close?.(to);
    if (bad !== undefined) unchecked.push(`${to}, moved aside, couldn't be closed to other accounts: ${bad}`);
  };
  /** Moves one entry aside. `bulk`: one of the kinds a command can make by the thousand (links, hard-linked files,
   *  unreadable folders), counted against the move cap; held names and entries replaced while held never are, and go
   *  first, so a flood of bulk entries can't spend the cap before them (the Windows reviewer's item 1). */
  const aside = (path: string, id: string, why: string, bulk = false): void => {
    if (tried.has(fold(path)) || movedPaths.some((m) => under(path, m))) return;
    // The walk's deadline stops the bulk moves only; the held ones go on until their own bound.
    if (bulk ? late() : lateHeld()) return;
    tried.add(fold(path));
    if (bulk && movesLeft-- <= 0) {
      if (movesLeft === -1) unchecked.push(`more than ${o.moveCap ?? MOVE_CAP} entries to move aside: MOSS stopped moving them`);
      return;
    }
    const r = moveAside(path, id, { root: s.root, qdir: o.qdir, fs, ...(o.qok ? { qok: o.qok } : {}) });
    if ("to" in r) { moved.push({ path, why, to: r.to }); movedPaths.push(path); closed(r.to); } else notMoved.push({ path, why: `${why}; it couldn't be moved aside: ${r.why}` });
  };
  /** lstat of a path in the folder only when every folder from the root down to it is a plain folder (lstat follows a
   *  link on the way: a junction planted above a held path must never make it read as the held entry). */
  const lstatClean = (p: string): WinEntry | undefined => {
    for (let at = win32.dirname(p); under(at, s.root); at = win32.dirname(at)) {
      const st = fs.lstat(at);
      if (st === undefined || st.kind !== "folder") return undefined;
      if (fold(at) === fold(s.root)) break;
    }
    return fs.lstat(p);
  };
  const top = fs.lstat(s.root);
  if (top === undefined || top.kind !== "folder" || idOf(top) !== s.rootId) {
    return { moved, notMoved, unchecked: [`${s.root} itself was moved or replaced by the command`], said };
  }

  // The walk: the known folders first, then the new ones, never through a link.
  interface Seen { path: string; names: string[]; id: string; kind: WinEntry["kind"]; nlink: bigint }
  const knownQ: { dir: string; names: string[]; id: string }[] = [{ dir: s.root, names: [], id: s.rootId }];
  const newQ: { dir: string; names: string[]; id: string }[] = [];
  let knownLeft = o.knownCeiling ?? KNOWN_CEILING;
  let newLeft = o.budget ?? WALK_BUDGET;
  const matches: Seen[] = [];
  const seenIds = new Map<string, string>();
  /** What the walk saw at each path it read an identity for (before anything was moved aside). */
  const seenAt = new Map<string, string>();
  const newLinks: Seen[] = [];
  const linked: { path: string; id: string }[] = [];
  const unreadNew: { dir: string; id: string }[] = [];
  let knownOver = false;
  const held = (names: readonly string[], p: string) => s.held.has(fold(p)) || s.matcher.matches(names);
  /** A held entry seen at another path than recorded. Moved by the command, its stamp went with it (the stamps are on the
   *  object, and verified on it before the run): said, and left. But when its recorded path now holds another object of
   *  the same name, something swapped them, and the stamp may never have been on the person's entry (a rename racing the
   *  stamps): its inside isn't trusted, and the folder goes on the unchecked list. */
  const movedHeld = (was: string, now: string, id: string): void => {
    if (fold(was) === fold(now)) return;
    const thereId = seenAt.get(fold(was)) ?? (() => { const t = lstatClean(was); return t === undefined ? undefined : idOf(t); })();
    if (thereId !== undefined && thereId !== id) unchecked.push(`${was} was swapped for another entry while ${now} took its place: what is inside ${now} can't be trusted`);
    else if (said.length < 50) said.push(`moss: ${was} was moved to ${now} by the command`);
  };
  const unreadable: { dir: string; id: string }[] = [];
  const read = (dir: string, names: string[], isKnown: boolean, parentId: string): void => {
    const listed = fs.list(dir);
    // A known folder that can't be read leaves the folder unchecked; a new one (its maker may have closed it to the
    // person) goes whole.
    if (listed === undefined) { if (isKnown) unchecked.push(`${dir} couldn't be read after the command`); else unreadable.push({ dir, id: parentId }); return; }
    for (const e of listed) {
      if (isKnown) knownLeft--; else newLeft--;
      const p = win32.join(dir, e.name);
      const n = [...names, e.name];
      const isMatch = held(n, p);
      if (e.kind === "file" && !isMatch) {
        // A name a command added to a file (a hard link): a file with more than one name, at a path that didn't hold it at
        // the start, is judged by its other names below. The person's own names (there at the start) stay.
        const st = fs.lstat(p);
        if (st === undefined) { unchecked.push(`${p} changed while the folder was being checked`); continue; }
        if (st.kind === "file" && st.nlink > 1n && s.files.get(fold(p)) !== idOf(st)) linked.push({ path: p, id: idOf(st) });
        continue;
      }
      if (e.kind !== "link" && e.kind !== "folder" && !isMatch) continue;
      const st = fs.lstat(p);
      if (st === undefined) { unchecked.push(`${p} changed while the folder was being checked`); continue; }
      const id = idOf(st);
      seenIds.set(id, p);
      seenAt.set(fold(p), id);
      if (st.kind === "link") { if (s.links.get(fold(p)) !== id) newLinks.push({ path: p, names: n, id, kind: st.kind, nlink: st.nlink }); continue; }
      if (isMatch) { matches.push({ path: p, names: n, id, kind: st.kind, nlink: st.nlink }); continue; } // moved or checked whole below
      if (st.kind !== "folder") continue;
      if (st.dev !== s.dev) { unchecked.push(`${p} is on another volume`); continue; }
      // A held folder (a match, or one held whole past the start's budget) is checked by its identity, never walked: the
      // stamp holds it whole. Moved by a rename above it, it is the person's own, said as moved, and still not walked.
      if (s.heldIds.has(id)) { movedHeld(s.heldIds.get(id)!, p, id); continue; }
      if (s.known.has(id)) {
        // One of the person's folders, renamed by the command (§3): checked as known, never moved aside, and said once
        // at the top of what moved (its parent is where it was).
        const was = s.known.get(id)!;
        if (fold(was) !== fold(p) && fold(s.known.get(parentId) ?? "") === fold(dir) && said.length < 50) said.push(`moss: ${was} was moved to ${p} by the command`);
        knownQ.push({ dir: p, names: n, id });
      }
      else newQ.push({ dir: p, names: n, id });
    }
  };
  let kh = 0, nh = 0;
  for (;;) {
    if (late()) break;
    if (kh < knownQ.length) {
      if (knownLeft <= 0) { knownOver = true; kh = knownQ.length; continue; }
      const q = knownQ[kh++]!;
      read(q.dir, q.names, true, q.id);
      continue;
    }
    if (nh < newQ.length) {
      const q = newQ[nh++]!;
      if (newLeft <= 0) { unreadNew.push({ dir: q.dir, id: q.id }); continue; }
      read(q.dir, q.names, false, q.id);
      continue;
    }
    break;
  }
  if (knownOver) unchecked.push(`${s.root} holds more than MOSS checks after a command (${o.knownCeiling ?? KNOWN_CEILING} entries in the person's folders)`);

  // The dangerous kinds first, never counted against the move cap: a link at a held name, then (2, 3, 5) the matches,
  // the shallowest first (a planted folder goes whole).
  for (const l of newLinks) if (held(l.names, l.path)) aside(l.path, l.id, "a link the command made at a held name");
  matches.sort((a, b) => a.names.length - b.names.length);
  for (const m of matches) {
    const rec = s.held.get(fold(m.path));
    if (rec !== undefined && rec.id === m.id) continue; // the held entry, unchanged
    if (rec !== undefined) { aside(m.path, m.id, "replaced while held"); said.push(`moss: ${m.path} was replaced while the fence held it: moved aside (a fence fault)`); continue; }
    const was = s.heldIds.get(m.id);
    if (was !== undefined) {
      const orig = lstatClean(was);
      if (orig !== undefined && idOf(orig) === m.id && fold(was) !== fold(m.path)) aside(m.path, m.id, `a hard link to ${was}`);
      else movedHeld(was, m.path, m.id);
      continue;
    }
    aside(m.path, m.id, "a held name the command made");
  }
  // 3. A held file whose link count grew: its other names in the folder (any name, held or not) are moved aside.
  // By identity: wherever the held file is now (at its path, or where the walk saw it), its link count against the record.
  const grew: { id: string; path: string; at: string; links: bigint }[] = [];
  if (!lateHeld()) for (const h of s.held.values()) {
    if (h.kind !== "file") continue;
    const at = seenIds.get(h.id) ?? h.path;
    const now = lstatClean(at);
    if (now !== undefined && idOf(now) === h.id && now.nlink > h.nlink) grew.push({ id: h.id, path: h.path, at, links: now.nlink });
  }
  if (grew.length > 0 && !lateHeld()) {
    const want = new Map(grew.map((g) => [g.id, g.at] as const));
    const found = aliasesOf(s.root, want, fs, o.budget ?? WALK_BUDGET);
    // Names in the call's temp folder go with it (removed after the call): they count as found.
    const inTemp = o.tempRoot === undefined ? { aliases: [], partial: false } : aliasesOf(o.tempRoot, want, fs, 20_000);
    for (const a of found.aliases) aside(a.path, a.id, `a hard link to ${want.get(a.id)}`);
    if (found.partial || inTemp.partial) unchecked.push(`the other names of ${grew.map((g) => g.path).join(", ")} couldn't all be looked for`);
    for (const g of grew) {
      const names = 1 + found.aliases.filter((a) => a.id === g.id).length + inTemp.aliases.filter((a) => a.id === g.id).length;
      if (BigInt(names) < g.links) unchecked.push(`${g.path} has ${g.links} names and only ${names} were found in ${s.root} and the command's temp folder`);
    }
  }
  // Plain files with a name the command added (a hard link), by their other names (the Windows reviewer's item 3): one
  // held, or in a held folder, is moved aside first and uncounted; one outside the folder (and not in the call's temp
  // folder, which goes after the call), or names that can't all be read, in bulk. Names all inside the folder and
  // unheld (a package store in the tree, a tool's own links) stay.
  const bulkLinked: { path: string; id: string; why: string }[] = [];
  const tempFinal = o.tempRoot === undefined ? undefined : fs.finalPath?.(o.tempRoot);
  for (const l of linked) {
    // Judged past the walk's deadline too: one held is moved under the held bound; a bulk one isn't moved then.
    if (lateHeld()) break;
    const v = judgeLinked(l.path, s, fs, [o.tempRoot, tempFinal].filter((x): x is string => x !== undefined));
    if (v === undefined) continue;
    if (v.held) aside(l.path, l.id, v.why); else bulkLinked.push({ ...l, why: v.why });
  }
  // The bulk kinds, against the move cap: new links, hard links judged above, folders the walk didn't read (§3: whole).
  for (const l of newLinks) aside(l.path, l.id, "a link the command made", true);
  for (const l of bulkLinked) aside(l.path, l.id, l.why, true);
  for (const u of unreadNew) aside(u.dir, u.id, "a folder the command made that MOSS couldn't read in time", true);
  for (const u of unreadable) aside(u.dir, u.id, "a folder the command made that MOSS can't read", true);
  // Held entries the folder no longer has: moved out (into the call's temp folder, which is removed after it: moved to
  // the quarantine there, never deleted), or gone.
  for (const h of s.held.values()) {
    if (lateHeld()) break;
    if (seenIds.has(h.id)) continue;
    const at = lstatClean(h.path);
    if (at !== undefined && idOf(at) === h.id) continue; // in a folder held whole, or unchanged and not listed
    if (s.whole.has(fold(h.path))) { if (at === undefined || idOf(at) !== h.id) unchecked.push(`${h.path}, held whole, was moved or replaced`); continue; }
    if (o.tempRoot !== undefined) {
      const t = findIn(o.tempRoot, h.id, fs, 20_000);
      if (t !== undefined) {
        const r = moveAside(t, h.id, { root: o.tempRoot, qdir: o.qdir, fs, ...(o.qok ? { qok: o.qok } : {}) });
        if ("to" in r) { moved.push({ path: t, why: `${h.path}, moved by the command into its temp folder`, to: r.to }); closed(r.to); continue; }
        notMoved.push({ path: h.path, why: `the command moved it into its temp folder (${t}), and it couldn't be kept: ${r.why}` });
        continue;
      }
    }
    said.push(`moss: ${h.path} is no longer in ${s.root} after the command`);
  }
  // Whatever couldn't be moved also leaves the folder unchecked (§2.3, §3b).
  for (const n of notMoved) unchecked.push(`${n.path} couldn't be moved aside`);
  return { moved, notMoved, unchecked, said };
}

/** A new name of a multi-name file: why it is moved aside (`held`: the file is held, or one of its other names is held or
 *  in a held folder: moved first, uncounted), or undefined when every other name is inside the folder and unheld (or in
 *  the call's temp folder). By IDENTITY first (the security reviewer's item 1): a held file, or another name whose folder
 *  on the way is a held one (`.git` renamed to `g2` during the run), counts whatever the spelling. Names come back as the
 *  volume names them, so they are compared with the root's final path too (a root granted through a junction, an 8.3
 *  spelling or `\\?\`). Fails closed: names that can't be read, fewer than its link count, or not including this one,
 *  move it. */
export function judgeLinked(p: string, s: Pick<StartRecord, "root" | "held" | "matcher" | "heldIds" | "final">, fs: WinFs, temps: readonly string[] = []): { why: string; held: boolean } | undefined {
  const st = fs.lstat(p);
  if (st !== undefined && s.heldIds.has(idOf(st))) return { why: `a hard link to ${s.heldIds.get(idOf(st))}, a held file`, held: true };
  const names = fs.names?.(p);
  if (st === undefined || names === undefined) return { why: "a file the command gave another name (a hard link) whose names MOSS couldn't read", held: false };
  const roots = [s.root, ...(s.final === undefined || fold(s.final) === fold(s.root) ? [] : [s.final])];
  const relOf = (n: string): string[] | undefined => {
    for (const r of roots) if (under(n, r)) return win32.relative(r, n).split("\\").filter((x) => x !== "");
    return undefined;
  };
  const self = relOf(p) ?? [];
  if (BigInt(names.length) < st.nlink || !names.some((n) => { const r = relOf(n); return r !== undefined && r.join("\\").toLowerCase() === self.join("\\").toLowerCase(); })) {
    return { why: "a file the command gave another name (a hard link) whose names MOSS couldn't all read", held: false };
  }
  let outside: string | undefined;
  for (const n of names) {
    const segs = relOf(n);
    if (segs === undefined) { if (!temps.some((t) => under(n, t))) outside ??= n; continue; }
    if (segs.join("\\").toLowerCase() === self.join("\\").toLowerCase()) continue;
    for (let i = 1; i <= segs.length; i++) {
      // Checked under the granted root's spelling, never through a link on the way (the walk's own rule).
      const at = win32.join(s.root, ...segs.slice(0, i));
      if (s.held.has(fold(at)) || s.matcher.matches(segs.slice(0, i))) return { why: `a hard link to ${n}, a held name`, held: true };
      if (i < segs.length) {
        const f = fs.lstat(at);
        if (f === undefined || f.kind !== "folder") return { why: `a hard link to ${n}, whose folder on the way ${at} isn't a plain folder`, held: false };
        if (s.heldIds.has(idOf(f))) return { why: `a hard link to ${n}, in ${s.heldIds.get(idOf(f))} (held, now at ${at})`, held: true };
      }
    }
  }
  return outside === undefined ? undefined : { why: `a hard link to ${outside}, outside the folder`, held: false };
}

/** Every name in `root` (never through a link, at most `limit` entries) whose identity is in `want`. */
function aliasesOf(root: string, want: ReadonlyMap<string, string>, fs: WinFs, limit: number): { aliases: { path: string; id: string }[]; partial: boolean } {
  const aliases: { path: string; id: string }[] = [];
  const queue = [root];
  let left = limit;
  while (queue.length > 0) {
    if (left <= 0) return { aliases, partial: true };
    const dir = queue.shift()!;
    const listed = fs.list(dir);
    if (listed === undefined) return { aliases, partial: true };
    for (const e of listed) {
      left--;
      const p = win32.join(dir, e.name);
      if (e.kind === "folder") { queue.push(p); continue; }
      if (e.kind !== "file") continue;
      const st = fs.lstat(p);
      if (st !== undefined && want.has(idOf(st)) && fold(want.get(idOf(st))!) !== fold(p)) aliases.push({ path: p, id: idOf(st) });
    }
  }
  return { aliases, partial: false };
}

/** The path in `root` (never through a link, at most `limit` entries) with identity `id`, the shallowest. */
function findIn(root: string, id: string, fs: WinFs, limit: number): string | undefined {
  const queue = [root];
  let left = limit;
  while (queue.length > 0 && left > 0) {
    const dir = queue.shift()!;
    for (const e of fs.list(dir) ?? []) {
      left--;
      const p = win32.join(dir, e.name);
      const st = fs.lstat(p);
      if (st === undefined) continue;
      if (idOf(st) === id) return p;
      if (st.kind === "folder") queue.push(p);
    }
  }
  return undefined;
}

// ── the result for the bot ───────────────────────────────────────────────────────────────────────────────────────

/** The call's note (what the bot reads beside the output) and its end problems, from the after-walk. */
export function peerEndOf(folder: string, a: AfterResult): { note?: string; endProblems?: EndProblems } {
  const lines = [
    // Where it went isn't the asking computer's to know: the person here is told (the holder's notice).
    ...a.moved.map((m) => `moss: ${m.path} (${m.why}) was moved aside into this environment's quarantine`),
    ...a.said,
    ...a.notMoved.map((n) => `moss: ${n.path} was left in place: ${n.why}`),
    ...(a.unchecked.length > 0 ? [`[MOSS] This environment couldn't fully check ${folder} after the command, so something it made there may have stayed; the person here should look before running anything in it. Later commands from other environments get no access to it until then.`] : []),
  ];
  const problems: EndProblems = { unswept: a.unchecked.map((why) => ({ root: folder, why })), notMoved: a.notMoved };
  return {
    ...(lines.length > 0 ? { note: lines.join("\n") } : {}),
    ...(problems.unswept.length > 0 || problems.notMoved.length > 0 ? { endProblems: problems } : {}),
  };
}

/** Whether a path can be judged at all (spelling.ts): a device, share or stream spelling, or a short name that can't be
 *  expanded, can't. */
export function judgeable(p: string, o: SpellingOptions = {}): boolean {
  return foldedSpelling(p, { win32: true, ...o }) !== UNJUDGEABLE;
}
