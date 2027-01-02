// The person asked their phone for less motion. A web view doesn't pass that on in the same way on both phones, so the app says it, and the page's own
// question for it is answered with that alone: she stands still then, and her expression, a slow blink and her mouth stay, as in MOSS's own window. (Android's web view
// went on answering "less" after the person had asked for motion again.)
const ASKED = /^\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*$/;
type Query = (query: string) => MediaQueryList;

export class Calm {
  #told = false;
  readonly #heard = new Set<() => void>();
  /** Answers `matchMedia` in this page from now on. */
  constructor(w: { matchMedia?: Query }) {
    const own = w.matchMedia?.bind(w) as Query | undefined, told = (): boolean => this.#told, heard = this.#heard;
    w.matchMedia = ((query: string) => {
      if (!ASKED.test(query)) return own?.(query) ?? { matches: false, media: query, addEventListener() {}, removeEventListener() {} };
      return {
        media: query,
        get matches() { return told(); },
        addEventListener(_: string, f: () => void) { heard.add(f); },
        removeEventListener(_: string, f: () => void) { heard.delete(f); },
      };
    }) as unknown as Query;
  }
  tell(calm: boolean): void {
    if (this.#told === calm) return;
    this.#told = calm;
    for (const f of [...this.#heard]) f();
  }
}
