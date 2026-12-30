// The desktop's "needs you" notifications an engine left when it ended (a restart, a crash): their card went with it, and nobody was there to take them
// away. Which ones say that something waits is written down as they are shown, by id and session and never a word of theirs (`<home>/desk-notices.json`);
// the next engine takes away those whose session waits for nothing any more, at once or when it is answered (a bot's question outlives a restart).
import { join } from "node:path";
import type { SessionView } from "@waifucave/moss-protocol";
import type { Clock, TimerHandle } from "../contracts/clock";
import type { Unsubscribe } from "../contracts/common";
import type { SessionHost } from "../contracts/session-host";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";
import type { DesktopPort } from "./service";

/** How often it looks for the app that shows them, while some are over and no app is there. */
export const LEFT_RETRY_MS = 10_000;
const MAX = 200;

export interface LeftNoticesOptions {
  home: string;
  /** `close`: whether an app that shows notifications took it. */
  desktop: { notify: DesktopPort["notify"]; close(id?: string): boolean };
  clock: Pick<Clock, "setTimeout" | "clearTimeout">;
  log?: (line: string) => void;
}

const waits = (v: Pick<SessionView, "needsYou"> | undefined): boolean => (v?.needsYou?.cards ?? 0) + (v?.needsYou?.questions ?? 0) > 0;

export class LeftNotices implements DesktopPort {
  readonly #file: string;
  /** This engine's own that say something waits, by id: the sessions. */
  readonly #now = new Map<string, readonly string[]>();
  /** Those of an engine before it. */
  readonly #left: Map<string, readonly string[]>;
  #timer: TimerHandle | undefined;

  constructor(private readonly o: LeftNoticesOptions) {
    this.#file = join(o.home, "desk-notices.json");
    const kept = readJson(this.#file) as { waiting?: unknown } | undefined;
    this.#left = new Map(Object.entries(kept?.waiting ?? {}).flatMap(([id, of]) => (Array.isArray(of) ? [[id, of.filter((s): s is string => typeof s === "string")] as const] : [])));
  }

  /** `about`: the sessions that wait for the person, when it says that they do. */
  notify(params: Parameters<DesktopPort["notify"]>[0], about: readonly string[] = []): boolean {
    const shown = this.o.desktop.notify(params);
    const had = this.#left.delete(params.id) || this.#now.delete(params.id);
    if (shown && about.length > 0) this.#now.set(params.id, [...about]);
    if (had || this.#now.has(params.id)) this.#save();
    return shown;
  }

  close(id?: string): void {
    this.o.desktop.close(id);
    if (id === undefined ? this.#left.size + this.#now.size > 0 : this.#left.has(id) || this.#now.has(id)) {
      for (const all of [this.#left, this.#now]) if (id === undefined) all.clear(); else all.delete(id);
      this.#save();
    }
  }

  /** From when the sessions are known. */
  follow(host: Pick<SessionHost, "get" | "watch">): Unsubscribe {
    const settle = (): void => {
      if (this.#timer !== undefined) this.o.clock.clearTimeout(this.#timer);
      this.#timer = undefined;
      const over = [...this.#left].filter(([, of]) => !of.some((s) => waits(host.get(s))));
      const gone = over.filter(([id]) => this.o.desktop.close(id));
      for (const [id] of gone) this.#left.delete(id);
      if (gone.length > 0) this.#save();
      if (gone.length < over.length) this.#timer = this.o.clock.setTimeout(settle, LEFT_RETRY_MS);
    };
    settle();
    const off = host.watch((v) => { if (!waits(v) && [...this.#left.values()].some((of) => of.includes(v.id))) settle(); });
    return () => { off(); if (this.#timer !== undefined) this.o.clock.clearTimeout(this.#timer); this.#timer = undefined; };
  }

  #save(): void {
    for (const all of [this.#left, this.#now]) while (all.size > MAX) all.delete(all.keys().next().value!);
    try { writeJsonAtomic(this.#file, { v: 1, waiting: Object.fromEntries([...this.#left, ...this.#now]) }, { mode: 0o600 }); }
    catch (err) { this.o.log?.(`[notify] which notifications wait couldn't be written down: ${err instanceof Error ? err.name : "error"}`); }
  }
}
