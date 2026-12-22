// WHAT RAN SINCE THIS COMPUTER STARTED (lane XC; the security review of the upgrade window): which MOSS engines started
// on this account since the last boot, each on which MOSS home and denying which homes' `scratch/*/home`, and this boot's
// own id. Read by the hard guard (`engine-mounts.ts`): a session-scoped live folder (macOS) is had only when nothing a
// command started could still run under a profile without the denies, and only when every other MOSS home's engine that
// ran since boot denies this home's live folders too.
//   * The boot id: macOS `kern.bootsessionuuid`, Linux `/proc/sys/kernel/random/boot_id`, fresh at every boot (never
//     the wall clock: a clock set forward would pass for a restart).
//   * The records: one file per MOSS home (named by its real path's hash) in the per-user records folder, written at
//     EVERY engine start (each record names its boot too, so one from an earlier boot never counts), its folder 0700
//     and the person's own, never through a link. No bot writes there: every caller's policy denies the folder.
//   * THE FOLDER (condition 20): derived per user from the SYSTEM, never from the environment, so every engine of
//     this account finds the same one whatever `TMPDIR` its launcher gave it (two engines started with different
//     `TMPDIR` values once missed each other's records, and `otherHomesDenyThis` passed vacuously):
//       - macOS: `confstr(_CS_DARWIN_USER_TEMP_DIR)` through FFI (libSystem, no shell, no child): the system's own
//         per-user temp folder (`/private/var/folders/…/T/`), from the account's directory record, which `TMPDIR`
//         does not move; then `moss-engines` in it.
//       - Linux: `/tmp/moss-engines-<uid>` (no environment at all); the ownership, mode and no-link checks below
//         refuse one another account made first.
//     An engine of a TEST (the unit-test preload sets the folder in-process; a child engine of a test carries the test
//     keychain variables, which a release refuses to start under) never uses the system folder: the preload's folder,
//     or one inside its own throwaway MOSS home, and its records then aren't SHARED, so the hard guard refuses session
//     mounts there (`recordsShared`).
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { ffiLib, ffiPtr } from "../platform/ffi";
import { canonicalPath } from "../fence/canonical";
import { pathWithin } from "../fence/fold";
import { isUnitTestProcess } from "../fence/real-home-guard";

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

const CS_DARWIN_USER_TEMP_DIR = 65537;

/** macOS: the system's per-user temp folder, `confstr(_CS_DARWIN_USER_TEMP_DIR)` (no environment involved). */
export function darwinUserTempDir(): string | undefined {
  if (process.platform !== "darwin") return undefined;
  const l = ffiLib("confstr-darwin", "/usr/lib/libSystem.B.dylib", { confstr: { args: ["i32", "ptr", "u64"], returns: "u64" } });
  const call = l?.confstr;
  if (call === undefined) return undefined;
  const buf = new Uint8Array(1024);
  const n = Number(call(CS_DARWIN_USER_TEMP_DIR, ffiPtr(buf), BigInt(buf.length)) as bigint | number);
  if (n <= 1 || n > buf.length) return undefined;
  const s = new TextDecoder().decode(buf.subarray(0, n - 1));
  return s.startsWith("/") ? s : undefined;
}

/** The per-user records folder as the system names it, or undefined where it can't be (then no engine shares it). */
export function systemRecordsDir(os: Os, o: { uid?: number; darwinTemp?: () => string | undefined } = {}): string | undefined {
  if (os === "macos") {
    const t = (o.darwinTemp ?? darwinUserTempDir)();
    if (t === undefined) return undefined;
    let base = t;
    try { base = realpathSync(t); } catch { /* as given */ }
    return join(base, "moss-engines");
  }
  if (os === "linux") {
    const uid = o.uid ?? process.getuid?.();
    return uid === undefined ? undefined : `/tmp/moss-engines-${uid}`;
  }
  return undefined;
}

/** Where the engines a test starts (the test keychain variables: `underTest`) record their starts: the system's per-user
 *  place under its own name, shared by every test engine of this account and read by no engine of the person's. */
export function testRecordsDir(os: Os, o: { uid?: number; darwinTemp?: () => string | undefined } = {}): string | undefined {
  const sys = systemRecordsDir(os, o);
  return sys === undefined ? undefined : `${sys}-test`;
}

let configured: { dir: string; shared: boolean } | undefined;

/** Sets the records folder for this process: the engine's start (the system's, or its test folder) and the unit-test
 *  preload. `shared`: whether it is the folder every engine of this account uses. */
export function setEngineRecordsDir(dir: string, shared: boolean): void {
  configured = { dir, shared };
}

/** The records folder this process uses, and whether it is the shared one. In a unit-test process it must have been set
 *  (the preload does): such a process never reaches the system's folder. */
export function engineRecordsPlace(os: Os, home?: string): { dir: string; shared: boolean } {
  return recordsPlaceFor({ os, ...(home === undefined ? {} : { home }), configured, unitTest: isUnitTestProcess() });
}

/** `engineRecordsPlace`'s rule, its inputs given (rows). */
export function recordsPlaceFor(o: { os: Os; home?: string; configured: { dir: string; shared: boolean } | undefined; unitTest: boolean; system?: (os: Os) => string | undefined }): { dir: string; shared: boolean } {
  const { os, home, configured } = o;
  if (configured !== undefined) return configured;
  if (o.unitTest) throw new Error("a test process refuses the production engine records folder (the preload sets its own)");
  const sys = (o.system ?? systemRecordsDir)(os);
  if (sys !== undefined) return { dir: sys, shared: true };
  // No system folder (Windows, or confstr unreadable): a private one, never shared, so no session mount relies on it.
  let base = home !== undefined ? join(home, "run") : tmpdir();
  try { base = realpathSync(base); } catch { /* as given */ }
  return { dir: join(base, "engine-records"), shared: false };
}

/** Where the records are (every caller's policy denies writes there). */
export function engineRecordsDir(): string {
  return engineRecordsPlace(process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux").dir;
}

/** The MOSS homes every engine denies besides its own, whatever ran: the two profiles' default homes on this account, as
 *  the disk resolves them (the sandbox matches real paths, as does the other-install probe: behind a HOME that is a link,
 *  or a home folder that is itself one, the written spelling is a folder no sandbox ever meets). The person's HOME is
 *  always walked; the homes themselves too (`leaf`, true outside a unit-test process): a unit test never looks at a
 *  default home of this account (it may be an install that is running), so there only the HOME is resolved unless a test
 *  asks for `leaf` on a home of its own. */
export function defaultMossHomes(home: string = homedir(), o: { leaf?: boolean } = {}): string[] {
  const leaf = o.leaf ?? !isUnitTestProcess();
  const resolve = (path: string): string => { try { return canonicalPath(path); } catch { return path; } };
  const person = resolve(home);
  const os: Os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
  // A default home that is a link whose real path is the person's home or a folder above it is no MOSS home: counted as one it would
  // take the person's whole home (every bot's write roots) with it. Its written spelling, the link itself, stays denied (`defaultMossHomeSpellings`).
  return [".moss", ".moss-dev"].map((name) => leaf ? resolve(join(home, name)) : join(person, name)).filter((h) => !pathWithin(person, h, os));
}

/** The same homes in every spelling a caller may compare by: as the disk resolves them, then as written (denies only ever
 *  grow: a pattern in the literal spelling matches nothing the canonical one doesn't, and costs two entries). */
export function defaultMossHomeSpellings(home: string = homedir(), o: { leaf?: boolean } = {}): string[] {
  return [...new Set([...defaultMossHomes(home, o), join(home, ".moss"), join(home, ".moss-dev")])];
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

  /** This engine's start, on `home` (its real path), denying `denies`. Written at every start; a failure is logged by the
   *  caller and leaves the guard saying no. */
  note(home: string, denies: readonly string[]): void {
    if (this.d.boot === undefined) throw new Error("this environment's boot id can't be read");
    const dir = this.#folder(true);
    if (dir === undefined) throw new Error(`${this.d.dir} isn't a private folder of this person's`);
    const file = join(dir, nameOf(home));
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ home, boot: this.d.boot, denies: [...denies] })}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  }
}
