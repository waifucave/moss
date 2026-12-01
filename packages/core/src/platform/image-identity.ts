// Not done on purpose: Linux `SO_PEERPIDFD` + `pidfd_send_signal` (a pid handle that cannot be reused). The pid is read from the socket at
// the hello and the identity is kept on the connection; an old holder is ended only when it is the very peer of a live connection that
// the recorded pid names, so a reused pid needs the peer to exit and another process to take its pid inside that call. Bun has no pidfd door.
// A process's program as a FILE IDENTITY (volume and file number), never a path. A path is how the peer sees it: on Linux a stand-in in an
// unprivileged user namespace can bind-mount its own program over the installed path, and Windows spells one file by case, 8.3 names and
// junctions. The kernel's own answer is the file the process runs:
//   Linux    `stat("/proc/<pid>/exe")` follows the magic link to the real inode (of a file since replaced or deleted too: its own inode).
//   Windows  the image path `QueryFullProcessImageNameW` gives (`processIdentity`, win-pipe.ts), opened by the engine and read as a file
//            id (`stat` on Windows reports the volume serial and the file index, `GetFileInformationByHandle`'s).
// The engine compares it with the same identity of each installed executable it stats itself.
import { realpathSync, statSync } from "node:fs";
import type { DaemonPlatform } from "./transport";
import { longPathName, processIdentity } from "./win-pipe";

/** `dev:ino` of a path's file (links followed), or null. */
export function fileIdentity(path: string): string | null {
  try {
    const s = statSync(path, { bigint: true });
    return s.ino === 0n && s.dev === 0n ? null : `${s.dev}:${s.ino}`;
  } catch { return null; }
}

/** The identity of the program a pid runs (a process of this user), or null. */
export function peerImageIdentity(pid: number | null | undefined, os: DaemonPlatform): string | null {
  if (pid === null || pid === undefined || pid <= 0) return null;
  if (os === "linux") return fileIdentity(`/proc/${pid}/exe`);
  if (os === "win32") {
    const image = processIdentity(pid)?.image;
    if (image === undefined) return null;
    // `QueryFullProcessImageNameW` gives the NAME the image had when the process was created, and a name can be made to point elsewhere
    // afterwards (a folder renamed away and a junction put at its place). The name is taken only when opening it ends at the very same
    // place: its final path (`GetFinalPathNameByHandleW`, what `realpathSync.native` returns) is the queried name, folded.
    // The name comes back in the spelling the process was started with, 8.3 short names included (`RUNNER~1`): they are expanded first, which
    // follows no link, and what is then compared is the folder and file names' own spelling against where opening them ends.
    const named = longPathName(image) ?? image;
    let real: string;
    try { real = realpathSync.native(named); } catch { return null; }
    if (!sameWindowsPath(real, named)) return null;
    return fileIdentity(named);
  }
  return null;
}

/** Two Windows paths as the same place by spelling: `\\?\` prefix, slashes and case folded. */
export function sameWindowsPath(a: string, b: string): boolean {
  const fold = (p: string) => p.replace(/^\\\\\?\\/, "").replace(/\//g, "\\").toLowerCase();
  return fold(a) === fold(b);
}
