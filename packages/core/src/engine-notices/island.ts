// The engine's notice as an island line (the island's own point `island.line`, spec §5.6): the engine answers the entry
// itself, so no plugin reads a notice (points.ts `CoreLineEntry`). What it says, in the island's own fixed words for the notice's kind, is the newest
// unseen notice, for a short while after it was last said, then nothing. The island asks only while no window of the product
// is focused (the owner's rule: the island is for when the app is not in front), so a notice said while a window is in front
// is the window's, and one that fades before anyone looks at the screen is only in the window's list.
import { BUNDLED_ROOT_PLUGIN, type EngineNotice } from "@waifucave/moss-protocol";
import type { CoreLineEntry } from "../plugin-host/api/points";

/** How long after it was said a notice stays the island's line. */
export const ISLAND_NOTICE_MS = 30_000;

/** The entry's ids: the bundled tree's, under the island's point. */
export const NOTICE_LINE_ENTRY = { pluginId: BUNDLED_ROOT_PLUGIN, entryId: "engine-notices" } as const;
/** The one reader: the bundled island itself. A replaced island is another plugin and reads nothing of it. */
export const NOTICE_LINE_READER = `${BUNDLED_ROOT_PLUGIN}/island`;

/** The island's words for each kind: short, fixed and MOSS's own, under 80 characters, with no name of a computer, folder or file
 *  (the island is always on top and others can see it). The detail is in the window. */
export const ISLAND_LINES: Readonly<Record<string, string>> = {
  "two-relays": "Two relays are on. Turn one off.",
  "bots-stay": "Your bots stay where they are for now. Open MOSS.",
  "windows-local-ports": "Bash needs its setup run again for local ports. Open MOSS.",
  "peer-folder-unchecked": "A command left files MOSS couldn't check. Open MOSS.",
  "peer-folder-not-moved": "A command left a file MOSS couldn't move aside. Open MOSS.",
  "peer-folder-moved-aside": "A command's files were moved aside. Open MOSS.",
  "windows-credential-undenied": "A credential file can't be held back. Open MOSS.",
};
/** What a bot can't say itself. */
export const ISLAND_WARNINGS: Readonly<Record<NonNullable<EngineNotice["warning"]>, string>> = {
  waiting_for_internet: "No internet. Your messages wait for it.",
  local_model: "No internet. The local model answers.",
  waiting_for_allowance: "Your allowance is used up. Your messages wait.",
  plan: "Your plan is nearly used up.",
  model_ended: "A model has ended. Another one answers now.",
};
/** For a kind with no line of its own. */
export const ISLAND_LINE_OTHER = "MOSS has a notice. Open MOSS.";

/** The line for these notices at `now`: the newest unseen one said within the window, in the island's fixed words for its kind,
 *  else none. Never the notice's own sentence or `where`. */
export function noticeLine(notices: readonly EngineNotice[], now: number): { text: string; icon: "info" } | undefined {
  let newest: EngineNotice | undefined;
  for (const n of notices) if (!n.seen && now - n.at <= ISLAND_NOTICE_MS && now >= n.at - 1000 && (newest === undefined || n.at > newest.at)) newest = n;
  return newest === undefined ? undefined : { text: (newest.warning === undefined ? ISLAND_LINES[newest.kind] : ISLAND_WARNINGS[newest.warning]) ?? ISLAND_LINE_OTHER, icon: "info" };
}

/** The island's `island.line` entry over a notices source. */
export function noticeLineEntry(o: {
  list(): readonly EngineNotice[];
  watch(listener: () => void): () => void;
  now?: () => number;
}): CoreLineEntry {
  const now = o.now ?? Date.now;
  return {
    point: "island.line", ...NOTICE_LINE_ENTRY, handler: "core",
    reader: NOTICE_LINE_READER,
    call: () => noticeLine(o.list(), now()),
    watch: o.watch,
  };
}
