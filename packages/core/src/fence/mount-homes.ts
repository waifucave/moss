// Where the other computers' live folders are (lane XC; `mount/manager.ts`): each scratch folder's `home/`. Where this
// computer can have a live folder (the coordinator's ruling: ONLY there, never before), every caller's policy denies
// writes there (the fence's `policy()`, so every profile drawn from it has the deny: the agent runtime's settings, MOSS's
// own Seatbelt and bubblewrap fences), the session's own commands included, so no command can swap or rename a point;
// on macOS, where a live folder is a mount the whole account sees, reads too, a session's own `home/` read back for its
// own commands alone. Where it can't, nothing is drawn: a bot's own `home/` folder there is just a folder.
import { posix } from "node:path";
import type { Os } from "@waifucave/moss-protocol";

/** Every scratch folder's `home/` (a bot's, `scratch/<bot>/home`, and a botless session's, `scratch/_/<id>/home`) as
 *  deny patterns, in the agent runtime's glob form (the MOSS home's own `[` escaped as `[[]`, so it stays literal).
 *  None on Windows (the WinFsp volume's DACL is the boundary there). */
export function mountHomePatterns(mossHome: string, os: Os): string[] {
  if (os === "windows") return [];
  const scratch = posix.join(mossHome, "scratch").replace(/\[/g, "[[]");
  return [`${scratch}/*/home`, `${scratch}/_/*/home`];
}

/** Why the patterns can't be drawn exactly for this MOSS home (a `*` or `?` in its path: the runtime has no escape for
 *  them, and a pattern holding one would cover other folders), or undefined. */
export function mountHomeUndrawable(mossHome: string): string | undefined {
  return /[*?]/.test(mossHome) ? "MOSS's home folder has a * or ? in its path, which a sandbox pattern can't spell exactly" : undefined;
}

let drawn: () => boolean = () => false;

/** The engine says whether this computer can have a live folder now (its mount support): the denies are drawn only
 *  then. Read at each policy. */
export function setMountHomesDrawn(fn: () => boolean): void {
  drawn = fn;
}

/** Whether the denies are drawn now. */
export function mountHomesDrawn(): boolean {
  try { return drawn(); } catch { return false; }
}

/** The patterns as drawn now: none where this computer can have no live folder, or the home can't be spelt exactly. */
export function mountHomeDenies(mossHome: string, os: Os): string[] {
  if (!mountHomesDrawn() || mountHomeUndrawable(mossHome) !== undefined) return [];
  return mountHomePatterns(mossHome, os);
}
