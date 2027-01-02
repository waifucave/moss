// Renaming a file over another on Windows, while a virus scanner or an indexer briefly holds either one: the sharing
// error (EPERM, EACCES, EBUSY) is waited out, bounded. One table for every place that replaces a file whole.
import { renameSync } from "node:fs";
import { basename } from "node:path";

const SHORT_RETRIES = 12;

/** How long to wait before each retry of a rename (or of a read or removal of a file being replaced) that Windows refused
 *  with a sharing error. Elsewhere 12 tries 25 ms apart (300 ms: a lock reader's moment). On Windows an antivirus scan of
 *  a file just written (Defender's real-time scan of a new file, commonly up to a second or two on a loaded disk) holds
 *  it longer, and a rename that gives up while the value has already landed makes the write report a failure it did not
 *  have: there the wait doubles from 25 ms to at most 1 s, 10 retries, 5.575 s in all, bounded. */
export function renameRetryDelays(platform: NodeJS.Platform = process.platform): readonly number[] {
  return platform === "win32" ? [25, 50, 100, 200, 400, 800, 1000, 1000, 1000, 1000] : Array.from({ length: SHORT_RETRIES }, () => 25);
}

/** Whether a failure is the sharing kind that a moment later may not repeat. */
export const isTransientRenameError = (e: unknown): boolean => ["EPERM", "EACCES", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "");

/** `renameSync(from, to)`, retried over the sharing errors with `renameRetryDelays`' waits (blocking: for the callers that
 *  write a small file whole and are not async). Any other failure, or the last sharing one, is thrown. */
export function renameOverSync(from: string, to: string, platform: NodeJS.Platform = process.platform): void {
  const delays = renameRetryDelays(platform);
  for (let i = 0; ; i++) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      if (!isTransientRenameError(e) || i >= delays.length) throw e;
      Bun.sleepSync(delays[i]!);
    }
  }
}

// ---- program files on Windows ----

/** What Windows answers for a file (or a folder with one in it) that another program still holds. */
const HELD_CODES: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY", "ENOTEMPTY"]);
/** How long the steps that share one `heldWait` wait in all. The apps give a whole engine install 45 s (packages/app-release/src/engine-launch.ts). */
export const HELD_BUDGET_MS = 6_000;

/** A program's file stayed held for the whole wait. The message is for a person (an app's log, a command's output). */
export class FileHeld extends Error {
  constructor(readonly path: string, readonly code: string, waitedMs: number, cause: unknown) {
    super(`${basename(path).replace(/\.(new|old)$/, "")} can't be changed: another program still holds it after ${Math.round(waitedMs / 1000)} s (often a virus scanner checking a new file), or MOSS may not write there. Try again in a minute (${code})`, { cause });
    this.name = "FileHeld";
  }
}

/** Whether Windows refused a step because another program holds the file (nowhere else does that error mean it). */
export const isHeldError = (e: unknown, platform: NodeJS.Platform = process.platform): boolean => platform === "win32" && HELD_CODES.has((e as NodeJS.ErrnoException)?.code ?? "");

/** A question such work has for another program: `now` waits for the answer on this thread, `later` with the thread free. */
export interface Asks<T> { now(): T; later(): Promise<T> }
/** Work that may have to wait for a held file: it yields each wait's length in ms, and whoever runs it passes the time (`runHeld`, `runHeldAsync`). It may
 *  yield a question too (`answerTo`), whose answer or error it gets back where it asked. */
export type Waits<T> = Generator<number | Asks<unknown>, T, unknown>;
/** The answer to a question, inside such work. */
export function* answerTo<T>(question: Asks<T>): Waits<T> { return (yield question) as T; }
/** Runs a step on `path`, again after a short wait while Windows says the file is held. */
export type HeldSteps = <T>(path: string, step: () => T) => Waits<T>;
/** The same for a step that asks a question itself. */
export type HeldWork = <T>(path: string, step: () => Waits<T>) => Waits<T>;
/** The same, blocking. */
export type HeldWait = <T>(path: string, step: () => T) => T;
export interface HeldWaitOptions { platform?: NodeJS.Platform; budgetMs?: number }

/**
 * The wait for the steps that remove, replace, rename or start a program's file on Windows: a file just written is held while a virus
 * scanner reads it, and one that just ran until Windows lets its image go. Every step run through the same `HeldSteps` draws on ONE budget
 * (`HELD_BUDGET_MS`), so a set of many files is bounded as a whole; the waits double from 25 ms to 1 s. A file still held at the end is a
 * `FileHeld`; any other error stands at once. Anywhere but on Windows a step runs once: EPERM and EACCES are permission faults there.
 */
export function heldSteps(o: HeldWaitOptions = {}): HeldSteps {
  const work = heldWork(o);
  return (path, step) => work(path, function* () { return step(); });
}

/** `heldSteps` for steps that ask a question themselves (`answerTo`): the same wait, the same one budget. */
export function heldWork(o: HeldWaitOptions = {}): HeldWork {
  const platform = o.platform ?? process.platform;
  const budget = o.budgetMs ?? HELD_BUDGET_MS;
  let waited = 0;
  return function* (path, step) {
    for (let next = 25; ; next = Math.min(next * 2, 1000)) {
      try {
        return yield* step();
      } catch (e) {
        if (e instanceof FileHeld || !isHeldError(e, platform)) throw e;
        const ms = Math.min(next, budget - waited);
        if (ms <= 0) throw new FileHeld(path, (e as NodeJS.ErrnoException).code!, waited, e);
        waited += ms;
        yield ms;
      }
    }
  };
}

/** Runs such work to its end, sleeping through its waits: for a command or an app's own process, never on the engine's main thread. */
export function runHeld<T>(work: Waits<T>, sleep: (ms: number) => void = (ms) => Bun.sleepSync(ms)): T {
  let r = work.next();
  while (r.done !== true) {
    const wants = r.value;
    if (typeof wants === "number") { if (wants > 0) sleep(wants); r = work.next(); continue; }
    let answer: unknown;
    try { answer = wants.now(); } catch (e) { r = work.throw(e); continue; }
    r = work.next(answer);
  }
  return r.value;
}

/** The same with the thread free during the waits and the questions. With no file held and nothing asked it never waits, so the work is done before the first
 *  `await` returns. */
export async function runHeldAsync<T>(work: Waits<T>, pause: (ms: number) => Promise<unknown> = (ms) => Bun.sleep(ms)): Promise<T> {
  let r = work.next();
  while (r.done !== true) {
    const wants = r.value;
    if (typeof wants === "number") { await pause(wants); r = work.next(); continue; }
    let answer: unknown;
    try { answer = await wants.later(); } catch (e) { r = work.throw(e); continue; }
    r = work.next(answer);
  }
  return r.value;
}

/** `heldSteps`, each step run to its end before the next line: blocking, for the CLI and the sandbox's first run. */
export function heldWait(o: HeldWaitOptions & { sleep?: (ms: number) => void } = {}): HeldWait {
  const steps = heldSteps(o);
  return (path, step) => runHeld(steps(path, step), o.sleep);
}
