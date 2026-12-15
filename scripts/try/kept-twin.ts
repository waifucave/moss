// The kept test twin of the previous try (scripts/try/run.sh --keep-twin / --kept-twin): whether the upgrade pair may use it in place of
// building the previous try's twin again (about 26 minutes). It may when the folder's BUILD-COMMIT (line 1: the commit the twin was built
// from, written by the try that kept it) is the previous try's commit, and both kept apps are signed by MOSS's team.
//
//   bun scripts/try/kept-twin.ts <kept folder> <previous try's full commit> <MOSS's team id>
// Prints one line, `take: ...` (exit 0) or `refused: ...` (exit 1), with the reason either way.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCodesignDisplay } from "../release/lib";

/** The two apps a kept folder holds. */
export const KEPT_APPS = ["MOSS Code.app", "MOSS.app"] as const;

/** What was read of a kept folder: its BUILD-COMMIT's text (undefined when there is none), and each app's TeamIdentifier (undefined when the
 *  app is missing or carries none). */
export interface KeptTwinFacts {
  buildCommit: string | undefined;
  teams: Readonly<Record<string, string | undefined>>;
}

/** Whether the kept twin is taken: the commit it was built from is the one wanted, and both apps are signed by `team`. */
export function keptTwinDecision(wantCommit: string, team: string, facts: KeptTwinFacts): { take: boolean; why: string } {
  if (facts.buildCommit === undefined) return { take: false, why: "the kept folder has no BUILD-COMMIT" };
  const built = facts.buildCommit.split("\n")[0]?.trim() ?? "";
  if (built === "") return { take: false, why: "the kept folder's BUILD-COMMIT is empty" };
  if (built !== wantCommit) return { take: false, why: `the kept twin was built from ${built.slice(0, 12)}, not ${wantCommit.slice(0, 12)}` };
  for (const app of KEPT_APPS) {
    const seen = facts.teams[app];
    if (seen === undefined) return { take: false, why: `${app} is missing or carries no team in the kept folder` };
    if (seen !== team) return { take: false, why: `${app} is signed by team ${seen}, not MOSS's ${team}` };
  }
  return { take: true, why: `built from ${built.slice(0, 12)}, both apps signed by team ${team}` };
}

/** Reads a kept folder: its BUILD-COMMIT and each app's team (`codesign -dv`, which writes to stderr). */
export function readKeptTwin(dir: string): KeptTwinFacts {
  const file = join(dir, "BUILD-COMMIT");
  const teams: Record<string, string | undefined> = {};
  for (const app of KEPT_APPS) {
    const path = join(dir, app);
    teams[app] = existsSync(path) ? parseCodesignDisplay((() => { const r = spawnSync("codesign", ["-dv", path], { encoding: "utf8" }); return `${r.stdout ?? ""}${r.stderr ?? ""}`; })()).teamId : undefined;
  }
  return { buildCommit: existsSync(file) ? readFileSync(file, "utf8") : undefined, teams };
}

if (import.meta.main) {
  const [dir, want, team] = process.argv.slice(2);
  if (dir === undefined || want === undefined || team === undefined) { console.error("usage: kept-twin.ts <kept folder> <commit> <team>"); process.exit(2); }
  const d = keptTwinDecision(want, team, readKeptTwin(dir));
  console.log(`${d.take ? "take" : "refused"}: ${d.why}`);
  process.exit(d.take ? 0 : 1);
}
