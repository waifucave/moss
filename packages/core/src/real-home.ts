// A home folder's real path, read once per process: the MOSS home (or the person's) doesn't move while the engine runs,
// and a realpath on a busy machine's disk has held the start's loop for a second. A home not made yet isn't kept: its
// next look reads it again.
import { realpathSync } from "node:fs";

const known = new Map<string, string>();

/** `home`'s real path (`realpathSync`), from this process's first successful look; throws as `realpathSync` does when
 *  it isn't there. */
export function realHome(home: string): string {
  const had = known.get(home);
  if (had !== undefined) return had;
  const real = realpathSync(home);
  known.set(home, real);
  return real;
}

/** Forgets what was read (tests). */
export function forgetRealHomes(): void {
  known.clear();
}
