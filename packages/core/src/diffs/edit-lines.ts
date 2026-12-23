// The lines each edit of a coding session changed, with three unchanged ones around them: what the changes panel shows of one turn. The
// session's record says which files a call changed and by how many lines; the lines themselves lie here, one packed file an edit, in the
// session's folder of diffs (`diffs/<session>/`), which goes along when the session moves and goes when it is deleted.
//
// Bounded: an edit of more than `EDIT_LINES_MAX` is kept as too large, without its lines, and a session's lines together take at most
// `SESSION_LINES_MAX` on disk: the oldest go first, and what is read says so (`dropped`).
//
// A file's name says all that is needed to find and to bound it, so a folder is never read whole: when it was kept, which of its
// call's files it is, the call, and its size.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { SessionDiffFile } from "@waifucave/moss-protocol";
import { computeLineDiff } from "./myers";
import { diffDirPath } from "./store";

export const EDIT_LINES_MAX = 64 * 1024;
export const SESSION_LINES_MAX = 20 * 1024 * 1024;
/** The most one read answers with, each line counted with its numbers (it goes over a link in one piece): past it an edit is answered as
 *  too large. */
const READ_MAX = 4 * 1024 * 1024;
const LINE_COST = 48;
const BLOCK = 4096;
/** The driver's event that carries one edit's lines to the host. */
export const EDIT_LINES_EVENT = "agent_edit_lines";
const DROPPED = "lines-dropped";
const NAME = /^e([0-9a-z]{9})-([0-9a-z]{3})-([0-9a-f]{16})-([0-9a-z]+)\.gz$/;

/** One file of a call. `patch`: its stretches, each under a heading with its line numbers, or a bare one where the agent gave none.
 *  Absent: too large to keep. */
export interface EditLines { path: string; patch?: string }
type Hunk = NonNullable<SessionDiffFile["hunks"]>[number];

const callHash = (call: string): string => createHash("sha256").update(call).digest("hex").slice(0, 16);
const listed = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };

/** A stretch of a file as a patch: from line `at.old` of the text before and `at.new` of the one after, or with no numbers. */
export function stretch(before: string, after: string, at: { old: number; new: number } | undefined): string {
  const { patch } = computeLineDiff(before, after);
  return patch.replace(/^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/gm, (_all, a: string, an: string, b: string, bn: string) =>
    at === undefined ? "@@ @@" : `@@ -${Number(a) + at.old - 1},${an} +${Number(b) + at.new - 1},${bn} @@`);
}

/** Keeps what file `n` of a call changed. The first one takes the place of what was kept of the same call before: an agent may say
 *  again what an edit did, once it knows. */
export function keepEditLines(home: string, session: string, call: string, n: number, lines: EditLines, now: number, max = SESSION_LINES_MAX): void {
  const dir = diffDirPath(home, session);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const hash = callHash(call);
  let names = listed(dir).filter((f) => NAME.test(f));
  if (n === 0) {
    for (const f of names) if (NAME.exec(f)![3] === hash) rmSync(join(dir, f), { force: true });
    names = names.filter((f) => NAME.exec(f)![3] !== hash);
  }
  const fits = lines.patch !== undefined && Buffer.byteLength(lines.patch) <= EDIT_LINES_MAX;
  const packed = gzipSync(JSON.stringify({ path: lines.path, ...(fits ? { patch: lines.patch } : {}) }));
  const name = `e${Math.max(0, Math.floor(now)).toString(36).padStart(9, "0")}-${n.toString(36).padStart(3, "0")}-${hash}-${packed.length.toString(36)}.gz`;
  if (!NAME.test(name)) return;
  const tmp = join(dir, `${name}.tmp`);
  writeFileSync(tmp, packed, { mode: 0o600 });
  renameSync(tmp, join(dir, name));
  // What a file takes on the disk, a block at least: thousands of small edits are bounded too.
  const size = (f: string): number => Math.max(BLOCK, Number.parseInt(NAME.exec(f)![4]!, 36));
  names = [...names, name].sort();
  let total = names.reduce((sum, f) => sum + size(f), 0);
  if (total <= max) return;
  writeFileSync(join(dir, DROPPED), "", { mode: 0o600 });
  for (const f of names) {
    if (total <= max) break;
    rmSync(join(dir, f), { force: true });
    total -= size(f);
  }
}

/** A copy of a session keeps its lines too. There may be thousands of files: the engine goes on meanwhile. */
export async function copyEditLines(home: string, from: string, to: string): Promise<void> {
  const dir = diffDirPath(home, from), into = diffDirPath(home, to);
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => NAME.test(f) || f === DROPPED);
  if (files.length === 0) return;
  await mkdir(into, { recursive: true, mode: 0o700 });
  for (const f of files) await copyFile(join(dir, f), join(into, f));
}

function hunksOf(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let old: number | undefined;
  let at: number | undefined;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@ ")) {
      const m = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(line);
      old = m === null ? undefined : Number(m[1]);
      at = m === null ? undefined : Number(m[3]);
      hunks.push({ header: m === null ? "" : line, lines: [] });
      continue;
    }
    const hunk = hunks.at(-1);
    const kind = line[0] === "+" ? "add" as const : line[0] === "-" ? "del" as const : line[0] === " " ? "context" as const : undefined;
    if (hunk === undefined || kind === undefined) continue;
    hunk.lines.push({ kind, ...(old === undefined || kind === "add" ? {} : { old: old++ }), ...(at === undefined || kind === "del" ? {} : { new: at++ }), text: line.slice(1) });
  }
  return hunks;
}

/** What the calls' edits changed, in the order the calls are named. A call with nothing kept has no entry: the session's record still
 *  says which files it changed. */
export function readEditLines(home: string, session: string, calls: readonly string[]): { edits: { call: string; path: string; hunks?: Hunk[] }[]; dropped: boolean } {
  const dir = diffDirPath(home, session);
  const by = new Map<string, string[]>();
  for (const f of listed(dir).sort()) {
    const hash = NAME.exec(f)?.[3];
    if (hash !== undefined) by.set(hash, [...(by.get(hash) ?? []), f]);
  }
  const edits: { call: string; path: string; hunks?: Hunk[] }[] = [];
  let room = READ_MAX;
  for (const call of new Set(calls)) {
    for (const f of by.get(callHash(call)) ?? []) {
      try {
        const kept = JSON.parse(gunzipSync(readFileSync(join(dir, f)), { maxOutputLength: 8 * EDIT_LINES_MAX }).toString("utf8")) as Partial<EditLines>;
        if (typeof kept.path !== "string") continue;
        const hunks = typeof kept.patch === "string" ? hunksOf(kept.patch) : undefined;
        const cost = hunks === undefined ? 0 : kept.patch!.length + hunks.reduce((sum, h) => sum + h.lines.length * LINE_COST, 0);
        const fits = cost <= room;
        if (fits) room -= cost;
        edits.push({ call, path: kept.path, ...(fits && hunks !== undefined ? { hunks } : {}) });
      } catch {
        // Not readable: as if it weren't kept.
      }
    }
  }
  return { edits, dropped: existsSync(join(dir, DROPPED)) };
}
