// The room an update needs on the disk, looked for before anything is downloaded or asked for, so a full disk is said with what is missing.
import { lstatSync, readdirSync, statfsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const MB = 1_000_000;

/** A size as a person reads it, rounded up: 1.7 GB, 300 MB. */
export function roomText(bytes: number): string {
  return bytes >= 1000 * MB ? `${(Math.ceil(bytes / (100 * MB)) / 10).toFixed(1)} GB` : `${Math.ceil(bytes / MB)} MB`;
}

/** What is free for this person on the disk holding `dir`, or undefined when the disk can't say. */
export function freeOn(dir: string): number | undefined {
  try {
    const s = statfsSync(dir);
    const n = Number(s.bavail) * Number(s.bsize);
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

export interface UpdateInfoLike { version?: string; files?: readonly { url?: string; size?: number }[] }

/** How many bytes more an update needs than the disk has, or undefined when it has them (or nobody can say). The download, and on macOS and
 *  Windows the new app unpacked while the old one still stands (the installed app is some 2.5 times a Mac's zip and 3 times a Windows installer); an
 *  AppImage is the app as it is downloaded. */
export function updateRoomMissing(info: UpdateInfoLike | undefined, platform: NodeJS.Platform = process.platform, dir: string = homedir(), free: (dir: string) => number | undefined = freeOn): number | undefined {
  const files = info?.files ?? [];
  const end = platform === "darwin" ? ".zip" : platform === "win32" ? ".exe" : ".AppImage";
  const size = (files.find((f) => f.url?.endsWith(end) === true) ?? files[0])?.size;
  if (size === undefined || !(size > 0)) return undefined;
  const need = size * (platform === "darwin" ? 3.5 : platform === "win32" ? 4 : 1) + 200 * MB;
  const room = free(dir);
  return room === undefined || room >= need ? undefined : need - room;
}

/** The bytes of a file, or of a folder with all it holds; a link counts as itself, and what isn't there as nothing. */
function sizeOf(path: string): number {
  try {
    const st = lstatSync(path);
    return st.isDirectory() ? readdirSync(path).reduce((n, name) => n + sizeOf(join(path, name)), 0) : st.size;
  } catch {
    return 0;
  }
}

/** Whether the engine's copy from `from` into `home` is a clone, which takes no room (APFS on one volume, btrfs): as the engine itself judges. */
function clonesTo(from: string, home: string, platform: NodeJS.Platform): boolean {
  try {
    if (platform === "darwin") return statSync(from).dev === statSync(home).dev;
    if (platform === "linux") return [from, home].every((p) => statfsSync(p).type === 0x9123683e);
  } catch { /* the disk can't say: the room is asked for */ }
  return false;
}

/** How many bytes more the engine of the app at `bundlePath` needs than the disk of `home` has for its copy there, or undefined. What an
 *  earlier copy left aside (`.old`, `.new`) counts as free: the engine clears it first. */
export function engineRoomMissing(bundlePath: string, home: string, platform: NodeJS.Platform = process.platform, free: (dir: string) => number | undefined = freeOn,
  clones: (from: string, home: string) => boolean = (from, to) => clonesTo(from, to, platform)): number | undefined {
  const resources = platform === "darwin" ? join(bundlePath, "Contents", "Resources") : join(bundlePath, "resources");
  const engine = sizeOf(join(resources, "daemon"));
  if (engine === 0 || clones(join(resources, "daemon"), home)) return undefined;
  const need = engine + sizeOf(join(resources, "plugins")) + 100 * MB;
  const room = free(home);
  if (room === undefined) return undefined;
  let aside = 0;
  for (const folder of [join(home, "bin"), join(home, "bin", "daemon")]) {
    try { for (const name of readdirSync(folder)) if (/\.(old|new)$/.test(name)) aside += sizeOf(join(folder, name)); } catch { /* none yet */ }
  }
  return room + aside >= need ? undefined : need - room - aside;
}

/** What the engine writes under the home as it starts (its plugins' run files, some 350 MB), with a little over. */
const START_ROOM = 400 * MB;

/** How many bytes more the engine needs free under `home` to start, or undefined: asked when nothing answers, so a full disk is what the window says. */
export function startRoomMissing(home: string, free: (dir: string) => number | undefined = freeOn): number | undefined {
  const room = free(home) ?? free(dirname(home));
  return room === undefined || room >= START_ROOM ? undefined : START_ROOM - room;
}
