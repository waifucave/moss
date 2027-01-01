// iOS repeats a key that stays down: after about 0.4 s, then ten times a second. baguette holds a key for 0.1 s, but on a Mac that stalls the simulator sees
// its release much later, and one Cmd+V then pastes two, four, ten times. Backspace, the arrows, a space and a full stop repeat too; letters and digits don't
// (measured on GitHub's Mac, iOS 26.5, each key held for 1.5 s).
// So nothing repeats while MOSS presses the keys: the simulator's own setting (Settings, Accessibility, Keyboards, Key Repeat) is off for that time and a
// little longer, then as it was. iOS reads it at each press, so a running app needs no restart.
// A simulator can be stopped by others, and MOSS can end, before the setting is back: what is owed is kept in a file and paid when it runs again.
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { XCRUN } from "../shared/protocol";

const DOMAIN = ["com.apple.Accessibility", "KeyRepeatEnabled"] as const;
const SET_MS = 30_000;
/** It stands before a shutdown and before the plugin's own end; what takes longer stays owed. */
const BACK_MS = 10_000;
/** After the last key: a simulator that stalls may still be behind with it. */
export const REST_MS = 30_000;
/** How soon what couldn't be put back is tried again. */
const AGAIN_MS = 60_000;

/** Whether typing this presses a key that can repeat. */
export const repeats = (text: string): boolean => /[^A-Za-z0-9]/.test(text);

type Run = (program: string, args: readonly string[], opts: { timeoutMs: number }) => Promise<{ code: number | null; stdout: string; stderr: string }>;
/** As it was before MOSS; `unset` when nobody had ever set it. */
type Was = "on" | "unset";

export class KeyRepeat {
  /** The simulators it is off on for MOSS, or is being turned off. */
  readonly #off = new Map<string, Promise<void>>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** What is being put back: turning it off begins after that. */
  readonly #ending = new Map<string, Promise<void>>();
  readonly #tried = new Map<string, number>();
  readonly #owed = new Map<string, Was>();
  readonly #file: string | undefined;
  #saving: Promise<void> = Promise.resolve();

  constructor(private readonly run: Run, private readonly folder?: string, private readonly restMs = REST_MS) {
    if (folder === undefined) return;
    this.#file = join(folder, "key-repeat.json");
    try {
      for (const [udid, was] of Object.entries(JSON.parse(readFileSync(this.#file, "utf8")) as Record<string, unknown>)) if (was === "on" || was === "unset") this.#owed.set(udid, was);
    } catch { /* nothing is owed */ }
  }

  #defaults(udid: string, args: readonly string[], timeoutMs: number) { return this.run(XCRUN, ["simctl", "spawn", udid, "defaults", ...args], { timeoutMs }); }

  #save(): Promise<void> {
    const file = this.#file;
    if (file === undefined) return Promise.resolve();
    return this.#saving = this.#saving.then(async () => {
      try {
        await mkdir(this.folder!, { recursive: true });
        await writeFile(`${file}.new`, JSON.stringify(Object.fromEntries(this.#owed)));
        await rename(`${file}.new`, file);
      } catch { /* it is still known here */ }
    });
  }

  /** Before keys. Rejects when the simulator didn't take it; the next call tries again. Each call is followed by one of `rest`. */
  async off(udid: string): Promise<void> {
    clearTimeout(this.#timers.get(udid));
    let off = this.#off.get(udid);
    if (off === undefined) this.#off.set(udid, off = this.#begin(udid));
    try { await off; } catch (err) {
      if (this.#off.get(udid) === off) this.#off.delete(udid);
      throw err;
    }
  }

  async #begin(udid: string): Promise<void> {
    await this.#ending.get(udid);
    if (!this.#owed.has(udid)) {
      // Ends with 1 when nobody has set it.
      const read = await this.#defaults(udid, ["read", ...DOMAIN], SET_MS);
      if (read.code === null) throw new Error("the simulator took too long");
      // The person's own choice: nothing to change and nothing to put back.
      if (read.code === 0 && read.stdout.trim() === "0") return;
      this.#owed.set(udid, read.code === 0 ? "on" : "unset");
      await this.#save();
    }
    const set = await this.#defaults(udid, ["write", ...DOMAIN, "-bool", "false"], SET_MS);
    if (set.code !== 0) throw new Error(set.code === null ? "the simulator took too long" : set.stderr.trim() || `exit ${set.code}`);
  }

  /** The keys are pressed: unless more come, it is put back in a while. */
  rest(udid: string): void {
    clearTimeout(this.#timers.get(udid));
    const timer = setTimeout(() => void this.back(udid), this.restMs);
    timer.unref?.();
    this.#timers.set(udid, timer);
  }

  /** As it was, now: a session ended, or the simulator is about to be stopped. */
  async back(udid: string): Promise<void> {
    clearTimeout(this.#timers.get(udid));
    this.#timers.delete(udid);
    for (let end; (end = this.#ending.get(udid)) !== undefined;) await end;
    const off = this.#off.get(udid);
    this.#off.delete(udid);
    if (off === undefined && !this.#owed.has(udid)) return;
    const end = (async () => {
      await off?.catch(() => undefined);
      const was = this.#owed.get(udid);
      if (was === undefined) return;
      this.#tried.set(udid, Date.now());
      const r = await this.#defaults(udid, was === "unset" ? ["delete", ...DOMAIN] : ["write", ...DOMAIN, "-bool", "true"], BACK_MS).catch(() => undefined);
      // An erased simulator has none to delete.
      if (r?.code !== 0 && !(was === "unset" && /not found|does not exist/i.test(r?.stderr ?? ""))) return;
      this.#owed.delete(udid);
      await this.#save();
    })();
    this.#ending.set(udid, end);
    try { await end; } finally { this.#ending.delete(udid); }
  }

  /** These run: one that is owed from before is put back. */
  running(udids: readonly string[]): void {
    for (const udid of udids) if (this.#owed.has(udid) && !this.#off.has(udid) && Date.now() - (this.#tried.get(udid) ?? 0) >= AGAIN_MS) void this.back(udid);
  }

  /** It stopped: nothing can be put back until it runs again. */
  gone(udid: string): void {
    clearTimeout(this.#timers.get(udid));
    this.#timers.delete(udid);
    this.#off.delete(udid);
    this.#tried.delete(udid);
  }

  /** At the plugin's end: everything, now. */
  async stop(): Promise<void> {
    await Promise.all([...this.#off.keys()].map((udid) => this.back(udid)));
    await Promise.all(this.#ending.values());
  }
}
