// What goes along when a session moves to another environment, beside its folder and its conversation: the files elsewhere it
// still needs. Two sources are put together (the owner's ruling, 2026-12-23):
//
// * **The agent's own word.** A move begins with one turn of the session's agent (`packingWords`, a notice of the engine's, one
//   quiet line in the conversation): it brings its work to a point that can be moved and answers three short lists, read here
//   (`packedOf`). It names; it moves nothing.
// * **The record.** What the session's log holds (`recordOf`): files the person attached, files a tool
//   wrote, files a tool read. The person's words and a shell command are only words, so a path in them is a guess (`words`,
//   `command`): offered when it is there, never ticked.
//
// Here are names only. Which of them are there, how large they are and whether they may go at all is asked on the computer they
// lie on (`lookAt`): what the person's read rules deny, key files, MOSS's own home, programs, the system's folders and
// installed packages are never offered, whoever named them.
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import type { SessionRecord } from "../contracts/session-host";
import { secretPlaceOf } from "../fence/secret-reads";
import { personReadDenied, type PersonReadRules } from "../fence/person-reads";

export const PACKING_LABEL = "Getting ready to move";
/** The most files one list names. */
export const NAMED_MAX = 500;
const NOTE_MAX = 8_000;

export type NamedBy = "agent" | "person" | "wrote" | "read" | "words" | "command";
export interface Named { path: string; by: NamedBy; why?: string }
export interface Packed { take: { path: string; why?: string }[]; leave: string[]; note: string }

/** What the agent is asked before a move to `to`. */
export function packingWords(to: string, scratch?: string): string {
  return [
    `This session is about to move to ${to}, another environment of the user's. Your conversation and this project folder go along, with its changes. Get ready, in this turn:`,
    "1. Bring your work to a point where it can stop. End commands that run in the background, and save what is only in memory.",
    `2. Work out which files and folders outside the project folder you still need. Look inside what you work with for files it points to: textures of a 3D file, data a script reads, paths in a config.${scratch === undefined ? "" : ` Your scratch folder is ${scratch}: name what you still need of it.`} Never name keys, passwords or installed packages.`,
    "3. Don't copy, move or delete anything for this: the user decides, and MOSS copies.",
    "End with exactly these three parts and nothing after them, one path on each line, whole paths:",
    "", "Take along:", "- `/path/to/file`: why, in a few words", "", "Can stay:", "- `/path/to/file`", "",
    "Note to myself:", "What is done, what comes next, and what must be set up there (a program, a package, a server to start again).",
    "", "Write \"none\" under a part that has nothing.",
  ].join("\n");
}

const PART = /^[#*\s]*(take along|can stay|note to myself)[*\s]*:?[*\s]*$/i;

/** The agent's three lists, from the end of its answer; undefined when it wrote none. */
export function packedOf(answer: string): Packed | undefined {
  const lines = answer.replace(/\r/g, "").split("\n");
  const start = lines.findLastIndex((l) => PART.exec(l)?.[1]?.toLowerCase() === "take along");
  if (start < 0) return undefined;
  const parts: Record<string, string[]> = {};
  let part = "";
  for (const l of lines.slice(start)) {
    const head = PART.exec(l)?.[1]?.toLowerCase();
    // The note is the last part: a heading inside it is its own.
    if (head !== undefined && part !== "note to myself") { part = head; parts[part] ??= []; } else parts[part]!.push(l);
  }
  const paths = (of: string[] | undefined) => (of ?? []).flatMap((l) => {
    // Consume a drive prefix before looking for the colon that introduces the reason.
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(?:`([^`]+)`|"([^"]+)"|((?:[A-Za-z]:(?=[\\/]))?\S+?))\s*(?:(?::|\s[-\u2013\u2014])\s*(.*))?$/.exec(l);
    const path = (m?.[1] ?? m?.[2] ?? m?.[3])?.trim();
    if (path === undefined || /^none\.?$/i.test(path) || !wholePath(path)) return [];
    const why = m![4]?.trim().slice(0, 200);
    return [{ path, ...(why ? { why } : {}) }];
  }).slice(0, NAMED_MAX);
  const note = (parts["note to myself"] ?? []).join("\n").trim().slice(0, NOTE_MAX);
  return { take: paths(parts["take along"]), leave: paths(parts["can stay"]).map((p) => p.path), note: /^none\.?$/i.test(note) ? "" : note };
}

const wholePath = (p: string): boolean => p.length <= 4096 && !/[\u0000-\u001f]/.test(p) && (p.startsWith("~/") || posix.isAbsolute(p) || win32.isAbsolute(p));
const KEYS = ["file_path", "path", "notebook_path", "filePath", "AbsolutePath", "TargetFile"] as const;
/** Whole paths written in running words: quoted, in backticks, or up to a space. */
function pathsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/`((?:~\/|\/|[A-Za-z]:[\\/])[^`\n]+)`|"((?:~\/|\/|[A-Za-z]:[\\/])[^"\n]+)"|'((?:~\/|\/|[A-Za-z]:[\\/])[^'\n]+)'|(?<![\w./:~-])((?:~\/|\/(?!\/)|[A-Za-z]:[\\/])(?:\\ |[^\s"'`<>|;&()])+)/g)) {
    const p = (m[1] ?? m[2] ?? m[3] ?? m[4]!.replace(/\\ /g, " ").replace(/[.,:!?]+$/, "")).trim();
    if (wholePath(p) && p.length > 2) out.push(p);
  }
  return out;
}

/** The files a session's log names, each once under the strongest reason. Relative paths are the folder's own: not here. */
export function recordOf(records: readonly SessionRecord[]): Named[] {
  const order: Record<NamedBy, number> = { agent: 0, person: 1, wrote: 2, words: 3, read: 4, command: 5 };
  const out = new Map<string, Named>();
  const put = (path: string, by: NamedBy) => {
    const p = path.trim();
    if (!wholePath(p)) return;
    const was = out.get(p);
    if (was === undefined || order[by] < order[was.by]) out.set(p, { path: p, by });
  };
  const failed = new Set(records.flatMap((r) => (r.type === "driver" && r.event.type === "agent_tool_call_update" && r.event["status"] === "failed" ? [r.event["id"]] : [])));
  for (const r of records) {
    if (r.type === "input" && r.input.from === "user") {
      for (const p of pathsIn(r.input.text)) put(p, "words");
      for (const f of [...(r.input.files ?? []), ...(r.input.images ?? [])]) put(f.path, "person");
    } else if (r.type === "driver" && r.event.type === "agent_tool_call" && !failed.has(r.event["id"])) {
      const input = r.event["rawInput"];
      if (input === null || typeof input !== "object") continue;
      const raw = input as Record<string, unknown>;
      const kind = r.event["kind"];
      for (const k of KEYS) if (typeof raw[k] === "string") put(raw[k], kind === "edit" || kind === "move" ? "wrote" : "read");
      if (typeof raw["command"] === "string") for (const p of pathsIn(raw["command"])) put(p, "command");
    }
  }
  return [...out.values()].sort((a, b) => order[a.by] - order[b.by]).slice(0, NAMED_MAX);
}

/** The agent's list and the record's as one: the agent's reason stays, and what it says can stay is left out unless the person
 *  named it. */
export function together(packed: Packed | undefined, record: readonly Named[]): Named[] {
  const out = new Map<string, Named>((packed?.take ?? []).map((t) => [t.path, { ...t, by: "agent" as const }]));
  const stays = new Set(packed?.leave ?? []);
  for (const n of record) if (!out.has(n.path) && !(stays.has(n.path) && n.by !== "person")) out.set(n.path, n);
  return [...out.values()].slice(0, NAMED_MAX);
}

export interface MoveItem {
  /** Its whole path on the computer it lies on. */
  path: string;
  name: string;
  kind: "file" | "folder";
  size: number;
  by: NamedBy;
  why?: string;
  /** The folder it lies in, from the home or the session's folder on. */
  where: string;
  /** Goes along unless the person takes the tick away. */
  ticked: boolean;
}

/** Folders that are installed again, never carried. */
export const PACKAGES: ReadonlySet<string> = new Set(["node_modules", "bower_components", ".pnpm-store", ".yarn", ".venv", "venv", "site-packages", "__pycache__", "Pods", ".gradle", ".cargo", ".rustup", ".npm", ".bun", ".m2", ".tox"]);
const SYSTEM: Record<Os, readonly string[]> = {
  macos: ["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/opt", "/etc", "/private/etc", "/dev", "/private/var/db", "/cores"],
  linux: ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/opt", "/etc", "/dev", "/proc", "/sys", "/boot", "/run", "/snap", "/var/lib"],
  windows: ["C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)", "C:\\ProgramData"],
};
const LOOK_FILES_MAX = 200_000;

export interface LookOptions { userHome: string; mossHome: string; os: Os; /** The session's folder: what lies in it goes along anyway. */ root: string; reads(): PersonReadRules | undefined; /** Of MOSS's own, what the session may take: files it was sent, its scratch. */ own?: readonly string[] }

const under = (path: string, dir: string, os: Os): boolean => {
  const fold = (p: string) => (os === "linux" ? p : p.toLowerCase());
  const rel = relative(fold(dir), fold(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** Whether a file at `path` (its real place) may go along at all. */
export function mayGo(path: string, o: LookOptions): boolean {
  if (path.split(/[/\\]/).some((s) => PACKAGES.has(s))) return false;
  if ((SYSTEM[o.os] ?? []).some((d) => under(path, d, o.os))) return false;
  if ((under(path, o.mossHome, o.os) || under(path, `${o.mossHome}-received`, o.os)) && !(o.own ?? []).some((d) => under(path, d, o.os))) return false;
  const rules = o.reads();
  if (rules?.unreadable) return false;
  return personReadDenied(path, rules, { userHome: o.userHome }) === undefined && secretPlaceOf(path, { userHome: o.userHome, os: o.os, cwd: o.root }) === undefined;
}

/** The named files that are there and may go, with their sizes; one inside a named folder is that folder's. A path that isn't
 *  there is left out. */
export async function lookAt(named: readonly Named[], o: LookOptions, signal?: AbortSignal): Promise<MoveItem[]> {
  const home = await realpath(o.userHome);
  const root = await realpath(o.root).catch(() => o.root);
  const found = new Map<string, MoveItem>();
  for (const n of named) {
    signal?.throwIfAborted();
    const at = await realpath(resolve(n.path.startsWith("~/") ? join(home, n.path.slice(2)) : n.path)).catch(() => undefined);
    // The home itself, or a folder the session's own is in, is a place, not a thing to take.
    if (at === undefined || under(at, root, o.os) || under(root, at, o.os) || under(home, at, o.os) || !mayGo(at, o)) continue;
    const st = await lstat(at);
    if (!st.isFile() && !st.isDirectory()) continue;
    const size = st.isFile() ? st.size : await sizeOf(at, o, signal);
    if (size === undefined || found.has(at)) continue;
    found.set(at, { path: at, name: basename(at), kind: st.isFile() ? "file" : "folder", size, by: n.by, where: whereOf(at, home), ...(n.why === undefined ? {} : { why: n.why }), ticked: n.by === "agent" || n.by === "person" || n.by === "wrote" });
  }
  const all = [...found.values()];
  return all.filter((x) => !all.some((f) => f !== x && f.kind === "folder" && (f.ticked || !x.ticked) && under(x.path, f.path, o.os)));
}

/** From this size on, a thing of the agent's scratch folder that nobody named is shown before a move, not taken in silence. */
export const LARGE_BYTES = 25 * 1024 * 1024;

/** The large things among `files` (what lies in the scratch folders `tops`) that no name reaches, as high up as they are whole: a folder with a
 *  named file in it is looked into. The largest first, none ticked. */
export function largeUnnamed(files: readonly { path: string; size: number }[], tops: readonly string[], named: readonly string[]): MoveItem[] {
  const holds = (dir: string, path: string) => path === dir || path.startsWith(dir + sep);
  const out: MoveItem[] = [];
  const look = (dir: string, inside: readonly { path: string; size: number }[]): void => {
    const by = new Map<string, { path: string; size: number }[]>();
    for (const f of inside) { const child = join(dir, f.path.slice(dir.length + 1).split(sep)[0]!); const had = by.get(child); if (had === undefined) by.set(child, [f]); else had.push(f); }
    for (const [path, its] of by) {
      const size = its.reduce((n, f) => n + f.size, 0);
      if (size < LARGE_BYTES || named.some((n) => holds(n, path))) continue;
      if (named.some((n) => holds(path, n))) { look(path, its); continue; }
      out.push({ path, name: basename(path), kind: its.length === 1 && its[0]!.path === path ? "file" : "folder", size, by: "read", where: "", ticked: false });
    }
  };
  for (const top of tops) look(top, files.filter((f) => holds(top, f.path)));
  return out.sort((a, b) => b.size - a.size).slice(0, 100);
}

const whereOf = (path: string, home: string): string => { const dir = relative(home, join(path, "..")); return (dir.startsWith("..") || isAbsolute(dir) ? join(path, "..") : dir).split(sep).join("/").slice(-500); };

/** What of a folder goes along, in bytes; undefined for one with more files than are looked at. */
async function sizeOf(dir: string, o: LookOptions, signal?: AbortSignal): Promise<number | undefined> {
  let size = 0;
  let count = 0;
  for await (const f of filesOf(dir, o)) {
    if (++count > LOOK_FILES_MAX) return undefined;
    if (count % 1000 === 0) signal?.throwIfAborted();
    size += f.size;
  }
  return size;
}

/** The files of a folder that go along: no links, no packages, nothing `mayGo` refuses. */
export async function* filesOf(dir: string, o: LookOptions): AsyncGenerator<{ path: string; size: number; mode: number }> {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, e.name);
    if ((!e.isFile() && !e.isDirectory()) || !mayGo(path, o)) continue;
    if (e.isDirectory()) { yield* filesOf(path, o); continue; }
    const st = await lstat(path).catch(() => undefined);
    if (st?.isFile()) yield { path, size: st.size, mode: st.mode };
  }
}
