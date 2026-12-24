// Where the other computers' live folders are (lane XC; `mount/manager.ts`): each scratch folder's `home/`. On every
// computer, whether or not it can have a live folder now (the coordinator's ruling, reversed back on the security
// review: drawn only with support, a command started before support arrived, or one started before support went, kept a
// profile without them), every caller's policy denies writes there (the fence's `policy()`, so every profile drawn from it
// has the deny: the agent runtime's settings, MOSS's own Seatbelt and bubblewrap fences), the session's own commands
// included, so no command can swap or rename a point; on macOS, where a live folder is a mount the whole account sees,
// reads too, a session's own `home/` read back for its own commands alone. A refusal there explains itself once
// (`HOME_HELD_LINE`, the driver).
import { realpathSync } from "node:fs";
import { posix } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { defaultMossHomeSpellings } from "../mount/engine-records";
import { haveEntryRecords, recordedHomeLiterals } from "../mount/entry-records";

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

let others: readonly string[] = [];

/** The other MOSS homes on this account whose live folders this engine's profiles deny too (the security review: a
 *  development and a release install on one account, each one's bots at accept edits writing the user's home): the two
 *  profiles' default homes always (`defaultMossHomeSpellings`: as the disk resolves them, and as written), and every home whose engine recorded a start since boot
 *  (`engine-records.ts`), set at this engine's start. Hands back how to let them go, for its stop: a test process outlives the engines it
 *  starts, and what is drawn there later isn't theirs. It leaves what another engine set since. */
export function setOtherMossHomes(homes: readonly string[]): () => void {
  const set = others = [...new Set(homes)];
  return () => { if (others === set) others = []; };
}

/** The most MOSS homes whose live folders a profile denies (its own and the two defaults always among them): each adds
 *  two patterns to every command's settings and profile, so the list has a ceiling. Past it session mounts fail closed
 *  (`tooManyMossHomes`); commands keep running. */
export const MOSS_HOMES_MAX = 32;

/** The person's line when more MOSS homes started since boot than are kept apart. */
export const TOO_MANY_HOMES_LINE = "Too many MOSS installs have started on this environment since it was last restarted. Folders from other environments come back after a restart.";

const allHomes = (mossHome: string) => [...new Set([mossHome, ...defaultMossHomeSpellings(), ...others])];

/** The MOSS homes this engine's profiles deny the live folders of: its own, then the default homes and the others
 *  known (`setOtherMossHomes`), at most `MOSS_HOMES_MAX` (the rest are named by `tooManyMossHomes`). */
export function deniedMossHomes(mossHome: string): string[] {
  return allHomes(mossHome).slice(0, MOSS_HOMES_MAX);
}

/** Whether more MOSS homes are known than are denied (then no session mount: a home past the cap isn't kept apart). */
export function tooManyMossHomes(mossHome: string): boolean {
  return allHomes(mossHome).length > MOSS_HOMES_MAX;
}

/** Whether two spellings are one MOSS home folder (as the disk resolves them). */
function sameHome(a: string, b: string): boolean {
  if (a === b) return true;
  try { return realpathSync(a) === realpathSync(b); } catch { return false; }
}

/** Whether this home's `home/` denies are drawn from the engine's records (`mount/entry-records.ts`): on Linux, where the
 *  runtime walks a glob's folders at every command, once the engine has set its records. Everywhere else, and for the other
 *  installs' homes (whose entries are not this engine's), the patterns. */
export function homesDrawnFromRecords(os: Os): boolean {
  return os === "linux" && haveEntryRecords();
}

/** The denies as drawn: always, for this MOSS home and every other one known (`deniedMossHomes`); none for a home that
 *  can't be spelt exactly (no live folder is ever had there: the hard guard fails closed on it). On Linux with the engine's
 *  records set, this home's are one literal path per recorded entry whose `home/` is there (never a listing, never a glob a
 *  bot could make walk long); the other homes keep the patterns. */
export function mountHomeDenies(mossHome: string, os: Os): string[] {
  if (mountHomeUndrawable(mossHome) !== undefined) return [];
  const homes = deniedMossHomes(mossHome).filter((h) => mountHomeUndrawable(h) === undefined);
  if (!homesDrawnFromRecords(os)) return homes.flatMap((h) => mountHomePatterns(h, os));
  const own = homes.filter((h) => sameHome(h, mossHome));
  return [...homes.filter((h) => !own.includes(h)).flatMap((h) => mountHomePatterns(h, os)), ...recordedHomeLiterals(mossHome)];
}

/** Whether the live folders' place is denied to every command by how the settings are drawn: the patterns or the literals
 *  drawn from the records (an engine with no recorded entry yet has nothing to deny and no folder to mount in). */
export function homeDeniesDrawn(mossHome: string, os: Os): boolean {
  return homesDrawnFromRecords(os) ? mountHomeUndrawable(mossHome) === undefined : mountHomeDenies(mossHome, os).length > 0;
}
