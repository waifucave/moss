// A long name cut in the middle, so its type stays readable: "Quarterly budget forecast 2026.xlsx" in a narrow tab
// shows its start fading out and ".xlsx" kept whole. A name that fits is drawn whole, never faded. The cut is drawn by the tab's own stem/tail parts (`TabPill`):
// the start (`stem`) shrinks and fades (docs/brand.md, "the fade": never an "…"), the ending (`tail`) keeps its room.
// The whole name stays the tab's hover text and what a screen reader reads.
//
// Only a name with a file's ending is cut this way (a document, a file view). A page's title, a folder's or a session's
// fades at its end as before. Where two names in a row share their start, that split (`splitName`) comes first: it
// already keeps the part that tells them apart.
//
// A name fades in one place. So a split holds only where its kept part stands there whole, with enough of the start before it to read (`cutFor`);
// where it doesn't, the next way is taken, and the last is the plain one: the name from its beginning, fading at its end.

/** A cut leaves at least this much of the start to fade; a name with a shorter start is drawn whole. */
const STEM_MIN = 3;

/** What of the start stays in view, in px, before a part that tells a name apart, and before a file's ending: less, and that way isn't taken. */
export const APART_START = 30;
export const ENDING_START = 12;

/** A way to cut a name: where its kept part begins, and how much of the start must stay before it. */
export interface Cut { at: number; least: number }

/** The first of `ways` whose kept part has its room in a name `room` px wide (`kept`: how wide the name is from there on); none: the name fades at
 *  its end alone. Nothing measured yet (no room): the first. Pure, so rows decide it. */
export const cutFor = (room: number, ways: readonly Cut[], kept: (at: number) => number): Cut | undefined =>
  room <= 0 ? ways[0] : ways.find((w) => room - kept(w.at) >= w.least);

/** A file's extension at the end of a name: a dot, then one to eight letters or digits, with at least one letter. */
const EXTENSION = /\.(?=[A-Za-z0-9]{0,7}[A-Za-z])[A-Za-z0-9]{1,8}$/;

/** Where a name with a file's ending is cut: the start, which shrinks and fades only when the whole name does not fit, and the
 *  extension, which is never cut ("Spring campaign poster.design" in a narrow tab: "Spring camp" fading into ".design"). Undefined
 *  for a name with no extension, or one whose start is too short to fade. Pure, so rows decide it. */
export function nameEnding(title: string): { stem: string; tail: string } | undefined {
  const ext = EXTENSION.exec(title);
  if (ext === null || ext.index < STEM_MIN) return undefined;
  return { stem: title.slice(0, ext.index), tail: title.slice(ext.index) };
}
