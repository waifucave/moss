// THE ENGINE'S OWN RECORD OF SCRATCH ENTRIES (lane XC). The entries under `scratch/` and `scratch/_/` and the bots' memory
// folders are folders a bot can fill, so a deny drawn from a listing or a glob of them can be made slow or unfinished by one
// bot. The engine is the only maker of entries, and it knows them: a bot's by its record, a botless session's by its id. The
// denies of every entry's `home/` and the kept folders are drawn from these records, one literal path each, and only for
// the folder that is there.
//
// A deny on a path that is not there would hold its nearest existing folder read-only for new names (Linux's sandbox), so
// a literal is drawn only for a `home/` that exists as a plain folder; `ensureEntryHome` makes it with the entry and
// `backfillEntryHomes` makes the missing ones from the records at start. An entry a bot makes itself is in no record: it
// gets no deny and no mount, and its one effect is the name it holds.
import { lstatSync } from "node:fs";
import { join, posix } from "node:path";
import { botSegment, sessionFileStem } from "../sessions/ids";
import { ensureEntryHome } from "./scratch-entry";

export interface EntryRecords {
  /** The ids of every bot this engine has a record of. */
  bots(): readonly string[];
  /** The ids of every session this engine has a record of that has no bot (its scratch is `scratch/_/<id>`). */
  sessions(): readonly string[];
}

let records: EntryRecords | undefined;
let draws = false;

/** Set at the engine's start (the daemon). `draw`: draw the `home/` denies and the kept folders from the records (the mount
 *  switch is on for this OS); off, the records only serve `backfillEntryHomes` and the deny globs are drawn as before. */
export function setEntryRecords(r: EntryRecords | undefined, o: { draw?: boolean } = {}): void {
  records = r;
  draws = r !== undefined && o.draw === true;
}

/** Whether the settings are drawn from the records (set, and asked to draw). */
export function haveEntryRecords(): boolean {
  return records !== undefined && draws;
}

/** Names that are safe path segments: a record that doesn't name one is skipped, never joined. */
function safe<T>(make: () => T): T | undefined {
  try { return make(); } catch { return undefined; }
}

/** The records cover LIVE WORK first and recent work after it. The botless sessions the provider gives are in this order: every session
 *  with a live Worker (at most `RECORDED_LIVE_MAX`), then the rest by last activity, the most recent `RECORDED_ENTRIES_MAX` of them; a bot
 *  kind is read to the same `RECORDED_ENTRIES_MAX`. A session no longer live and not among the most recently active has no literal drawn:
 *  its `home/` is drawn again the moment it works again (it has a Worker, so it is live). The cost of a command's answer is bounded by it:
 *  at most two `lstat` per entry (about 1.6 ms for 512 entries) and at most this many denies. */
export const RECORDED_ENTRIES_MAX = 512;
export const RECORDED_LIVE_MAX = 2048;

/** Every recorded bot's scratch segment, and every recorded botless session's `_` entry name, bots at most `RECORDED_ENTRIES_MAX`, sessions at most `RECORDED_ENTRIES_MAX + RECORDED_LIVE_MAX`. */
export function recordedNames(): { bots: string[]; sessions: string[] } {
  if (records === undefined) return { bots: [], sessions: [] };
  const bots = new Set<string>(), sessions = new Set<string>();
  for (const b of safe(() => records!.bots()) ?? []) { if (bots.size >= RECORDED_ENTRIES_MAX) break; const s = safe(() => botSegment(b)); if (s !== undefined) bots.add(s); }
  for (const x of safe(() => records!.sessions()) ?? []) { if (sessions.size >= RECORDED_ENTRIES_MAX + RECORDED_LIVE_MAX) break; const s = safe(() => sessionFileStem(x)); if (s !== undefined) sessions.add(s); }
  return { bots: [...bots], sessions: [...sessions] };
}

/** Whether `path` is a plain folder (no link). */
export function isPlainFolder(path: string): boolean {
  try { return lstatSync(path).isDirectory(); } catch { return false; }
}

/** The scratch folders the records name, as paths under `mossHome`: `scratch/<bot>` and `scratch/_/<session>`. */
export function recordedEntries(mossHome: string): string[] {
  const n = recordedNames();
  return [...n.bots.map((b) => posix.join(mossHome, "scratch", b)), ...n.sessions.map((s) => posix.join(mossHome, "scratch", "_", s))];
}

/** Each recorded entry's `home/` that is there as a plain folder, as a literal path: only where the entry itself is a plain folder too (an
 *  entry that is a link is drawn as nothing, whatever lies behind it). */
export function recordedHomeLiterals(mossHome: string, folder: (p: string) => boolean = isPlainFolder): string[] {
  return recordedEntries(mossHome).filter(folder).map((e) => posix.join(e, "home")).filter(folder);
}

/** Each recorded bot's `bots/<bot>/memory` that is there as a plain folder. */
export function recordedMemoryFolders(mossHome: string, folder: (p: string) => boolean = isPlainFolder): string[] {
  return recordedNames().bots.map((b) => posix.join(mossHome, "bots", b, "memory")).filter(folder);
}

/** At start: makes the `home/` every recorded entry that is there lacks (`ensureEntryHome`: `lstat` first, never through a
 *  link, one that is there left alone). Never touches an entry that isn't recorded, and never makes an entry. Returns how many
 *  it made. */
export function backfillEntryHomes(mossHome: string, folder: (p: string) => boolean = isPlainFolder): number {
  let made = 0;
  for (const e of recordedEntries(mossHome)) if (folder(e) && ensureEntryHome(join(e)) === "made") made++;
  return made;
}
