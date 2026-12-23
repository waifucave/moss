// What the local model has read of a session, kept while its engine is let go (the agent SDK's `reading.ts` writes and reads the files): a person who
// comes back to a long chat isn't made to wait for it to be read again. Made from what they wrote, so it lives and goes as the session's own files do:
//
//   `<home>/sessions-runtime/local-model/<engine and model>/<session>.kv`
//
// in the folder of the sessions' runtime state, with its rights and its fence; removed when the session is deleted (`deletion/session-files.ts`), when the
// local model is turned off, and when the engine ends or starts: a session on the local model begins its conversation anew then, so nothing would match.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export const readingDir = (home: string): string => join(home, "sessions-runtime", "local-model");

/** A session as the engine's door names it: the stem its other runtime files have. */
export const chatOf = (session: string): string => session.replace(/[^A-Za-z0-9._-]/g, "_");

/** Every file kept of a session, by its name: what a deletion removes, whether or not an engine runs. */
export function readingPaths(home: string, session: string): string[] {
  const dir = readingDir(home);
  try { return readdirSync(dir).flatMap((d) => [join(dir, d, `${chatOf(session)}.kv`), join(dir, d, `${chatOf(session)}.new`)]); } catch { return []; }
}

export function clearReading(home: string): void { rmSync(readingDir(home), { recursive: true, force: true }); }

let forgetting: ((chat: string) => void) | undefined;
/** The daemon's service says how a session is forgotten by an engine that runs. */
export function setForgetting(fn: ((chat: string) => void) | undefined): void { forgetting = fn; }
/** The session is being deleted: an engine that holds it writes no file of it any more. */
export function forgetReading(session: string): void { forgetting?.(chatOf(session)); }
