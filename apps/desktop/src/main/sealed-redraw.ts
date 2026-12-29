// What the app does for a card's button page that has not said it shows by a mark after its load (index.ts `watchSealedDraw`): its frame is hidden for a
// moment and shown again, so a page Chromium left with a stale view of its frame reads itself again; a page that answers is left alone. The steps and the two scripts; index.ts gives the frames.

/** How long the frame stays hidden: two of the embedder's frames were not enough on a runner. */
export const REDRAW_HIDDEN_MS = 200;
/** How long a page that is asked to look again has for its answer: on busy macOS runners they took 245 to 503 ms. Over before the next mark. */
export const LOOK_AGAIN_MS = 1_000;

export interface RedrawPage {
  /** Nothing to do any more: the page said "visible" once, or its card is over. */
  settled(): boolean;
  /** The page has read a part of its button inside the frame since it loaded: it draws, and it knows the frame's size. */
  hasRoom(): boolean;
  /** The page reads its button afresh (LOOK_AGAIN): whether it shows, whole and uncovered, in time. */
  lookAgain(): Promise<boolean>;
  /** The frame hidden and shown again; false: it wasn't found in its embedder. */
  hide(): Promise<boolean>;
}

export type Redrawn = "settled" | "reads itself" | "hidden" | "not found";

export async function redraw(p: RedrawPage): Promise<Redrawn> {
  if (p.settled()) return "settled";
  // A page that has read a part of its button draws and knows its frame: it is slow, or its card is still coming in, and hiding it would take its buttons
  // away just as they come. It is asked first; only one that doesn't answer, or reads nothing showing, is hidden.
  if (p.hasRoom()) {
    if (await p.lookAgain()) return "reads itself";
    if (p.settled()) return "settled";
  }
  return (await p.hide()) ? "hidden" : "not found";
}

/** Whether a page's report says that a part of its button is inside its frame (its terms are numbers it read; anything else says nothing). */
export function hasRoom(terms: unknown): boolean {
  const ratio = typeof terms === "object" && terms !== null ? (terms as { ratio?: unknown }).ratio : undefined;
  return typeof ratio === "number" && ratio > 0;
}

/** Run in the embedder: the page's frame, found by its address, hidden and shown again (its own inline visibility put back). */
export const hideScript = (url: string, ms = REDRAW_HIDDEN_MS): string =>
  `(() => { const f = [...document.querySelectorAll("iframe")].find((x) => x.src === ${JSON.stringify(url)}); if (!f) return false; const was = f.style.visibility; f.style.visibility = "hidden"; setTimeout(() => { f.style.visibility = was; }, ${ms}); return true; })()`;

/** Run in the button's own page: a reading of its own, beside the page's (it changes nothing the page knows of itself, and lets no press through). */
export const lookAgainScript = (ms = LOOK_AGAIN_MS): string => `new Promise((done) => {
  const b = document.querySelector(".seal-button");
  if (b === null) { done(false); return; }
  const end = (seen) => { io.disconnect(); clearTimeout(late); done(seen); };
  const io = new IntersectionObserver((entries) => { const e = entries[entries.length - 1]; if (e !== undefined && e.intersectionRatio >= 1 && e.isVisible === true) end(true); }, { threshold: [0, 0.25, 0.5, 0.75, 1], trackVisibility: true, delay: 100 });
  const late = setTimeout(() => end(false), ${ms});
  io.observe(b);
})`;
