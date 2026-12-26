// Every test process gets a throwaway home, and the real one is guarded. Imported by every package's test preload,
// first or right after ./per-process-tmp (which it imports itself, so the home lands in this process's temp root).
//
// 1. The home this process started with (`os.homedir()`, read here before anything changes HOME) is kept as `realHomeAtStart`.
// 2. Under a test (`underTest()`, src/auth/test-isolation.ts), HOME is pointed at a fresh
//    folder in this process's temp root, before any other module reads it, and `os.homedir()` / `os.userInfo().homedir`
//    answer it. From here on that folder is the home in every test, and in every child spawned with
//    `env: { ...process.env, … }`.
// 3. The file-system guard (./real-home-fs-guard.ts) watches the REAL home's app folders (`.moss*`, `.claude*`
//    and the homes of the installs MOSS was renamed from). Its homes (`homesToGuard`): the ACCOUNT's home from the password
//    database, always, whenever it is known; and the home the process started with when that is the account's home (or when the
//    account's is unknown). A run that STARTED with HOME already a throwaway folder (a lane, Beta) started in a home somebody had
//    redirected: that folder is not guarded, and looking into it is as free as into any folder. A call that still reaches one another way (`os.userInfo()` read earlier, a path written
//    out, a variable copied before the switch) fails the test that made it, or the file for a call outside any test.
//    `MOSS_TEST_REAL_HOME_GUARD=off` leaves the guard out (to measure what it costs); the throwaway home stays.
// 4. The PATH loses its entries inside those folders (`~/.claude`, `~/.moss`, and with them `~/.codex`): the engine resolves every folder on
//    the PATH, so a shell that has one there (each that Claude Code starts has) would stop tests that have nothing to do with it.
//
// Windows: not covered by M19; Windows test runs happen on CI's throwaway machines. There this file changes nothing (no
// throwaway home, no guard), as before it existed, for two reasons: `SHGetKnownFolderPath` (the known folders, such as
// Local AppData) reads the profile from the environment's USERPROFILE, so a redirected profile has no known folders; and
// the redirected home sits inside %TEMP%, which the Windows fence grants as temp, so the fence's suites lose the home
// they test.
//
// Known limits, as ./per-process-tmp.ts states for TMPDIR: `Bun.spawn`/`Bun.spawnSync` with NO `env` option hand the
// child the environment the process STARTED with, so such a child keeps the real HOME; and the guard is in this
// process only (not in a child, a Worker, or a daemon a test spawns).
import "./per-process-tmp";
import { mkdtempSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, normalize } from "node:path";
import { afterAll, afterEach, mock } from "bun:test";
import { createRequire } from "node:module";
import { underTest } from "../src/auth/test-isolation";
import { accountHomeFolders } from "../src/fence/real-home-guard";
import { describeRefusals, guardedHomes, homesToGuard, guardStillWrapped, installRealHomeFsGuard, refusedClass, takeRefusals } from "./real-home-fs-guard";

const require = createRequire(import.meta.url);

/** The home this process started with, before the switch below. */
export const realHomeAtStart: string = homedir();

/** Whether this system gets the throwaway home and the guard: macOS and Linux, not Windows (above). */
export const throwawayHomeCovered: boolean = process.platform !== "win32";

/** The throwaway home this process's tests see as `os.homedir()` (undefined when this process is not under a test, or on
 *  Windows). */
export let throwawayHome: string | undefined;

if (!throwawayHomeCovered) {
  // Windows: nothing here (see the head of this file).
} else if (underTest()) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "moss-test-home-"));
  throwawayHome = home;
  process.env.HOME = home;
  // Bun's `os.homedir()` and `os.userInfo().homedir` follow HOME only as the process STARTED (measured on 1.4.4: a later
  // `process.env.HOME` write changes neither), so both are answered here: the CommonJS `os` object is changed in place and
  // `node:os` / `os` are mocked to it (what ESM imports see, as ./real-home-fs-guard.ts does for `fs`).
  const os = require("node:os") as Record<string, unknown>;
  const userInfo = os.userInfo as (o?: unknown) => Record<string, unknown>;
  os.homedir = () => home;
  os.userInfo = (o?: unknown) => ({ ...userInfo(o), homedir: home });
  const osModule = () => ({ ...os, default: os });
  void mock.module("node:os", osModule);
  void mock.module("os", osModule);
} else {
  process.stderr.write("throwaway-home: this process is not marked as a test (NODE_ENV is not \"test\" and no test keychain variable is set), so HOME is left as it is; the real-home guard still runs\n");
}

/** A PATH without its entries in the real home's app folders: what the guard refuses, and Codex's folder. The others stay, in their order. */
export function pathForTests(path: string): string {
  const inCodex = (e: string): boolean => guardedHomes().some((h) => `${normalize(e).toLowerCase()}/`.startsWith(`${h.toLowerCase()}/.codex/`));
  return path.split(delimiter).filter((e) => refusedClass(e) === undefined && !inCodex(e)).join(delimiter);
}

export const realHomeFsGuardOn = throwawayHomeCovered && process.env.MOSS_TEST_REAL_HOME_GUARD !== "off";

if (realHomeFsGuardOn) {
  installRealHomeFsGuard(homesToGuard(realHomeAtStart, accountHomeFolders()));
  if (process.env.PATH !== undefined) process.env.PATH = pathForTests(process.env.PATH);
  // A refused call fails the test that made it, or the file for one made outside a test, even where the caller swallowed the refusal.
  // And the guard must still be in place at each file's end (a later mock of `node:fs` would drop it).
  try {
    afterEach(() => {
      const r = takeRefusals();
      if (r.length > 0) throw new Error(describeRefusals(r));
    });
    afterAll(async () => {
      const r = takeRefusals();
      if (r.length > 0) throw new Error(describeRefusals(r));
      const esm = await import("node:fs");
      if (!guardStillWrapped({ statSync: esm.statSync, realpathSync: esm.realpathSync })) throw new Error("the real-home file-system guard is no longer in place: something in this file mocked node:fs over it");
    });
  } catch { /* loaded outside the test runner (a compiled fixture child): no hooks */ }
}
