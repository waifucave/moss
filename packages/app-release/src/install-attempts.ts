// What came of the installs an app started: `<home>/update-attempt-<program>`, one line of JSON written just before the app stops for one. The app
// that starts next reads it. On the version it wanted, the install worked and the file goes. Still on the old one, it came to nothing (the app's
// folder can't be written, the installer was stopped, the disk is full): without this record the app downloaded the same update from its cache, found
// the engine idle and restarted itself and the engine for it again, for ever.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** How long after an install that came to nothing the app waits before it tries the same version again by itself: the first time, then each time. */
export const TRY_AGAIN_MS = 60 * 60_000, TRY_AGAIN_LATER_MS = 24 * 60 * 60_000;

/** Why an attempt couldn't be noted: no room on the disk, or what the system said of the app's folder. */
export type Unnoted = { room: true } | { room: false; folder: string; why: string };

export function unnoted(err: unknown, folder: string): Unnoted {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (e?.code === "ENOSPC" || e?.code === "EDQUOT") return { room: true };
  // "EACCES: permission denied, open '…'": the folder is named already.
  return { room: false, folder, why: (typeof e?.message === "string" ? e.message : String(err)).split(", ")[0]!.slice(0, 120) };
}

interface Attempt { from: string; to: string; tries: number; at: number; /** The engine didn't stop, so nothing was installed. */ notBegun?: true }

export class InstallAttempts {
  constructor(private readonly home: string, private readonly program: "moss" | "code", private readonly current: string,
    private readonly log: (line: string) => void = () => {}, private readonly now: () => number = Date.now) {
    const a = this.#read();
    if (a !== undefined && a.from !== current) {
      if (a.to === current) log(`updater: ${current} is installed`);
      try { rmSync(this.#path, { force: true }); } catch { /* it says nothing about this version anyway */ }
    }
  }

  get #path(): string {
    return join(this.home, `update-attempt-${this.program}`);
  }

  #read(): Attempt | undefined {
    try {
      const a = JSON.parse(readFileSync(this.#path, "utf8")) as Partial<Attempt> | null;
      return typeof a?.from === "string" && typeof a.to === "string" && Number.isSafeInteger(a.tries) && a.tries! >= 1 && typeof a.at === "number" ? a as Attempt : undefined;
    } catch {
      return undefined;
    }
  }

  /** What was noted before the last `began`, for `withdrawn`. */
  #before: Attempt | undefined;

  /** Why the last `began` said false. */
  whyNot: Unnoted | undefined;

  /** An install of `version` starts now. False when it couldn't be noted (a disk too full for one line): the next start wouldn't know of it, so the
   *  app doesn't install by itself then. Never throws. */
  began(version: string): boolean {
    this.#before = this.#read();
    return this.#write({ from: this.current, to: version, tries: this.failed(version) + 1, at: this.now() });
  }

  /** The one that just began was called off before anything stopped for it: as if it hadn't been. */
  withdrawn(): void {
    if (this.#before !== undefined) { this.#write(this.#before); return; }
    try { rmSync(this.#path, { force: true }); } catch { /* it counts as a try then */ }
  }

  /** The one that just began never came to its install. */
  notBegun(version: string): void {
    const a = this.#read();
    if (a !== undefined && a.from === this.current && a.to === version) this.#write({ ...a, notBegun: true });
  }

  /** Whether the last install of `version` was started and came to nothing: what the person is told. */
  cameToNothing(version: string): boolean {
    return this.failed(version) > 0 && this.#read()?.notBegun !== true;
  }

  #write(attempt: Attempt): boolean {
    const text = `${JSON.stringify(attempt)}\n`;
    try {
      mkdirSync(this.home, { recursive: true });
      writeFileSync(`${this.#path}.tmp`, text, { mode: 0o600 });
      renameSync(`${this.#path}.tmp`, this.#path);
      return true;
    } catch (err) {
      try { rmSync(`${this.#path}.tmp`, { force: true }); } catch { /* nothing was written */ }
      this.whyNot = unnoted(err, this.home);
      this.log(`updater: the attempt wasn't noted: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /** How many installs of `version` this version started and is still here after. */
  failed(version: string): number {
    const a = this.#read();
    return a !== undefined && a.from === this.current && a.to === version ? a.tries : 0;
  }

  /** Whether the app may start installing `version` without being asked: `free` tries at once, then one after an hour, then one a day. */
  mayTry(version: string, free = 1): boolean {
    const tries = this.failed(version);
    if (tries < free) return true;
    const since = this.now() - this.#read()!.at;
    return since < 0 || since >= (tries === free ? TRY_AGAIN_MS : TRY_AGAIN_LATER_MS);
  }
}
