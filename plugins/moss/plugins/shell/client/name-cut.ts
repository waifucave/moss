// A long name cut in the middle, so its ending stays readable: "Quarterly budget forecast 2026.xlsx" in a narrow tab
// shows its start fading out and "2026.xlsx" kept whole. The cut is drawn by the tab's own stem/tail parts (`TabPill`):
// the start (`stem`) shrinks and fades (docs/brand.md, "the fade": never an "…"), the ending (`tail`) keeps its room.
// The whole name stays the tab's hover text and what a screen reader reads.
//
// Only a name with a file's ending is cut this way (a document, a file view). A page's title, a folder's or a session's
// fades at its end as before. Where two names in a row share their start, that split (`splitName`) comes first: it
// already keeps the part that tells them apart.

/** At most this many letters of the name before its extension are kept with it, back to the start of the last word. */
export const ENDING_WORD_MAX = 12;
/** With no word start that close, this many letters before the extension are kept. */
export const ENDING_LETTERS = 6;
/** A cut leaves at least this much of the start to fade: a short name keeps only its extension, and a shorter one is drawn whole. */
const STEM_MIN = 3;

/** A file's extension at the end of a name: a dot, then one to eight letters or digits, with at least one letter. */
const EXTENSION = /\.(?=[A-Za-z0-9]{0,7}[A-Za-z])[A-Za-z0-9]{1,8}$/;
/** What starts a word in a file's name. */
const WORD_START = /[\s_\-.(\[]/;

/** Where a name with a file's ending is cut: the start that may fade and the ending kept in view. Undefined for a name
 *  with no extension, or one too short to need it. Pure, so rows decide it. */
export function nameEnding(title: string): { stem: string; tail: string } | undefined {
  const ext = EXTENSION.exec(title);
  if (ext === null || ext.index === 0) return undefined;
  const at = ext.index;
  let cut = at - ENDING_LETTERS;
  for (let i = at - 1; i >= Math.max(0, at - ENDING_WORD_MAX); i--) {
    if (WORD_START.test(title[i]!)) {
      cut = i + 1;
      break;
    }
  }
  // A word that ends right at the dot ("report-.pdf") leaves nothing before the extension: keep a few letters instead.
  if (cut >= at) cut = at - ENDING_LETTERS;
  // A short name ("Budget.xlsx") has no room for letters before its extension: it keeps the extension, so a narrow tab still says its type.
  if (cut < STEM_MIN) cut = at;
  if (cut < STEM_MIN) return undefined;
  return { stem: title.slice(0, cut), tail: title.slice(cut) };
}
