// A SCRATCH ENTRY'S `home/`, MADE WITH THE ENTRY (lane XC). Every caller's profile write-denies each scratch entry's `home/` by
// its literal path (and by a pattern for entries made later). Where that path does not exist yet, Linux's sandbox holds the
// nearest existing folder instead: the entry itself is then read-only for new names, which would shut another bot out of the
// entry the owner's rule says it writes. So the engine, which makes entries, makes the `home/` with them: a deny always has
// the folder it names, and the entry stays writable.
//
// Only the engine's own makers call this (never a watcher on a folder a bot can change). The entry is OPENED without following a
// link (`O_DIRECTORY|O_NOFOLLOW`) and checked on that handle (a folder, the person's own); `home` is then made in THAT folder and in
// no other, whatever the entry's path turns into meanwhile:
//   * Linux: through the open handle (`/proc/self/fd/<fd>/home`, which the kernel resolves to the opened folder itself; Node has no
//     `mkdirat`), so a link put at the entry's path after the open is never followed. Without `/proc` nothing is made.
//   * elsewhere (no such path form: macOS's `/dev/fd` doesn't take a folder's children): `home` is made by path and the entry is looked
//     at again; if it is no longer the opened folder (the same device and inode), the folder just made is taken away again (it was made
//     by this call, empty) and nothing is reported made. The mount switch is Linux's first; this OS's profiles do not need the folder.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, rmdirSync } from "node:fs";
import { join } from "node:path";

/** `made`: this call made `<entry>/home` (0700). `present`: it was there (this never inspects or changes it). `refused`: the
 *  entry is not a plain folder of this account (a link, a file, another owner's), or `home` could not be made. `between` (tests):
 *  runs after the entry is opened and checked, before `home` is made. */
export function ensureEntryHome(entry: string, between?: () => void): "made" | "present" | "refused" {
  const mine = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (process.platform === "win32") {
    // No handle-relative form here: one component by path, `lstat` first, never through a link.
    try {
      const st = lstatSync(entry);
      if (!st.isDirectory()) return "refused";
    } catch { return "refused"; }
    try { mkdirSync(join(entry, "home"), { mode: 0o700 }); return "made"; } catch (e) { return (e as NodeJS.ErrnoException).code === "EEXIST" ? "present" : "refused"; }
  }
  let fd: number;
  try { fd = openSync(entry, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); } catch { return "refused"; }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isDirectory() || (mine !== undefined && Number(opened.uid) !== mine)) return "refused";
    between?.();
    const exists = (e: unknown) => (e as NodeJS.ErrnoException).code === "EEXIST";
    if (process.platform === "linux") {
      try { mkdirSync(`/proc/self/fd/${fd}/home`, { mode: 0o700 }); return "made"; } catch (e) { return exists(e) ? "present" : "refused"; }
    }
    const home = join(entry, "home");
    try { mkdirSync(home, { mode: 0o700 }); } catch (e) { return exists(e) ? "present" : "refused"; }
    let same = false;
    try { const now = lstatSync(entry, { bigint: true }); same = now.isDirectory() && now.dev === opened.dev && now.ino === opened.ino; } catch { same = false; }
    if (same) return "made";
    try { rmdirSync(home); } catch { /* not empty or already gone: nothing of ours to take back */ }
    return "refused";
  } finally {
    closeSync(fd);
  }
}
