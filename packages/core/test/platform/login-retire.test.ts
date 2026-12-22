// The login start's own check (app-presence.ts) and the retire of the login item once no MOSS app is installed (retire.ts): temp
// homes, an injected `exists` for the apps' places and a recording runner. Nothing here calls the real launchctl, systemctl or
// schtasks, or starts an engine.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appImageEngineCopy, appPresence, fixedAppExecutables, isServerHome, loginCheckApplies, recordedAppExecutable, SERVER_RECORD } from "../../src/platform/login/app-presence";
import type { Runner } from "../../src/platform/login/live";
import { loginEnable, loginDisable, type LoginOsDeps } from "../../src/platform/login/manager";
import { appUnitPath, hostUnitPath, loginUnitPath, parkedPlistPath, renderHostSystemdUnit, xdgAutostartPath, type LoginSpec } from "../../src/platform/login/render";
import { repointHostUnit, retireLoginItem } from "../../src/platform/login/retire";
import { engineBinaryPath } from "../../src/update/engine-copy";

const root = mkdtempSync(join(tmpdir(), "moss-login-retire-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

function home(records: Record<string, string> = {}): string {
  const h = join(root, `h${n++}`, ".moss");
  mkdirSync(join(h, "apps"), { recursive: true });
  for (const [program, bundlePath] of Object.entries(records)) {
    writeFileSync(join(h, "apps", `${program}.json`), JSON.stringify({ record: 1, program, bundlePath, release: "1.2.0", carries: { engine: true, host: true }, seenAt: 1 }));
  }
  return h;
}
const on = (...paths: string[]) => (p: string) => paths.includes(p);
const deps = (exists: (p: string) => boolean) => ({ exists, userHome: "/Users/me", env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" } });

function recorder(failing: string[] = []) {
  const calls: string[] = [];
  const run: Runner = async (argv) => { const line = argv.join(" "); calls.push(line); return { ok: !failing.some((f) => line.includes(f)), out: "" }; };
  return { run, calls };
}
const okOs: LoginOsDeps = { register: async () => true, unregister: async () => {}, query: async () => "on" };

describe("which app executables say an app is installed", () => {
  test("a record's: macOS the bundle's Info.plist, Linux the app's binary or the AppImage file, Windows the app's .exe", () => {
    expect(recordedAppExecutable({ program: "code", bundlePath: "/Applications/MOSS Code.app" }, "darwin")).toBe("/Applications/MOSS Code.app/Contents/Info.plist");
    expect(recordedAppExecutable({ program: "code", bundlePath: "/opt/moss-code" }, "linux")).toBe("/opt/moss-code/moss-code");
    expect(recordedAppExecutable({ program: "moss", bundlePath: "/opt/moss" }, "linux")).toBe("/opt/moss/moss-app");
    expect(recordedAppExecutable({ program: "code", bundlePath: "/home/me/Apps/MOSS-Code.AppImage" }, "linux")).toBe("/home/me/Apps/MOSS-Code.AppImage");
    expect(recordedAppExecutable({ program: "moss", bundlePath: "C:\\Users\\me\\AppData\\Local\\Programs\\@waifucavemoss-moss" }, "win32")).toBe("C:\\Users\\me\\AppData\\Local\\Programs\\@waifucavemoss-moss\\MOSS.exe");
  });

  test("the fixed places: both apps in /Applications and ~/Applications, the packages' /opt folders, the per-user Windows folders", () => {
    expect(fixedAppExecutables("darwin", "/Users/me")).toContain("/Users/me/Applications/MOSS.app/Contents/Info.plist");
    expect(fixedAppExecutables("darwin", "/Users/me")).toContain("/Applications/MOSS Code.app/Contents/Info.plist");
    expect(fixedAppExecutables("linux", "/home/me")).toEqual(["/opt/moss-code/moss-code", "/opt/moss/moss-app"]);
    expect(fixedAppExecutables("win32", "C:\\Users\\me", { LOCALAPPDATA: "D:\\Local" })).toEqual(["D:\\Local\\Programs\\@waifucavemoss-desktop\\MOSS Code.exe", "D:\\Local\\Programs\\@waifucavemoss-moss\\MOSS.exe"]);
    expect(fixedAppExecutables("win32", "C:\\Users\\me", {})[0]).toBe("C:\\Users\\me\\AppData\\Local\\Programs\\@waifucavemoss-desktop\\MOSS Code.exe");
  });
});

describe("appPresence", () => {
  test("a recorded app on disk is present; one at a fixed place with no record is present", () => {
    const h = home({ code: "/opt/moss-code" });
    expect(appPresence(h, "linux", deps(on("/opt/moss-code/moss-code"))).presence).toBe("present");
    expect(appPresence(home(), "darwin", deps(on("/Applications/MOSS.app/Contents/Info.plist"))).presence).toBe("present");
    expect(appPresence(home(), "linux", deps(on("/opt/moss/moss-app"))).presence).toBe("present");
  });

  test("both apps gone (their folders gone, the place they were in still there): none", () => {
    const mac = home({ code: "/Applications/MOSS Code.app", moss: "/Applications/MOSS.app" });
    expect(appPresence(mac, "darwin", deps(on("/Applications"))).presence).toBe("none");
    const linux = home({ code: "/opt/moss-code", moss: "/opt/moss" });
    expect(appPresence(linux, "linux", deps(on("/opt"))).presence).toBe("none");
    const appImage = home({ code: "/home/me/Apps/MOSS-Code.AppImage" });
    expect(appPresence(appImage, "linux", deps(on("/home/me/Apps"))).presence).toBe("none");
    const win = home({ code: "C:\\Users\\me\\AppData\\Local\\Programs\\@waifucavemoss-desktop" });
    expect(appPresence(win, "win32", deps(on("C:\\Users\\me\\AppData\\Local\\Programs"))).presence).toBe("none");
    expect(appPresence(home(), "linux", deps(on())).presence).toBe("none");
  });

  test("one app removed, the other still installed: present", () => {
    const h = home({ code: "/opt/moss-code", moss: "/opt/moss" });
    expect(appPresence(h, "linux", deps(on("/opt", "/opt/moss", "/opt/moss/moss-app"))).presence).toBe("present");
  });

  test("a recorded app whose folder's parent is missing (an external disk, a translocated copy) is unknown, and keeps the item", () => {
    const h = home({ code: "/Volumes/External/MOSS Code.app" });
    expect(appPresence(h, "darwin", deps(on())).presence).toBe("unknown");
    // ...unless an app is found elsewhere.
    expect(appPresence(h, "darwin", deps(on("/Applications/MOSS.app/Contents/Info.plist"))).presence).toBe("present");
  });

  test("a record naming an AppImage's mount (MOSS run as an AppImage, quit since) is unknown, and keeps the item", () => {
    const h = home({ moss: "/tmp/.mount_MOSSab12" });
    expect(appPresence(h, "linux", deps(on("/tmp"))).presence).toBe("unknown");
    const nested = home({ code: "/tmp/.mount_MOSS-Cx9/usr" });
    expect(appPresence(nested, "linux", deps(on("/tmp", "/tmp/.mount_MOSS-Cx9"))).presence).toBe("unknown");
  });

  test("every record counts, not only a program's newest: an older one naming a copy still installed is present", () => {
    const h = home({ code: "/opt/moss-code" });
    writeFileSync(join(h, "apps", "code-older.json"), JSON.stringify({ record: 1, program: "code", bundlePath: "/home/me/Apps/MOSS-Code.AppImage", release: "1.1.0", carries: { engine: true, host: true }, seenAt: 1 }));
    expect(appPresence(h, "linux", deps(on("/opt", "/home/me/Apps", "/home/me/Apps/MOSS-Code.AppImage"))).presence).toBe("present");
    expect(appPresence(h, "linux", deps(on("/opt", "/home/me/Apps"))).presence).toBe("none");
  });

  test("a record that can't be read (not the protocol's shape, a link, too large) is unknown, and keeps the item", () => {
    const h = home();
    writeFileSync(join(h, "apps", "code.json"), JSON.stringify({ program: "code", bundlePath: "/Volumes/X/MOSS Code.app" }));
    const real = join(root, `real${n}.json`);
    writeFileSync(real, JSON.stringify({ record: 1, program: "moss", bundlePath: "/Applications/MOSS.app", release: "1.2.0", carries: { engine: true, host: true }, seenAt: 1 }));
    symlinkSync(real, join(h, "apps", "moss.json"));
    expect(appPresence(h, "darwin", deps(on())).presence).toBe("unknown");
    const linked = home();
    symlinkSync(real, join(linked, "apps", "moss.json"));
    expect(appPresence(linked, "darwin", deps(on())).presence).toBe("unknown");
    const large = home();
    writeFileSync(join(large, "apps", "code.json"), " ".repeat(64 * 1024 + 1));
    expect(appPresence(large, "darwin", deps(on())).presence).toBe("unknown");
    // ...unless an app is found.
    expect(appPresence(large, "darwin", deps(on("/Applications/MOSS.app/Contents/Info.plist"))).presence).toBe("present");
  });
});

describe("a server install's home is never an app's", () => {
  test("its own record says so, and so does the marker server install wrote; an app's or a package's marker doesn't", () => {
    const h = home();
    expect(isServerHome(h)).toBe(false);
    writeFileSync(join(h, "install.json"), JSON.stringify({ kind: "app" }));
    expect(isServerHome(h)).toBe(false);
    writeFileSync(join(h, SERVER_RECORD), JSON.stringify({ kind: "server" }));
    expect(isServerHome(h)).toBe(true);
    const marked = home();
    writeFileSync(join(marked, "install.json"), JSON.stringify({ kind: "server", channel: "latest" }));
    expect(isServerHome(marked)).toBe(true);
  });
});

describe("loginCheckApplies", () => {
  const base = (h: string, execPath: string) => ({ os: "linux" as const, profile: "dist" as const, home: h, defaultHome: true, execPath, testBuild: false, env: {}, userHome: join(h, "..") });

  test("the dist profile's default home, run as the home's engine copy: applies", () => {
    const h = home();
    const bin = engineBinaryPath(h, "linux");
    mkdirSync(join(bin, ".."), { recursive: true });
    writeFileSync(bin, "engine");
    expect(loginCheckApplies(base(h, bin))).toBe(true);
  });

  test("an AppImage's copied-out engine applies too", () => {
    const h = home();
    const copy = appImageEngineCopy({}, join(h, ".."));
    mkdirSync(join(copy, ".."), { recursive: true });
    writeFileSync(copy, "engine");
    expect(copy.endsWith("/.local/share/moss/bin/moss-core")).toBe(true);
    expect(loginCheckApplies(base(h, copy))).toBe(true);
    expect(loginCheckApplies({ ...base(h, copy), os: "darwin" })).toBe(false);
  });

  test("dev, another home, a test-marked build, a source run under Bun, or another binary: never", () => {
    const h = home();
    const bin = engineBinaryPath(h, "linux");
    mkdirSync(join(bin, ".."), { recursive: true });
    writeFileSync(bin, "engine");
    expect(loginCheckApplies({ ...base(h, bin), profile: "dev" })).toBe(false);
    expect(loginCheckApplies({ ...base(h, bin), defaultHome: false })).toBe(false);
    expect(loginCheckApplies({ ...base(h, bin), testBuild: true })).toBe(false);
    expect(loginCheckApplies(base(h, "/usr/local/bin/bun"))).toBe(false);
    const other = join(root, `other${n++}`);
    writeFileSync(other, "engine");
    expect(loginCheckApplies(base(h, other))).toBe(false);
    expect(loginCheckApplies(base(h, join(root, "missing")))).toBe(false);
  });
});

function specFor(os: "darwin" | "linux" | "win32", h: string): LoginSpec {
  return { os, bin: engineBinaryPath(h, os), home: h, logsDir: join(h, "logs"), profile: "dist", homedir: join(h, ".."), winUser: "S-1-5-21-1" };
}

describe("retireLoginItem", () => {
  test("macOS: the LaunchAgents plist and the parked copy are deleted; no launchctl runs (its own job is never booted out)", async () => {
    const h = home();
    const spec = specFor("darwin", h);
    await loginEnable(spec, okOs);
    await loginDisable(spec, okOs);
    await loginEnable(spec, okOs);
    writeFileSync(parkedPlistPath(spec), "parked");
    const { run, calls } = recorder();
    const r = await retireLoginItem(spec, run);
    expect(calls).toEqual([]);
    expect(existsSync(loginUnitPath(spec)!)).toBe(false);
    expect(existsSync(parkedPlistPath(spec))).toBe(false);
    expect(r).toEqual({ removed: [loginUnitPath(spec)!, parkedPlistPath(spec)], failed: [] });
    expect(existsSync(h)).toBe(true);
  });

  test("Linux: disabled without --now, the app's and the host's units stopped, the unit files and the XDG entry deleted, systemd reloaded", async () => {
    const h = home();
    const spec: LoginSpec = { ...specFor("linux", h), app: { bin: "/opt/moss-code/moss-code" }, host: { bin: "/opt/moss-code/moss-code" } };
    await loginEnable(spec, okOs);
    for (const p of [loginUnitPath(spec), appUnitPath(spec), hostUnitPath(spec), xdgAutostartPath(spec)]) expect(existsSync(p!)).toBe(true);
    const { run, calls } = recorder();
    const r = await retireLoginItem(specFor("linux", h), run);
    expect(calls).toEqual(["systemctl --user disable moss-core.service", "systemctl --user stop moss-app.service", "systemctl --user stop moss-host.service", "systemctl --user daemon-reload"]);
    for (const p of [loginUnitPath(spec), appUnitPath(spec), hostUnitPath(spec), xdgAutostartPath(spec)]) expect(existsSync(p!)).toBe(false);
    expect(r.removed.length).toBe(4);
    expect(calls.some((c) => c.includes("--now"))).toBe(false);
  });

  test("Windows: the host's and the app's tasks, then its own, deleted; none ended", async () => {
    const h = home();
    const { run, calls } = recorder(["/Query /TN \\MOSS\\moss-app"]);
    const r = await retireLoginItem(specFor("win32", h), run);
    const deletes = calls.filter((c) => c.includes("/Delete"));
    expect(deletes.map((c) => c.split("/TN ")[1])).toEqual(["\\MOSS\\moss-host", "\\MOSS\\moss-core"]);
    expect(calls.some((c) => c.includes("/End"))).toBe(false);
    expect(r).toEqual({ removed: ["\\MOSS\\moss-host", "\\MOSS\\moss-core"], failed: [] });
  });
});

describe("repointHostUnit (Linux)", () => {
  test("MOSS Code removed, MOSS kept: the host's unit names MOSS's host; again: unchanged; no host left: removed", async () => {
    const h = home({ code: "/opt/moss-code", moss: "/opt/moss" });
    const spec = specFor("linux", h);
    await loginEnable({ ...spec, host: { bin: "/opt/moss-code/moss-code" } }, okOs);
    const { run, calls } = recorder();
    const mossHost = "/opt/moss/resources/host/moss-host";
    expect(await repointHostUnit(spec, run, on("/opt/moss", mossHost))).toBe("written");
    expect(readFileSync(hostUnitPath(spec)!, "utf8")).toBe(renderHostSystemdUnit({ ...spec, host: { bin: mossHost } }));
    expect(calls).toEqual(["systemctl --user daemon-reload"]);
    expect(await repointHostUnit(spec, run, on("/opt/moss", mossHost))).toBe("unchanged");
    expect(await repointHostUnit(spec, run, on())).toBe("removed");
    expect(existsSync(hostUnitPath(spec)!)).toBe(false);
    expect(await repointHostUnit(specFor("darwin", h), run, on())).toBe("unchanged");
  });
});
