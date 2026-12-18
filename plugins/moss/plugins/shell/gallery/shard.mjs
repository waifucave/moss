// How the gallery's work is shared between CI legs. `MOSS_GALLERY_SHARD=i/n` (1 <= i <= n) makes this run shoot only its share of the
// (theme x story) list; with no value it is `1/1`, everything, so a local run is unchanged. The list is every theme in turn, each with every
// story in the page's order; position p belongs to leg ((p mod n) + 1), so each pair has exactly one owner for any n, and a story added
// later is shared out the same way with no list to keep.

/** `"2/4"` -> { index: 2, count: 4 }; empty or missing -> { index: 1, count: 1 }; anything else throws. */
export function parseShard(raw) {
  if (raw === undefined || raw === "") return { index: 1, count: 1 };
  const m = /^(\d+)\/(\d+)$/.exec(raw);
  const index = m ? Number(m[1]) : 0;
  const count = m ? Number(m[2]) : 0;
  if (!m || count < 1 || index < 1 || index > count) throw new Error(`MOSS_GALLERY_SHARD must be i/n with 1 <= i <= n, got ${JSON.stringify(raw)}`);
  return { index, count };
}

/** Whether the shard shoots the pair at `position` in the list (themes outermost, stories in order). */
export function ownsPosition(shard, position) {
  return position % shard.count === shard.index - 1;
}
