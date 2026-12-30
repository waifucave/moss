// The person asked their phone for less motion. A web view doesn't pass that on in the same way on both phones, so the app says it, and the page's own
// question for it is answered with that: she stands still then, and her expression, a slow blink and her mouth stay, as in MOSS's own window.
const ASKED = /^\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*$/;
type Query = (query: string) => MediaQueryList;

export class Calm {
  #told = false;
  readonly #heard = new Set<() => void>();
  /** Answers `matchMedia` in this page from now on. */
  constructor(w: { matchMedia?: Query }) {
    const own = w.matchMedia?.bind(w) as Query | undefined, told = (): boolean => this.#told, heard = this.#heard;
    w.matchMedia = ((query: string) => {
      const system = own?.(query);
      if (!ASKED.test(query)) return system ?? { matches: false, media: query, addEventListener() {}, removeEventListener() {} };
      return {
        media: query,
        get matches() { return told() || system?.matches === true; },
        addEventListener(_: string, f: () => void) { heard.add(f); system?.addEventListener?.("change", f); },
        removeEventListener(_: string, f: () => void) { heard.delete(f); system?.removeEventListener?.("change", f); },
      };
    }) as unknown as Query;
  }
  tell(calm: boolean): void {
    if (this.#told === calm) return;
    this.#told = calm;
    for (const f of [...this.#heard]) f();
  }
}
