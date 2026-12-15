// The workspace packages, as CI and the root scripts see them (docs/moss-layout.md).
//
//   bun scripts/workspaces.ts list [--json]                       every package the root `workspaces` globs find
//   bun scripts/workspaces.ts run <script> [--os macos|linux|windows] [--skip <name>[,<name>…]] [--jobs <n>]
//                                                                 run `bun run <script>` in each package that has it
//
// `run` goes through the packages in path order, one at a time, every one even after a failure, and exits 1 if any
// failed. `--jobs <n>` (or WORKSPACES_JOBS) runs up to n packages at once, each one's output printed whole when it ends, in
// path order: for a script with no shared state, such as `typecheck` (CI's typecheck job sets it). Tests stay one at a time.
// For `test`, a package's `mossCi` field in its package.json decides where CI runs it:
//   "mossCi": { "os": ["macos", "linux", "windows"] }   the OSes its tests support (default: all three)
//   "mossCi": { "ownJob": true }                         ci.yml runs its tests in a job of its own, never here
// Every other script runs wherever it is asked to.
//
// Before `run`, the install is checked against the manifests (`installGaps`): a package whose `workspace:` dependency
// has no link (an install older than a merge that added the dependency) stops the run with the fix, rather than every
// lane getting a different answer from the same commit (a typecheck's "Cannot find module" in one worktree only).
// So does a registry package installed at another version than the lockfile pins (`staleInstalls`: a worktree installed
// before a bump to the agent SDK typechecks against the old one's types).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Glob } from "bun";

export type CiOs = "macos" | "linux" | "windows";
export const CI_OSES: readonly CiOs[] = ["macos", "linux", "windows"];

export interface WorkspacePackage {
  name: string;
  /** Relative to the repo root, with `/`. */
  dir: string;
  scripts: Record<string, string>;
  /** Where CI runs its tests. */
  testOs: readonly CiOs[];
  /** ci.yml runs its tests in a job of its own. */
  ownJob: boolean;
}

export function currentOs(platform: NodeJS.Platform = process.platform): CiOs {
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  return "linux";
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

/** The packages the root package.json's `workspaces` globs find: each directory matched that holds a package.json. */
export function workspacePackages(root: string): WorkspacePackage[] {
  const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { workspaces?: string[] | { packages?: string[] } };
  const globs = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces : rootPkg.workspaces?.packages ?? [];
  const seen = new Map<string, WorkspacePackage>();
  for (const pattern of globs) {
    for (const match of new Glob(`${pattern.replace(/\/$/, "")}/package.json`).scanSync({ cwd: root, onlyFiles: true })) {
      const dir = toPosix(dirname(match));
      if (dir.split("/").includes("node_modules") || seen.has(dir)) continue;
      const pkg = JSON.parse(readFileSync(join(root, match), "utf8")) as {
        name?: string;
        scripts?: Record<string, string>;
        mossCi?: { os?: unknown; ownJob?: unknown };
      };
      if (typeof pkg.name !== "string" || pkg.name === "") throw new Error(`${dir}/package.json has no name`);
      const os = pkg.mossCi?.os;
      if (os !== undefined && (!Array.isArray(os) || os.some((o) => !CI_OSES.includes(o as CiOs)))) {
        throw new Error(`${dir}/package.json: mossCi.os must list some of ${CI_OSES.join(", ")}`);
      }
      seen.set(dir, {
        name: pkg.name,
        dir,
        scripts: pkg.scripts ?? {},
        testOs: (os as CiOs[] | undefined) ?? CI_OSES,
        ownJob: pkg.mossCi?.ownJob === true,
      });
    }
  }
  return [...seen.values()].sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
}

/** The packages `run <script>` would run, in order. */
export function plan(packages: readonly WorkspacePackage[], script: string, opts: { os: CiOs; skip?: readonly string[] }): WorkspacePackage[] {
  return packages.filter((p) => {
    if (p.scripts[script] === undefined || opts.skip?.includes(p.name)) return false;
    if (script === "test") return !p.ownJob && p.testOs.includes(opts.os);
    return true;
  });
}

function flag(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
}

/** Each workspace package's `workspace:` dependency the install hasn't linked: neither in the package's own
 *  node_modules nor the root's. */
export function installGaps(root: string, packages: readonly WorkspacePackage[]): string[] {
  const gaps: string[] = [];
  for (const p of packages) {
    let m: Record<string, Record<string, string> | undefined>;
    try {
      m = JSON.parse(readFileSync(join(root, p.dir, "package.json"), "utf8")) as typeof m;
    } catch {
      continue;
    }
    for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const [dep, spec] of Object.entries(m[field] ?? {})) {
        if (typeof spec !== "string" || !spec.startsWith("workspace:")) continue;
        if (!existsSync(join(root, p.dir, "node_modules", dep)) && !existsSync(join(root, "node_modules", dep))) gaps.push(`${p.dir} has no link for ${dep}`);
      }
    }
  }
  return gaps;
}

/** The lockfile's text as JSON (bun.lock is JSON with trailing commas). */
function readLock(root: string): { packages?: Record<string, unknown> } | undefined {
  try {
    return JSON.parse(readFileSync(join(root, "bun.lock"), "utf8").replace(/,(\s*[}\]])/g, "$1")) as { packages?: Record<string, unknown> };
  } catch {
    return undefined;
  }
}

/** Each registry dependency a workspace package names whose installed copy is another version than the lockfile pins:
 *  `<package> in <dir>: installed <x>, the lockfile pins <y>`. Read where the package resolves it (its own
 *  node_modules, bun's isolated link into node_modules/.bun, or the root's), against the lockfile's entry for that
 *  package's copy (`<package name>/<dep>` when it has its own, else `<dep>`). A dependency not installed here (another
 *  OS's binary, an optional one) isn't a mismatch; `workspace:` ones are `installGaps`'. Direct dependencies only. */
export function staleInstalls(root: string, packages: readonly WorkspacePackage[]): string[] {
  const lock = readLock(root);
  if (lock?.packages === undefined) return [];
  const pinnedOf = (key: string): string | undefined => {
    const entry = lock.packages![key];
    const spec = Array.isArray(entry) && typeof entry[0] === "string" ? entry[0] : undefined;
    const at = spec?.lastIndexOf("@") ?? -1;
    const version = spec !== undefined && at > 0 ? spec.slice(at + 1) : undefined;
    return version !== undefined && /^\d+\.\d+\.\d+/.test(version) ? version : undefined;
  };
  const versionAt = (dir: string): string | undefined => {
    try {
      return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: string }).version;
    } catch {
      return undefined;
    }
  };
  const stale: string[] = [];
  for (const p of [{ name: "", dir: "." }, ...packages]) {
    let m: Record<string, Record<string, string> | undefined>;
    try {
      m = JSON.parse(readFileSync(join(root, p.dir, "package.json"), "utf8")) as typeof m;
    } catch {
      continue;
    }
    for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const [dep, spec] of Object.entries(m[field] ?? {})) {
        if (typeof spec !== "string" || /^(workspace|link|file|portal):/.test(spec)) continue;
        const pinned = (p.name !== "" ? pinnedOf(`${p.name}/${dep}`) : undefined) ?? pinnedOf(dep);
        if (pinned === undefined) continue;
        const installed = versionAt(join(root, p.dir, "node_modules", dep)) ?? versionAt(join(root, "node_modules", dep));
        if (installed !== undefined && installed !== pinned) stale.push(`${dep} in ${p.dir}: installed ${installed}, the lockfile pins ${pinned}`);
      }
    }
  }
  return stale;
}

/** How a lane brings its install up to date: the registry token in that one command's environment, never a file. */
export const INSTALL_FIX = "NODE_AUTH_TOKEN=$(gh auth token) scripts/pinned-bun install --frozen-lockfile (the registry token goes in that one command's environment, never in a file)";

/** How many packages `run` takes at once: `--jobs`, else WORKSPACES_JOBS, else 1. `test` is always one at a time (ports, temp
 *  folders and the keychain service are shared between packages' tests). */
export function jobsFor(argv: readonly string[], script: string, env: NodeJS.ProcessEnv = process.env): number {
  if (script === "test") return 1;
  const raw = flag(argv, "--jobs") ?? env.WORKSPACES_JOBS ?? "1";
  const n = Number.parseInt(raw, 10);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 16) : 1;
}

/** Run `script` in each package, up to `jobs` at once; each one's output is printed whole, in path order, as soon as it and every
 *  one before it have ended. Returns the failed packages' lines. */
async function runPool(root: string, chosen: readonly WorkspacePackage[], script: string, jobs: number): Promise<string[]> {
  const results: (Promise<{ out: string; status: number | null }>)[] = [];
  let next = 0;
  let running = 0;
  const waiters: (() => void)[] = [];
  const slot = async (): Promise<void> => { while (running >= jobs) await new Promise<void>((r) => waiters.push(r)); running++; };
  const release = (): void => { running--; waiters.shift()?.(); };
  for (const p of chosen) {
    results.push((async () => {
      await slot();
      try {
        const proc = Bun.spawn(["bun", "run", script], { cwd: join(root, p.dir), stdout: "pipe", stderr: "pipe", env: process.env });
        const [out, err, status] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
        return { out: out + err, status };
      } finally { release(); }
    })());
  }
  const failed: string[] = [];
  for (const p of chosen) {
    const r = await results[next++]!;
    process.stdout.write(`\n── ${p.name} (${p.dir}): bun run ${script}\n${r.out}`);
    if (r.status !== 0) failed.push(`${p.name} (exit ${r.status ?? "unknown"})`);
  }
  return failed;
}

export function main(argv: readonly string[], root: string): number | Promise<number> {
  const [command, script] = argv;
  const packages = workspacePackages(root);
  if (command === "list") {
    if (argv.includes("--json")) console.log(JSON.stringify(packages, null, 2));
    else for (const p of packages) console.log(`${p.dir}  ${p.name}  test on ${p.ownJob ? "its own job" : p.testOs.join(", ")}`);
    return 0;
  }
  if (command !== "run" || script === undefined) {
    console.error("usage: bun scripts/workspaces.ts list [--json] | run <script> [--os macos|linux|windows] [--skip <name>,...]");
    return 2;
  }
  const osArg = flag(argv, "--os");
  if (osArg !== undefined && !CI_OSES.includes(osArg as CiOs)) {
    console.error(`--os must be one of ${CI_OSES.join(", ")}`);
    return 2;
  }
  const gaps = installGaps(root, packages);
  if (gaps.length > 0) {
    console.error(`workspaces: the install is older than the manifests (${gaps.slice(0, 5).join("; ")}${gaps.length > 5 ? `; and ${gaps.length - 5} more` : ""}): run ${INSTALL_FIX}, then again`);
    return 1;
  }
  const stale = staleInstalls(root, packages);
  if (stale.length > 0) {
    console.error(`workspaces: the install is older than the lockfile (${stale.slice(0, 5).join("; ")}${stale.length > 5 ? `; and ${stale.length - 5} more` : ""}): run ${INSTALL_FIX}, then again`);
    return 1;
  }
  const os = (osArg as CiOs | undefined) ?? currentOs();
  const skip = flag(argv, "--skip")?.split(",").filter(Boolean) ?? [];
  const chosen = plan(packages, script, { os, skip });
  if (chosen.length === 0) {
    console.log(`workspaces: no package has a \`${script}\` script to run on ${os}`);
    return 0;
  }
  const summary = (failed: readonly string[]): number => {
    console.log(`\nworkspaces: ${script} on ${os}: ${chosen.length - failed.length} of ${chosen.length} passed${failed.length > 0 ? `; failed: ${failed.join(", ")}` : ""}`);
    return failed.length === 0 ? 0 : 1;
  };
  const jobs = jobsFor(argv, script);
  if (jobs > 1) return runPool(root, chosen, script, jobs).then(summary);
  const failed: string[] = [];
  for (const p of chosen) {
    console.log(`\n── ${p.name} (${p.dir}): bun run ${script}`);
    const r = spawnSync("bun", ["run", script], { cwd: join(root, p.dir), stdio: "inherit", env: process.env, shell: process.platform === "win32" });
    if (r.status !== 0) failed.push(`${p.name} (exit ${r.status ?? r.signal ?? "unknown"})`);
  }
  return summary(failed);
}

if (import.meta.main) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  if (!existsSync(join(root, "package.json"))) throw new Error(`no package.json at ${relative(process.cwd(), root)}`);
  process.exit(await main(process.argv.slice(2), root));
}
