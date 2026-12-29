// `moss migrate` (P9c Task M step 8) — thin on purpose, same precedent as `agents-cli.ts`'s own
// header: `main.ts`'s argv switch can't be driven by a unit test, so everything provable lives here
// and `main.ts`'s `case "migrate"` stays a thin wrapper over real deps.
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  MigrationCRefused,
  MigrationRefused,
  convertLegacyPluginsForMigration,
  downgradeRuntimeStateToV6,
  downgradeCoworkRuntimeStateToV7,
  CoworkDowngradeRefused,
  isOldLayout,
  isPristineHome,
  linkedRouterSupportsRunHome,
  migrationCManifestPath,
  migrationCState,
  planMigrationC,
  rollbackMigrationC,
  runMigrationC,
  type MigrationCManifest,
  manifestFileState,
  manifestPath,
  planMigrationB,
  resumeMigrationB,
  rollbackMigrationB,
  runMigrationB,
  type MigrationManifest,
  type SecretStore,
  LEGACY_IMPORTS_OFF,
  legacyImportOn,
  type LegacyImport,
} from "@waifucave/moss-core";
import type { MossProfile } from "@waifucave/moss-core";
import { t, usage } from "../words";

export interface MigrateCommandDeps {
  home: string;
  profile: MossProfile;
  /** `process.argv.slice(3)` — everything after `moss migrate`. */
  argv: string[];
  /** The CURRENT (destination) Keychain store — real `KeychainSecretStore` in production. */
  secretsTo: SecretStore;
  /** The LEGACY (source) Keychain store — real `LegacyKeychainSecretStore` in production. */
  legacySecrets: SecretStore;
  isDaemonLockHeld: (home: string) => boolean;
  log: (line: string) => void;
  error: (line: string) => void;
  /** Skipped entirely when `--yes` is present. */
  confirm: (prompt: string) => Promise<boolean>;
  /** WS-21 review I8: whether this build's router applies run homes (`linkedRouterSupportsRunHome`, the
   *  boot hook's own condition). Injectable for tests; absent reads the linked router. */
  routerSupportsRunHome?: () => boolean;
  /** M-M0: which legacy imports this run may perform. Absent: the code's own switches
   *  (`migration/legacy-imports.ts`, all off), so `--resume` and a fresh Migration B refuse. A test passes
   *  `{ home: true }` together with its own throwaway legacy home and stores. */
  legacyImports?: Partial<Record<LegacyImport, boolean>>;
}

/** Whether this run may import from a legacy home (Migration B and its resume). */
function homeImportOn(deps: MigrateCommandDeps): boolean {
  return deps.legacyImports?.home ?? legacyImportOn("home");
}

function statusLine(name: string, statuses: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const s of statuses) counts.set(s, (counts.get(s) ?? 0) + 1);
  const parts = [...counts.entries()].map(([status, n]) => `${n} ${status}`).join(", ");
  return `  ${name}: ${statuses.length}${parts ? ` (${parts})` : ""}`;
}

function printManifestSummary(manifest: MigrationManifest, log: (line: string) => void): void {
  const finished = manifest.finishedAt ? ` finished ${manifest.finishedAt}` : "";
  // Review Minor: names BOTH ends of the copy — the destination home the manifest lives under,
  // not just where it came from. `--status` (and every other command that calls this) all show it.
  log(`migration: ${manifest.status}${finished} — from ${manifest.legacyHome} into ${manifest.home}`);
  log(statusLine("files", manifest.entries.map((e) => e.status)));
  log(statusLine("keychain", manifest.keychain.map((k) => k.status)));
}

function printMigrationCSummary(m: MigrationCManifest, log: (line: string) => void): void {
  const finished = m.finishedAt ? ` finished ${m.finishedAt}` : "";
  log(`migration C: ${m.status}${finished} — ${m.home}`);
  log(`  steps: ${m.steps.map((s) => `${s.step}${s.status === "skipped" ? " (skipped)" : ""}`).join(", ") || "none yet"}`);
  if (m.moved.length > 0) log(`  moved into sdk/: ${m.moved.map((mv) => mv.from).join(", ")} (links left at the old paths)`);
  if (m.reconciled.length > 0) log(`  reconciled: ${m.reconciled.map((r) => `${r.root} (${r.outcome})`).join(", ")}`);
  if (m.archived.length > 0) log(`  archived under ${m.archiveDir}: ${m.archived.length} item(s)`);
  if (m.status === "phase1-complete") log("  the legacy official working copies are reconciled — and the migration finished — at the next daemon boot");
  if (m.status === "rolling-back") log("  a rollback was interrupted — run `moss migrate --sdk-home --rollback` to finish it");
}

/**
 * WS-21 (spec §8): `moss migrate --sdk-home [--home <dir>] [--resume | --rollback | --status]`.
 *
 * The CLI has no router, so it runs Migration C's PHASE 1 (and phase 2 when there is no official
 * working copy to reconcile); a home left `phase1-complete` finishes at the next daemon boot on a build
 * whose router can reconcile. The daemon must be stopped: only the lock keeps a live daemon from having
 * `projects/` renamed under it.
 */
async function runMigrateSdkHome(deps: MigrateCommandDeps, yes: boolean): Promise<number> {
  const homeIdx = deps.argv.indexOf("--home");
  const home = homeIdx === -1 ? deps.home : deps.argv[homeIdx + 1];
  if (!home) {
    deps.error(`moss migrate --sdk-home: ${t("cli.migrate.homePath")}`);
    return 1;
  }
  if (deps.argv.includes("--status")) {
    const state = migrationCState(home);
    if (state.kind === "absent") deps.log(isOldLayout(home) ? `migration C: needed (${home} is in the old layout)` : `migration C: none (${home} is not in the old layout)`);
    else if (state.kind === "unreadable") deps.log(`migration C: unreadable — ${migrationCManifestPath(home)} does not parse`);
    else printMigrationCSummary(state.manifest, deps.log);
    return 0;
  }
  if (deps.isDaemonLockHeld(home)) {
    deps.error(`moss migrate --sdk-home: ${t("cli.migrate.running")}`);
    return 1;
  }
  const supported = (deps.routerSupportsRunHome ?? linkedRouterSupportsRunHome)();
  // Review I8: only a build that can RUN a migrated home may make one — the boot hook's own condition.
  // `--status` (above) and `--rollback` (the way back to an older build) are always allowed.
  if (!supported && !deps.argv.includes("--rollback")) {
    deps.error(`moss migrate --sdk-home: ${t("cli.migrate.cantRun")}`);
    return 1;
  }
  const migrationDeps = { log: deps.log, reconcileAvailable: supported, convertLegacyPlugins: convertLegacyPluginsForMigration };
  try {
    if (deps.argv.includes("--rollback")) {
      if (migrationCState(home).kind === "absent") {
        // Review I3: no Migration C to undo, but this build still left the store at schema v7, which an
        // older build refuses — step it back so a downgrade works.
        const schema = downgradeRuntimeStateToV6(home);
        deps.log(schema === "not-needed"
          ? `moss migrate --sdk-home --rollback: nothing to roll back in ${home}`
          : `moss migrate --sdk-home --rollback: no Migration C in ${home}; runtime-state.db stepped back to schema v6 for an older build`);
        return 0;
      }
      if (!yes && !(await deps.confirm(t("cli.migrate.askBackC", { home })))) {
        deps.log(t("cli.migrate.aborted"));
        return 1;
      }
      printMigrationCSummary(await rollbackMigrationC(home, { log: deps.log }), deps.log);
      return 0;
    }
    if (deps.argv.includes("--resume")) {
      const state = migrationCState(home);
      if (state.kind === "parsed" && state.manifest.status === "rolling-back") {
        // R.3 I-5: only the rollback goes on from a half-rolled-back home.
        deps.error(`moss migrate --sdk-home --resume: ${t("cli.migrate.backInterrupted", { home })}`);
        return 1;
      }
      if (state.kind !== "parsed" || (state.manifest.status !== "in-progress" && state.manifest.status !== "phase1-complete")) {
        deps.error(`moss migrate --sdk-home --resume: ${t("cli.migrate.noResume", { home })}`);
        return 1;
      }
      if (!yes && !(await deps.confirm(t("cli.migrate.askResumeC", { home })))) {
        deps.log(t("cli.migrate.aborted"));
        return 1;
      }
      printMigrationCSummary(await runMigrationC(home, migrationDeps), deps.log);
      return 0;
    }
    const plan = await planMigrationC(home, migrationDeps);
    if (!plan.needed) {
      deps.log(`moss migrate --sdk-home: ${t("cli.migrate.noneC", { home })}`);
      return 0;
    }
    if (plan.refusal !== undefined) {
      deps.error(`moss migrate --sdk-home: ${t("cli.migrate.refused", { reason: plan.refusal })}`);
      return 1;
    }
    if (!yes && !(await deps.confirm(t("cli.migrate.askC", { home, to: join(home, "sdk") })))) {
      deps.log(t("cli.migrate.aborted"));
      return 1;
    }
    printMigrationCSummary(await runMigrationC(home, migrationDeps), deps.log);
    return 0;
  } catch (err) {
    if (err instanceof MigrationCRefused || err instanceof CoworkDowngradeRefused) {
      deps.error(`moss migrate --sdk-home: ${err.message}`);
      return 1;
    }
    throw err;
  }
}

const MIGRATE_FLAGS = new Set(["--from", "--home", "--status", "--resume", "--rollback", "--yes", "--sdk-home", "--cowork-schema"]);

/** Returns a process exit code (0 success, 1 refusal) — `main.ts`'s wrapper calls `process.exit`. */
export async function runMigrateCommand(deps: MigrateCommandDeps): Promise<number> {
  // A misspelled flag is refused before anything runs: passed over, it would leave another of these commands to run in its place.
  const stray = deps.argv.find((a, i) => !MIGRATE_FLAGS.has(a) && !["--from", "--home"].includes(deps.argv[i - 1] ?? ""));
  if (stray !== undefined) { deps.error(`moss migrate: ${t("cli.unknownOption", { flag: stray })}`); return 1; }
  const yes = deps.argv.includes("--yes");
  if (deps.argv.includes("--cowork-schema")) {
    if (!deps.argv.includes("--rollback") || deps.argv.includes("--sdk-home") || deps.argv.includes("--resume") || deps.argv.includes("--status")) {
      deps.error(usage("moss migrate --cowork-schema --rollback [--home <dir>] [--yes]")); return 1;
    }
    const index = deps.argv.indexOf("--home"), home = index < 0 ? deps.home : deps.argv[index + 1];
    if (!home || home.startsWith("--")) { deps.error(`moss migrate --cowork-schema: ${t("cli.migrate.homePath")}`); return 1; }
    if (deps.isDaemonLockHeld(home)) { deps.error(`moss migrate --cowork-schema: ${t("cli.migrate.running")}`); return 1; }
    if (!yes && !(await deps.confirm(t("cli.migrate.askCowork", { home })))) { deps.log(t("cli.migrate.aborted")); return 1; }
    try {
      const result = downgradeCoworkRuntimeStateToV7(home);
      deps.log(result === "not-needed" ? t("cli.migrate.coworkNone") : t("cli.migrate.coworkDone")); return 0;
    } catch (error) {
      if (error instanceof CoworkDowngradeRefused) { deps.error(`moss migrate --cowork-schema: ${error.code}: ${error.message}`); return 1; }
      throw error;
    }
  }
  if (deps.argv.includes("--sdk-home")) return runMigrateSdkHome(deps, yes);

  if (deps.argv.includes("--status")) {
    // Fix wave M1 (review Minor): `readMigrationManifest` reads absent AND unreadable/corrupt alike
    // as `null` (by design — see its own doc comment), which would make `--status` report an
    // unreadable manifest as "never run Migration B" — actively misleading, since a manifest DOES
    // exist there, it just doesn't parse. `manifestFileState` is the fail-closed variant that keeps
    // the two apart; `--status` is the one place that surfaces "unreadable" explicitly.
    const state = manifestFileState(deps.home);
    if (state.kind === "absent") {
      deps.log(`migration: none (${deps.home} has never run Migration B)`);
      return 0;
    }
    if (state.kind === "unreadable") {
      deps.log(`migration: unreadable — ${manifestPath(deps.home)} exists but does not parse as a migration manifest`);
      return 0;
    }
    printManifestSummary(state.manifest, deps.log);
    return 0;
  }

  // Every WRITING action below requires the daemon to be stopped — the boot path (`startDaemon`'s
  // own hook) is the normal door for an automatic migration; this command's job is resume/rollback/
  // an explicit re-run, none of which are safe beside a live daemon holding the SAME home open.
  if (deps.isDaemonLockHeld(deps.home)) {
    deps.error(`moss migrate: ${t("cli.migrate.running")}`);
    return 1;
  }

  if (deps.argv.includes("--resume")) {
    if (!homeImportOn(deps)) {
      deps.error(`moss migrate --resume: ${LEGACY_IMPORTS_OFF}; \`moss migrate --rollback\` still removes what an earlier run copied`);
      return 1;
    }
    if (!yes && !(await deps.confirm(t("cli.migrate.askResume")))) {
      deps.log(t("cli.migrate.aborted"));
      return 1;
    }
    try {
      const manifest = await resumeMigrationB(deps.home, { from: deps.legacySecrets, to: deps.secretsTo, log: deps.log });
      printManifestSummary(manifest, deps.log);
      return 0;
    } catch (err) {
      deps.error(`moss migrate: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  }

  if (deps.argv.includes("--rollback")) {
    if (!yes && !(await deps.confirm(t("cli.migrate.askBack")))) {
      deps.log(t("cli.migrate.aborted"));
      return 1;
    }
    try {
      const manifest = await rollbackMigrationB(deps.home, { log: deps.log });
      printManifestSummary(manifest, deps.log);
      return 0;
    } catch (err) {
      deps.error(`moss migrate: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  }

  // `--from <legacyHome>`: a fresh migration into the current home. C0 (review S2): the operator names the legacy
  // home; MOSS never looks for one by itself (spec §12 retires the legacy migrations), so there is no default.
  const fromIdx = deps.argv.indexOf("--from");
  if (fromIdx === -1) {
    deps.error(`moss migrate: ${t("cli.migrate.nameHome")}`);
    return 1;
  }
  const legacyHome = deps.argv[fromIdx + 1];
  if (!legacyHome) {
    deps.error(`moss migrate: ${t("cli.migrate.fromPath")}`);
    return 1;
  }
  // M-M0: and only while `migration/legacy-imports.ts` turns the home import on (off until a later lane).
  if (!homeImportOn(deps)) {
    deps.error(`moss migrate: ${LEGACY_IMPORTS_OFF}`);
    return 1;
  }
  if (!existsSync(join(legacyHome, "settings.json"))) {
    deps.error(`moss migrate: ${t("cli.migrate.noHome", { path: legacyHome })}`);
    return 1;
  }
  if (!isPristineHome(deps.home)) {
    deps.error(`moss migrate: ${t("cli.migrate.notPristine", { home: deps.home })}`);
    return 1;
  }
  if (!yes && !(await deps.confirm(t("cli.migrate.ask", { from: legacyHome, to: deps.home })))) {
    deps.log(t("cli.migrate.aborted"));
    return 1;
  }
  try {
    const plan = await planMigrationB({ legacyHome, home: deps.home, profile: deps.profile });
    const manifest = await runMigrationB(plan, { from: deps.legacySecrets, to: deps.secretsTo, log: deps.log });
    printManifestSummary(manifest, deps.log);
    return 0;
  } catch (err) {
    if (err instanceof MigrationRefused) {
      deps.error(`moss migrate: ${err.message}`);
      return 1;
    }
    throw err;
  }
}
