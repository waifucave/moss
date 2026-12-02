// WHAT RAN SINCE THIS COMPUTER STARTED (lane XC; the security review of the upgrade window): which MOSS engines started
// on this account since the last boot, each on which MOSS home and denying which homes' `scratch/*/home`, and this boot's
// own id. Read by the hard guard (`engine-mounts.ts`): a session-scoped live folder (macOS) is had only when nothing a
// command started could still run under a profile without the denies, and only when every other MOSS home's engine that
// ran since boot denies this home's live folders too.
//   * The boot id: macOS `kern.bootsessionuuid`, Linux `/proc/sys/kernel/random/boot_id`, fresh at every boot (never
//     the wall clock: a clock set forward would pass for a restart).
//   * The records: one file per MOSS home (named by its real path's hash) in `<per-user temp>/moss-engines/` (macOS's
//     `/private/var/folders/…/T`, cleared at restart; each record names its boot too, so one from an earlier boot
//     never counts), written at EVERY engine start, its folder 0700 and the person's own, never through a link. No
//     bot writes there: a command's write roots are the user's home and `/tmp` (`fence.ts`'s `allowWrite`, the agent
//     runtime's own temp base), and every caller's policy denies the folder besides (`engineRecordsDir`).
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Os } from "@waifucave/moss-protocol";

/** This boot's id, or undefined where it can't be read (then nothing counts as "since a restart"). */
export function currentBootId(os: Os): string | undefined {
  try {
    if (os === "macos") {
      const r = spawnSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8", timeout: 5000 });
      const id = (r.stdout ?? "").trim();
      return /^[0-9A-Fa-f-]{36}$/.test(id) ? id.toUpperCase() : undefined;
    }
    if (os === "linux") {
      const id = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      return /^[0-9a-f-]{36}$/.test(id) ? id : undefined;
    }
  } catch { /* unreadable: undefined */ }
  return undefined;
}

/** Where the records are: the per-user temp folder's `moss-engines` (its real path). */
export function engineRecordsDir(): string {
  let base = tmpdir();
  try { base = realpathSync(base); } catch { /* as given */ }
  return join(base, "moss-engines");
}

/** The MOSS homes every engine denies besides its own, whatever ran: the two profiles' default homes on this account. */
export function defaultMossHomes(home: string = homedir()): string[] {
  return [join(home, ".moss"), join(home, ".moss-dev")];
}

export interface EngineRecord {
  /** The MOSS home's real path. */
  home: string;
  boot: string;
  /** The MOSS homes whose scratch folders' `home/` this engine's profiles deny (its own among them). */
  denies: string[];
}

export interface EngineRecordsDeps {
  dir: string;
  boot: string | undefined;
  uid?: number;
}

const nameOf = (home: string) => `${createHash("sha256").update(home).digest("hex").slice(0, 32)}.json`;

/** The records, read and written by the engine alone. Any fault reading them reads as "unknown", which the guard
 *  takes as no. */
export class EngineRecords {
  constructor(private readonly d: EngineRecordsDeps) {}

  /** The folder, checked: a real folder (no link), the person's own, 0700. Undefined when it isn't (nothing is trusted). */
  #folder(make: boolean): string | undefined {
    try {
      if (make) mkdirSync(this.d.dir, { recursive: true, mode: 0o700 });
      const st = lstatSync(this.d.dir);
      if (!st.isDirectory() || st.isSymbolicLink()) return undefined;
      if (this.d.uid !== undefined && st.uid !== this.d.uid) return undefined;
      // POSIX (a uid given): the person's alone. Windows has no mode bits here (and no session mount).
      if (this.d.uid !== undefined && (st.mode & 0o077) !== 0) return undefined;
      return this.d.dir;
    } catch { return undefined; }
  }

  /** This boot's records, or undefined when they can't be read soundly (no boot id, the folder not as made). */
  thisBoot(): EngineRecord[] | undefined {
    if (this.d.boot === undefined) return undefined;
    return this.#read(false);
  }

  /** Every home any record names, of this boot or an earlier one (a temp folder a restart didn't clear): the homes to
   *  look for a running engine at. Empty when none can be read. */
  everyHome(): string[] {
    return [...new Set((this.#read(true) ?? []).map((r) => r.home))];
  }

  #read(anyBoot: boolean): EngineRecord[] | undefined {
    const dir = this.#folder(false);
    if (dir === undefined) {
      // No folder yet: nothing started this boot (a fresh temp folder after restart).
      try { lstatSync(this.d.dir); return undefined; } catch { return []; }
    }
    const out: EngineRecord[] = [];
    let names: string[];
    try { names = readdirSync(dir); } catch { return undefined; }
    for (const n of names) {
      if (!/^[0-9a-f]{32}\.json$/.test(n)) continue;
      try {
        const st = lstatSync(join(dir, n));
        if (!st.isFile() || st.size > 64 * 1024) continue;
        const r = JSON.parse(readFileSync(join(dir, n), "utf8")) as Partial<EngineRecord>;
        if (typeof r.home !== "string" || typeof r.boot !== "string" || !Array.isArray(r.denies) || !r.denies.every((x) => typeof x === "string")) continue;
        if ((!anyBoot && r.boot !== this.d.boot) || nameOf(r.home) !== n) continue;
        out.push({ home: r.home, boot: r.boot, denies: r.denies });
      } catch { /* unreadable: skipped */ }
    }
    return out;
  }

  /** Whether an engine ran on `home` (its real path) since boot; true when that can't be known. */
  ranSinceBoot(home: string): boolean {
    const rs = this.thisBoot();
    return rs === undefined || rs.some((r) => r.home === home);
  }

  /** This engine's start, on `home` (its real path), denying `denies`. Written at every start; a failure is logged by the
   *  caller and leaves the guard saying no. */
  note(home: string, denies: readonly string[]): void {
    if (this.d.boot === undefined) throw new Error("this computer's boot id can't be read");
    const dir = this.#folder(true);
    if (dir === undefined) throw new Error(`${this.d.dir} isn't a private folder of this person's`);
    const file = join(dir, nameOf(home));
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ home, boot: this.d.boot, denies: [...denies] })}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  }
}
