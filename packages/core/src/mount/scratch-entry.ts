// A SCRATCH ENTRY'S `home/`, MADE WITH THE ENTRY (lane XC). Every caller's profile write-denies each scratch entry's `home/` by
// its literal path (and by a pattern for entries made later). Where that path does not exist yet, Linux's sandbox holds the
// nearest existing folder instead: the entry itself is then read-only for new names, which would shut another bot out of the
// entry the owner's rule says it writes. So the engine, which makes entries, makes the `home/` with them: a deny always has
// the folder it names, and the entry stays writable.
//
// Only the engine's own makers call this (never a watcher on a folder a bot can change). It is made for LINUX alone, where the sandbox
// holds the nearest existing folder of a deny that names a path not there: nothing else holds on `home/` existing (Seatbelt's profiles
// and Windows' stamps deny by path, and the mount points are made by the mount manager's own checked walk, `mount/manager.ts`).
// On Linux the entry is OPENED without following a link (`O_DIRECTORY|O_NOFOLLOW`) and checked on that handle (a folder, the person's own),
// and `home` is made through the open handle (`/proc/self/fd/<fd>/home`, which the kernel resolves to the opened folder itself; Node has no
// `mkdirat`), so a link put at the entry's path after the open is never followed. Without `/proc` nothing is made. Anywhere else this makes
// nothing and removes nothing: a folder made by path through an entry a bot can swap would land at a place the bot chose, and the engine
// never deletes on what a bot can steer, so there is no way to take such a folder back.
import { closeSync, constants, fstatSync, mkdirSync, openSync } from "node:fs";

/** `made`: this call made `<entry>/home` (0700). `present`: it was there (this never inspects or changes it). `refused`: the
 *  entry is not a plain folder of this account (a link, a file, another owner's), or `home` could not be made. `skipped`: not Linux,
 *  nothing is made. `between` (tests): runs after the entry is opened and checked, before `home` is made. */
export function ensureEntryHome(entry: string, between?: () => void): "made" | "present" | "refused" | "skipped" {
  if (process.platform !== "linux") return "skipped";
  const mine = typeof process.getuid === "function" ? process.getuid() : undefined;
  let fd: number;
  try { fd = openSync(entry, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); } catch { return "refused"; }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isDirectory() || (mine !== undefined && Number(opened.uid) !== mine)) return "refused";
    between?.();
    try { mkdirSync(`/proc/self/fd/${fd}/home`, { mode: 0o700 }); return "made"; } catch (e) { return (e as NodeJS.ErrnoException).code === "EEXIST" ? "present" : "refused"; }
  } finally {
    closeSync(fd);
  }
}
