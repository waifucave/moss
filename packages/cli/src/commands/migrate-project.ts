// `moss migrate-project [dir]` (P9c Task M step 9) — thin wrapper over
// `planProjectMigration`/`runProjectMigration`; same "provable outside main.ts's argv switch"
// precedent as `migrate.ts`'s own header.
import { existsSync } from "node:fs";
import {
  ProjectMigrationRefused,
  planProjectMigration,
  runProjectMigration,
  type ProjectMigrationPlan,
} from "@waifucave/moss-core";
import { t } from "../words";

export interface MigrateProjectCommandDeps {
  /** `process.argv.slice(3)` — everything after `moss migrate-project`. */
  argv: string[];
  cwd: string;
  /** WS-21: the MOSS home whose old approved-rules record ("Allow … in this project" answers) is folded
   *  into the project's `.moss/settings.local.json`. Absent: that step is not planned. */
  home?: string;
  log: (line: string) => void;
  error: (line: string) => void;
  confirm: (prompt: string) => Promise<boolean>;
}

function printPlan(plan: ProjectMigrationPlan, log: (line: string) => void): void {
  for (const step of plan.steps) {
    if (step.method === "merge") {
      log(t("cli.migrate.rules", { to: step.to, count: step.rules?.length ?? 0, from: step.from }));
      continue;
    }
    log(`  - ${step.from} -> ${step.to} (${step.method})`);
  }
  for (const change of plan.settingsChanges) {
    log(`  ~ settings.json ${change.path}: "${change.from}" -> "${change.to}"`);
  }
}

/** Returns a process exit code (0 success, 1 refusal) — `main.ts`'s wrapper calls `process.exit`. */
export async function runMigrateProjectCommand(deps: MigrateProjectCommandDeps): Promise<number> {
  const yes = deps.argv.includes("--yes");
  // The first non-flag arg is the target directory; default to cwd.
  const dirArg = deps.argv.find((a) => !a.startsWith("--"));
  const dir = dirArg ?? deps.cwd;
  const stray = deps.argv.find((a) => a !== "--yes" && a !== dirArg);
  if (stray !== undefined) { deps.error(`moss migrate-project: ${t("cli.unknownOption", { flag: stray })}`); return 1; }
  if (!existsSync(dir)) { deps.error(`moss migrate-project: ${t("cli.folderMissing", { path: dir })}`); return 1; }

  let plan: ProjectMigrationPlan;
  try {
    plan = planProjectMigration(dir, deps.home === undefined ? {} : { mossHome: deps.home });
  } catch (err) {
    if (err instanceof ProjectMigrationRefused) {
      deps.error(`moss migrate-project: ${err.message}`);
      return 1;
    }
    throw err;
  }

  if (plan.steps.length === 0) {
    deps.log(`moss migrate-project: ${t("cli.migrate.nothingIn", { path: dir })}`);
    return 0;
  }

  deps.log(`moss migrate-project: ${t("cli.migrate.plan", { path: dir })}`);
  printPlan(plan, deps.log);

  if (!yes && !(await deps.confirm(t("cli.migrate.askPlan")))) {
    deps.log(t("cli.migrate.aborted"));
    return 1;
  }

  try {
    const { skippedRules } = runProjectMigration(plan);
    if (skippedRules.length > 0) deps.log(`moss migrate-project: ${t("cli.migrate.rulesLeft", { count: skippedRules.length, rules: skippedRules.join(", ") })}`);
  } catch (err) {
    if (err instanceof ProjectMigrationRefused) {
      deps.error(`moss migrate-project: ${err.message}`);
      return 1;
    }
    throw err;
  }
  deps.log(`moss migrate-project: ${t("cli.migrate.done")}`);
  return 0;
}
