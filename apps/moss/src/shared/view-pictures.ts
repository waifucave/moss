// The bots' pictures in the views main sends a window: each once, and again when it changes. A view is sent at every change of anything, and
// a picture is up to 16 KB for each bot. The page keeps what it was given (`PicturesKept`); one it doesn't have (it was loaded again) makes it
// ask for the whole view.
import type { BotRow, MossView } from "./view";

/** A bot whose picture is the one sent before. */
type Row = BotRow & { pictureKept?: true };

/** Main's side, one for each page it sends to. */
export class PicturesSent {
  #sent = new Map<string, string>();

  slim<T extends MossView>(view: T): T {
    const now = new Map<string, string>();
    const bots = view.bots.map((b): Row => {
      if (b.portrait === undefined) return b;
      now.set(b.id, b.portrait);
      if (this.#sent.get(b.id) !== b.portrait) return b;
      const { portrait: _portrait, ...rest } = b;
      return { ...rest, pictureKept: true };
    });
    this.#sent = now;
    return { ...view, bots };
  }
}

/** The page's side. */
export class PicturesKept {
  #kept = new Map<string, string>();

  /** The view with its pictures; undefined where one isn't here. */
  whole(view: MossView): MossView | undefined {
    const now = new Map<string, string>();
    let missing = false;
    const bots = view.bots.map((b: Row): BotRow => {
      const { pictureKept, ...bot } = b;
      const portrait = pictureKept === true ? this.#kept.get(b.id) : b.portrait;
      if (portrait !== undefined) now.set(b.id, portrait);
      else if (pictureKept === true) missing = true;
      return portrait === undefined || pictureKept !== true ? bot : { ...bot, portrait };
    });
    if (missing) return undefined;
    this.#kept = now;
    return { ...view, bots };
  }
}

/** Follows the view: the one now, then each change. Returns the end of it. */
export function followView(b: { view(): Promise<MossView>; onView(fn: (v: MossView) => void): () => void }, show: (v: MossView) => void): () => void {
  const pictures = new PicturesKept();
  let told = 0, over = false;
  // The whole view, unless a newer one came meanwhile.
  const ask = (): void => {
    const at = told;
    void b.view().then((v) => { if (!over && told === at) show(pictures.whole(v) ?? v); });
  };
  const off = b.onView((v) => {
    told++;
    const whole = pictures.whole(v);
    if (whole === undefined) ask(); else show(whole);
  });
  ask();
  return () => { over = true; off(); };
}
