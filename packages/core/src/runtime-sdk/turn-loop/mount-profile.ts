// THE MACOS PROFILE ENTRIES FOR A SESSION'S MOUNTS (the coordinator's ruling on the security review's condition): on
// macOS a mount is one per session at the bot's stable path, `<scratch>/home/<Computer>`, and the caller is told apart
// by its Seatbelt profile, which the kernel applies before a request ever reaches NFS.
//   1. Every OTHER caller (other bots, coding sessions, plugins, peers' commands) is denied each session's
//      `<scratch>/home/` for reads and writes (`otherSessionsMountDenies`).
//   2. The session's own commands may read its mounts.
//   3. A command's writes there are denied unless THAT command holds a grant; then they are allowed only under F's
//      path beneath the mount, as "everything under the mount but the way to F" (`homeWriteExcept`'s live pattern
//      complements: the runtime has no "allow under a literal path inside a deny"). Its caveat holds here too: a name
//      made later that starts with a byte outside the alphabet the complement spells isn't covered; the holder's grant
//      check refuses such a write anyway (this profile is the second lock, the holder the first).
// A background command keeps the profile it started with: the profile is built per command, at its start.
// Linux needs none of this (the mount lives in the command's own namespace); Windows' boundary is the volume's DACL.
import { join, resolve } from "node:path";
import { escapeSandboxGlobPath } from "../host/run-home/settings";
import { homeWriteExcept } from "./home-deny";

export interface OwnMount {
  /** The mount point's real path, `<scratch>/home/<Computer>`. */
  point: string;
  /** The real path, under `point`, this command holds a write grant for (F through the mount); none: no writes. */
  granted?: string;
}

/** What one of the session's own commands gets for its mounts: writes denied, except under a granted F. */
export function ownMountWriteDenies(mounts: readonly OwnMount[], platform: NodeJS.Platform = process.platform): string[] {
  const out: string[] = [];
  for (const m of mounts) {
    const point = resolve(m.point);
    const f = m.granted === undefined ? undefined : resolve(m.granted);
    if (f === undefined || !(f === point || f.startsWith(`${point}/`))) {
      out.push(escapeSandboxGlobPath(point));
      continue;
    }
    if (f === point) continue; // the whole mount granted (a grant for the other computer's home is never given: the holder refuses it)
    out.push(...homeWriteExcept(point, [f], platform));
  }
  return out;
}

/** What every caller other than the session gets: each other session's `<scratch>/home/`, for reads and writes. */
export function otherSessionsMountDenies(otherScratches: readonly string[]): { denyRead: string[]; denyWrite: string[] } {
  const homes = [...new Set(otherScratches.map((s) => escapeSandboxGlobPath(join(resolve(s), "home"))))];
  return { denyRead: homes, denyWrite: homes };
}
