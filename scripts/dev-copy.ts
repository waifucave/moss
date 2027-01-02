/**
 * The DEV COPY: one pushed commit as "MOSS Dev" and "MOSS Code Dev", running on this Mac next to the installed apps, on the dev
 * profile (`~/.moss-dev`, Keychain service `com.waifucave.moss.core.dev`, launch label `com.waifucave.moss.core.dev`, sockets under
 * `~/.moss-dev/run`, apps `com.waifucave.moss.dev` and `com.waifucave.moss.code.dev`).
 *
 *   MOSS_DEV_COPY_BY_CONTROLLER=1 bun run dev:copy <ref>          a pushed branch (built from origin/<branch>) or a commit
 *   MOSS_DEV_COPY_BY_CONTROLLER=1 bun run dev:copy --dry-run <ref>  the plan; nothing fetched, built, signed, stopped or started
 *   MOSS_DEV_COPY_MODULES_FROM=<a checkout at the same bun.lock>     its node_modules folders are cloned, nothing is installed
 *
 * Only the controller runs it (it refuses without MOSS_DEV_COPY_BY_CONTROLLER), on macOS. The first line names the signing identity.
 * Then, each step timed:
 *   1. `git fetch origin` in the main checkout; the ref resolved to a commit.
 *   2. The dev Keychain items still bun's (before the one-time `dev:daemon --transition`): it stops with one line saying so. It
 *      never runs the transition and never writes a Keychain item.
 *   3. The previous dev copy stopped by the pids IT recorded (`~/.moss-dev/run/dev-copy.pids`), each signalled only while it still
 *      runs the program it started (the same start time and executable): never by name.
 *   4. Its own build worktree, `dev-copy` beside the main checkout: made once (`git worktree add --detach`), then
 *      `git checkout --detach` inside it only. No other worktree is touched.
 *   5. Each step rebuilt only when its inputs changed (`~/.moss-dev/dev-copy/stamps.json`, keyed on the commit's git ids of each
 *      step's paths, dev-copy-lib.ts's STEP_INPUTS): `bun install` (bun.lock), the engine (scripts/dev-engine.ts: compile, seal,
 *      sign), the link (cargo), MOSS Screen (swift), the local model's engine (the release's pinned file, scripts/dev-local-model.ts; without
 *      a network the copy goes on without it and says so), the bundled plugins with their pinned fetches and helper apps
 *      (scripts/dev-plugin-stage.ts), apps/desktop and apps/moss; then their signed copies of Electron.app (scripts/dev-app.ts), made again only for another
 *      Electron or identity.
 *   6. The engine started detached (`daemon run`, its output in `~/.moss-dev/logs/dev-copy-engine.log`), then both apps once its
 *      socket is there, each with the window mark ("MOSS Code Dev · lane/x · abc1234").
 *      The engine starts the dev copy's own background host (`MOSS Host Dev.app`, inside MOSS Code Dev.app: a character on the screen,
 *      the message pill, the menu-bar icon) as a packaged engine does; it goes when both dev apps are quit, and step 3 ends one that is left.
 *   7. The commit, each step's time, the total, the build worktree's size with its caches, and what the dev copy leaves out: no message
 *      pill while the installed MOSS runs, no login item, no global shortcut, no update check, no browser native host.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEV_KEYCHAIN_SERVICE, oldCreatorStillOwnsItems } from "../packages/core/src/auth/dev-keychain-transition";
import { keychainUnlocked } from "../packages/core/src/auth/keychain-ffi";
import { isDefaultMossHome } from "../packages/core/src/moss-dir";
import { devBundledDir } from "../packages/core/src/registry/bundled-stage";
import { resolveEndpoint } from "../packages/core/src/platform/transport";
import { PS_ENV } from "../packages/core/src/platform/process-start";
import { SCREEN_APP_FILE } from "../packages/core/src/bundled-identities";
import { localModelWithin } from "../packages/core/src/local-model/where";
import { bunPinProblem } from "./bun-pin";
import { describeDevCopyPlan, devCopyAppEnv, devCopyEngineEnv, devCopyHostExe, devCopyHostToStop, devCopyLayout, devCopyMark, devCopyRefusal, devNativeSignSteps, humanSize, identityLine, LEFT_OUT, OLDER_COMMIT_LINE, parseDevCopyArgs, parsePidRecords, parseStamps, pidsToStop, refPlan, seconds, STEP_INPUTS, stepKey, stepRuns, TRANSITION_LINE, transitionNeeded, type DevCopyLayout, type DevCopyStep, type PidRecord, type PsFacts, type Stamps } from "./dev-copy-lib";
import { devDaemonPlan, devLinkSidecarPlan } from "./dev-daemon-lib";
import { buildDevEngine, buildDevPlugins, DevBuildError, devEngineEnv, devSigningIdentity, run, stageDevLocalEngine, stageDevPluginBun, stageHolder, stageLinkSidecar, stageScreenApp, type DevBuildContext } from "./dev-engine";
import { DEV_APP_BUNDLE, electronFor, ensureDevSignedApp, type DevAppProgram } from "./dev-app";
import { HOST_LOCK_FILE } from "../packages/protocol/src/index";
import { LINK_BUILD, LINK_OUTPUT } from "./build-packages";

function say(line: string): void {
  console.log(`dev:copy: ${line}`);
}

function die(message: string): never {
  console.error(`dev:copy: ${message}`);
  process.exit(1);
}

function git(args: string[], cwd: string): string {
  const r = run("git", args, { cwd });
  if (r.status !== 0) die(`git ${args.join(" ")} failed: ${r.stderr.trim().split("\n").slice(-2).join(" ")}`);
  return r.stdout.trim();
}

function ps(pid: number): PsFacts {
  const started = run("ps", ["-o", "lstart=", "-p", String(pid)], { env: { ...process.env, ...PS_ENV } });
  const command = run("ps", ["-o", "command=", "-p", String(pid)]);
  if (started.status !== 0 || command.status !== 0 || started.stdout.trim() === "") return {};
  return { started: started.stdout.trim(), command: command.stdout.trim() };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((done) => setTimeout(done, ms));
}

/** Ends one process this command started, or its engine did. */
async function end(r: PidRecord): Promise<void> {
  say(`stopping ${r.name} (pid ${r.pid})`);
  try { process.kill(r.pid, "SIGTERM"); } catch { /* gone */ }
  for (let i = 0; i < 100 && alive(r.pid); i++) await sleep(100);
  // Still the same program after 10 s: ended for good, checked again first.
  if (alive(r.pid) && pidsToStop([r], ps).stop.length === 1) {
    say(`${r.name} (pid ${r.pid}) didn't end in 10 s: ending it`);
    try { process.kill(r.pid, "SIGKILL"); } catch { /* gone */ }
  }
}

/** Stops what the previous dev copy started: only the recorded pids still running the recorded programs. */
async function stopPrevious(layout: DevCopyLayout): Promise<void> {
  const records = parsePidRecords(existsSync(layout.pids) ? readFileSync(layout.pids, "utf8") : undefined);
  if (records.length === 0) say("no previous dev copy recorded");
  const { stop, leave } = pidsToStop(records, ps);
  for (const l of leave) say(`left alone: ${l.record.name} (pid ${l.record.pid}): ${l.why}`);
  // The apps first, then the engine, so no app starts one again through another door.
  const ordered = [...stop.filter((r) => r.name !== "engine"), ...stop.filter((r) => r.name === "engine")];
  for (const r of ordered) await end(r);
  // Its background host last: the engine that would start it again is gone. One left running would be taken over by the next engine, with the old code.
  const lock = join(layout.home, HOST_LOCK_FILE);
  const host = devCopyHostToStop(existsSync(lock) ? readFileSync(lock, "utf8") : undefined, devCopyHostExe(join(layout.buildTree, DEV_APP_BUNDLE)), ps);
  if (host !== undefined) await end(host);
  writeFileSync(layout.pids, "[]\n", { mode: 0o600 });
}

/** Starts `exe` detached with its output in `log`, and records it. */
function startDetached(name: string, exe: string, args: string[], o: { cwd: string; env: Record<string, string | undefined>; log: string }, records: PidRecord[], layout: DevCopyLayout): number {
  const fd = openSync(o.log, "a", 0o600);
  const child = spawn(exe, args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, detached: true, stdio: ["ignore", fd, fd] });
  child.unref();
  const pid = child.pid;
  if (pid === undefined) die(`${name} didn't start`);
  const started = ps(pid).started;
  if (started === undefined) die(`${name} (pid ${pid}) ended at once; see ${o.log}`);
  records.push({ name, pid, exe, started });
  writeFileSync(layout.pids, `${JSON.stringify(records, null, 2)}\n`, { mode: 0o600 });
  return pid;
}

/** Whether an engine answers on the socket now. */
async function answers(socket: string): Promise<boolean> {
  try {
    const s = await Bun.connect({ unix: socket, socket: { data() {} } });
    s.end();
    return true;
  } catch {
    return false;
  }
}

/** The add-ons each app's build made (`out/main/native`). */
function nativeAddOns(apps: readonly string[]): string[] {
  return apps.flatMap((dir) => { const at = join(dir, "out", "main", "native"); return existsSync(at) ? readdirSync(at).filter((n) => n.endsWith(".node")).map((n) => join(at, n)) : []; });
}

/** `du -sk` of the folders, in KiB. */
function sizeKiB(paths: readonly string[]): number {
  const r = run("du", ["-sk", ...paths.filter((p) => existsSync(p))]);
  return r.stdout.split("\n").reduce((n, l) => n + (Number(l.split("\t")[0]) || 0), 0);
}

async function main(): Promise<void> {
  const refused = devCopyRefusal(process.env);
  if (refused !== undefined) {
    console.error(refused);
    process.exit(2);
  }
  let args;
  try {
    args = parseDevCopyArgs(process.argv.slice(2));
  } catch (err) {
    die((err as Error).message);
  }
  const here = join(import.meta.dir, "..");
  let layout: DevCopyLayout;
  let ref: ReturnType<typeof refPlan>;
  try {
    const commonDir = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: here }).stdout.trim();
    if (commonDir === "") throw new Error("not inside a git checkout");
    layout = devCopyLayout({ commonDir, env: process.env, dryRun: args.dryRun });
    ref = refPlan(args.ref);
  } catch (err) {
    die((err as Error).message);
  }
  if (args.dryRun) {
    console.log(identityLine(undefined));
    for (const line of describeDevCopyPlan({ args, layout, ref })) console.log(line);
    return;
  }
  if (process.platform !== "darwin") die("the dev copy runs on macOS");
  const identityOf = devSigningIdentity();
  let identity;
  try {
    identity = identityOf();
  } catch (err) {
    die((err as Error).message);
  }
  console.log(identityLine(identity));

  const began = performance.now();
  const times: [string, number, string][] = [];
  const timed = async <T>(step: string, fn: () => Promise<T> | T, note = ""): Promise<T> => {
    const t = performance.now();
    const out = await fn();
    times.push([step, performance.now() - t, note]);
    say(`${step}: ${seconds(performance.now() - t)}${note !== "" ? ` (${note})` : ""}`);
    return out;
  };

  // 1. The commit.
  const sha = await timed("fetch", () => {
    git(["fetch", "--quiet", "origin"], layout.mainCheckout);
    return git(["rev-parse", "--verify", `${ref.rev}^{commit}`], layout.mainCheckout);
  });
  const mark = devCopyMark(sha, ref.branch);
  say(`commit ${sha}${ref.branch !== undefined ? ` (${ref.branch})` : ""}`);

  // Refused before anything is stopped: the commit's pinned Bun isn't this one.
  const pinned = run("git", ["show", `${sha}:.bun-version`], { cwd: layout.mainCheckout }).stdout.trim();
  if (pinned !== "" && pinned !== Bun.version) die(`this is Bun ${Bun.version}, but the commit pins ${pinned}: run it with the pinned Bun, scripts/pinned-bun run dev:copy <ref>`);
  const older = run("git", ["cat-file", "-e", `${sha}:packages/core/src/dev-copy.ts`], { cwd: layout.mainCheckout }).status !== 0;
  if (older) say(OLDER_COMMIT_LINE);

  // 2. The Keychain: stop before anything is built while the dev items are still bun's.
  if (transitionNeeded({ macos: true, defaultHome: isDefaultMossHome(layout.home, "dev"), unlocked: () => keychainUnlocked(null), bunOwnsItems: () => oldCreatorStillOwnsItems({ keychain: null, service: DEV_KEYCHAIN_SERVICE }) })) {
    console.error(TRANSITION_LINE);
    process.exit(1);
  }

  // 3. The previous dev copy.
  mkdirSync(join(layout.home, "run"), { recursive: true, mode: 0o700 });
  mkdirSync(layout.logs, { recursive: true });
  mkdirSync(join(layout.home, "dev-copy"), { recursive: true });
  // Another engine on the dev home (a `dev:daemon` the command didn't start) is never stopped from here: refused before anything is.
  const socket = resolveEndpoint(join(layout.home, "run")).path;
  const ourEngine = pidsToStop(parsePidRecords(existsSync(layout.pids) ? readFileSync(layout.pids, "utf8") : undefined), ps).stop.some((r) => r.name === "engine");
  if (!ourEngine && existsSync(socket) && (await answers(socket))) die(`an engine the dev copy didn't start already runs on ${layout.home} (its socket answers): stop it yourself, then dev:copy again`);
  await timed("stop", () => stopPrevious(layout));

  // 4. The build worktree, at the commit.
  const tree = layout.buildTree;
  await timed("checkout", () => {
    if (!existsSync(join(tree, ".git"))) git(["worktree", "add", "--detach", tree, sha], layout.mainCheckout);
    else git(["checkout", "--quiet", "--detach", "--force", sha], tree);
  });
  const pin = bunPinProblem(tree);
  if (pin !== null) die(`${pin} — run it with the pinned Bun: scripts/pinned-bun run dev:copy <ref>`);

  // 5. What changed.
  const stamps: Stamps = parseStamps(existsSync(layout.stamps) ? readFileSync(layout.stamps, "utf8") : undefined);
  const objectId = (path: string): string => {
    const r = run("git", ["rev-parse", `${sha}:${path}`], { cwd: tree });
    return r.status === 0 ? r.stdout.trim() : "none";
  };
  const keyOf = (step: DevCopyStep, extra: Record<string, string> = {}): string => stepKey({ ...Object.fromEntries(STEP_INPUTS[step].map((p) => [p, objectId(p)])), ...extra });
  const saveStamp = (step: DevCopyStep, key: string): void => {
    stamps.steps[step] = key;
    const tmp = `${layout.stamps}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(stamps, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, layout.stamps);
  };
  const ctx: DevBuildContext = { root: tree, identity: identityOf, log: (line) => say(`  ${line}`) };
  const step = async (name: DevCopyStep, extra: Record<string, string>, present: boolean, fn: () => Promise<void> | void): Promise<void> => {
    const key = keyOf(name, extra);
    if (!stepRuns(stamps, name, key, present)) {
      times.push([name, 0, "unchanged"]);
      say(`${name}: unchanged`);
      return;
    }
    await timed(name, fn);
    saveStamp(name, key);
  };
  const signedBy = { identity: identity.hash, bun: Bun.version };
  const cliPkg = JSON.parse(readFileSync(join(tree, "packages", "cli", "package.json"), "utf8")) as { scripts: Record<string, string> };
  const engine = devDaemonPlan({ argv: [], env: { MOSS_HOME: layout.home }, platform: "darwin", compileCoreScript: cliPkg.scripts["compile:core"] ?? "", pid: process.pid });
  const binary = join(tree, ...engine.binary.split("/"));
  const desktopDir = join(tree, "apps", "desktop");
  const mossDir = join(tree, "apps", "moss");
  try {
    await step("install", {}, existsSync(join(tree, "node_modules")), () => {
      // MOSS_DEV_COPY_MODULES_FROM: a checkout at the same bun.lock whose packages are already there. Every node_modules folder
      // of it is cloned into the build tree (APFS clones, `cp -c -R`) and nothing is installed, so no registry token is needed.
      const from = process.env.MOSS_DEV_COPY_MODULES_FROM;
      if (from) {
        const same = (f: string): boolean => existsSync(join(from, f)) && readFileSync(join(from, f), "utf8") === readFileSync(join(tree, f), "utf8");
        if (!same("bun.lock")) throw new DevBuildError(`MOSS_DEV_COPY_MODULES_FROM: ${from} has another bun.lock than this commit`);
        const found = spawnSync("find", [".", "-name", "node_modules", "-type", "d", "-prune"], { cwd: from, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
        if (found.status !== 0) throw new DevBuildError(`MOSS_DEV_COPY_MODULES_FROM: could not list ${from}`);
        const folders = found.stdout.split("\n").map((l) => l.replace(/^\.\//, "")).filter((l) => l !== "" && existsSync(join(tree, l, "..")));
        for (const folder of folders) {
          spawnSync("rm", ["-rf", join(tree, folder)], { stdio: "inherit" });
          const c = spawnSync("cp", ["-c", "-R", join(from, folder), join(tree, folder)], { stdio: "inherit" });
          if (c.status !== 0) throw new DevBuildError(`MOSS_DEV_COPY_MODULES_FROM: could not clone ${folder}`);
        }
        say(`  packages cloned from ${from} (${folders.length} folders), nothing installed`);
        return;
      }
      const r = spawnSync(process.execPath, ["install", "--frozen-lockfile"], { cwd: tree, stdio: "inherit" });
      if (r.status !== 0) {
        const hint = process.env.NODE_AUTH_TOKEN ? "" : " (the @waifucave scope is read from GitHub Packages, which needs NODE_AUTH_TOKEN; CONTRIBUTING.md says how)";
        throw new DevBuildError(`bun install failed (exit ${r.status ?? r.signal})${hint}`);
      }
    });
    await step("engine", signedBy, existsSync(binary), () => {
      buildDevEngine(ctx, engine.build!, binary);
      stageHolder(ctx, join(tree, "dist", "dev"), true);
    });
    const link = devLinkSidecarPlan({ repoRoot: tree, binary, linkBuild: LINK_BUILD, linkOutput: LINK_OUTPUT });
    await step("link", signedBy, existsSync(link.to), () => stageLinkSidecar(ctx, binary, true, true));
    await step("screen", signedBy, existsSync(join(tree, "dist", "dev", SCREEN_APP_FILE)), () => stageScreenApp(ctx, join(tree, "dist", "dev"), true));
    await step("model engine", signedBy, existsSync(localModelWithin(binary)), () => stageDevLocalEngine(ctx, binary, join(tree, "dist", "dev", "local-model-cache")));
    await timed("plugin bun", () => stageDevPluginBun(ctx, layout.home));
    await step("plugins", signedBy, existsSync(devBundledDir(layout.home)), async () => {
      const fetched = await buildDevPlugins(ctx, layout.home, join(tree, "dist", "dev", "plugin-fetch-cache"));
      for (const d of fetched.downloaded) say(`  downloaded ${d.url} (${humanSize(Math.round(d.bytes / 1024))})`);
    });
    for (const [name, dir] of [["desktop", desktopDir], ["moss", mossDir]] as const) {
      await step(name, {}, existsSync(join(dir, "out", "main", "index.js")), () => {
        const r = spawnSync(process.execPath, ["run", "build"], { cwd: dir, stdio: "inherit" });
        if (r.status !== 0) throw new DevBuildError(`the ${name} app's build failed (exit ${r.status ?? r.signal})`);
      });
    }
    const apps: { program: DevAppProgram; dir: string; exe: string }[] = [];
    await timed("sign apps", () => {
      // The apps' own add-ons (the trackpad's touches, the screen's windows): the hardened apps load only what the same team signed.
      for (const args of devNativeSignSteps(nativeAddOns([desktopDir, mossDir]), identity.hash)) {
        const r = run(args[0]!, args.slice(1));
        if (r.status !== 0) throw new DevBuildError(`${args.at(-1)} wasn't signed: ${r.stderr.trim().split("\n")[0]}`);
      }
      for (const [program, dir] of [["moss", mossDir], ["code", desktopDir]] as const) {
        const electron = electronFor(dir, (l) => say(`  ${l}`));
        apps.push({ program, dir, exe: ensureDevSignedApp({ root: tree, electron, program, host: program === "code", identity, log: (l) => say(`  ${l}`) }) });
      }
    });

    // 6. Start: the engine, its socket, then the apps.
    const records: PidRecord[] = [];
    const engineEnv = devEngineEnv(tree, devCopyEngineEnv(process.env, layout.home, mark, join(tree, DEV_APP_BUNDLE)) as NodeJS.ProcessEnv, {}, (l) => say(`  ${l}`));
    if (existsSync(socket) && (await answers(socket))) die(`an engine still answers on ${layout.home} after the stop: stop it yourself, then dev:copy again`);
    await timed("start engine", async () => {
      const since = Date.now() - 1000;
      const pid = startDetached("engine", binary, engine.args, { cwd: tree, env: engineEnv, log: join(layout.logs, "dev-copy-engine.log") }, records, layout);
      const fresh = (): boolean => existsSync(socket) && statSync(socket).mtimeMs >= since;
      for (let i = 0; i < 600 && !fresh(); i++) {
        if (!alive(pid)) die(`the engine ended before its socket was there; see ${join(layout.logs, "dev-copy-engine.log")} and ${join(layout.logs, "daemon.log")}`);
        await sleep(100);
      }
      if (!fresh()) die(`no engine socket at ${socket} after 60 s; see ${join(layout.logs, "daemon.log")}`);
    });
    await timed("start apps", () => {
      for (const a of apps) {
        const env = devCopyAppEnv(process.env, layout.home, mark);
        startDetached(a.program === "moss" ? "MOSS Dev" : "MOSS Code Dev", a.exe, [a.dir], { cwd: tree, env, log: join(layout.logs, `dev-copy-${a.program}.log`) }, records, layout);
      }
    });
    // Still running a moment later (a refusal at start ends an app at once).
    await sleep(3000);
    for (const r of records) if (!alive(r.pid)) say(`${r.name} (pid ${r.pid}) has already ended: see ${layout.logs}`);
  } catch (err) {
    if (err instanceof DevBuildError || err instanceof Error) die(err.message);
    throw err;
  }

  // 7. The summary.
  const total = performance.now() - began;
  say(`running ${mark}: MOSS Dev and MOSS Code Dev on ${layout.home}`);
  for (const [name, ms, note] of times) say(`  ${name.padEnd(12)} ${seconds(ms)}${note !== "" ? ` (${note})` : ""}`);
  say(`total ${seconds(total)}`);
  say(`disk: ${humanSize(sizeKiB([tree]))} in ${tree} (the worktree, its node_modules, builds and the plugin download cache)`);
  for (const line of LEFT_OUT) say(line);
  if (older) say(OLDER_COMMIT_LINE);
}

await main();
