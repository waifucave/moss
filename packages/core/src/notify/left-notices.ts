// The desktop's notifications an engine left when it ended (a restart, a crash, an update): nobody was there to take them away. Which ones say that
// something waits, and which that there is something new to read, is written down as they are shown, by id and session and never a word of theirs
// (`<home>/desk-notices.json`); the next engine takes away those whose session waits for nothing any more or has been read, at once or when that is so
// (a bot's question outlives a restart, and so does its unread message).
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

/** The sessions a notification is about: those that wait for the person, and those with something new to read. */
interface Of { waits: readonly string[]; news: readonly string[] }

const waits = (v: Pick<SessionView, "needsYou"> | undefined): boolean => (v?.needsYou?.cards ?? 0) + (v?.needsYou?.questions ?? 0) > 0;

export class LeftNotices implements DesktopPort {
  readonly #file: string;
  /** This engine's own, by id. */
  readonly #now = new Map<string, Of>();
  /** Those of an engine before it. */
  readonly #left = new Map<string, Of>();
  #settle: () => void = () => {};
  #timer: TimerHandle | undefined;

  constructor(private readonly o: LeftNoticesOptions) {
    this.#file = join(o.home, "desk-notices.json");
    const kept = readJson(this.#file) as { waiting?: Record<string, unknown>; news?: Record<string, unknown> } | undefined;
    const ids = (of: unknown): string[] => (Array.isArray(of) ? of.filter((s): s is string => typeof s === "string") : []);
    for (const id of new Set([...Object.keys(kept?.waiting ?? {}), ...Object.keys(kept?.news ?? {})])) this.#left.set(id, { waits: ids(kept?.waiting?.[id]), news: ids(kept?.news?.[id]) });
  }

  /** `about`: the sessions that wait for the person, when it says that they do; `news`: those it says something new of. */
  notify(params: Parameters<DesktopPort["notify"]>[0], about: readonly string[] = [], news: readonly string[] = []): boolean {
    const shown = this.o.desktop.notify(params);
    const had = this.#left.delete(params.id) || this.#now.delete(params.id);
    if (shown && about.length + news.length > 0) this.#now.set(params.id, { waits: [...about], news: [...news] });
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

  /** Something was read: what the engine before left of it goes. */
  read(): void { this.#settle(); }

  /** From when the sessions are known. `unread`: whether something new to read stands in one. */
  follow(host: Pick<SessionHost, "get" | "watch">, unread: (session: string) => boolean): Unsubscribe {
    const stands = (of: Of): boolean => of.waits.some((s) => waits(host.get(s))) || of.news.some(unread);
    const settle = (): void => {
      if (this.#timer !== undefined) this.o.clock.clearTimeout(this.#timer);
      this.#timer = undefined;
      const over = [...this.#left].filter(([, of]) => !stands(of));
      const gone = over.filter(([id]) => this.o.desktop.close(id));
      for (const [id] of gone) this.#left.delete(id);
      if (gone.length > 0) this.#save();
      if (gone.length < over.length) this.#timer = this.o.clock.setTimeout(settle, LEFT_RETRY_MS);
    };
    settle();
    this.#settle = () => { if (this.#left.size > 0) settle(); };
    const off = host.watch((v) => { if ([...this.#left.values()].some((of) => of.waits.includes(v.id) || of.news.includes(v.id))) settle(); });
    return () => { off(); this.#settle = () => {}; if (this.#timer !== undefined) this.o.clock.clearTimeout(this.#timer); this.#timer = undefined; };
  }

  #kept(): { waiting: Record<string, readonly string[]>; news: Record<string, readonly string[]> } {
    const all = [...this.#left, ...this.#now], some = (what: keyof Of) => Object.fromEntries(all.filter(([, of]) => of[what].length > 0).map(([id, of]) => [id, of[what]]));
    return { waiting: some("waits"), news: some("news") };
  }

  #save(): void {
    for (const all of [this.#left, this.#now]) while (all.size > MAX) all.delete(all.keys().next().value!);
    try { writeJsonAtomic(this.#file, { v: 1, ...this.#kept() }, { mode: 0o600 }); }
    catch (err) { this.o.log?.(`[notify] which notifications wait couldn't be written down: ${err instanceof Error ? err.name : "error"}`); }
  }
}
