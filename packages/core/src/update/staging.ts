// A copy that is stopped part-way (the app waits only so long for it, and on a slow disk some 1.8 GB take longer) goes on where it
// stopped at the next try. `<home>/bin/.staging.jsonl` says which copy is being staged and has a line for each file once it stands whole
// beside its place; a line is written after its file, so a file without one was never finished and is copied again.
//
// What an earlier try left is taken by its HASH: the staged file must equal the bundle's. Reading every finished file at each try would
// itself use up a slow disk's time, so a file that was compared once is noted (`checked`) and then known by its size and time. A copy that
// is never stopped compares nothing. The checks of what will run (`verifyStagedEngine`, `verifyStagedSidecar`) are not this file's: they
// run on the staged files at every try, taken over or not.
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, closeSync, constants, copyFileSync, cpSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { dirname, join } from "node:path";
import type { EngineCopy } from "../contracts/release-home";
import type { Waits } from "../platform/rename-retry";

export const STAGING_NOTES = join("bin", ".staging.jsonl");
/** Far above what a bundle's files make (some 5,400 of them, about 1 MB): a bigger file is no list of ours. */
const MAX_NOTES_BYTES = 32 * 1024 * 1024;

/** One staged file: its name in the set, the bundle's file as it was (size, time), the staged file's own time. */
interface Note { file: string; size: number; time: number; staged: number; checked?: true }

export interface StagingFs {
  copy?(from: string, to: string): void;
  hash?(path: string): string;
}

/** How long a folder's files are copied in one go: some 5,400 files take seconds, and the engine that copies its own next set answers between. */
const IN_ONE_GO_MS = 40;

const stat = (path: string): Stats | undefined => { try { return lstatSync(path); } catch { return undefined; } };

function sha256(path: string): string {
  const h = createHash("sha256"), buf = Buffer.allocUnsafe(1 << 20);
  const fd = openSync(path, "r");
  try { for (let n = readSync(fd, buf); n > 0; n = readSync(fd, buf)) h.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest("hex");
}

/** The files an earlier try of this very copy finished, by name; undefined when what is staged is another copy's, or nobody's. */
function readNotes(path: string, copy: string): Map<string, Note> | undefined {
  const st = stat(path);
  if (st === undefined || !st.isFile() || st.size > MAX_NOTES_BYTES) return undefined;
  const [head, ...lines] = readFileSync(path, "utf8").split("\n");
  if (head !== copy) return undefined;
  const notes = new Map<string, Note>();
  for (const l of lines) {
    try {
      const n = JSON.parse(l) as Note;
      if (typeof n.file === "string") notes.set(n.file, n);
    } catch { /* the last line of a try that was stopped while it wrote it */ }
  }
  return notes;
}

/** Windows, on one disk: a file placed under the home is a second name of the app's file, not a copy, so it takes no room. The
 *  installers replace files by name and never write into one (packaging/windows/unpack-and-move.nsh), and Windows lets the other
 *  name of a running program be renamed and removed. Where a link can't be made (another disk), it is copied. */
export function linkOrCopy(from: string, to: string): void {
  try {
    linkSync(from, to);
  } catch {
    copyFileSync(from, to, constants.COPYFILE_FICLONE);
  }
}

/** Whether a file of `from`'s can be given a second name in `dir`. */
export function canLink(from: string, dir: string): boolean {
  const probe = join(dir, `.link-${process.pid}`);
  try {
    mkdirSync(dir, { recursive: true });
    linkSync(from, probe);
    rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

export class Staging {
  readonly #path: string;
  readonly #notes: Map<string, Note>;
  #goes = performance.now();
  /** Whether an earlier try's files may be taken over: false means nothing staged is this copy's, and the caller clears it. */
  readonly goesOn: boolean;

  constructor(home: string, copy: EngineCopy, private readonly remove: (path: string) => Waits<void>, private readonly fs: StagingFs = {}) {
    this.#path = join(home, STAGING_NOTES);
    const head = JSON.stringify([copy.release, copy.build ?? null, copy.from]);
    const notes = readNotes(this.#path, head);
    this.goesOn = notes !== undefined;
    this.#notes = notes ?? new Map();
    mkdirSync(dirname(this.#path), { recursive: true });
    if (notes === undefined) {
      rmSync(this.#path, { recursive: true, force: true });
      writeFileSync(this.#path, `${head}\n`, { mode: 0o600 });
    } else {
      // A line that was cut short is ended, so the next one stands by itself.
      appendFileSync(this.#path, "\n");
    }
  }

  #note(n: Note): void {
    this.#notes.set(n.file, n);
    appendFileSync(this.#path, `${JSON.stringify(n)}\n`);
  }

  /** `from` stands whole at `to`: taken over from an earlier try, or copied now. `mode`: the staged file's (default: the bundle's). */
  *file(name: string, from: string, to: string, mode?: number): Waits<void> {
    const src = lstatSync(from);
    const n = this.#notes.get(name), there = stat(to);
    if (n !== undefined && there?.isFile() === true && n.size === src.size && n.time === src.mtimeMs && there.size === src.size && there.mtimeMs === n.staged) {
      if (n.checked === true) return;
      const hash = this.fs.hash ?? sha256;
      if (hash(to) === hash(from)) return this.#note({ ...n, checked: true });
    }
    if (there !== undefined) yield* this.remove(to);
    (this.fs.copy ?? ((a, b) => copyFileSync(a, b, constants.COPYFILE_FICLONE)))(from, to);
    const want = mode ?? src.mode & 0o777;
    if (process.platform !== "win32" && (lstatSync(to).mode & 0o777) !== want) chmodSync(to, want);
    this.#note({ file: name, size: src.size, time: src.mtimeMs, staged: lstatSync(to).mtimeMs });
  }

  /** The folder `from` stands whole at `to`, with nothing in it that `from` hasn't. Links are kept as they are. */
  *folder(name: string, from: string, to: string): Waits<void> {
    const there = stat(to);
    if (there !== undefined && !there.isDirectory()) yield* this.remove(to);
    mkdirSync(to, { recursive: true, mode: (lstatSync(from).mode & 0o777) | 0o700 });
    const entries = readdirSync(from, { withFileTypes: true });
    if (there?.isDirectory() === true) {
      const names = new Set(entries.map((e) => e.name));
      for (const e of readdirSync(to)) if (!names.has(e)) yield* this.remove(join(to, e));
    }
    for (const e of entries) {
      // No wait, only room for whatever else the thread has to do (`runHeldAsync`).
      if (performance.now() - this.#goes >= IN_ONE_GO_MS) { yield 0; this.#goes = performance.now(); }
      const a = join(from, e.name), b = join(to, e.name), n = `${name}/${e.name}`;
      if (e.isDirectory()) yield* this.folder(n, a, b);
      else if (e.isFile()) yield* this.file(n, a, b);
      else {
        if (stat(b) !== undefined) yield* this.remove(b);
        cpSync(a, b, { recursive: true, verbatimSymlinks: true });
      }
    }
  }

  /** The set is in its place, or was refused: nothing of it is taken over again. */
  end(): void {
    rmSync(this.#path, { force: true });
  }
}
