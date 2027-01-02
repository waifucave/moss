// This Mac's lock screen opened with the person's password, on their yes for that time or their "Always allow" (`moss-screen --unlock`, native/screen). MOSS
// Screen checks the password, keeps it once "Always allow" was the answer, types it and locks the screen again after; what comes back is only how each step
// went. A password passes through here once, on its way from the person to MOSS Screen, and is in no answer, error or line of the log.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HelperIo, HelperProcess } from "./helper";

/** How an unlock ended: open now by the password; open already once the display was on; not this Mac's password; none kept; the lock screen wasn't as
 *  expected, so nothing was typed; typed, and still locked. */
export const UNLOCK_ENDS = ["unlocked", "open", "wrong", "none", "unexpected", "stayed"] as const;
export type UnlockEnd = (typeof UNLOCK_ENDS)[number];

export interface ScreenOpener {
  /** Whether a password of this Mac's is kept. `undefined`: this Mac can't be asked now (MOSS Screen isn't there, or its permissions' window is open). */
  kept(): Promise<boolean | undefined>;
  /** What the person typed, checked by macOS: false when it isn't this Mac's password. Held for the next `unlock` with it, a minute at most. */
  enter(password: string): Promise<boolean>;
  /** One try. `typed`: what was entered just now and nothing else; `typed-and-keep`: the same, and kept from now on ("Always allow"); `kept`: the kept one. */
  unlock(how: UnlockWith): Promise<UnlockEnd>;
  /** Locks it again if `unlock` opened it and the person hasn't begun to use it. */
  lock(): Promise<void>;
  forget(): Promise<void>;
}

export type UnlockWith = "typed" | "typed-and-keep" | "kept";

/** How long a step may take: the lock screen has 5 s to come up and 12 to open. */
const STEP_MS = 30_000;
const LOCK_TRIES = 3;
const AGAIN_MS = 5_000;
/** How long the program stays after a step that leaves nothing open. */
const REST_MS = 90_000;

export class MossScreenOpener implements ScreenOpener {
  readonly #start: (io: HelperIo) => HelperProcess | undefined;
  readonly #ready: (() => Promise<void>) | undefined;
  readonly #log: (line: string) => void;
  readonly #stepMs: number;
  readonly #againMs: number;
  #process: HelperProcess | undefined;
  #heard: ((e: Record<string, unknown> | undefined) => void) | undefined;
  #turn: Promise<unknown> = Promise.resolve();
  #opened = false;
  /** How often MOSS Screen was started again for a screen it had opened. */
  #again = 0;
  #rest: ReturnType<typeof setTimeout> | undefined;
  readonly #noted: ((kept: boolean) => void) | undefined;

  /** `noted`: whether a password is kept, as MOSS Screen last said it. `ready`: waited for before `start`; where it throws, nothing is started. */
  constructor(o: { start(io: HelperIo): HelperProcess | undefined; ready?(): Promise<void>; noted?(kept: boolean): void; log?(line: string): void; stepMs?: number; againMs?: number }) {
    this.#againMs = o.againMs ?? AGAIN_MS;
    this.#noted = o.noted;
    this.#start = o.start;
    this.#ready = o.ready;
    this.#log = o.log ?? (() => {});
    this.#stepMs = o.stepMs ?? STEP_MS;
  }

  async kept(): Promise<boolean | undefined> {
    const e = await this.#step({ op: "state" });
    return e?.ev === "kept" ? e.kept === true : undefined;
  }
  async enter(password: string): Promise<boolean> {
    const e = await this.#step({ op: "enter", password });
    if (e?.ev !== "entered" && e?.ev !== "wrong") throw new Error("MOSS Screen didn't take the password");
    return e.ev === "entered";
  }
  async unlock(how: UnlockWith): Promise<UnlockEnd> {
    const e = await this.#step({ op: "unlock", with: how === "kept" ? "kept" : "typed", ...(how === "typed-and-keep" ? { keep: true } : {}) });
    const end = UNLOCK_ENDS.find((x) => x === e?.ev) ?? "unexpected";
    if (end === "unlocked") this.#again = 0;
    if (e?.watched === false) this.#log("[unlock] macOS doesn't let MOSS Screen see whether the person uses this Mac: it is locked again in any case");
    this.#log(`[unlock] ${end}`);
    return end;
  }
  async lock(): Promise<void> {
    if (!this.#opened) return;
    for (let n = 1; ; n++) {
      const e = await this.#step({ op: "lock", opened: true });
      // (The person began to use it meanwhile, or it is being opened anew.)
      if (!this.#opened) return;
      if (e?.ev === "locked" || e?.ev === "theirs") { this.#log(`[unlock] ${e.ev === "locked" ? "locked again" : "left as it is"}`); break; }
      if (n === LOCK_TRIES) { this.#log("[unlock] it couldn't be locked again; macOS locks it with its display"); break; }
      await new Promise<void>((r) => { setTimeout(r, this.#againMs); });
    }
    this.#opened = false;
    this.#idle();
  }
  async forget(): Promise<void> {
    const e = await this.#step({ op: "forget" });
    if (e?.ev !== "kept" || e.kept === true) throw new Error("The password couldn't be deleted. Try again.");
  }

  /** The engine stops: what was opened is locked again by MOSS Screen itself. */
  close(): void {
    clearTimeout(this.#rest);
    const p = this.#process;
    this.#gone();
    p?.kill();
  }

  /** One step at a time, each with one answer. */
  #step(message: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    const next = this.#turn.then(() => (this.#process === undefined && this.#ready !== undefined ? this.#askOnceReady(this.#ready, message) : this.#ask(message)));
    this.#turn = next.catch(() => undefined);
    return next;
  }

  async #askOnceReady(ready: () => Promise<void>, message: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    try { await ready(); } catch { this.#log("[unlock] MOSS Screen couldn't be started"); return undefined; }
    return await this.#ask(message);
  }

  #ask(message: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    clearTimeout(this.#rest);
    return new Promise((resolve) => {
      const done = (e: Record<string, unknown> | undefined): void => {
        clearTimeout(late);
        this.#heard = undefined;
        this.#idle();
        if (typeof e?.kept === "boolean") this.#noted?.(e.kept);
        resolve(e);
      };
      const late = setTimeout(() => { this.#log("[unlock] MOSS Screen didn't answer"); this.close(); }, this.#stepMs);
      this.#heard = done;
      try { this.#process ??= this.#run(); } catch { this.#log("[unlock] MOSS Screen couldn't be started"); }
      if (this.#process === undefined) { done(undefined); return; }
      this.#process.write(new TextEncoder().encode(`${JSON.stringify(message)}\n`));
    });
  }

  #run(): HelperProcess | undefined {
    let rest = "";
    const utf8 = new TextDecoder();
    const mine = this.#start({
      data: (chunk) => {
        const lines = (rest + utf8.decode(chunk, { stream: true })).split("\n");
        rest = lines.pop()!.slice(-4_096);
        for (const l of lines) {
          let e: unknown;
          try { e = JSON.parse(l); } catch { continue; }
          // At once: what comes right after it on the same line-up is about the open screen already.
          if ((e as { ev?: unknown } | null)?.ev === "unlocked") this.#opened = true;
          if ((e as { ev?: unknown } | null)?.ev === "used") { this.#opened = false; this.#idle(); continue; }
          if (typeof e === "object" && e !== null) this.#heard?.(e as Record<string, unknown>);
        }
      },
      exit: () => {
        if (this.#process !== mine) return;
        const was = this.#opened;
        this.#gone();
        if (!was) return;
        // It ended by itself with the screen open: another one goes on watching for the person, and locks it when the agent is done.
        this.#opened = true;
        if (++this.#again > LOCK_TRIES) return;
        this.#log("[unlock] MOSS Screen ended while the screen was open: started again");
        void this.#step({ op: "watch" });
      },
    });
    return mine;
  }

  #gone(): void {
    this.#process = undefined;
    this.#opened = false;
    this.#heard?.(undefined);
  }

  #idle(): void {
    clearTimeout(this.#rest);
    if (this.#opened || this.#process === undefined) return;
    this.#rest = setTimeout(() => this.close(), REST_MS);
    (this.#rest as { unref?: () => void }).unref?.();
  }
}

/** The note that this Mac keeps one, for Settings and for an erase: no part of it, and nothing starts to find out. */
export class UnlockNoted {
  readonly #path: string;
  readonly #changed: () => void;
  constructor(mossHome: string, changed: () => void = () => {}) { this.#path = join(mossHome, "rules", "unlock-kept"); this.#changed = changed; }
  #kept: boolean | undefined;
  get kept(): boolean { return (this.#kept ??= existsSync(this.#path)); }
  set(kept: boolean): void {
    if (kept === this.kept) return;
    this.#kept = kept;
    if (kept) { mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 }); writeFileSync(this.#path, "", { mode: 0o600 }); } else rmSync(this.#path, { force: true });
    this.#changed();
  }
}

/** Deletes a kept password where the engine itself is over (an erase). Nothing starts where none is kept. */
export async function forgetUnlockPassword(mossHome: string, start: (io: HelperIo) => HelperProcess | undefined): Promise<void> {
  const noted = new UnlockNoted(mossHome);
  if (!noted.kept) return;
  const opener = new MossScreenOpener({ start, noted: (kept) => noted.set(kept) });
  try { await opener.forget(); } finally { opener.close(); }
}
