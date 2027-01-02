// Work that was not saved and went with a part whose page stopped, or with a page above it (ui/runtime.ts `workLost`): the person is told in the bell's
// list, with the engine's notices. MOSS Code's own, for this run of the app: the engine knows nothing of them. An editor that keeps a copy offers it by
// itself when it opens again, and says so there.
export interface LostNotice { id: string; kind: "work-lost"; text: string; at: number; count: number; seen: boolean }

/** The most of them; the oldest go first. */
const MOST = 20;

export class LostWork {
  #list: { id: string; which: string; at: number; count: number; seen: boolean }[] = [];
  #next = 1;

  constructor(private readonly now: () => number = Date.now) {}

  /** What the parts are called (`UiRuntime.heldTitles`), one each. The same one again, before anybody looked, is the same notice. */
  add(titles: readonly string[]): void {
    for (const which of titles) {
      const same = this.#list.find((n) => n.which === which && !n.seen);
      if (same !== undefined) { same.count++; same.at = this.now(); }
      else this.#list.push({ id: `lost-${this.#next++}`, which, at: this.now(), count: 1, seen: false });
    }
    this.#list = this.#list.slice(-MOST);
  }

  /** In the app's language as it is now. */
  rows(say: (which: string) => string): LostNotice[] {
    return this.#list.map((n) => ({ id: n.id, kind: "work-lost", text: say(n.which), at: n.at, count: n.count, seen: n.seen }));
  }

  /** Seen or put away: one of them, or all (no id). True when the id is one of these: the engine isn't asked about it. */
  take(what: "seen" | "dismiss", id?: string): boolean {
    const mine = this.#list.filter((n) => id === undefined || n.id === id);
    if (what === "dismiss") this.#list = this.#list.filter((n) => !mine.includes(n));
    else for (const n of mine) n.seen = true;
    return id !== undefined && mine.length > 0;
  }
}
