// A file's executable bit where the file system has none. A plugin's tree hash lists each file as executable or not
// (`x` / `-`), read from the mode on macOS and Linux; Windows reports no such bit, so an index or npm plugin with an
// executable file would hash differently there than where it was published and fail its check. On Windows the bit an
// archive entry carried is kept with the file itself, in an NTFS alternate data stream (`<file>:moss-exec`): it goes
// with the file through a rename and a copy, is no file of the tree (a folder's listing and its hash never see it),
// and goes when the file does. Elsewhere none of this is used: the mode says it.
import { readFileSync, writeFileSync } from "node:fs";

const STREAM = ":moss-exec";

/** Records that `file` is executable (Windows only; a file system without streams keeps nothing, and the bit is then
 *  simply not known there). */
export function markExecutable(file: string, platform: NodeJS.Platform = process.platform): void {
  if (platform !== "win32") return;
  try {
    writeFileSync(file + STREAM, "1");
  } catch {
    // Not NTFS: nothing to keep it in.
  }
}

/** Whether `file` was recorded as executable (always false off Windows). */
export function isMarkedExecutable(file: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return false;
  try {
    return readFileSync(file + STREAM, "utf8") === "1";
  } catch {
    return false;
  }
}
