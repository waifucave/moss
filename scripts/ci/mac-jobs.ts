// Which of an OWN run's jobs take a Mac (scripts/ci-changes.ts ownAreasFor calls this; nothing else does, so every other run keeps every Mac job).
// The account has 50 Macs for everything. In the 24 hours to 2026-12-23 00:42 UTC they worked 31,363 minutes: 20,133 of them in lanes' own runs, and
// more than half of all in acceptance units that ran on Linux in the same run. Of about 1,550 units that finished on both, 20 were red on the Mac and
// green on Linux. So, in an own run:
//   * an acceptance unit runs on a Mac when the lane changed the unit's OWN files or named it, or when a changed line of the shared harness names macOS;
//     a change to the shared harness runs the STANDING_MAC_UNITS there. Every unit the run needs still runs on Linux.
//   * a Mac job runs for its own sources, for a changed file that names macOS, or when its own definition in ci.yml changed.
//   * CI's own definition or a lockfile starts everything on Linux and Windows as before, and on Macs only what `macReach` can name; a file it cannot
//     judge (the toolchain, the root manifest, a lockfile that brings a new package) keeps every Mac job.
// The merge queue and the all-day run take every unit and every job on Macs.
import { ON_GITHUB } from "./acceptance-units";

/** The units a Mac runs for any change to the shared harness: `chain` (the engine, a plugin, a restart) and `window-1` (the app's window), and every unit
 *  that caught on a Mac what its Linux twin did not, between 2026-12-22 and 23: `browser` (an app of the Mac's own asked for by name), `host` (the Mac job
 *  without the browser runtime), `window-3` (the script row, red on two heads until it was changed) and `workshop-points` (the engine's main thread held over
 *  5 s on four heads of three branches; its cause is not known). The other reds of that day went away with nothing done for them. */
export const STANDING_MAC_UNITS: readonly string[] = ["chain", "window-1", "window-3", "browser", "host", "workshop-points"];

/** The Mac jobs an own run can leave out while the same job's Linux legs run (`mac_off`), and `macos-legs`: the macOS job in one leg, not three.
 *  `machine` is that job's Mac leg (the workspaces' tests and the daemon), `app-half` the apps beside it (`machine-app-mac`). ci.yml looks for a name
 *  anywhere in the list, so none may be a part of another. */
export const MAC_OFF = ["machine", "app-half", "sealed-core", "installers", "mount", "macos-legs"] as const;
export type MacOff = (typeof MAC_OFF)[number];

/** What sizes a run and nothing a job does: a change to these is checked by their own tests (Linux). */
export const SELECTION: readonly string[] = ["scripts/ci-changes.ts", "scripts/ci/mac-jobs.ts", "scripts/ci/acceptance-units.ts", "scripts/ci/acceptance-scope.ts", "scripts/ci/queue-map.ts",
  "scripts/ci/queue-map.test.ts", "scripts/ci/test-reads.ts", "scripts/ci/test-reads.test.ts", "scripts/ci/plan.ts", "scripts/ci/lane"];

type Workflow = { env?: unknown; defaults?: unknown; permissions?: unknown; jobs?: Record<string, unknown> };
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The jobs whose definition differs between two texts of ci.yml (anchors resolved, comments and layout aside); undefined when what every job shares
 *  (the top-level env, defaults or permissions, or the `changes` job, whose outputs every job's condition and matrix read) differs, or a text can't be read. */
export function changedJobs(before: string, after: string): Set<string> | undefined {
  let a: Workflow, b: Workflow;
  try { a = Bun.YAML.parse(before) as Workflow; b = Bun.YAML.parse(after) as Workflow; } catch { return undefined; }
  if (a?.jobs === undefined || b?.jobs === undefined) return undefined;
  if (!same(a.env, b.env) || !same(a.defaults, b.defaults) || !same(a.permissions, b.permissions)) return undefined;
  if (!same(a.jobs.changes, b.jobs.changes)) return undefined;
  return new Set([...Object.keys(a.jobs), ...Object.keys(b.jobs)].filter((id) => !same(a.jobs![id], b.jobs![id])));
}

/** Whether a changed bun.lock installs nothing new: the same settings, and every package it holds was held before, at the same version, or is a workspace
 *  of this repo. (A new or bumped package can bring a Mac binary, so it is never judged here.) */
export function lockBringsNothing(before: string, after: string): boolean {
  type Lock = { workspaces?: unknown; packages?: Record<string, unknown> } & Record<string, unknown>;
  // bun.lock is JSON with trailing commas; a comma before a closing bracket inside a string does not occur in it, and a text this breaks is not judged.
  const parse = (t: string): Lock | undefined => { try { return JSON.parse(t.replace(/,(\s*[}\]])/g, "$1")) as Lock; } catch { return undefined; } };
  const a = parse(before), b = parse(after);
  if (a?.packages === undefined || b?.packages === undefined) return false;
  const rest = (l: Lock) => Object.fromEntries(Object.entries(l).filter(([k]) => k !== "workspaces" && k !== "packages").sort(([x], [y]) => (x < y ? -1 : 1)));
  if (!same(rest(a), rest(b))) return false;
  return Object.entries(b.packages).every(([name, entry]) => same(entry, a.packages![name]) || (Array.isArray(entry) && typeof entry[0] === "string" && entry[0].includes("@workspace:")));
}

export interface Texts { base: (path: string) => string | undefined; head: (path: string) => string | undefined }

/** What the changed files that start every area (ci-changes.ts CI_GLOBAL) can touch on a Mac: the ci.yml jobs named, or `undefined` for "all of them". */
export function macReach(global: readonly string[], texts: Texts | undefined): Set<string> | undefined {
  const jobs = new Set<string>();
  for (const f of global) {
    if (SELECTION.includes(f)) continue;
    if (f === "pnpm-lock.yaml") continue; // no job installs from it on a Mac (bun does); the lockfiles job compares it with bun.lock
    const before = texts?.base(f), after = texts?.head(f);
    if (before === undefined || after === undefined) return undefined;
    if (f === ".github/workflows/ci.yml") {
      const changed = changedJobs(before, after);
      if (changed === undefined) return undefined;
      for (const j of changed) jobs.add(j);
    } else if (f === "bun.lock") {
      if (!lockBringsNothing(before, after)) return undefined;
    } else return undefined;
  }
  return jobs;
}

/** The lines two texts do not share (as sets): what a diff adds or takes away, without its place. */
export function changedLines(before: string, after: string): string[] {
  const a = new Set(before.split("\n")), b = new Set(after.split("\n"));
  return [...[...a].filter((l) => !b.has(l)), ...[...b].filter((l) => !a.has(l))];
}

/** The run's line about its Macs, for its summary: said by every own run, so a green is never read for more than it saw. */
export function macLine(units: readonly string[], off: readonly MacOff[]): string {
  const left = ON_GITHUB.length - units.length;
  const jobs = off.filter((o) => o !== "macos-legs").map((o) => ({ machine: "the workspaces' tests and the engine's build on a Mac", "app-half": "the Mac build and its window test", "sealed-core": "the sealed core on a Mac", installers: "the Mac installer", mount: "the mount helper's Mac tests" })[o as Exclude<MacOff, "macos-legs">]);
  if (left === 0 && jobs.length === 0) return "nothing was left off the Macs";
  return `${left} acceptance unit${left === 1 ? "" : "s"} on Macs not run here${jobs.length > 0 ? `, nor ${jobs.join(", ")}` : ""}; the all-day run has them`;
}
