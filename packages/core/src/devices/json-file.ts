// A small JSON file the core rewrites whole, kept in step with what its owner holds in memory: who belongs to the person, the main environment,
// what a plugin was given. Written through the core's one queue per file (file-writes.ts), beside the engine's main thread: to a temporary file
// beside it, flushed, renamed over it, the folder flushed. So a crash or a power cut leaves the old copy or the new one, never half of one, and of
// two changes shortly after each other the later text holds both. Readable by the user only. Never holds a secret.
//
// * What the owner holds changes at once: a device that is removed is out in the running engine before the drive has it, never the other way round.
// * Whoever asked for a change is told only once the drive holds it (`jsonFileKept`), or that it couldn't be saved.
// * A change the drive refused stays queued and is tried again; until it lands, `watchUnsaved` says which file waits, for the person.
import { readFileSync } from "node:fs";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import { fileLanded, FileWriteDropped, queuedText, queueFileWrite } from "../file-writes";

export function readJsonFile<T>(path: string): T | undefined {
  const queued = queuedText(path);
  let text: string;
  if (queued !== undefined) {
    if (queued.text === undefined) return undefined;
    text = typeof queued.text === "string" ? queued.text : Buffer.from(queued.text).toString("utf8");
  } else {
    try {
      text = readFileSync(path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
  }
  return JSON.parse(text) as T;
}

export const UNSAVED = "This change couldn't be saved on this environment. Check its disk: until it is saved, a restart brings back what was there before.";

const waiting = new Set<string>();
const unsaved = new Listeners<{ path: string; waits: boolean }>();
function mark(path: string, waits: boolean): void {
  if (waiting.has(path) === waits) return;
  if (waits) waiting.add(path);
  else waiting.delete(path);
  unsaved.emit({ path, waits });
}
/** Told when the drive refuses one of these files (`waits`), and when what it refused is there after all. */
export function watchUnsaved(fn: (e: { path: string; waits: boolean }) => void): Unsubscribe { return unsaved.add(fn); }

async function kept(done: Promise<void>): Promise<void> {
  try { await done; } catch { throw new ContractError("failed", UNSAVED); }
}

/** Resolves once the drive holds `value`, or a newer text of the same file; rejects with the sentence for the person. One who doesn't wait needs no catch. */
export function writeJsonFile(path: string, value: unknown): Promise<void> {
  const written = queueFileWrite(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, dirMode: 0o700, flush: true, what: "devices and choices", landed: () => mark(path, false) });
  written.catch((err: unknown) => { if (!(err instanceof FileWriteDropped)) mark(path, true); });
  const done = kept(written);
  done.catch(() => undefined);
  return done;
}

/** Resolves once the drive holds every change made to the file so far. */
export function jsonFileKept(path: string): Promise<void> { return queuedText(path) === undefined ? Promise.resolve() : kept(fileLanded(path)); }
