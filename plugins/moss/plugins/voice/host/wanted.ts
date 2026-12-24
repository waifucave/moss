// The one the person pressed while all it waited for was their key (Settings, Voice): it becomes their pick once the key is there. Forgotten when they pick another
// meanwhile, when the key they gave isn't taken, and after a while.

/** How one of them stands now, asked anew; undefined: there is none of that name. */
export interface Standing { ready: boolean; why?: string | undefined }
export interface WantedDeps {
  chosen(): Promise<string | undefined>;
  look(id: string): Promise<Standing | undefined>;
  pick(id: string): Promise<void>;
}
const WANTED_MS = 10 * 60_000;

export class Wanted {
  #now: { id: string; from: string | undefined; why: string | undefined; until: number } | undefined;
  constructor(private readonly d: WantedDeps) {}

  forget(): void { this.#now = undefined; }

  /** Whether there is one of that name. */
  async want(id: unknown): Promise<boolean> {
    if (typeof id !== "string") return false;
    const [from, is] = await Promise.all([this.d.chosen(), this.d.look(id)]);
    if (is === undefined) return false;
    this.#now = { id, from, why: is.why, until: Date.now() + WANTED_MS };
    return true;
  }

  /** Makes it their pick if it can be used now. */
  async settle(): Promise<void> {
    const w = this.#now;
    if (w === undefined) return;
    const is = Date.now() > w.until || (await this.d.chosen()) !== w.from ? undefined : await this.d.look(w.id);
    if (is !== undefined && !is.ready && is.why === w.why) return;
    // Another press meanwhile has its own turn.
    if (this.#now !== w) return;
    this.#now = undefined;
    if (is?.ready === true) await this.d.pick(w.id).catch(() => undefined);
  }
}
