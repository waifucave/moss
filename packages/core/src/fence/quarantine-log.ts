// What the engine put away from a person's home, and the person's own commands over it (mq-20).
//
// When a command's end-of-command check finds a protected name that appeared (`quarantinePlanted`), the engine moves it aside and writes ONE line to `<MOSS home>/quarantine-log.jsonl`:
// where it was, where it is now (inside `<MOSS home>/quarantine/<time>/…`, or renamed in place beside its original when the disk differs), when, what kind, how big. That record is what
// `moss-core doctor` lists, what `moss-core quarantine restore <id>` moves back, and what `moss-core quarantine empty --days N` removes: every path those commands touch comes from the
// record and is re-checked against the shape the engine itself writes, never from anything that was quarantined. Nothing here runs on a timer or at a start: the engine never deletes on its own.
import type { Stats } from "node:fs";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, sep } from "node:path";

export const QUARANTINE_LOG = "quarantine-log.jsonl";
export const QUARANTINE_DIR = "quarantine";
export const MADE_IN_HOME_LOG = "made-in-home.jsonl";
/** The in-place name the engine gives a put-away that could not leave its disk: `<original>.moss-quarantined-<time>` (with an optional `-<n>`). */
export const IN_PLACE_MARK = ".moss-quarantined-";

export interface PutAway {
  readonly id: string;
  readonly at: string;
  /** The person's home the original was under. */
  readonly home: string;
  readonly original: string;
  readonly kept: string;
  readonly kind: "quarantine" | "in-place";
  readonly type: "file" | "folder" | "link" | "other";
  readonly mode: number;
  readonly bytes: number | null;
}

/** A put-away's size: a file's own, a folder's sum (bounded), null when not worth the walk. */
export function sizeOf(path: string, limit = 20_000): number | null {
  let total = 0, seen = 0;
  const walk = (p: string): boolean => {
    let st; try { st = lstatSync(p); } catch { return true; }
    if (++seen > limit) return false;
    if (!st.isDirectory()) { total += st.size; return true; }
    let names: string[]; try { names = readdirSync(p); } catch { return true; }
    for (const n of names) if (!walk(join(p, n))) return false;
    return true;
  };
  return walk(path) ? total : null;
}

/** Appends one put-away to the record (best effort: a record that can't be written never stops the move). Returns the id. */
export function recordPutAway(mossHome: string, e: Omit<PutAway, "id">): string {
  const id = randomBytes(4).toString("hex");
  try {
    mkdirSync(mossHome, { recursive: true, mode: 0o700 });
    appendFileSync(join(mossHome, QUARANTINE_LOG), `${JSON.stringify({ id, ...e })}\n`, { mode: 0o600 });
  } catch { /* the move stands; the notice still says where it went */ }
  return id;
}

/** The record, oldest first. A line that doesn't parse or isn't the engine's own shape is skipped, never trusted. */
export function readPutAways(mossHome: string): PutAway[] {
  let raw: string; try { raw = readFileSync(join(mossHome, QUARANTINE_LOG), "utf8"); } catch { return []; }
  const out: PutAway[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    let j: Record<string, unknown>; try { j = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (typeof j.id !== "string" || !/^[0-9a-f]{8}$/.test(j.id)) continue;
    if (typeof j.at !== "string" || typeof j.home !== "string" || typeof j.original !== "string" || typeof j.kept !== "string") continue;
    if (j.kind !== "quarantine" && j.kind !== "in-place") continue;
    const type = j.type === "file" || j.type === "folder" || j.type === "link" ? j.type : "other";
    out.push({ id: j.id, at: j.at, home: j.home, original: j.original, kept: j.kept, kind: j.kind, type, mode: typeof j.mode === "number" ? j.mode : 0o600, bytes: typeof j.bytes === "number" ? j.bytes : null });
  }
  return out;
}

const exists = (p: string): boolean => { try { lstatSync(p); return true; } catch { return false; } };

/** Whether a record's paths have the shape the engine writes: the original under the recorded home; the kept place inside `<MOSS home>/quarantine/` or `<original>.moss-quarantined-…`.
 *  Anything else is refused: a hand-edited or forged line can't point a command at another place. */
export function shapeIsOurs(mossHome: string, e: PutAway): boolean {
  const home = e.home.replace(/\/+$/, "");
  if (!e.original.startsWith(`${home}${sep}`) || e.original.split(sep).includes("..")) return false;
  if (e.kind === "in-place") return e.kept.startsWith(`${e.original}${IN_PLACE_MARK}`) && !e.kept.slice(e.original.length).includes(sep);
  const q = join(mossHome, QUARANTINE_DIR) + sep;
  return e.kept.startsWith(q) && !e.kept.split(sep).includes("..");
}

/** The put-aways still there (their kept place exists), for the doctor and the commands. */
export function livePutAways(mossHome: string): PutAway[] {
  return readPutAways(mossHome).filter((e) => exists(e.kept));
}

/** Top-level entries of the quarantine folder that no record line points into (put away before the record existed, or by hand): listed so nothing is invisible, never touched by a command. */
export function unrecordedEntries(mossHome: string): string[] {
  const dir = join(mossHome, QUARANTINE_DIR);
  let names: string[]; try { names = readdirSync(dir); } catch { return []; }
  const recorded = readPutAways(mossHome).map((e) => e.kept);
  return names.map((n) => join(dir, n)).filter((p) => !recorded.some((k) => k === p || k.startsWith(`${p}${sep}`)));
}

const human = (b: number | null): string => b === null ? "size not counted" : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`;

/** The lines `moss-core doctor` prints about the put-aways and the folders MOSS made in the home. */
export function quarantineDoctorLines(mossHome: string): string[] {
  const out: string[] = [];
  const live = livePutAways(mossHome);
  if (live.length > 0) {
    out.push(`quarantine: ${live.length} protected name${live.length === 1 ? "" : "s"} the engine put away from your home (nothing is ever removed on its own):`);
    for (const e of live) out.push(`  ${e.id}  ${e.at}  ${e.original}  ${e.type}, ${human(e.bytes)}  ${e.kind === "in-place" ? `renamed in place to ${e.kept}` : `kept at ${e.kept}`}  — put it back: moss-core quarantine restore ${e.id}`);
    out.push("  remove old ones: moss-core quarantine empty --days <n> (add --dry-run to see what it would remove)");
  }
  const lost = unrecordedEntries(mossHome);
  if (lost.length > 0) out.push(`quarantine: ${lost.length} entr${lost.length === 1 ? "y" : "ies"} in ${join(mossHome, QUARANTINE_DIR)} with no record (put away by an older version): ${lost.join(", ")}; look at them and move or remove them by hand`);
  let made: string[] = [];
  try { made = readFileSync(join(mossHome, MADE_IN_HOME_LOG), "utf8").split("\n").filter((l) => l.trim() !== ""); } catch { /* none */ }
  if (made.length > 0) {
    out.push(`made in your home by MOSS (${made.length}):`);
    for (const l of made) { try { const j = JSON.parse(l) as { path?: string; at?: string }; if (typeof j.path === "string") out.push(`  ${j.at ?? "?"}  ${j.path}`); } catch { /* skip */ } }
  }
  return out;
}

const lstatMaybe = (p: string): Stats | null => { try { return lstatSync(p) ?? null; } catch { return null; } };

/** Every folder from the home down to the original's parent is a plain folder (no link) and exists: a restore never goes through a link a command could have planted since. */
function parentsArePlain(home: string, original: string): string | null {
  const rel = original.slice(home.length + 1).split(sep).slice(0, -1);
  let at = home;
  const hs = lstatMaybe(at);
  if (hs === null || !hs.isDirectory()) return `${home} isn't a folder`;
  for (const part of rel) {
    at = join(at, part);
    const st = lstatMaybe(at);
    if (st === null) return `${at} doesn't exist (nothing is made to put it back)`;
    if (st.isSymbolicLink() || !st.isDirectory()) return `${at} is a link or not a folder now`;
  }
  return null;
}

/** Puts one put-away back where it was, by one rename of the name itself. Refuses when the original place exists again, when a link is on the way, when the record isn't the engine's
 *  shape, or when the disks differ (the folder holding it is named, the person moves it). Returns a line for the person. */
export function restorePutAway(mossHome: string, id: string): { ok: boolean; line: string } {
  const e = readPutAways(mossHome).find((x) => x.id === id);
  if (e === undefined) return { ok: false, line: `no put-away with id ${id} in the record (moss-core doctor lists them)` };
  if (!shapeIsOurs(mossHome, e)) return { ok: false, line: `the record line for ${id} isn't in the shape the engine writes: refused` };
  const kept = lstatMaybe(e.kept);
  if (kept === null) return { ok: false, line: `${e.kept} is gone: nothing to put back` };
  if (exists(e.original)) return { ok: false, line: `${e.original} exists again: refused, so nothing of yours is overwritten; move one of them aside first` };
  const why = parentsArePlain(e.home.replace(/\/+$/, ""), e.original);
  if (why !== null) return { ok: false, line: `refused: ${why}` };
  try {
    renameSync(e.kept, e.original);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, line: code === "EXDEV" ? `${e.kept} is on another disk than ${e.original}: move it by hand (copy it, then remove this one)` : `could not move it back: ${code ?? String(err)}` };
  }
  if (e.type !== "link") { try { chmodSync(e.original, e.mode & 0o7777); } catch { /* the name is back */ } }
  return { ok: true, line: `put back: ${e.original}` };
}

/** Removes put-aways older than `days` days: only entries from the record, only the shape the engine writes, only the exact kept place (a link is removed as a link). Nothing else is touched.
 *  `dryRun` lists and removes nothing. */
export function emptyPutAways(mossHome: string, days: number, now: Date = new Date(), dryRun = false): { removed: string[]; kept: string[]; lines: string[] } {
  const cutoff = now.getTime() - days * 86_400_000;
  const removed: string[] = [], kept: string[] = [], lines: string[] = [];
  for (const e of livePutAways(mossHome)) {
    const at = Date.parse(e.at);
    if (!shapeIsOurs(mossHome, e) || Number.isNaN(at) || at > cutoff) { kept.push(e.id); continue; }
    if (dryRun) { removed.push(e.id); lines.push(`would remove ${e.id}  ${e.kept}  (${human(e.bytes)}, from ${e.at})`); continue; }
    try {
      const st = lstatSync(e.kept);
      if (!st.isSymbolicLink()) { try { chmodSync(e.kept, 0o700); } catch { /* try anyway */ } }
      rmSync(e.kept, { recursive: true, force: true });
      removed.push(e.id); lines.push(`removed ${e.id}  ${e.kept}`);
      // The now-empty dated folder goes too, when it is empty (never a folder with anything in it).
      if (e.kind === "quarantine") { try { const d = dirname(e.kept); let up = d; while (up !== join(mossHome, QUARANTINE_DIR) && readdirSync(up).length === 0) { rmSync(up, { recursive: false }); up = dirname(up); } } catch { /* leave it */ } }
    } catch (err) { kept.push(e.id); lines.push(`could not remove ${e.id}: ${(err as NodeJS.ErrnoException).code ?? String(err)}`); }
  }
  return { removed, kept, lines };
}

export const QUARANTINE_USAGE = "usage: moss-core quarantine list | restore <id> | empty --days <n> [--dry-run]   (run in your own terminal)";
