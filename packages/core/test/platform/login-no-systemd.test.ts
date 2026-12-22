// A Linux with no `systemctl --user` to reach (no systemctl, no user bus, a container, WSL without systemd): the engine is started directly,
// login start is the desktop's autostart entry (which starts the app, which starts the engine), and the status says so. Every command goes
// through a recording runner and the engine's spawn through a recording seam: nothing here runs systemctl or an engine.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasUserManager, liveLoginOsDeps, type Runner } from "../../src/platform/login/live";
import { enableWouldChangeNothing, loginDisable, loginEnable, loginStatus, NO_USER_MANAGER_NOTE, type LoginOsDeps } from "../../src/platform/login/manager";
import { appUnitName, xdgAutostartPath, type LoginSpec } from "../../src/platform/login/render";
import { startDaemonThroughOs } from "../../src/platform/login/start";

function recorder(answers: Array<[string, boolean, string?]> = []) {
  const calls: string[] = [];
  const run: Runner = async (argv) => {
    const line = argv.join(" ");
    calls.push(line);
    const hit = answers.find(([m]) => line.startsWith(m));
    return { ok: hit ? hit[1] : true, out: hit?.[2] ?? "" };
  };
  return { run, calls };
}

/** A user manager that cannot be reached: every `systemctl --user` fails the way a container's does. */
const NO_MANAGER: Array<[string, boolean, string?]> = [["systemctl", false, "Failed to connect to bus: No medium found"]];

function spec(extra: Partial<LoginSpec> = {}): LoginSpec {
  const root = mkdtempSync(join(tmpdir(), "moss-nosystemd-"));
  const bin = join(root, "moss-core");
  writeFileSync(bin, "#!/bin/sh\n");
  const appBin = join(root, "moss-app");
  writeFileSync(appBin, "#!/bin/sh\n");
  return { os: "linux", bin, home: join(root, ".moss"), logsDir: join(root, "logs"), profile: "dist", homedir: root, app: { bin: appBin }, ...extra };
}

function fakeOs(manager: boolean | undefined, calls: string[] = []): LoginOsDeps {
  return {
    ...(manager === undefined ? {} : { hasUserManager: async () => manager }),
    async register() { calls.push("register"); return true; },
    async unregister() { calls.push("unregister"); },
    async query() { calls.push("query"); return "absent"; },
    async unitState() { calls.push("unitState"); return "inactive"; },
  };
}

describe("starting the engine where systemctl --user cannot be reached", () => {
  test("the engine is started directly: its own supervise, MOSS_HOME set, output to its log, and the start is reported as taken", async () => {
    const s = spec();
    mkdirSync(join(s.homedir!, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(join(s.homedir!, ".config", "systemd", "user", "moss-core.service"), "[Service]\n");
    const r = recorder(NO_MANAGER);
    const spawned: Array<{ argv: readonly string[]; env: Record<string, string>; log: string }> = [];
    const out = await startDaemonThroughOs(s, r.run, (argv, env, log) => { spawned.push({ argv, env, log }); return 4242; });
    expect(out).toBe("started");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.argv).toEqual([s.bin, "supervise"]);
    expect(spawned[0]!.env.MOSS_HOME).toBe(s.home);
    expect(spawned[0]!.env.MOSS_PROFILE).toBeUndefined();
    expect(spawned[0]!.log.startsWith(s.logsDir)).toBe(true);
  });

  test("the dev profile's engine is started with MOSS_PROFILE=dev, as its unit sets it", async () => {
    const s = spec({ profile: "dev" });
    mkdirSync(join(s.homedir!, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(join(s.homedir!, ".config", "systemd", "user", "moss-core-dev.service"), "[Service]\n");
    const spawned: Array<Record<string, string>> = [];
    expect(await startDaemonThroughOs(s, recorder(NO_MANAGER).run, (_a, env) => { spawned.push(env); return 1; })).toBe("started");
    expect(spawned[0]!.MOSS_PROFILE).toBe("dev");
  });

  test("with no login item installed it is still not-installed, and nothing is started", async () => {
    const spawned: unknown[] = [];
    expect(await startDaemonThroughOs(spec(), recorder(NO_MANAGER).run, () => { spawned.push(1); return 1; })).toBe("not-installed");
    expect(spawned).toEqual([]);
  });

  test("an engine that is not on disk is refused as failed, not started", async () => {
    const s = spec({ bin: "/nonexistent/moss-core" });
    mkdirSync(join(s.homedir!, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(join(s.homedir!, ".config", "systemd", "user", "moss-core.service"), "[Service]\n");
    const spawned: unknown[] = [];
    expect(await startDaemonThroughOs(s, recorder(NO_MANAGER).run, () => { spawned.push(1); return 1; })).toBe("failed");
    expect(spawned).toEqual([]);
  });

  test("a spawn that throws is reported as failed", async () => {
    const s = spec();
    mkdirSync(join(s.homedir!, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(join(s.homedir!, ".config", "systemd", "user", "moss-core.service"), "[Service]\n");
    expect(await startDaemonThroughOs(s, recorder(NO_MANAGER).run, () => { throw new Error("spawn refused"); })).toBe("failed");
  });

  test("with a user manager that works, systemctl starts the unit and nothing is spawned", async () => {
    const r = recorder();
    const spawned: unknown[] = [];
    expect(await startDaemonThroughOs(spec(), r.run, () => { spawned.push(1); return 1; })).toBe("started");
    expect(r.calls).toEqual(["systemctl --user start moss-core.service"]);
    expect(spawned).toEqual([]);
  });

  test("a unit systemd could not start, with the user manager there, is still failed and nothing is spawned", async () => {
    const s = spec();
    mkdirSync(join(s.homedir!, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(join(s.homedir!, ".config", "systemd", "user", "moss-core.service"), "[Service]\n");
    const spawned: unknown[] = [];
    expect(await startDaemonThroughOs(s, recorder([["systemctl --user start", false, "Job failed"]]).run, () => { spawned.push(1); return 1; })).toBe("failed");
    expect(spawned).toEqual([]);
  });
});

describe("telling a user manager that is there from one that is not", () => {
  test("systemctl missing or unable to reach a manager is no manager; one that answers is a manager", async () => {
    expect(await hasUserManager(recorder([["systemctl", false, "spawn systemctl ENOENT"]]).run)).toBe(false);
    expect(await hasUserManager(recorder([["systemctl", false, "System has not been booted with systemd as init system"]]).run)).toBe(false);
    expect(await hasUserManager(recorder().run)).toBe(true);
  });

  test("a manager that does not answer within the limit is taken as there (a slow one is not a missing one)", async () => {
    const hang: Runner = () => new Promise(() => {});
    expect(await hasUserManager(hang, 50)).toBe(true);
  });

  test("the live deps answer it from the runner", async () => {
    expect(await liveLoginOsDeps(recorder(NO_MANAGER).run).hasUserManager!(spec())).toBe(false);
    expect(await liveLoginOsDeps(recorder().run).hasUserManager!(spec())).toBe(true);
  });
});

describe("login start with no user service manager", () => {
  test("enable writes the entries, registers nothing with systemctl, does not fail, and says when the engine starts", async () => {
    const s = spec();
    const calls: string[] = [];
    const st = await loginEnable(s, fakeOs(false, calls));
    expect(calls).toEqual([]);
    expect(st.registered).toBe(true);
    expect(st.state).toBe("enabled");
    expect(st.note).toBe(NO_USER_MANAGER_NOTE);
    expect(NO_USER_MANAGER_NOTE).toBe("starts when you open MOSS; this system has no user service manager");
    expect(existsSync(join(s.homedir!, ".config", "systemd", "user", "moss-core.service"))).toBe(true);
  });

  test("the desktop's autostart entry starts the app's executable itself, never through systemctl", async () => {
    const s = spec();
    await loginEnable(s, fakeOs(false));
    const entry = readFileSync(xdgAutostartPath(s)!, "utf8");
    expect(entry).not.toContain("systemctl");
    expect(entry).not.toContain(appUnitName(s.profile));
    expect(entry).toMatch(new RegExp(`^Exec=env MOSS_HOME=\\S+ ${s.app!.bin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
    expect(entry).toContain(`TryExec=${s.app!.bin}`);
  });

  test("a path with a space or a quote is one argument in the entry's Exec", async () => {
    const s = spec();
    const odd = join(s.homedir!, 'my "apps"', "moss app");
    mkdirSync(join(s.homedir!, 'my "apps"'), { recursive: true });
    writeFileSync(odd, "#!/bin/sh\n");
    await loginEnable({ ...s, app: { bin: odd } }, fakeOs(false));
    const exec = /^Exec=(.*)$/m.exec(readFileSync(xdgAutostartPath(s)!, "utf8"))![1]!;
    expect(exec).toContain(`"${odd.replace(/"/g, '\\\\"')}"`);
  });

  test("the status says the sentence, asks no service manager for the unit's state, and the entry is login start", async () => {
    const s = spec();
    await loginEnable(s, fakeOs(false));
    const calls: string[] = [];
    const st = await loginStatus(s, fakeOs(false, calls));
    expect(st.note).toBe(NO_USER_MANAGER_NOTE);
    expect(st.state).toBe("enabled");
    expect(st.unitState).toBeUndefined();
    expect(calls).not.toContain("unitState");
  });

  test("disable takes the entry away and leaves the engine startable", async () => {
    const s = spec();
    await loginEnable(s, fakeOs(false));
    const calls: string[] = [];
    const st = await loginDisable(s, fakeOs(false, calls));
    expect(calls).toEqual([]);
    expect(st.state).toBe("disabled");
    expect(existsSync(xdgAutostartPath(s)!)).toBe(false);
    expect(existsSync(join(s.homedir!, ".config", "systemd", "user", "moss-core.service"))).toBe(true);
    expect((await loginStatus(s, fakeOs(false))).state).toBe("disabled");
  });

  test("an enable run again changes nothing (the app need not run it at every start)", async () => {
    const s = spec();
    await loginEnable(s, fakeOs(false));
    expect(enableWouldChangeNothing(s)).toBe(true);
  });

  test("with no app (a terminal-only install) there is no entry: enable succeeds and login start is off", async () => {
    const s = spec({ app: undefined });
    const st = await loginEnable(s, fakeOs(false));
    expect(st.registered).toBe(true);
    expect(st.state).toBe("disabled");
    expect(st.note).toBe(NO_USER_MANAGER_NOTE);
  });
});

describe("login start where the user manager works: nothing changes", () => {
  test("enable registers through systemctl, the entry starts the app's unit, and the status carries no note", async () => {
    const s = spec();
    const calls: string[] = [];
    const st = await loginEnable(s, fakeOs(true, calls));
    expect(calls).toEqual(["register"]);
    expect(st.note).toBeUndefined();
    expect(readFileSync(xdgAutostartPath(s)!, "utf8")).toContain(`Exec=systemctl --user start ${appUnitName(s.profile)}`);
    const status = await loginStatus(s, fakeOs(true, calls));
    expect(status.note).toBeUndefined();
    expect(calls).toContain("unitState");
  });

  test("a set of deps that cannot say (the older shape) is taken as a working manager", async () => {
    const s = spec();
    const calls: string[] = [];
    const st = await loginEnable(s, fakeOs(undefined, calls));
    expect(calls).toEqual(["register"]);
    expect(st.note).toBeUndefined();
  });
});
