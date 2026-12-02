// A SCRATCH ENTRY'S `home/`, MADE WITH THE ENTRY (lane XC). Every caller's profile write-denies each scratch entry's `home/` by
// its literal path (and by a pattern for entries made later). Where that path does not exist yet, Linux's sandbox holds the
// nearest existing folder instead: the entry itself is then read-only for new names, which would shut another bot out of the
// entry the owner's rule says it writes. So the engine, which makes entries, makes the `home/` with them: a deny always has
// the folder it names, and the entry stays writable.
//
// Only the engine's own makers call this (never a watcher on a folder a bot can change): one component, with `lstat` first,
// never through a link, only in a folder that is the person's own.
import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** `made`: this call made `<entry>/home` (0700). `present`: it was there (this never inspects or changes it). `refused`: the
 *  entry is not a plain folder of this account (a link, a file, another owner's), or `home` could not be made. */
export function ensureEntryHome(entry: string): "made" | "present" | "refused" {
  try {
    const st = lstatSync(entry);
    if (!st.isDirectory()) return "refused";
    if (process.platform !== "win32" && typeof process.getuid === "function" && st.uid !== process.getuid()) return "refused";
  } catch {
    return "refused";
  }
  try {
    mkdirSync(join(entry, "home"), { mode: 0o700 });
    return "made";
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EEXIST" ? "present" : "refused";
  }
}
