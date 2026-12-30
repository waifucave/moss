// The switches that open the plugins' windows on the screen (`when.setting`, `when.anySetting`), as the engine last said them. A window whose
// switches were never read stays closed; once read, what was read holds until the next answer, so a window doesn't go and come back
// while the plugins or one setting are read again.
export interface SwitchView { key: string; scope?: string; someBot?: true; value?: unknown }

export class SurfaceSwitches {
  readonly #read = new Map<string, ReadonlyMap<string, unknown>>();
  /** The plugins asked for now; true: something changed meanwhile, so it is asked again. */
  readonly #asking = new Map<string, boolean>();

  constructor(private readonly o: {
    /** The plugin's settings from the engine; undefined while there is none. */
    ask(plugin: string): Promise<readonly SwitchView[]> | undefined;
    changed(): void;
    failed(plugin: string, err: unknown): void;
    /** Asks later (a test's own clock). */
    later?(fn: () => void, ms: number): void;
  }) {}

  /** The plugins whose next try is on its way. */
  readonly #waiting = new Set<string>();
  /** How often in a row the engine didn't answer for a plugin. */
  readonly #misses = new Map<string, number>();

  /** The plugin's switches (a bot's is on when it is for any bot); undefined: never read. */
  of(plugin: string): ReadonlyMap<string, unknown> | undefined { return this.#read.get(plugin); }

  /** Read when it never was: not while it is asked for, nor while a try that failed waits for its next. */
  first(plugin: string): void { if (!this.#read.has(plugin) && !this.#asking.has(plugin) && !this.#waiting.has(plugin)) this.read(plugin); }

  read(plugin: string): void {
    if (this.#asking.has(plugin)) { this.#asking.set(plugin, true); return; }
    const asked = this.o.ask(plugin);
    if (asked === undefined) return;
    this.#asking.set(plugin, false);
    void asked.then((views) => {
      this.#misses.delete(plugin);
      this.#waiting.delete(plugin);
      this.#read.set(plugin, new Map(views.map((x) => [x.key, x.scope === "bot" ? x.someBot === true : x.value])));
      const again = this.#asking.get(plugin) === true;
      this.#asking.delete(plugin);
      if (again) this.read(plugin); else this.o.changed();
    }, (err: unknown) => {
      this.#asking.delete(plugin);
      this.o.failed(plugin, err);
      // Asked again soon, a little later each time: a switch the person turned on isn't lost to one busy moment. (Nothing changed, so nobody is told.)
      if (this.#waiting.has(plugin)) return;
      const n = this.#misses.get(plugin) ?? 0;
      this.#misses.set(plugin, n + 1);
      this.#waiting.add(plugin);
      (this.o.later ?? ((fn, ms) => void setTimeout(fn, ms)))(() => { if (this.#waiting.delete(plugin)) this.read(plugin); }, Math.min(2_000 * 2 ** n, 60_000));
    });
  }

  /** The plugins were read again: those still here are asked anew, the others' switches are forgotten. */
  again(plugins: readonly string[]): void {
    for (const id of [...this.#read.keys()]) if (!plugins.includes(id)) this.#read.delete(id);
    for (const id of [...this.#waiting]) if (!plugins.includes(id)) { this.#waiting.delete(id); this.#misses.delete(id); }
    for (const id of new Set(plugins)) this.read(id);
  }
}
