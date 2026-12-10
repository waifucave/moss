import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enableWouldChangeNothing, launchdPlistToLoad, loginDisable, loginEnable, loginRefresh, loginRemove, loginStatus, type LoginOsDeps, type TaskDef } from "../../src/platform/login/manager";
import { appUnitPath, loginUnitPath, parkedPlistPath, xdgAutostartPath, type LoginSpec } from "../../src/platform/login/render";

function fakeOs() {
  const calls: Array<{ op: string; loginOn?: boolean; tasks?: readonly TaskDef[] }> = [];
  let state: "on" | "off" | "absent" = "absent";
  const os: LoginOsDeps = {
    async register(_s, o) { calls.push({ op: "register", loginOn: o.loginOn, tasks: o.tasks }); state = o.loginOn ? "on" : "off"; return true; },
    async unregister() { calls.push({ op: "unregister" }); state = "absent"; },
    async query() { return state; },
  };
  return { os, calls };
}

function spec(os: "darwin" | "linux" | "win32", app = false): LoginSpec {
  const home = mkdtempSync(join(tmpdir(), "moss-login-"));
  return {
    os, bin: "/opt/moss/moss-core", home: join(home, ".moss"), logsDir: join(home, ".moss/logs"), profile: "dist", homedir: home,
    ...(app ? { app: { bin: os === "darwin" ? "/Applications/MOSS Code.app" : "/opt/moss-code/moss-code" } } : {}),
  };
}

describe("login manager", () => {
  test("an enable that would write nothing new is said as such (macOS, Linux); a different binary, a parked item or a missing file is a change", async () => {
    const s = spec("darwin");
    const f = fakeOs();
    expect(enableWouldChangeNothing(s)).toBe(false); // nothing written yet
    await loginEnable(s, f.os);
    expect(enableWouldChangeNothing(s)).toBe(true);
    expect(enableWouldChangeNothing({ ...s, bin: "/elsewhere/moss-core" })).toBe(false);
    await loginDisable(s, f.os);
    expect(enableWouldChangeNothing(s)).toBe(false); // parked: an enable moves it back
    const l = spec("linux", true);
    await loginEnable(l, f.os);
    expect(enableWouldChangeNothing(l)).toBe(true);
    expect(enableWouldChangeNothing({ ...l, host: { bin: "/opt/moss/host" } })).toBe(false);
    expect(enableWouldChangeNothing(spec("win32"))).toBeUndefined();
  });

  test("macOS: enable writes the login item; disable parks it, so the daemon stays startable", async () => {
    const s = spec("darwin");
    const f = fakeOs();
    expect((await loginEnable(s, f.os)).state).toBe("enabled");
    expect(readFileSync(loginUnitPath(s)!, "utf8")).toContain("<string>supervise</string>");
    expect(launchdPlistToLoad(s)).toBe(loginUnitPath(s));
    expect((await loginStatus(s, f.os)).state).toBe("enabled");

    await loginDisable(s, f.os);
    expect(existsSync(loginUnitPath(s)!)).toBe(false); // launchd won't load it at login
    expect(existsSync(parkedPlistPath(s))).toBe(true);
    expect(launchdPlistToLoad(s)).toBe(parkedPlistPath(s)); // where `daemon start` bootstraps from
    expect((await loginStatus(s, f.os)).state).toBe("disabled");
    expect(f.calls.at(-1)).toMatchObject({ op: "register", loginOn: false });

    await loginEnable(s, f.os);
    expect(existsSync(parkedPlistPath(s))).toBe(false);
    expect(existsSync(loginUnitPath(s)!)).toBe(true);
  });

  test("Linux: disable keeps the unit (startable on demand) and drops the XDG entry", async () => {
    const s = spec("linux", true);
    const f = fakeOs();
    await loginEnable(s, f.os);
    expect(existsSync(loginUnitPath(s)!)).toBe(true);
    expect(readFileSync(appUnitPath(s)!, "utf8")).toContain('ExecStart="/opt/moss-code/moss-code"');
    expect(existsSync(xdgAutostartPath(s)!)).toBe(true);
    expect((await loginStatus(s, f.os)).state).toBe("enabled");

    await loginDisable(s, f.os);
    expect(existsSync(loginUnitPath(s)!)).toBe(true);
    expect(existsSync(appUnitPath(s)!)).toBe(true);
    expect(existsSync(xdgAutostartPath(s)!)).toBe(false);
    expect((await loginStatus(s, f.os)).state).toBe("disabled");
  });

  test("Windows: the daemon's task with its trigger on or off, and the app's task", async () => {
    const s = spec("win32", true);
    const f = fakeOs();
    expect((await loginStatus(s, f.os)).state).toBe("not-installed");
    await loginEnable(s, f.os);
    const on = f.calls.at(-1)!.tasks!;
    expect(on.map((t) => t.name)).toEqual(["\\MOSS\\moss-core", "\\MOSS\\moss-app"]);
    expect(on[0]!.xml).toContain("<LogonTrigger><Enabled>true</Enabled>");
    expect((await loginStatus(s, f.os)).state).toBe("enabled");
    await loginDisable(s, f.os);
    expect(f.calls.at(-1)!.tasks![0]!.xml).toContain("<LogonTrigger><Enabled>false</Enabled>");
    const st = await loginStatus(s, f.os);
    expect(st.state).toBe("disabled");
    expect(st.unitPath).toBeNull();
  });

  test("refresh writes the definitions again with login start as it was, and writes nothing when none is registered", async () => {
    const s = spec("win32");
    const f = fakeOs();
    expect((await loginRefresh(s, f.os)).state).toBe("not-installed");
    expect(f.calls).toEqual([]);
    await loginEnable(s, f.os);
    expect((await loginRefresh(s, f.os)).state).toBe("enabled");
    expect(f.calls.at(-1)).toMatchObject({ op: "register", loginOn: true });
    await loginDisable(s, f.os);
    expect((await loginRefresh(s, f.os)).state).toBe("disabled");
    expect(f.calls.at(-1)).toMatchObject({ op: "register", loginOn: false });
    expect(f.calls.at(-1)!.tasks![0]!.xml).toContain("<LogonTrigger><Enabled>false</Enabled>");
  });

  test("refresh on Linux writes nothing when the definitions are already the ones it would write, and writes when the host moved", async () => {
    const s = spec("linux");
    const f = fakeOs();
    await loginEnable(s, f.os);
    const n = f.calls.length;
    expect((await loginRefresh(s, f.os)).state).toBe("enabled");
    expect(f.calls.length).toBe(n);
    expect((await loginRefresh({ ...s, host: { bin: "/opt/moss/resources/host/moss-host" } }, f.os)).state).toBe("enabled");
    expect(f.calls.length).toBe(n + 1);
  });

  test("remove succeeds with nothing registered, and again after a remove (lane M's uninstall hooks)", async () => {
    for (const os of ["darwin", "linux", "win32"] as const) {
      const s = spec(os, true);
      const f = fakeOs();
      expect((await loginRemove(s, f.os)).state).toBe("not-installed");
      await loginEnable(s, f.os);
      await loginRemove(s, f.os);
      expect((await loginRemove(s, f.os)).state).toBe("not-installed");
    }
  });

  test("remove takes everything away", async () => {
    const s = spec("linux", true);
    const f = fakeOs();
    await loginEnable(s, f.os);
    const st = await loginRemove(s, f.os);
    expect(st.state).toBe("not-installed");
    for (const p of [loginUnitPath(s)!, appUnitPath(s)!, xdgAutostartPath(s)!]) expect(existsSync(p)).toBe(false);
    expect(f.calls.at(-1)!.op).toBe("unregister");
    expect((await loginStatus(s, f.os)).state).toBe("not-installed");

    const m = spec("darwin");
    await loginDisable(m, f.os);
    await loginRemove(m, f.os);
    expect(existsSync(parkedPlistPath(m))).toBe(false);
    expect(launchdPlistToLoad(m)).toBeNull();
  });

  test("enable is idempotent", async () => {
    const s = spec("darwin");
    const f = fakeOs();
    await loginEnable(s, f.os);
    expect((await loginEnable(s, f.os)).state).toBe("enabled");
  });
});
