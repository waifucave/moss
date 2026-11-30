// The engine's notice as an island line (the island's own point `island.line`, spec §5.6): the engine answers the entry
// itself, so no plugin reads a notice (points.ts `CoreLineEntry`). What it says, in the island's own words, is the newest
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

/** The line for these notices at `now`: the newest unseen one said within the window, else none. Its words are the
 *  notice's own sentence (the island cuts a line at 80 characters). */
export function noticeLine(notices: readonly EngineNotice[], now: number): { text: string; icon: "info" } | undefined {
  let newest: EngineNotice | undefined;
  for (const n of notices) if (!n.seen && now - n.at <= ISLAND_NOTICE_MS && now >= n.at - 1000 && (newest === undefined || n.at > newest.at)) newest = n;
  return newest === undefined ? undefined : { text: newest.text, icon: "info" };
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
