// When sessions may think and act on this computer (spec §6.4 "The main computer", §9.2 "A core switch pauses all bots
// and routines at once"; the owner's decision of November 6: the pause switch pauses everything). Owner: lane D.
//
// Two questions, asked of every session:
//
// * **`mayStart`:** may it start a turn or a compaction now? The durable host asks before each one
//   (`DurableSessionHostOptions.mayStart`); what arrives while the answer is no is recorded and waits.
// * **`mayAct`:** may a running turn make its next tool call or memory write now? Lane A's runtime and lane K's agents
//   ask before each one, and while the answer is no they hold there (`whenMayAct`) until it turns yes: nothing is
//   cut off mid-call, but a computer use call, which ends with the pause (runtime-sdk/turn-loop/held-acts.ts).
//
// | Session                         | `mayStart` is no while                                  | `mayAct` is no while              |
// | :------------------------------ | :------------------------------------------------------ | :-------------------------------- |
// | a bot's main conversation       | paused; this computer isn't the runner; handing back    | paused; this computer isn't the runner |
// | a side thread (a routine's run) | paused                                                  | paused                            |
// | a background agent              | paused                                                  | paused                            |
// | the user's own coding session   | never                                                   | never                             |
//
// A hand-back (`BotService.handBack`) stops new turns only: the running one goes on acting until it ends where it is
// (review S4).
//
// **The pause switch** is one of the core's settings, kept in `<home>/settings/bots.json` with the others, in the
// fenced set (§9.1), so no bot can unpause itself. It outlives restarts, and it fails closed: a file that is there
// but can't be read as the switch reads as paused (review S3). The bot service moves it (`bots.pause`), and it goes to the person's other
// environments with the synced settings (sync/settings.ts): pressed on one, it holds on all, the later press winning.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionKind } from "@waifucave/moss-protocol";
import { Listeners, type Unsubscribe } from "../contracts/common";
import { writeJsonAtomic } from "../sessions/atomic-file";
import type { MainComputer } from "./main-computer";

/** The core's settings folder, in the fenced set (lane C's layout names it `settings`). */
export function settingsDir(home: string): string {
  return join(home, "settings");
}

export function pausedFile(home: string): string {
  return join(settingsDir(home), "bots.json");
}

/** The switch as the file says: missing, off; there but unreadable or not the switch, on. */
export function readPaused(file: string, keep?: (v: object) => void): { paused: boolean; unreadable?: true } {
  if (!existsSync(file)) return { paused: false };
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { paused?: unknown };
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      keep?.(v);
      if (typeof v.paused === "boolean") return { paused: v.paused };
    }
  } catch {
    // Read as paused below.
  }
  return { paused: true, unreadable: true };
}

function writePaused(file: string, paused: boolean, at: number): void {
  let prior: object = {};
  readPaused(file, (doc) => { prior = doc; });
  writeJsonAtomic(file, { ...prior, paused, at });
}

/** The switch as the person's environments tell each other of it: nothing while it was never moved here, or can't be read (this one is paused then, and
 *  says nothing of it). Moved elsewhere it moves here, in its file until the bot side is up. */
export function syncedPause(o: { home: string; now(): number; bots(): { pauseMoved(paused: boolean): void } | undefined }): { read(): boolean | undefined; set(paused: boolean): void } {
  const file = pausedFile(o.home);
  return {
    read: () => { const at = existsSync(file) ? readPaused(file) : undefined; return at === undefined || at.unreadable === true ? undefined : at.paused; },
    set: (paused) => { const bots = o.bots(); if (bots === undefined) writePaused(file, paused, o.now()); else bots.pauseMoved(paused); },
  };
}

export class BotGate {
  readonly main: MainComputer;
  readonly #file: string;
  #paused: boolean;
  #handingBack = false;
  readonly #changes = new Listeners<void>();
  readonly #offMain: Unsubscribe;

  constructor(opts: { home: string; main: MainComputer; warn?: (message: string) => void }) {
    this.main = opts.main;
    this.#file = pausedFile(opts.home);
    const read = readPaused(this.#file);
    this.#paused = read.paused;
    if (read.unreadable) opts.warn?.(`${this.#file} can't be read as the pause switch; the bots stay paused until the user resumes them`);
    this.#offMain = opts.main.watch(() => this.#changes.emit());
  }

  get paused(): boolean {
    return this.#paused;
  }

  /** Moves the pause switch; false when it was already there. Written before it takes effect. */
  setPaused(paused: boolean, at: number): boolean {
    if (paused === this.#paused) return false;
    writePaused(this.#file, paused, at);
    this.#paused = paused;
    this.#changes.emit();
    return true;
  }

  get handingBack(): boolean {
    return this.#handingBack;
  }

  /** While this computer hands its bots back to the main: their new turns don't start here. */
  setHandingBack(on: boolean): void {
    if (on === this.#handingBack) return;
    this.#handingBack = on;
    this.#changes.emit();
  }

  /** Whether this computer runs the bots' conversations now, and may start their turns. */
  runsBots(): boolean {
    return this.main.runsHere() && !this.#handingBack;
  }

  /** The durable host's `mayStart`. */
  mayStart(view: { kind: SessionKind }): boolean {
    if (view.kind === "coding") return true;
    if (this.#paused) return false;
    return view.kind !== "bot" || this.runsBots();
  }

  /** Whether a running turn may make its next tool call or memory write. */
  mayAct(view: { kind: SessionKind }): boolean {
    if (view.kind === "coding") return true;
    if (this.#paused) return false;
    return view.kind !== "bot" || this.main.runsHere();
  }

  /** Resolves once `mayAct` says yes (at once if it does), or rejects when `signal` aborts: a held turn waits here. */
  whenMayAct(view: { kind: SessionKind }, signal?: AbortSignal): Promise<void> {
    return this.#when(() => this.mayAct(view), signal);
  }

  /** Resolves once `mayStart` says yes (at once if it does), or rejects when `signal` aborts: a turn the runtime starts
   *  on its own (a background task's notification) waits here, as the host's own turns wait to start. */
  whenMayStart(view: { kind: SessionKind }, signal?: AbortSignal): Promise<void> {
    return this.#when(() => this.mayStart(view), signal);
  }

  #when(ok: () => boolean, signal?: AbortSignal): Promise<void> {
    if (ok()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        off();
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        done();
        reject(signal?.reason ?? new Error("aborted"));
      };
      const off = this.#changes.add(() => {
        if (!ok()) return;
        done();
        resolve();
      });
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Tells `fn` whenever the answers may have changed (the switch, a hand-back, the lease). */
  watch(fn: () => void): Unsubscribe {
    return this.#changes.add(fn);
  }

  close(): void {
    this.#offMain();
  }
}
