// Renaming a file over another on Windows, while a virus scanner or an indexer briefly holds either one: the sharing
// error (EPERM, EACCES, EBUSY) is waited out, bounded. One table for every place that replaces a file whole.
import { renameSync } from "node:fs";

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
