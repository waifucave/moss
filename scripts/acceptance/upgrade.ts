#!/usr/bin/env bun
// The upgrade pair in one command: an earlier build makes a home and a keychain (a full acceptance run with
// --keep-state), then this build starts on them (--upgrade-from), as the owner's install of a new try over the last one.
//
//   scripts/pinned-bun scripts/acceptance/upgrade.ts --from <commit>         source: tree <commit> built in a temp worktree,
//                                                                            then this checkout. The build a person has:
//                                                                            ci.yml's acceptance-upgrade names it. A tree from before the
//                                                                            rename (3a3e247e3, the last one) runs its
//                                                                            own harness and leaves the old install's
//                                                                            home; this checkout's run then takes the
//                                                                            one-time copy (COPY_UPGRADE_STEPS)
//   scripts/pinned-bun scripts/acceptance/upgrade.ts --from-app <old.app> --app <new.app>
//                                                                            the test-marked packaged twins (run them
//                                                                            under lane M's watchdog)
//   --keep-logs <dir>   each run's logs in <dir>/old and <dir>/upgrade
//   --verbose           each run's progress
//   --keep              leave the state dir (and the old tree's worktree) for a look; the paths are printed
//
// This checkout's harness drives the old tree from here (run.ts --tree): the old tree is the version as it was, its engine, its
// acceptance daemon seam, its bundled plugins and its apps, and nothing of this checkout is put into it. A tree whose daemon has no
// fake web seam runs with --skip-web-turns, so nothing reaches the real web. Its engines run on its own link program when
// MOSS_ACCEPTANCE_OLD_LINK_BIN names it (else on MOSS_ACCEPTANCE_LINK_BIN, this build's).
// Both tables are printed; the exit code is the upgrade run's.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { holdMachine } from "./exclusive";
import { oldHalfMissed } from "./state";
import { nameLeftovers, reap } from "./reaper";

const REPO = resolve(import.meta.dir, "..", "..");
const HARNESS = join(REPO, "scripts", "acceptance");
const argv = process.argv.slice(2);
// One acceptance or try run on this machine at a time (scripts/heavy --exclusive): the whole pair holds it, both halves
// running under it, so no other run comes between them (the packaged pair, with --app, holds it as packaged).
await holdMachine(REPO, import.meta.path, argv);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const fromApp = flag("--from-app");
const toApp = flag("--app");
const keepLogs = flag("--keep-logs");
const verbose = argv.includes("--verbose");
const keep = argv.includes("--keep");
if ((fromApp === undefined) !== (toApp === undefined)) {
  console.error("upgrade: the packaged pair takes both --from-app <old.app> and --app <new.app>");
  process.exit(2);
}
const packaged = fromApp !== undefined;

const git = (args: string[], cwd = REPO): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr ?? "").trim().slice(0, 300)}`);
  return (r.stdout ?? "").trim();
};
const pinnedBun = join(REPO, "scripts", "pinned-bun");
/** OpenSky as the release puts it into the app: a checkout has its runtime only once its own script fetched it (the pinned archive), and
 *  a version that brings OpenSky's helper app inside the plugin has that only once its own script built it: without it the engine
 *  doesn't take the plugin at all. Nothing starts the helper here (its first call would). */
function stageOpenSky(root: string): void {
  const plugin = join(root, "plugins", "moss", "plugins", "opensky");
  if (process.platform !== "darwin") return;
  for (const [script, makes] of [["fetch-runtime.ts", "runtime"], ["build-helper.ts", "helper"]] as const) {
    if (!existsSync(join(plugin, "scripts", script)) || existsSync(join(plugin, makes))) continue;
    console.error(`upgrade: OpenSky's ${makes} into ${root}`);
    const r = spawnSync(pinnedBun, [join(plugin, "scripts", script)], { cwd: root, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", timeout: 300_000 });
    if (r.status !== 0) throw new Error(`OpenSky's ${makes} wasn't made in ${root}: ${(r.stderr ?? "").trim().split("\n").slice(-3).join(" | ").slice(0, 400)}`);
  }
}
/** One acceptance run; its table (stdout) comes back, its progress goes to stderr. */
function run(label: string, script: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): { code: number; table: string } {
  console.error(`upgrade: ${label}: ${[script, ...args].join(" ")}`);
  const r = spawnSync(pinnedBun, [script, ...args, ...(verbose ? ["--verbose"] : [])], { cwd, env, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 2, table: (r.stdout ?? "").trim() };
}

// The state dir under the temp folder, short: the daemon's socket goes under it (state.ts SOCKET_PATH_MAX).
const state = mkdtempSync(join(tmpdir(), "clv-up-"));
let tree: string | undefined;
let fromLabel = "";
let code = 2;
const tables: string[] = [];
/** The old half's state rows that didn't make their state (each fails the pair). */
const oldMissed: string[] = [];
/** Lane HV: whatever of the pair's is still running from its own temp folders (the old tree's app and engine, anything under
 *  the state dir) is ended, and named: each half's run reaps its own, but an old tree's harness may have no reaper. */
async function reapPair(): Promise<string | undefined> {
  const r = await reap({ roots: [state, ...(tree !== undefined ? [tree] : [])], groups: [] });
  return r.leftovers.length === 0 ? undefined : `${r.leftovers.length} process(es) the pair started outlived it (ended now): ${nameLeftovers(r.leftovers)}${r.survivors.length > 0 ? `; still alive after SIGKILL: ${nameLeftovers(r.survivors)}` : ""}`;
}
// Interrupted: each half's run hears the same signal (one group) and cleans up; then the pair's own leftovers go.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(sig, () => {
    void reapPair().then((p) => { if (p !== undefined) console.error(`upgrade: FAIL: ${p}`); process.exit(130); });
  });
}
try {
  let oldScript = join(HARNESS, "run.ts");
  let oldCwd = REPO;
  const oldArgs: string[] = ["--keep-state", state];
  // A tree from before the rename knows the machine's hold by its own name: this run holds it, so it doesn't wait for it.
  let oldEnv: NodeJS.ProcessEnv = process.env;
  // This checkout's harness runs the old half (a packaged pair, or a tree after the rename): its rows come back as JSON.
  let ownHarness = true;
  if (packaged) {
    fromLabel = fromApp!;
    oldArgs.unshift("--app", fromApp!);
  } else {
    const from = flag("--from");
    if (from === undefined) throw new Error("pass --from <commit>: the old build (ci.yml's acceptance-upgrade names the one a person has)");
    const commit = git(["rev-parse", "--short=9", `${from}^{commit}`]);
    fromLabel = `${from}${from.startsWith(commit) ? "" : ` (${commit})`}`;
    // The old tree, as it was: a detached worktree, its own dependencies.
    tree = mkdtempSync(join(tmpdir(), "clv-up-tree-"));
    rmSync(tree, { recursive: true, force: true });
    git(["worktree", "add", "--detach", tree, commit]);
    console.error(`upgrade: the old tree ${fromLabel} in ${tree}; installing its dependencies`);
    const installed = spawnSync(pinnedBun, ["install", "--frozen-lockfile"], { cwd: tree, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", timeout: 900_000 });
    if (installed.status !== 0) throw new Error(`bun install in the old tree failed: ${(installed.stderr ?? "").trim().split("\n").pop()?.slice(0, 300)}`);
    const into = join(tree, "scripts", "acceptance");
    if (!existsSync(join(tree, "packages", "core", "src", "moss-dir.ts"))) {
      // A tree from before the rename (the one-time copy's pair): its own harness, on its own names, makes the old
      // install's home in the run's user home; this build's run then offers the copy (steps.ts COPY_UPGRADE_STEPS).
      console.error("upgrade: the old tree is from before the rename: its own harness makes the old install's home");
      oldEnv = { ...process.env, CLOVER_HEAVY_EXCLUSIVE: process.env.MOSS_HEAVY_EXCLUSIVE ?? "" };
      ownHarness = false;
      oldScript = join(into, "run.ts");
      oldCwd = tree;
    } else {
      oldArgs.push("--tree", tree);
      const oldLink = process.env.MOSS_ACCEPTANCE_OLD_LINK_BIN ?? "";
      if (oldLink !== "") oldEnv = { ...process.env, MOSS_ACCEPTANCE_LINK_BIN: oldLink };
      stageOpenSky(tree);
      if (!readFileSync(join(into, "daemon.ts"), "utf8").includes("pluginFetch")) {
        console.error("upgrade: the old tree's daemon has no fake web seam: its run skips the web turns");
        oldArgs.push("--skip-web-turns");
      }
      // An app that can't draw a card offscreen for the run's real press (before int/card-press): its cards go over RPC.
      if (!readFileSync(join(tree, "apps", "desktop", "src", "main", "index.ts"), "utf8").includes("MOSS_TEST_SEALED_PRESS")) {
        console.error("upgrade: the old tree's app can't take the real press: its run answers cards over RPC");
        oldArgs.push("--no-press");
      }
    }
    stageOpenSky(REPO);
  }
  if (keepLogs !== undefined) oldArgs.push("--keep-logs", join(keepLogs, "old"));
  const oldRows = join(state, "old-rows.json");
  if (ownHarness) oldArgs.push("--rows-out", oldRows);
  const old = run(`the old build (${fromLabel}) keeps its state`, oldScript, oldArgs, oldCwd, oldEnv);
  tables.push(`== the old build: ${fromLabel}, --keep-state (exit ${old.code})\n${old.table}`);
  // The old half runs only the rows that make state (state.ts OLD_HALF_PLAN): each that didn't make it fails the pair, by name.
  if (ownHarness) {
    let rows: { name: string; status: string; detail: string }[] = [];
    try { rows = JSON.parse(readFileSync(oldRows, "utf8")) as typeof rows; } catch { /* no rows: every state step is missing */ }
    for (const m of oldHalfMissed(rows)) {
      oldMissed.push(`the old half didn't make its state: ${m.step}: ${m.status}: ${m.detail.slice(0, 300)}`);
    }
  }
  if (!existsSync(join(state, "state.json"))) throw new Error("the old run left no state.json (its table above says why)");

  const newArgs = ["--upgrade-from", state, ...(packaged ? ["--app", toApp!] : []), ...(keepLogs !== undefined ? ["--keep-logs", join(keepLogs, "upgrade")] : [])];
  const head = packaged ? toApp! : git(["rev-parse", "--short=9", "HEAD"]);
  const up = run(`this build (${head}) over it`, join(HARNESS, "run.ts"), newArgs, REPO);
  tables.push(`== the upgrade: ${head} over ${fromLabel}, --upgrade-from (exit ${up.code})\n${up.table}`);
  code = up.code !== 0 ? up.code : oldMissed.length > 0 ? 1 : 0;
} catch (err) {
  console.error(`upgrade: ${err instanceof Error ? err.message : String(err)}`);
  code = 2;
} finally {
  console.log(tables.join("\n\n"));
  for (const m of oldMissed) {
    console.error(`upgrade: FAIL: ${m}`);
    if (process.env.GITHUB_ACTIONS === "true") console.log(`::error title=upgrade old half::${m.replace(/[\r\n]+/g, " ")}`);
  }
  const left = await reapPair();
  if (left !== undefined) { console.error(`upgrade: FAIL: ${left}`); code = code === 0 ? 1 : code; }
  if (keep) {
    console.error(`upgrade: kept the state dir ${state}${tree !== undefined ? ` and the old tree ${tree}` : ""}`);
  } else {
    // The state dir holds the run's throwaway keychain file (never in the search list) and the temp homes.
    rmSync(state, { recursive: true, force: true });
    if (tree !== undefined) {
      try { git(["worktree", "remove", "--force", tree]); } catch { rmSync(tree, { recursive: true, force: true }); }
    }
  }
}
process.exit(code);
