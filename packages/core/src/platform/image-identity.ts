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
import { closeSync, openSync, readFileSync, readlinkSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";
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
  if (os === "linux") {
    const exe = fileIdentity(`/proc/${pid}/exe`);
    if (exe === null) return { id: null };
    // An AppImage runs its program from its own mount: add the file that mount is made from (`appImageOfPeer`).
    const image = appImageOfPeer(pid);
    return { id: image === null ? exe : `${exe}${MOUNT_MARK}${image}` };
  }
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

/** What follows the program's own identity in a peer's image id when its program runs from a mount of a file: `<exe id>|mnt:<file id>`. */
export const MOUNT_MARK = "|mnt:";

/** The identity of the program's own part and of the mounted-from file, from a peer image id (an id with no mount has only the first). */
export function imageIdParts(id: string): { exe: string; mountedFrom: string | null } {
  const i = id.indexOf(MOUNT_MARK);
  return i === -1 ? { exe: id, mountedFrom: null } : { exe: id.slice(0, i), mountedFrom: id.slice(i + MOUNT_MARK.length) };
}

const unescapeMount = (s: string): string => s.replace(/\\([0-7]{3})/g, (_m, o: string) => String.fromCharCode(parseInt(o, 8)));
const majorMinor = (dev: bigint): string => `${Number(((dev >> 8n) & 0xfffn) | ((dev >> 32n) & ~0xfffn))}:${Number((dev & 0xffn) | ((dev >> 12n) & ~0xffn))}`;

/** One mount line of `/proc/<pid>/mountinfo`: its device, mount point, file system type and source. */
export function parseMountinfo(text: string): { dev: string; point: string; fstype: string; source: string }[] {
  const out: { dev: string; point: string; fstype: string; source: string }[] = [];
  for (const line of text.split("\n")) {
    const f = line.split(" ");
    const dash = f.indexOf("-");
    if (f.length < 10 || dash < 6) continue;
    out.push({ dev: f[2]!, point: unescapeMount(f[4]!), fstype: f[dash + 1] ?? "", source: unescapeMount(f[dash + 2] ?? "") });
  }
  return out;
}

/** The first bytes of a pid's environment, as NAME=value pairs (the AppImage runtime sets `APPIMAGE` to the file it runs from). Bounded: never the whole of a large block. */
function environOf(pid: number): Map<string, string> {
  const out = new Map<string, string>();
  const fd = openSync(`/proc/${pid}/environ`, "r");
  try {
    const buf = Buffer.alloc(65536); const n = readSync(fd, buf, 0, buf.length, 0);
    for (const kv of buf.subarray(0, n).toString("utf8").split("\0")) { const i = kv.indexOf("="); if (i > 0) out.set(kv.slice(0, i), kv.slice(i + 1)); }
  } finally { closeSync(fd); }
  return out;
}

/** The AppImage file a peer's program runs from, as a file identity. The program is a file in a FUSE mount (an AppImage mounts its own squashfs and runs from it). The mount
 *  names its file by BASENAME only (`fuse.<name> <name>`, measured on the real AppImage), so the full path is the peer's own `APPIMAGE` (set by the runtime), taken only when its
 *  basename is the mount's name and the file there is stat'ed by the engine. Taken only when the peer shares THIS process's mount namespace (a stand-in in its own user namespace
 *  could mount anything under any name), the program is inside that very mount (its device is the mount's) and the mount is a FUSE one. What it proves is that the program
 *  runs from a mount named after that file, started with that file in its environment: a stand-in of the same user that makes such a mount on purpose is the limit, as for every
 *  check here. A system with no FUSE runs the AppImage extracted (`--appimage-extract-and-run`): the program is then a plain file in a temp folder, there is no mount to
 *  name, and this is null. */
export function appImageOfPeer(pid: number, read: (p: string) => string = (p) => readFileSync(p, "utf8"), env: (pid: number) => Map<string, string> = environOf): string | null {
  try {
    if (readlinkSync(`/proc/${pid}/ns/mnt`) !== readlinkSync("/proc/self/ns/mnt")) return null;
    const exePath = readlinkSync(`/proc/${pid}/exe`);
    const dev = majorMinor(statSync(`/proc/${pid}/exe`, { bigint: true }).dev);
    let best: { point: string; source: string; fstype: string } | null = null;
    for (const m of parseMountinfo(read(`/proc/${pid}/mountinfo`))) {
      if (m.dev !== dev || !m.fstype.startsWith("fuse.") || m.source === "") continue;
      const inside = m.point === "/" || exePath === m.point || exePath.startsWith(`${m.point}/`);
      if (inside && (best === null || m.point.length > best.point.length)) best = m;
    }
    if (best === null) return null;
    if (best.source.startsWith("/")) return fileIdentity(best.source);
    const file = env(pid).get("APPIMAGE");
    if (file === undefined || !file.startsWith("/") || basename(file) !== best.source || best.fstype !== `fuse.${best.source}`) return null;
    return fileIdentity(file);
  } catch { return null; }
}
