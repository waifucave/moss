import { existsSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { MossProfile } from "./profile";
import { SDK_PERSISTENT_ENTRIES, sdkHomeFor } from "./agent/paths";
import { assertNotOtherInstallHome } from "./other-installs";
import { resolveEndpoint } from "./platform/transport";
import { bootstrapHomeWin, bootstrapHomeWinLater } from "./fence/win-home-registry";
import { cutSaveNotes, finishCutSaves, finishCutSavesLater, removeCutSaves } from "./sessions/atomic-file";

export interface MossDirs {
  home: string;
  sessionsDir: string;
  runDir: string;
  logsDir: string;
  socketPath: string;
  lockPath: string;
  settingsPath: string;
  runtimesDir: string;
  runtimeStatePath: string;
}

/**
 * The MOSS home: `MOSS_HOME`, else `~/.moss`. Never another install's home: this throws
 * `OtherInstallHomeRefused` for one, by real path (`other-installs.ts`), so every caller is covered — the daemon,
 * and the CLI's commands that write without one (`mcp`, `plugin`, `output-style`, `workflow`, settings).
 */
export function resolveMossHome(): string {
  const home = process.env.MOSS_HOME ?? join(homedir(), ".moss");
  assertNotOtherInstallHome(home);
  return home;
}

/**
 * P9c-15 (Migration B safety ruling): true iff `home` resolves — `path.resolve`, NOT a realpath
 * symlink-following stat, so a symlinked home still counts as itself — to the profile's OWN
 * default home (`~/.moss` dist, `~/.moss-dev` dev), regardless of whether `home` arrived via
 * an explicit `opts.home`, `MOSS_HOME`, or `resolveMossHome()`'s own default. This is the ONE
 * gate Migration B's auto-migration boot hook checks IN ADDITION TO pristine-ness: a temp home, a
 * custom `MOSS_HOME`, or a CI/gate home must NEVER auto-migrate, no matter how the daemon got
 * there — `moss migrate --from <legacyHome>` stays the one explicit door for any of those.
 *
 * `homedirFn` defaults to the real `os.homedir()` (every production call site). A caller may pass a
 * fake for a pure, hermetic unit test of this predicate alone — never to make the REAL boot hook
 * skip its own real-homedir check; `daemon.ts`'s production wiring never overrides it either.
 */
export function isDefaultMossHome(home: string, profile: MossProfile, homedirFn: () => string = homedir): boolean {
  const defaultHome = join(homedirFn(), profile === "dev" ? ".moss-dev" : ".moss");
  return resolve(home) === resolve(defaultHome);
}

// WS-21 (spec §8 bootstrap): `skills/self`, `agents`, `plugins`, `hooks` and
// `runtimes/official-agent-spool` are no longer created — the first four live in `sdk/` now (or retired),
// and the official leg's config dir is the router's per-run folder. A fresh home is therefore never in
// the old layout (Migration C's definition: real `projects/` or `skills/` content).
//
// `runtimes/backups` is NOT the checkpoint dir: it is `runtime-state.db`'s own backup directory
// (`runtime-state/db.ts`'s `backup()`), unrelated to the runtimes' file checkpoints.
const SUBDIRS = ["sessions", "memory", "logs", "run", "runtimes", "runtimes/backups", "runtimes/handoff-leases"];

/**
 * WS-21: the shared runtime home. `sdk/` itself is 0700 (it holds `.moss.json`, whose MCP entries
 * can carry headers); `sdk/projects` and claude's persistent set are pre-created so every run folder
 * can link them (spec §3.3). Created on every build: on one whose router does not apply run homes yet,
 * the runtime-facing directories stay at `<home>` (`storeHomeFor`), and these stay empty.
 *
 * No compatibility link is planted at `<home>/projects` (or anywhere): the agent SDK's store refuses a
 * symlink at that level on every append, so a link there would break every child still writing the
 * old path. Links are Migration C's, left only after it has moved the data on a run-home build.
 */
function bootstrapSdkHome(home: string): void {
  const sdk = sdkHomeFor(home);
  mkdirSync(sdk, { recursive: true, mode: 0o700 });
  chmodSync(sdk, 0o700);
  mkdirSync(join(sdk, "projects"), { recursive: true });
  for (const entry of SDK_PERSISTENT_ENTRIES) mkdirSync(join(sdk, entry), { recursive: true });
}

export function bootstrapMossDir(home: string = resolveMossHome()): MossDirs {
  // Windows (rule 8d's guard, fence/win-home-registry.ts): the home is named in this user's list of MOSS homes BEFORE its folder
  // is made, so another engine's refresh never grants it whole; then its `run` folder and secrets files keep lists of their own.
  if (process.platform === "win32") bootstrapHomeWin(home, "before");
  makeFolders(home);
  if (process.platform === "win32") bootstrapHomeWin(home, "after");
  return finishDirs(home);
}
/** The engine's: the same in the same order, its main thread free while Windows locks the folders; it goes on only once they are. */
export async function bootstrapMossDirLater(home: string = resolveMossHome()): Promise<MossDirs> {
  if (process.platform === "win32") await bootstrapHomeWinLater(home, "before");
  makeFolders(home);
  if (process.platform === "win32") await bootstrapHomeWinLater(home, "after");
  const dirs = finishDirs(home);
  // Not waited for: a project on a network drive that is gone must not hold the start. A save of a project's file finishes that
  // file's own note first all the same.
  void finishCutSavesLater(cutSaveNotes(home)).catch((err: unknown) => console.error(`[moss-dir] cut saves weren't finished (${(err as NodeJS.ErrnoException).code ?? "error"})`));
  return dirs;
}

function makeFolders(home: string): void {
  mkdirSync(home, { recursive: true });
  for (const d of SUBDIRS) mkdirSync(join(home, d), { recursive: true });
  chmodSync(join(home, "run"), 0o700);
}

function finishDirs(home: string): MossDirs {
  bootstrapSdkHome(home);

  const settingsPath = join(home, "settings.json");
  // Saves of the home's own files that a stop or a power cut left part way. A project's are finished by the engine's start
  // (`bootstrapMossDirLater`), off its main thread and without holding the start.
  finishCutSaves(home);
  removeCutSaves(settingsPath);
  if (!existsSync(settingsPath)) {
    writeFileSync(settingsPath, JSON.stringify({ schemaVersion: 1 }, null, 2) + "\n");
    chmodSync(settingsPath, 0o600);
  }

  return {
    home,
    sessionsDir: join(home, "sessions"),
    runDir: join(home, "run"),
    logsDir: join(home, "logs"),
    // The IPC endpoint per OS (spec §3.1): a Unix socket file on macOS/Linux, a named pipe on
    // Windows. On macOS/Linux this is byte-identical to the previous `<run>/core.sock`.
    socketPath: resolveEndpoint(join(home, "run")).path,
    lockPath: join(home, "run", "core.lock"),
    settingsPath,
    runtimesDir: join(home, "runtimes"),
    runtimeStatePath: join(home, "runtimes", "runtime-state.db"),
  };
}
