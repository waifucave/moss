// Where a bot's socket disk lives, and the length of the paths a socket made there can have.
//
// A Unix socket's path may be at most 103 bytes on macOS (`sun_path` is 104 with its terminating zero). A socket a bot's tools bind lives INSIDE the disk's mount
// point, so what is left for its own name is whatever the mount point leaves. The mount point is `<MOSS home>/sockets/<alias>`; the alias is the bot's id when
// that fits and a short name made of its hash (which no plain id can equal) when it doesn't, and a home path so long that even the short name leaves no room is refused by name, with the limit.
import { createHash } from "node:crypto";
import { join } from "node:path";

/** The longest path a Unix socket can have on macOS. */
export const SOCKET_PATH_MAX = 103;
/** What a socket's own name needs after the mount point and a slash (tmux's `default`, a browser's `SingletonSocket`, `agent.<pid>.sock`, a build tool's `<hash>.sock`). */
export const SOCKET_NAME_RESERVE = 24;
/** So the longest a mount point may be. */
export const MOUNT_POINT_MAX = SOCKET_PATH_MAX - 1 - SOCKET_NAME_RESERVE;

export type DiskPaths =
  | { ok: true; alias: string; mountPoint: string; image: string; usedShortAlias: boolean }
  | { ok: false; reason: string };

/** The short alias of a bot: `_b-` and the first 8 hex of the hash of its id (the id itself may hold anything a bot's name can). It starts with a character no plain id can start with, so a bot whose id is
 *  plain can never have the same alias as another bot's short one. */
export const shortAlias = (bot: string): string => `_b-${createHash("sha256").update(bot).digest("hex").slice(0, 8)}`;

/** The folder the mount points sit in, and the one the image files sit in: both are the engine's, made 0700, never a bot's to write. */
export const socketsFolder = (home: string): string => join(home, "sockets");
export const disksFolder = (home: string): string => join(home, "socket-disks");

/** `limit` is the longest mount point (a test lets a long temp folder through; the real limit is `MOUNT_POINT_MAX`). */
export function diskPaths(home: string, bot: string, limit: number = MOUNT_POINT_MAX): DiskPaths {
  const plain = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(bot) ? bot : undefined;
  const choose = (alias: string, short: boolean): DiskPaths => {
    const mountPoint = join(socketsFolder(home), alias);
    if (Buffer.byteLength(mountPoint) > limit) return { ok: false, reason: `${mountPoint} is ${Buffer.byteLength(mountPoint)} characters and a socket's path may be at most ${SOCKET_PATH_MAX} (this leaves ${SOCKET_NAME_RESERVE} for the socket's own name, so the folder may be at most ${limit})` };
    return { ok: true, alias, mountPoint, image: join(disksFolder(home), `${alias}.sparseimage`), usedShortAlias: short };
  };
  if (plain !== undefined) {
    const a = choose(plain, false);
    if (a.ok) return a;
  }
  return choose(shortAlias(bot), true);
}
