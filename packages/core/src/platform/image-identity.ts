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
import { statSync } from "node:fs";
import type { DaemonPlatform } from "./transport";
import { longPathName, processIdentity } from "./win-pipe";

/** `dev:ino` of a path's file (links followed), or null. */
export function fileIdentity(path: string): string | null {
  try {
    const s = statSync(path, { bigint: true });
    return s.ino === 0n && s.dev === 0n ? null : `${s.dev}:${s.ino}`;
  } catch { return null; }
}

/** The program a pid runs: its file identity (null when unreadable) and, on Windows, the NAME it was started under, 8.3 short names expanded
 *  (which follows no link: `GetLongPathNameW`). The name is how the engine tells a stand-in (another name) from the installed host, also under
 *  a profile folder that is a junction: it is compared with the installed host's path AS RECORDED, never with its own final path. */
export function peerImage(pid: number | null | undefined, os: DaemonPlatform): { id: string | null; name?: string } {
  if (pid === null || pid === undefined || pid <= 0) return { id: null };
  if (os === "linux") return { id: fileIdentity(`/proc/${pid}/exe`) };
  if (os === "win32") {
    const image = processIdentity(pid)?.image;
    if (image === undefined) return { id: null };
    const named = longPathName(image) ?? image;
    return { id: fileIdentity(named), name: named };
  }
  return { id: null };
}

/** The identity of the program a pid runs (a process of this user), or null. */
export function peerImageIdentity(pid: number | null | undefined, os: DaemonPlatform): string | null {
  return peerImage(pid, os).id;
}

/** A Windows path as a spelling to compare: `\\?\` prefix, slashes and case folded. */
export function foldWindowsPath(p: string): string {
  return p.replace(/^\\\\\?\\/, "").replace(/\//g, "\\").toLowerCase();
}

export { longPathName };
