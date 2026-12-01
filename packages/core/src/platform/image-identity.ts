// A process's program as a FILE IDENTITY (volume and file number), never a path. A path is how the peer sees it: on Linux a stand-in in an
// unprivileged user namespace can bind-mount its own program over the installed path, and Windows spells one file by case, 8.3 names and
// junctions. The kernel's own answer is the file the process runs:
//   Linux    `stat("/proc/<pid>/exe")` follows the magic link to the real inode (of a file since replaced or deleted too: its own inode).
//   Windows  the image path `QueryFullProcessImageNameW` gives (`processIdentity`, win-pipe.ts), opened by the engine and read as a file
//            id (`stat` on Windows reports the volume serial and the file index, `GetFileInformationByHandle`'s).
// The engine compares it with the same identity of each installed executable it stats itself.
import { statSync } from "node:fs";
import type { DaemonPlatform } from "./transport";
import { processIdentity } from "./win-pipe";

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
    return image === undefined ? null : fileIdentity(image);
  }
  return null;
}
