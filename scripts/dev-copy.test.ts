// `bun run dev:copy` (scripts/dev-copy.ts and dev-copy-lib.ts). Nothing here builds, signs, starts or stops anything: the command
// itself runs only as a dry run, on a throwaway home, with the controller's variable set in that child's own environment.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appIdentity } from "../apps/desktop/src/main/identity";
import { locateDaemonBinary } from "../packages/app-release/src/engine-launch";
import { mossIdentity } from "../apps/moss/src/main/identity";
import { followInstalledHost, lookForInstalledHost } from "../packages/app-release/src/dev-copy";
import { devCopyHostBundle } from "../packages/core/src/dev-copy";
import { hostHelperPath } from "../packages/core/src/host/world";
import { helperSocketPath } from "../packages/core/src/computer-use/protocol";
import { loginLabel } from "../packages/core/src/platform/login/render";
import { resolveEndpoint } from "../packages/core/src/platform/transport";
import { keychainService } from "../packages/core/src/profile";
import { DEV_COPY_GATE_ENV, devCopyAppEnv, devCopyEngineEnv, devCopyHostExe, devCopyHostToStop, devCopyLayout, devCopyMark, devCopyRefusal, devNativeSignSteps, LEFT_OUT, parseDevCopyArgs, parsePidRecords, parseStamps, pidsToStop, refPlan, STEP_INPUTS, stepKey, stepRuns, STRIPPED_ENV, TRANSITION_LINE, transitionNeeded, type PidRecord } from "./dev-copy-lib";

const scratch = mkdtempSync(join(tmpdir(), "moss-dev-copy-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SCRIPT = join(import.meta.dir, "dev-copy.ts");
/** The dry run in a child: no controller variable unless given, a throwaway home. */
function dryRun(extra: Record<string, string>, args: string[] = ["--dry-run", "lane/x"]) {
  const env: Record<string, string | undefined> = { ...process.env, MOSS_HOME: join(scratch, "home"), ...extra };
  if (!(DEV_COPY_GATE_ENV in extra)) delete env[DEV_COPY_GATE_ENV];
  return spawnSync(process.execPath, [SCRIPT, ...args], { env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000 });
}

describe("only the controller runs it", () => {
  test("refused without MOSS_DEV_COPY_BY_CONTROLLER, the dry run too", () => {
    expect(devCopyRefusal({})).toContain(DEV_COPY_GATE_ENV);
    expect(devCopyRefusal({ [DEV_COPY_GATE_ENV]: "" })).toContain("refused");
    const r = dryRun({});
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(`refused: only the controller runs the dev copy (${DEV_COPY_GATE_ENV} isn't set)`);
    expect(r.stdout).toBe("");
  });

  test("runs with it: the dry run prints the identity line first, then the plan, on the throwaway home; stdin doesn't matter", () => {
    expect(devCopyRefusal({ [DEV_COPY_GATE_ENV]: "1" })).toBeUndefined();
    const r = dryRun({ [DEV_COPY_GATE_ENV]: "1" });
    expect(r.status).toBe(0);
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines[0]).toBe("dev:copy: signing identity: not looked up (dry run)");
    expect(lines[1]).toContain("dry run: nothing is fetched, built, signed, stopped or started");
    expect(r.stdout).toContain(`home     ${join(scratch, "home")}`);
    expect(r.stdout).toContain("lane/x → origin/lane/x (branch lane/x)");
    expect(r.stdout).toContain("MOSS Host Dev.app");
    expect(r.stdout).toContain("no message pill while the installed MOSS runs");
  });

  test("a ref is a commit or a pushed branch", () => {
    expect(parseDevCopyArgs(["lane/x"])).toEqual({ ref: "lane/x", dryRun: false });
    expect(parseDevCopyArgs(["--dry-run", "abc1234"])).toEqual({ ref: "abc1234", dryRun: true });
    expect(() => parseDevCopyArgs([])).toThrow("usage");
    expect(() => parseDevCopyArgs(["a", "b"])).toThrow("usage");
    expect(refPlan("ed7274917c")).toEqual({ rev: "ed7274917c" });
    expect(refPlan("lane-int/moss")).toEqual({ rev: "origin/lane-int/moss", branch: "lane-int/moss" });
    expect(refPlan("origin/lane/x")).toEqual({ rev: "origin/lane/x", branch: "lane/x" });
    expect(() => refPlan("lane/../x")).toThrow("not a branch");
  });

  test("the window mark: the branch and the short commit, or the commit alone", () => {
    expect(devCopyMark("abc1234def5678", "lane/x")).toBe("lane/x · abc1234");
    expect(devCopyMark("abc1234def5678")).toBe("abc1234");
  });
});

describe("the dev copy is not the installed apps", () => {
  const layout = devCopyLayout({ commonDir: "/w/WaifuCave/main/.git", env: {}, userHome: "/Users/u", dryRun: false });

  test("its home, its own build worktree beside the main checkout, its records in the dev home", () => {
    expect(layout).toEqual({
      mainCheckout: "/w/WaifuCave/main", buildTree: "/w/WaifuCave/dev-copy", home: "/Users/u/.moss-dev",
      stamps: "/Users/u/.moss-dev/dev-copy/stamps.json", pids: "/Users/u/.moss-dev/run/dev-copy.pids", logs: "/Users/u/.moss-dev/logs",
    });
    expect(() => devCopyLayout({ commonDir: "/w/c/.git", env: { MOSS_HOME: "/tmp/other" }, userHome: "/Users/u", dryRun: false })).toThrow("dev profile's home");
    expect(() => devCopyLayout({ commonDir: "/w/c/.git", env: { MOSS_HOME: "/Users/u/.moss" }, userHome: "/Users/u", dryRun: true })).toThrow("dist home");
  });

  test("home, Keychain service, launch label, every socket, bundle ids, product names and user data all differ", () => {
    expect(layout.home).not.toBe("/Users/u/.moss");
    expect(keychainService("dev")).toBe("com.waifucave.moss.core.dev");
    expect(keychainService("dist")).toBe("com.waifucave.moss.core");
    expect(loginLabel("dev")).not.toBe(loginLabel("dist"));
    const sockets = (home: string) => [resolveEndpoint(join(home, "run"), "darwin").path, helperSocketPath(home)];
    const dist = sockets("/Users/u/.moss");
    sockets(layout.home).forEach((dev, i) => {
      expect(dev).not.toBe(dist[i]);
      expect(dev.startsWith("/Users/u/.moss-dev/run/")).toBe(true);
    });
    expect(appIdentity("dev")).toEqual({ profile: "dev", appId: "com.waifucave.moss.code.dev", productName: "MOSS Code Dev" });
    expect(appIdentity("dist").appId).toBe("com.waifucave.moss.code");
    expect(mossIdentity("dev")).toEqual({ profile: "dev", appId: "com.waifucave.moss.dev", productName: "MOSS Dev" });
    expect(mossIdentity("dist").appId).toBe("com.waifucave.moss");
    // Electron names the user-data folder after the product name.
    const userData = (name: string) => join("/Users/u/Library/Application Support", name);
    expect(userData(appIdentity("dev").productName)).not.toBe(userData(appIdentity("dist").productName));
    expect(userData(mossIdentity("dev").productName)).not.toBe(userData(mossIdentity("dist").productName));
  });
});

describe("what the dev copy leaves out", () => {
  const base = { PATH: "/bin", MOSS_DAEMON_BIN: "/x/moss-core", MOSS_HOST_COMMAND: "[]", MOSS_USER_DATA: "/x", MOSS_APP_TOKEN: "t", MOSS_KEYCHAIN_SERVICE: "s", MOSS_DEV_COPY_HOST: "/x/Other.app", [DEV_COPY_GATE_ENV]: "1", MOSS_HOME: "/Users/u/.moss" };

  test("no login item: the apps get no engine binary, no host command and no host of their own to start; the dev home and profile, as the dev copy", () => {
    const env = devCopyAppEnv(base, "/Users/u/.moss-dev", "lane/x · abc1234");
    for (const k of STRIPPED_ENV) expect(env[k]).toBeUndefined();
    expect(env).toMatchObject({ PATH: "/bin", MOSS_HOME: "/Users/u/.moss-dev", MOSS_PROFILE: "dev", MOSS_DEV_COPY: "1", MOSS_DEV_COPY_MARK: "lane/x · abc1234" });
    const engine = devCopyEngineEnv(base, "/Users/u/.moss-dev", "abc1234");
    expect(engine.MOSS_DAEMON_BIN).toBeUndefined();
    expect(engine.MOSS_HOST_COMMAND).toBeUndefined();
    expect(engine[DEV_COPY_GATE_ENV]).toBeUndefined();
    expect(engine).toMatchObject({ MOSS_HOME: "/Users/u/.moss-dev", MOSS_PROFILE: "dev", MOSS_DEV_COPY: "1", MOSS_DEV_COPY_MARK: "abc1234" });
    // Unpackaged with that environment, an app finds no engine to start, so it never registers a login item or starts one.
    expect(locateDaemonBinary({ env: env as NodeJS.ProcessEnv, packaged: false })).toBeUndefined();
    expect(locateDaemonBinary({ env: base as NodeJS.ProcessEnv, packaged: false })).toBe("/x/moss-core");
  });

  test("the command never runs autostart, the transition or a Keychain write, and registers no native host, shortcut or URL handler", () => {
    const source = readFileSync(join(import.meta.dir, "dev-copy.ts"), "utf8") + readFileSync(join(import.meta.dir, "dev-copy-lib.ts"), "utf8");
    expect(source).not.toMatch(/["']autostart["']/);
    expect(source).not.toContain("transitionDevKeychain");
    expect(source).not.toMatch(/Bun\.secrets|add-generic-password|NativeMessagingHosts|writeHostManifests|globalShortcut|setAsDefaultProtocolClient/);
    expect(source).not.toMatch(/pkill|killall/);
    expect(LEFT_OUT.join("\n")).toContain("no message pill while the installed MOSS runs");
    expect(LEFT_OUT.join("\n")).toContain("no global shortcut");
    expect(LEFT_OUT.join("\n")).toContain("no login item");
    expect(LEFT_OUT.join("\n")).toContain("no update check");
    expect(LEFT_OUT.join("\n")).toContain("no browser native host");
  });

  test("the transition-needed case stops with the one line naming the owner's command; the keychain is asked only on the default home", () => {
    expect(TRANSITION_LINE).toContain("bun run dev:daemon --transition");
    let asked = 0;
    const ask = () => { asked++; return true; };
    expect(transitionNeeded({ macos: true, defaultHome: true, unlocked: ask, bunOwnsItems: ask })).toBe(true);
    expect(transitionNeeded({ macos: true, defaultHome: true, unlocked: () => true, bunOwnsItems: () => false })).toBe(false);
    asked = 0;
    expect(transitionNeeded({ macos: true, defaultHome: false, unlocked: ask, bunOwnsItems: ask })).toBe(false);
    expect(asked).toBe(0);
  });
});

describe("the dev copy's background host", () => {
  const CODE = "/w/dev-copy/dist/dev/app/MOSS Code Dev.app", EXE = `${CODE}/Contents/Frameworks/MOSS Host Dev.app/Contents/MacOS/MOSS Host Dev`;

  test("the engine is told the app that carries it, of this build tree alone; it finds that helper, the dev one, and no other", () => {
    const env = devCopyEngineEnv({ MOSS_DEV_COPY_HOST: "/x/Other.app" }, "/Users/u/.moss-dev", "abc1234", CODE);
    expect(devCopyHostBundle(env, "dev", false)).toBe(CODE);
    expect(devCopyHostExe(CODE)).toBe(EXE);
    expect(EXE.startsWith(`${hostHelperPath(CODE, "dev")}/`)).toBe(true);
    expect(hostHelperPath(CODE, "dist")).not.toBe(hostHelperPath(CODE, "dev"));
    // Never for a release build, the dist profile, or an engine the command didn't start; the command hands the signed MOSS Code Dev.app it made with a host.
    expect([devCopyHostBundle(env, "dev", true), devCopyHostBundle(env, "dist", false), devCopyHostBundle({ MOSS_DEV_COPY_HOST: CODE }, "dev", false)]).toEqual([undefined, undefined, undefined]);
    expect(devCopyEngineEnv({ MOSS_DEV_COPY_HOST: "/x/Other.app" }, "/h", "abc1234").MOSS_DEV_COPY_HOST).toBeUndefined();
    const source = readFileSync(SCRIPT, "utf8");
    expect(source).toContain('host: program === "code"');
    expect(source).toContain("join(tree, DEV_APP_BUNDLE)) as NodeJS.ProcessEnv");
  });

  test("replaced, the one left running is ended: by the dev home's lock, and only while it is this command's own helper; the installed host never", () => {
    const at = "Tue 29 Dec 22:00:00 2026";
    const ps = (command: string) => () => ({ started: at, command });
    expect(devCopyHostToStop("4242\n", EXE, ps(EXE))).toEqual({ name: "MOSS Host Dev", pid: 4242, exe: EXE, started: at });
    expect(devCopyHostToStop("4242\n", EXE, ps("/Applications/MOSS.app/Contents/Frameworks/MOSS Host.app/Contents/MacOS/MOSS Host"))).toBeUndefined();
    expect(devCopyHostToStop("4242\n", EXE, ps(`${EXE}-other`))).toBeUndefined();
    expect(devCopyHostToStop("4242\n", EXE, () => ({}))).toBeUndefined();
    for (const none of [undefined, "", "1", "x"]) expect(devCopyHostToStop(none, EXE, ps(EXE))).toBeUndefined();
  });

  test("the installed MOSS's host is known by its own lock's pid and its program", async () => {
    const user = join(scratch, "user");
    const lock = join(user, ".moss", "run", "host.lock");
    const dist = "/Applications/MOSS.app/Contents/Frameworks/MOSS Host.app/Contents/MacOS/MOSS Host";
    rmSync(user, { recursive: true, force: true });
    expect(await lookForInstalledHost({ userHome: user, image: async () => dist, alive: () => true })).toBe(false);
    mkdirSync(join(user, ".moss", "run"), { recursive: true });
    writeFileSync(lock, "4242\n");
    expect(await lookForInstalledHost({ userHome: user, image: async () => dist, alive: () => true })).toBe(true);
    expect(await lookForInstalledHost({ userHome: user, image: async () => dist, alive: () => false })).toBe(false);
    expect(await lookForInstalledHost({ userHome: user, image: async () => EXE, alive: () => true })).toBe(false);
    expect(readFileSync(lock, "utf8")).toBe("4242\n");
  });

  test("it is looked for now and then, and said once and at each change", async () => {
    const answers = [true, true, false, false, true], heard: boolean[] = [];
    const end = followInstalledHost((up) => { heard.push(up); }, async () => answers.shift() ?? true, 2);
    await Bun.sleep(60);
    end();
    expect(heard).toEqual([true, false, true]);
  });
});

test("the apps' own add-ons are signed with the dev identity, which the hardened apps need to load them (the four-finger tap's touches)", () => {
  expect(devNativeSignSteps(["/t/apps/desktop/out/main/native/touches.node"], "A".repeat(40))).toEqual([["codesign", "--force", "--sign", "A".repeat(40), "--options", "runtime", "--timestamp=none", "/t/apps/desktop/out/main/native/touches.node"]]);
  expect(readFileSync(SCRIPT, "utf8")).toContain("devNativeSignSteps(nativeAddOns([desktopDir, mossDir]), identity.hash)");
});

describe("stopping the previous dev copy", () => {
  const rec = (name: string, pid: number, exe: string): PidRecord => ({ name, pid, exe, started: "Fri 18 Dec 13:00:28 2026" });
  const records = [rec("engine", 101, "/t/dist/dev/moss-core"), rec("MOSS Dev", 102, "/t/dist/dev/app/MOSS Dev.app/Contents/MacOS/Electron"), rec("MOSS Code Dev", 103, "/t/x"), rec("gone", 104, "/t/y")];

  test("signals only the pids it recorded that still run what it started (same start time, same program); never a reused or gone pid", () => {
    const now: Record<number, { started?: string; command?: string }> = {
      101: { started: "Fri 18 Dec 13:00:28 2026", command: "/t/dist/dev/moss-core daemon run" },
      102: { started: "Fri 18 Dec 13:00:28 2026", command: "/t/dist/dev/app/MOSS Dev.app/Contents/MacOS/Electron /t/apps/moss" },
      103: { started: "Sat 19 Dec 09:00:00 2026", command: "/t/x" },
    };
    const r = pidsToStop(records, (pid) => now[pid] ?? {});
    expect(r.stop.map((x) => x.pid)).toEqual([101, 102]);
    expect(r.leave.map((x) => [x.record.pid, x.why])).toEqual([[103, "its pid now belongs to another process (another start time)"], [104, "no longer running"]]);
    const other = pidsToStop([records[0]!], () => ({ started: "Fri 18 Dec 13:00:28 2026", command: "/t/dist/dev/moss-core-other daemon run" }));
    expect(other.stop).toEqual([]);
    // The record written in another region's order than `ps` says it now.
    const engine = "/t/dist/dev/moss-core daemon run";
    expect(pidsToStop([records[0]!], () => ({ started: "Fri Dec 18 13:00:28 2026", command: engine })).stop).toEqual([records[0]!]);
    expect(pidsToStop([{ ...records[0]!, started: "Fri Jan  1 02:21:33 2027" }], () => ({ started: "Fri  1 Jan 02:21:33 2027", command: engine })).stop).toHaveLength(1);
    expect(pidsToStop([records[0]!], () => ({ started: "Fri Dec 18 13:00:29 2026", command: engine })).stop).toEqual([]);
  });

  test("a record it can't read names nothing", () => {
    expect(parsePidRecords(undefined)).toEqual([]);
    expect(parsePidRecords("{")).toEqual([]);
    expect(parsePidRecords(JSON.stringify([{ name: "x", pid: 1, exe: "/a", started: "s" }, { name: "y", pid: 7, exe: "rel", started: "s" }, rec("ok", 9, "/a")]))).toEqual([rec("ok", 9, "/a")]);
  });
});

describe("only what changed is rebuilt", () => {
  test("a step is skipped when its key is the one stamped and what it makes is there", () => {
    const key = stepKey({ packages: "aaa", "bun.lock": "bbb" });
    expect(stepKey({ "bun.lock": "bbb", packages: "aaa" })).toBe(key);
    expect(stepKey({ packages: "aab", "bun.lock": "bbb" })).not.toBe(key);
    const stamps = parseStamps(JSON.stringify({ version: 1, steps: { engine: key, nope: "x" } }));
    expect(stamps.steps).toEqual({ engine: key });
    expect(stepRuns(stamps, "engine", key, true)).toBe(false);
    expect(stepRuns(stamps, "engine", key, false)).toBe(true);
    expect(stepRuns(stamps, "engine", stepKey({ packages: "zzz" }), true)).toBe(true);
    expect(stepRuns(stamps, "desktop", key, true)).toBe(true);
    expect(parseStamps("not json")).toEqual({ version: 1, steps: {} });
  });

  test("each step's inputs are named: bun install on bun.lock, the apps on their own folder and the packages", () => {
    expect(STEP_INPUTS.install).toContain("bun.lock");
    for (const app of ["desktop", "moss"] as const) expect(STEP_INPUTS[app]).toEqual([`apps/${app}`, "packages", "bun.lock", "plugins", "native/input", "scripts/test-build.ts"]);
    expect(STEP_INPUTS.plugins).toContain("plugins");
    // A change to the build steps alone rebuilds what they make.
    for (const f of ["scripts/dev-engine.ts", "scripts/dev-daemon-lib.ts", "scripts/dev-copy-lib.ts", "scripts/seal-bun-doors.ts", "scripts/bundled-binaries.ts", "scripts/build-daemon.ts"]) expect(STEP_INPUTS.engine).toContain(f);
    expect(STEP_INPUTS.plugins).toContain("scripts/dev-plugin-stage.ts");
  });
});
