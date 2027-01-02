// What a short program prints, asked for so that the answer always comes back.
//
// Read through a pipe, a blocking call ends when the pipe closes, not when the program does. On Windows a program that another thread starts in the same moment
// inherits the pipe and holds it for as long as it lives: a thread that asked git stood still for good while the plugins started beside it (measured on a
// Windows runner, 2026-12-25: 3 of 110 such calls, none of 614 through a file). So the answer goes to a file, which nobody waits for, and a program that
// gives none in its time is ended. On the engine's main thread `programAnswerLater`, which blocks nothing.
//
// A program that must be heard while it runs (its progress, an answer too large to keep) or that is told something is read through the pipe all the same:
// `outputOf`, `answerOf` and `afterLastWords` then go by the program's own end, never by the pipe's.
import { type ChildProcess, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

export interface ProgramAnswer {
  /** Its exit code; null when it couldn't be started or was ended at its limit. */
  code: number | null;
  stdout: string;
  /** It was ended at its limit: no answer, which is another thing than a program that isn't there. */
  late?: true;
}
export interface ProgramAsk { cwd?: string; env?: Readonly<Record<string, string | undefined>>; limitMs: number; /** Why it couldn't be started is thrown, not answered with no code. */ startThrows?: true }

/** A file of its own for the answer, or undefined when the temp folder can't be written (the pipe then, with the limit). */
function answerFile(): { folder: string; file: string; fd: number } | undefined {
  let folder: string | undefined;
  try {
    folder = mkdtempSync(join(tmpdir(), "moss-answer-"));
    const file = join(folder, "out");
    return { folder, file, fd: openSync(file, "w", 0o600) };
  } catch {
    if (folder !== undefined) try { rmSync(folder, { recursive: true, force: true }); } catch { /* empty */ }
    return undefined;
  }
}

const ended = (r: { status: number | null; error?: Error }, stdout: string): ProgramAnswer =>
  ({ code: r.error === undefined ? r.status : null, stdout, ...((r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" ? { late: true as const } : {}) });

/** Blocking: for a thread that isn't the engine's main one, a program's own start, and the command line. */
export function programAnswer(command: string, args: readonly string[], o: ProgramAsk): ProgramAnswer {
  const shared = { ...(o.cwd !== undefined ? { cwd: o.cwd } : {}), ...(o.env !== undefined ? { env: { ...o.env } } : {}), timeout: o.limitMs, killSignal: "SIGKILL" as const, windowsHide: true };
  const to = answerFile();
  try {
    if (to === undefined) {
      const r = spawnSync(command, [...args], { ...shared, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      if (r.error !== undefined && o.startThrows === true) throw r.error;
      return ended(r, `${r.stdout ?? ""}`);
    }
    const r = spawnSync(command, [...args], { ...shared, stdio: ["ignore", to.fd, "ignore"] });
    if (r.error !== undefined && o.startThrows === true) throw r.error;
    return ended(r, readFileSync(to.file, "utf8"));
  } finally {
    if (to !== undefined) {
      try { closeSync(to.fd); } catch { /* closed */ }
      try { rmSync(to.folder, { recursive: true, force: true }); } catch { /* a program left behind still holds it (Windows): the system cleans its temp folder */ }
    }
  }
}

/** The same without blocking. Never rejects, but with `startThrows` where it can't be started. (The start itself holds the thread it is made on, on Windows for
 *  as long as the disk takes to read the program: there a big one is started beside the engine's main thread, fence/win-profile.ts `runHelper`.) */
export async function programAnswerLater(command: string, args: readonly string[], o: ProgramAsk): Promise<ProgramAnswer> {
  const to = answerFile();
  let started = false;
  try {
    const child = Bun.spawn([command, ...args], { stdio: ["ignore", to?.fd ?? "pipe", "ignore"], ...(o.cwd !== undefined ? { cwd: o.cwd } : {}), ...(o.env !== undefined ? { env: { ...o.env } } : {}), windowsHide: true });
    started = true;
    let late = false;
    const limit = setTimeout(() => { late = true; child.kill("SIGKILL"); }, o.limitMs);
    const piped = to === undefined ? await answerOf(child as never, basename(command)) : undefined;
    const code = await child.exited;
    clearTimeout(limit);
    return { code: late || child.signalCode !== null ? null : code, stdout: piped?.stdout ?? await readFile(to!.file, "utf8"), ...(late ? { late: true as const } : {}) };
  } catch (err) {
    if (!started && o.startThrows === true) throw err;
    return { code: null, stdout: "" };
  } finally {
    if (to !== undefined) {
      try { closeSync(to.fd); } catch { /* closed */ }
      await rm(to.folder, { recursive: true, force: true }).catch(() => { /* as above */ });
    }
  }
}

/** After its program's end an output is over once nothing came of it in this many looks, one after the other: what a program wrote before it ended is in the pipe,
 *  so each look finds the next of it. Looks, not a time: a thread that stood still meanwhile has read nothing. */
const QUIET_LOOKS = 8, LOOK_MS = 25;
/** What was left behind may go on writing: no longer than this many looks. Those in which what came is still being taken don't count, however long that takes. */
const MOST_LOOKS = 400;
const HELD_SAID_MAX = 50;
let heldSaid = 0;

/** Looks until an ended program has nothing more to say, then `over`. `came`: how often something came; undefined while what came is still being taken. */
function whenQuiet(came: () => number | undefined, over: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>, before = came(), quiet = 0, looks = 0;
  const look = (): void => {
    const now = came();
    quiet = now !== undefined && now === before ? quiet + 1 : 0;
    before = now;
    if (now !== undefined) looks++;
    if (quiet >= QUIET_LOOKS || looks >= MOST_LOOKS) over();
    else timer = setTimeout(look, LOOK_MS);
  };
  timer = setTimeout(look, LOOK_MS);
  return () => clearTimeout(timer);
}

/** One line in the engine's log: which program ended with its output still open. The first ones only. */
function sayHeld(what: string): void {
  if (++heldSaid <= HELD_SAID_MAX) console.error(`[program] ${new Date().toISOString()} ${what} ended and its output stayed open: gone on with what it said`);
}

/** A running program's output as it comes: to its end, or until the program has ended and nothing more comes. `what` names it in the log. */
export async function* outputOf(program: { exited: Promise<unknown> }, stream: ReadableStream<Uint8Array>, what: string): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  let came = 0, asked = false, over = false, stop: (() => void) | undefined;
  const ended = (): void => {
    if (!over) stop = whenQuiet(() => (asked ? came : undefined), () => { sayHeld(what); void reader.cancel().catch(() => { /* closed */ }); });
  };
  void program.exited.then(ended, ended);
  try {
    for (;;) {
      asked = true;
      const { done, value } = await reader.read();
      asked = false;
      if (done) return;
      came++;
      yield value;
    }
  } finally {
    over = true;
    stop?.();
    void reader.cancel().catch(() => { /* closed */ });
  }
}

/** All a running program says, once it has ended. */
export async function answerOf(program: { exited: Promise<number>; stdout: ReadableStream<Uint8Array>; stderr?: unknown }, what: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const all = async (stream: unknown): Promise<string> => {
    if (!(stream instanceof ReadableStream)) return "";
    const chunks: Uint8Array[] = [];
    for await (const chunk of outputOf(program, stream as ReadableStream<Uint8Array>, what)) chunks.push(chunk);
    return new TextDecoder().decode(Buffer.concat(chunks));
  };
  const [stdout, stderr, code] = await Promise.all([all(program.stdout), all(program.stderr), program.exited]);
  return { code, stdout, stderr };
}

/** The same for a program started with node's `spawn`, in place of its "close": `over` once, when it has ended and its last words were heard (not when it never
 *  started: that is its "error"). */
export function afterLastWords(child: ChildProcess, what: string, over: (code: number | null, signal: NodeJS.Signals | null) => void): void {
  let came = 0, said = false, stop: (() => void) | undefined;
  const end = (code: number | null, signal: NodeJS.Signals | null): void => { if (said) return; said = true; stop?.(); over(code, signal); };
  const heard = (): void => { came++; };
  child.stdout?.on("data", heard);
  child.stderr?.on("data", heard);
  child.on("exit", (code, signal) => {
    if (!said) stop = whenQuiet(() => came, () => { sayHeld(what); child.stdout?.destroy(); child.stderr?.destroy(); end(code, signal); });
  });
  child.on("close", end);
}
