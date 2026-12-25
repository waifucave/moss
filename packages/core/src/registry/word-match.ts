// How well a connector fits what somebody looks for: whole words first, then beginnings of words, and a piece inside a word only when nothing
// anywhere fits better ("ads" is no "Reads"). The name and the words a service is found by count before the sentence about it.

/** What is known of one: `name` is its name with the words it is found by, `about` the sentence. */
export interface Said { name: string; about: string }

const WHOLE = 100, BEGINS = 40, ABOUT_WHOLE = 10, ABOUT_BEGINS = 4, NAME_INSIDE = 2, ABOUT_INSIDE = 1;
/** The fit of one word that is somebody's name, for what is found by its name alone. */
export const NAMED = WHOLE;
/** A beginning says something from three letters on ("ai" is no Airtable), a piece inside a word from four. */
const BEGINS_FROM = 3, INSIDE_FROM = 4;

/** A text's words: "Cal.com" is "cal.com", "cal" and "com". */
const wordsIn = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}.-]+/u).flatMap((w) => { const parts = w.split(/[.-]+/); return parts.length > 1 ? [w, ...parts] : [w]; }).filter((w) => w !== "");

function fit(words: readonly string[], said: Said): number {
  const name = wordsIn(said.name), about = wordsIn(said.about);
  const begins = (all: readonly string[], w: string) => w.length >= BEGINS_FROM && all.some((x) => x.startsWith(w));
  return words.reduce((n, w) => n + (name.includes(w) ? WHOLE : begins(name, w) ? BEGINS : about.includes(w) ? ABOUT_WHOLE : begins(about, w) ? ABOUT_BEGINS : 0), 0);
}
function inside(words: readonly string[], said: Said): number {
  const name = said.name.toLowerCase(), about = said.about.toLowerCase();
  return words.filter((w) => w.length >= INSIDE_FROM).reduce((n, w) => n + (name.includes(w) ? NAME_INSIDE : about.includes(w) ? ABOUT_INSIDE : 0), 0);
}

/** How well each of `all` fits the words (lower case); 0 is not at all. `found`: something else fits them already, so no piece of a word counts. */
export function fitting(words: readonly string[], all: readonly Said[], found = false): number[] {
  const fits = all.map((s) => fit(words, s));
  return found || fits.some((n) => n > 0) ? fits : all.map((s) => inside(words, s));
}
