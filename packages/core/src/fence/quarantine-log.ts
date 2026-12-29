// What the engine put away from a person's home, and the person's own commands over it (mq-20).
//
// When a command's end-of-command check finds a protected name that appeared (`quarantinePlanted`), the engine moves it aside and writes ONE line to `<MOSS home>/quarantine-log.jsonl`:
// where it was, where it is now (inside `<MOSS home>/quarantine/<time>/…`, or renamed in place beside its original when the disk differs), when, what kind, how big. That record is what
// `moss-core doctor` lists, what `moss-core quarantine restore <id>` moves back, and what `moss-core quarantine empty --days N` removes: every path those commands touch comes from the
// record and is re-checked against the shape the engine itself writes, never from anything that was quarantined. Nothing here runs on a timer or at a start: the engine never deletes on its own.
import type { Stats } from "node:fs";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join, sep } from "node:path";
import { createPrivateFileSync } from "./win-home-registry";

export const QUARANTINE_LOG = "quarantine-log.jsonl";
export const QUARANTINE_DIR = "quarantine";
export const MADE_IN_HOME_LOG = "made-in-home.jsonl";
/** The in-place name the engine gives a put-away that could not leave its disk: `<original>.moss-quarantined-<time>` (with an optional `-<n>`). */
export const IN_PLACE_MARK = ".moss-quarantined-";

// Control, zero-width and bidirectional marks drawn as \uXXXX: a path a bot named can hold any text, and it must not read as the engine's own words.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\u2800\u3164\ufeff]/g;
/** A name or path as one quoted line: control characters escaped, quotes and backslashes escaped. The one helper for the notice, `restore`, `list`, doctor and the command's note. */
export function quoted(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(HIDDEN, (c) => c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\t" ? "\\t" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
}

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
  /** Whose command made the name: "session <id>", "bot <id>", "another computer's command", "a plugin" (the engine's own words, never from the content). */
  readonly by: string;
  /** What the place is, in plain words (from the held name). */
  readonly place: string;
  /** The kept place's file identity right after the move: a restore refuses one that changed since. */
  readonly ident: { readonly dev: number; readonly ino: number; readonly size: number; readonly mtimeMs: number } | null;
}

/** What a held place is, in plain words, for the person who is asked to put it back. */
export function placeInWords(original: string): string {
  const parts = original.split(sep);
  const base = parts[parts.length - 1] ?? original;
  const has = (...n: string[]) => n.some((x) => parts.includes(x));
  if (/^\.(bashrc|bash_profile|bash_login|bash_logout|profile|zshenv|zshrc|zprofile|zlogin|zlogout)$/.test(base)) return "your login shell runs this file at every start";
  if (has(".git") && has("hooks")) return "git runs this at the matching step of every commit, push or checkout";
  if (/^\.gitconfig$/.test(base) || (has(".config") && has("git"))) return "git reads this for every command, and its settings can run programs";
  if (has(".ssh")) return "ssh reads this on every connection, and its settings can run programs";
  if (has("LaunchAgents", "autostart", "systemd")) return "the system starts this at every login";
  if (has("fish")) return "the fish shell runs this at every start";
  if (/^\.(npmrc|yarnrc|bunfig\.toml|pypirc|netrc)$/.test(base)) return "package tools read this and its settings can run programs";
  if (has("bin")) return "a folder your shells look in for programs to run";
  return "a place your shells or tools run programs or read settings from at start";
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
    // Windows: born with its own list, the person alone (rule 8d's layer 1: no bot of any install reads it); an append keeps it.
    if (process.platform === "win32") createPrivateFileSync(join(mossHome, QUARANTINE_LOG));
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
    const id0 = j.ident as Record<string, unknown> | null | undefined;
    const ident = id0 && typeof id0.dev === "number" && typeof id0.ino === "number" && typeof id0.size === "number" && typeof id0.mtimeMs === "number" ? { dev: id0.dev, ino: id0.ino, size: id0.size, mtimeMs: id0.mtimeMs } : null;
    out.push({ by: typeof j.by === "string" ? j.by : "unknown", place: typeof j.place === "string" ? j.place : placeInWords(j.original), ident, id: j.id, at: j.at, home: j.home, original: j.original, kept: j.kept, kind: j.kind, type, mode: typeof j.mode === "number" ? j.mode : 0o600, bytes: typeof j.bytes === "number" ? j.bytes : null });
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

const identOf = (st: Stats): PutAway["ident"] => ({ dev: Number(st.dev), ino: Number(st.ino), size: Number(st.size), mtimeMs: Number(st.mtimeMs) });
/** The kept place's identity, read right after the move. */
export function identOfPath(p: string): PutAway["ident"] { try { return identOf(lstatSync(p)); } catch { return null; } }

const human = (b: number | null): string => b === null ? "size not counted" : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`;

/** The lines `moss-core doctor` prints about the put-aways and the folders MOSS made in the home. */
export function quarantineDoctorLines(mossHome: string): string[] {
  const out: string[] = [];
  const live = livePutAways(mossHome);
  if (live.length > 0) {
    out.push(`quarantine: ${live.length} protected name${live.length === 1 ? "" : "s"} the engine put away from your home (nothing is ever removed on its own):`);
    for (const e of live) out.push(`  ${e.id}  ${e.at}  ${quoted(e.original)}  ${e.type}, ${human(e.bytes)}  made by ${quoted(e.by)}: ${e.place}  ${e.kind === "in-place" ? `renamed in place to ${quoted(e.kept)}` : `kept at ${quoted(e.kept)}`}  — put it back: moss-core quarantine restore ${e.id}`);
    out.push("  remove old ones: moss-core quarantine empty --days <n> (add --dry-run to see what it would remove)");
  }
  const lost = unrecordedEntries(mossHome);
  if (lost.length > 0) out.push(`quarantine: ${lost.length} entr${lost.length === 1 ? "y" : "ies"} in ${quoted(join(mossHome, QUARANTINE_DIR))} with no record (put away by an older version): ${lost.map(quoted).join(", ")}; look at them and move or remove them by hand`);
  let made: string[] = [];
  try { made = readFileSync(join(mossHome, MADE_IN_HOME_LOG), "utf8").split("\n").filter((l) => l.trim() !== ""); } catch { /* none */ }
  if (made.length > 0) {
    out.push(`made in your home by MOSS (${made.length}):`);
    for (const l of made) { try { const j = JSON.parse(l) as { path?: string; at?: string }; if (typeof j.path === "string") out.push(`  ${quoted(String(j.at ?? "?"))}  ${quoted(j.path)}`); } catch { /* skip */ } }
  }
  return out;
}

const lstatMaybe = (p: string): Stats | null => { try { return lstatSync(p) ?? null; } catch { return null; } };

/** Every folder from the home down to the original's parent is a plain folder (no link) and exists: a restore never goes through a link a command could have planted since. */
function parentsArePlain(home: string, original: string): string | null {
  const rel = original.slice(home.length + 1).split(sep).slice(0, -1);
  let at = home;
  const hs = lstatMaybe(at);
  if (hs === null || !hs.isDirectory()) return `${quoted(home)} isn't a folder`;
  for (const part of rel) {
    at = join(at, part);
    const st = lstatMaybe(at);
    if (st === null) return `${quoted(at)} doesn't exist (nothing is made to put it back)`;
    if (st.isSymbolicLink() || !st.isDirectory()) return `${quoted(at)} is a link or not a folder now`;
  }
  return null;
}

/** Puts one put-away back where it was, by one rename of the name itself. Refuses when the original place exists again, when a link is on the way, when the record isn't the engine's
 *  shape, or when the disks differ (the folder holding it is named, the person moves it). Returns a line for the person. */
export function restorePutAway(mossHome: string, id: string, typedName?: string): { ok: boolean; line: string } {
  const e = readPutAways(mossHome).find((x) => x.id === id);
  if (e === undefined) return { ok: false, line: `no put-away with id ${id} in the record (moss-core doctor lists them)` };
  if (!shapeIsOurs(mossHome, e)) return { ok: false, line: `the record line for ${id} isn't in the shape the engine writes: refused` };
  const kept = lstatMaybe(e.kept);
  if (kept === null) return { ok: false, line: `${quoted(e.kept)} is gone: nothing to put back` };
  // A kept place that changed since the put-away (a command rewrote an in-place one) is not what was put away.
  if (e.ident !== null) {
    const now = identOf(kept);
    if (now!.dev !== e.ident.dev || now!.ino !== e.ident.ino || now!.size !== e.ident.size || now!.mtimeMs !== e.ident.mtimeMs) return { ok: false, line: `${quoted(e.kept)} changed after it was put away (a command rewrote or replaced it): refused. Look at it yourself, and move it by hand if it is what you want` };
  }
  if (typedName !== basename(e.original) || basename(e.original) === "") return { ok: false, line: `confirm by giving the name of the place: ${quoted(basename(e.original))}` };
  if (exists(e.original)) return { ok: false, line: `${quoted(e.original)} exists again: refused, so nothing of yours is overwritten; move one of them aside first` };
  const why = parentsArePlain(e.home.replace(/\/+$/, ""), e.original);
  if (why !== null) return { ok: false, line: `refused: ${why}` };
  try {
    renameSync(e.kept, e.original);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, line: code === "EXDEV" ? `${quoted(e.kept)} is on another disk than ${quoted(e.original)}: move it by hand (copy it, then remove this one)` : `could not move it back: ${code ?? String(err)}` };
  }
  if (e.type !== "link") { try { chmodSync(e.original, e.mode & 0o7777); } catch { /* the name is back */ } }
  return { ok: true, line: `put back: ${quoted(e.original)}` };
}

/** Removes put-aways older than `days` days: only entries from the record, only the shape the engine writes, only the exact kept place (a link is removed as a link). Nothing else is touched.
 *  `dryRun` lists and removes nothing. */
export function emptyPutAways(mossHome: string, days: number, now: Date = new Date(), dryRun = false): { removed: string[]; kept: string[]; lines: string[] } {
  const cutoff = now.getTime() - days * 86_400_000;
  const removed: string[] = [], kept: string[] = [], lines: string[] = [];
  for (const e of livePutAways(mossHome)) {
    const at = Date.parse(e.at);
    if (!shapeIsOurs(mossHome, e) || Number.isNaN(at) || at > cutoff) { kept.push(e.id); continue; }
    if (dryRun) { removed.push(e.id); lines.push(`would remove ${e.id}  ${quoted(e.kept)}  (${human(e.bytes)}, from ${e.at})`); continue; }
    try {
      const st = lstatSync(e.kept);
      if (!st.isSymbolicLink()) { try { chmodSync(e.kept, 0o700); } catch { /* try anyway */ } }
      rmSync(e.kept, { recursive: true, force: true });
      removed.push(e.id); lines.push(`removed ${e.id}  ${quoted(e.kept)}`);
      // The now-empty dated folder goes too, when it is empty (never a folder with anything in it).
      if (e.kind === "quarantine") { try { const d = dirname(e.kept); let up = d; while (up !== join(mossHome, QUARANTINE_DIR) && readdirSync(up).length === 0) { rmSync(up, { recursive: false }); up = dirname(up); } } catch { /* leave it */ } }
    } catch (err) { kept.push(e.id); lines.push(`could not remove ${e.id}: ${(err as NodeJS.ErrnoException).code ?? String(err)}`); }
  }
  return { removed, kept, lines };
}

export const QUARANTINE_USAGE = "usage: moss-core quarantine list | restore <id> | empty --days <n> [--dry-run]   (run in your own terminal)";

/** What follows `quarantine empty`: `--days <n>` and `--dry-run`, each once. Anything else is refused: this empties for good, and a misspelled
 *  `--dry-run` passed over would empty what the person only wanted to see. */
export function parseEmptyArgs(args: readonly string[]): { days: number; dryRun: boolean } | undefined {
  const rest = [...args];
  const dry = rest.indexOf("--dry-run");
  if (dry !== -1) rest.splice(dry, 1);
  const [flag, value, ...stray] = rest;
  if (flag !== "--days" || value === undefined || !/^\d+(\.\d+)?$/.test(value) || stray.length > 0) return undefined;
  return { days: Number(value), dryRun: dry !== -1 };
}

/** A held name that is not the same file after a command, or is not at its name any more (`replaced` / `gone`): nothing was moved or put back. */
export interface HeldChange {
  readonly kind: "replaced" | "gone";
  readonly original: string;
  /** Whose command (the engine's own words, never from the content). */
  readonly by: string;
  readonly place: string;
  /** Where the place is now, when the run could tell (the folder above it was moved aside). */
  readonly movedTo?: string;
}

/** The engine notice the person sees for a held name that changed under a command. Nothing here asks them to restore: nothing was moved by MOSS. */
export function heldChangeNotice(e: HeldChange): { kind: string; text: string; where: { file: string } } {
  const text = e.kind === "replaced"
    ? `${quoted(e.by)} left ${quoted(e.original)} in your home (${e.place}) as a different file than before the command. MOSS did not move it: it may be your own edit. Check it.`
    : `${quoted(e.by)} moved ${quoted(e.original)} in your home (${e.place}) out of its name${e.movedTo === undefined ? "" : `; it is now at ${quoted(e.movedTo)}`}. MOSS did not put it back.`;
  return { kind: e.kind === "replaced" ? "held-replaced" : "held-gone", text, where: { file: e.original } };
}

/** The engine notice the person sees for a put-away (kind and words); the command's own output never carries the id or this instruction. */
export function putAwayNotice(e: PutAway): { kind: string; text: string; where: { file: string } } {
  return { kind: "put-away", text: `${quoted(e.by)} made ${quoted(e.original)} in your home (${e.place}), and MOSS put it away. If you made it yourself (an installer, a login), run in your own terminal: moss-core quarantine restore ${e.id}`, where: { file: e.original } };
}
