import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveLoginOsDeps, logonTriggerState, stopThroughOs, windowsUserSid, type Runner, type TaskXmlWriter } from "../../src/platform/login/live";
import { loadedStale, startDaemonThroughOs } from "../../src/platform/login/start";
import { loginUnitPath, parkedPlistPath, renderLaunchdPlist, renderSchtasksXml, type LoginSpec } from "../../src/platform/login/render";
import { appBundleOf, hasGraphicalSession, resolveAppLauncher } from "../../src/platform/pair/launch";

/** A runner that records each command and answers from a table of command prefixes. */
function recorder(answers: Array<[string | RegExp, boolean, string?]> = []) {
  const calls: string[] = [];
  const run: Runner = async (argv) => {
    // On Windows schtasks is run by its System32 path (schtasksExe): the tests name it bare.
    const line = argv.join(" ").replace(/^\S*[\\/]schtasks\.exe /i, "schtasks ");
    calls.push(line);
    const hit = answers.find(([m]) => (typeof m === "string" ? line.startsWith(m) : m.test(line)));
    return { ok: hit ? hit[1] : true, out: hit?.[2] ?? "" };
  };
  return { run, calls };
}

const noFile: TaskXmlWriter = () => ({ path: "/tmp/task.xml", cleanup() {} });

function spec(os: LoginSpec["os"]): LoginSpec {
  const home = mkdtempSync(join(tmpdir(), "moss-live-"));
  return { os, bin: "/opt/moss/moss-core", home: join(home, ".moss"), logsDir: join(home, "logs"), profile: "dist", homedir: home };
}

describe("live login commands (recorded, never run)", () => {
  test("macOS enable bootstraps only a job that isn't loaded, and never boots one out", async () => {
    const r = recorder([[/^launchctl print gui\/\d+\/com\./, false]]); // the session is there; the job isn't loaded
    const s = spec("darwin");
    await liveLoginOsDeps(r.run, noFile).register(s, { loginOn: true, tasks: [] });
    expect(r.calls.some((c) => c.startsWith(`launchctl bootstrap gui/`) && c.endsWith(loginUnitPath(s)!))).toBe(true);
    expect(r.calls.some((c) => c.includes("bootout"))).toBe(false);

    const loaded = recorder();
    await liveLoginOsDeps(loaded.run, noFile).register(s, { loginOn: true, tasks: [] });
    expect(loaded.calls.some((c) => c.includes("bootstrap"))).toBe(false); // already loaded: left running
  });

  test("macOS disable touches no running job", async () => {
    const r = recorder();
    await liveLoginOsDeps(r.run, noFile).register(spec("darwin"), { loginOn: false, tasks: [] });
    expect(r.calls).toEqual([]);
  });

  test("Linux enable starts now; disable never stops the running pair", async () => {
    const on = recorder();
    await liveLoginOsDeps(on.run, noFile).register(spec("linux"), { loginOn: true, tasks: [] });
    expect(on.calls).toEqual(["systemctl --user daemon-reload", "systemctl --user enable --now moss-core.service"]);
    const off = recorder();
    await liveLoginOsDeps(off.run, noFile).register(spec("linux"), { loginOn: false, tasks: [] });
    expect(off.calls).toEqual(["systemctl --user daemon-reload", "systemctl --user disable moss-core.service"]);
  });

  test("Linux query reads is-enabled's word, whatever its exit code", async () => {
    const q = async (out: string, ok: boolean) => liveLoginOsDeps(recorder([["systemctl --user is-enabled", ok, out]]).run, noFile).query(spec("linux"));
    expect(await q("enabled\n", true)).toBe("on");
    expect(await q("disabled\n", false)).toBe("off");
    expect(await q("Failed to get unit file state for moss-core.service: No such file or directory\n", false)).toBe("absent");
  });

  test("Windows registers each task from its XML, and remove ends and deletes both", async () => {
    const r = recorder();
    const deps = liveLoginOsDeps(r.run, noFile);
    await deps.register(spec("win32"), { loginOn: true, tasks: [{ name: "\\MOSS\\moss-core", xml: "<x/>" }, { name: "\\MOSS\\moss-app", xml: "<y/>" }] });
    expect(r.calls).toEqual([
      "schtasks /Create /F /TN \\MOSS\\moss-core /XML /tmp/task.xml",
      "schtasks /Create /F /TN \\MOSS\\moss-app /XML /tmp/task.xml",
    ]);
    const u = recorder();
    await liveLoginOsDeps(u.run, noFile).unregister(spec("win32"));
    expect(u.calls).toEqual([
      "schtasks /End /TN \\MOSS\\moss-core", "schtasks /Delete /F /TN \\MOSS\\moss-core",
      "schtasks /End /TN \\MOSS\\moss-app", "schtasks /Delete /F /TN \\MOSS\\moss-app",
      "schtasks /End /TN \\MOSS\\moss-host", "schtasks /Delete /F /TN \\MOSS\\moss-host",
    ]);
    // A host task an older install left, with no host installed now: deleted before the others are written.
    const d = recorder();
    await liveLoginOsDeps(d.run, noFile).register(spec("win32"), { loginOn: true, tasks: [{ name: "\\MOSS\\moss-core", xml: "<x/>" }], drop: ["\\MOSS\\moss-host"] });
    expect(d.calls).toEqual(["schtasks /Delete /F /TN \\MOSS\\moss-host", "schtasks /Create /F /TN \\MOSS\\moss-core /XML /tmp/task.xml"]);
    const q = recorder();
    expect(await liveLoginOsDeps(q.run, noFile).hostDefined!(spec("win32"))).toBe(true);
    expect(q.calls).toEqual(["schtasks /Query /TN \\MOSS\\moss-host"]);
  });

  test("the Windows user's SID from whoami /user", async () => {
    const r = recorder([["whoami /user", true, '"moss-c-win\\someone","S-1-5-21-1111-2222-3333-1001"\r\n']]);
    expect(await windowsUserSid(r.run)).toBe("S-1-5-21-1111-2222-3333-1001");
    expect(await windowsUserSid(recorder([["whoami", false, ""]]).run)).toBeUndefined();
  });

  test("the logon trigger's state from schtasks /Query /XML, UTF-16 or not", () => {
    const s = spec("win32");
    expect(logonTriggerState(renderSchtasksXml(s, true))).toBe("on");
    expect(logonTriggerState(renderSchtasksXml(s, false))).toBe("off");
    expect(logonTriggerState(renderSchtasksXml(s, true).split("").join("\0"))).toBe("on");
    expect(logonTriggerState("<Task><Triggers><LogonTrigger><UserId>a</UserId></LogonTrigger></Triggers></Task>")).toBe("on");
    expect(logonTriggerState("<Task><Triggers /></Task>")).toBe("off");
  });
});

describe("the OS's own stop, after the clean one", () => {
  test("SIGTERM through launchd or systemd (supervise forwards it); schtasks /End on Windows", async () => {
    const m = recorder();
    await stopThroughOs(spec("darwin"), m.run);
    expect(m.calls.at(-1)).toMatch(/^launchctl kill SIGTERM gui\/\d+\/com\.waifucave\.moss\.core$/);
    const l = recorder();
    await stopThroughOs(spec("linux"), l.run);
    expect(l.calls).toEqual(["systemctl --user stop moss-core.service"]);
    const w = recorder();
    await stopThroughOs(spec("win32"), w.run);
    expect(w.calls).toEqual(["schtasks /End /TN \\MOSS\\moss-core"]);
  });
});

describe("starting the daemon through the OS", () => {
  test("macOS: kickstart, else bootstrap from the login item or the parked plist", async () => {
    const s = spec("darwin");
    const kick = recorder();
    expect(await startDaemonThroughOs(s, kick.run)).toBe("started");
    expect(kick.calls.at(-1)).toMatch(/^launchctl kickstart gui\/\d+\/com\.waifucave\.moss\.core$/);

    const unloaded = recorder([["launchctl kickstart", false]]);
    expect(await startDaemonThroughOs(s, unloaded.run)).toBe("not-installed");
    mkdirSync(join(s.home, "login"), { recursive: true });
    writeFileSync(parkedPlistPath(s), "<plist/>");
    expect(await startDaemonThroughOs(s, unloaded.run)).toBe("started");
    expect(unloaded.calls.at(-1)).toEndWith(parkedPlistPath(s));
  });

  test("macOS: a bootstrap that fails because the job was loaded meanwhile is followed by one more kickstart", async () => {
    const s = spec("darwin");
    mkdirSync(join(s.home, "login"), { recursive: true });
    writeFileSync(parkedPlistPath(s), "<plist/>");
    let kicks = 0;
    const calls: string[] = [];
    const run: Runner = async (argv) => {
      const line = argv.join(" ");
      calls.push(line);
      if (line.startsWith("launchctl kickstart")) return { ok: ++kicks > 1, out: "" };
      if (line.startsWith("launchctl bootstrap")) return { ok: false, out: "" };
      return { ok: true, out: "" };
    };
    expect(await startDaemonThroughOs(s, run)).toBe("started");
    expect(calls.filter((c) => c.startsWith("launchctl kickstart")).length).toBe(2);
    const both = recorder([["launchctl kickstart", false], ["launchctl bootstrap", false]]);
    expect(await startDaemonThroughOs(s, both.run)).toBe("failed");
  });

  test("macOS: the item asks for an Interactive job, never a Background one", () => {
    const plist = renderLaunchdPlist(spec("darwin"));
    expect(plist).toContain("<key>ProcessType</key><string>Interactive</string>");
    expect(plist).not.toContain("Background");
  });

  test("macOS: a job loaded from an older item (another spawn type) and not running is booted out and loaded again from the new item; a running one is left alone", async () => {
    const s = spec("darwin");
    mkdirSync(join(s.home, "login"), { recursive: true });
    mkdirSync(join(loginUnitPath(s)!, ".."), { recursive: true });
    writeFileSync(loginUnitPath(s)!, renderLaunchdPlist(s));
    const idleOld = "\tspawn type = background (5)\n\tstate = not running\n";
    const loaded = { yes: true };
    const calls: string[] = [];
    const run: Runner = async (argv) => {
      const line = argv.join(" ");
      calls.push(line);
      if (/^launchctl print gui\/\d+\/com\.waifucave/.test(line)) return { ok: true, out: idleOld };
      if (line.startsWith("launchctl bootout")) { loaded.yes = false; return { ok: true, out: "" }; }
      if (line.startsWith("launchctl kickstart")) return { ok: loaded.yes, out: "" };
      return { ok: true, out: "" };
    };
    expect(await startDaemonThroughOs(s, run)).toBe("started");
    const order = calls.filter((c) => /^launchctl (bootout|kickstart|bootstrap)/.test(c)).map((c) => c.split(" ")[1]);
    expect(order).toEqual(["bootout", "kickstart", "bootstrap"]);
    expect(calls.find((c) => c.startsWith("launchctl bootstrap"))).toEndWith(loginUnitPath(s)!);
    // Running, or already Interactive, or no spawn type said: never booted out.
    expect(loadedStale({ ok: true, out: "spawn type = background (5)\nstate = running\n" })).toBe(false);
    expect(loadedStale({ ok: true, out: "spawn type = interactive (4)\nstate = not running\n" })).toBe(false);
    expect(loadedStale({ ok: true, out: "" })).toBe(false);
    expect(loadedStale({ ok: false, out: idleOld })).toBe(false);
    // An item on disk an older engine wrote (Background): reloading it would change nothing, so it isn't booted out.
    writeFileSync(loginUnitPath(s)!, renderLaunchdPlist(s).replace("Interactive", "Background"));
    loaded.yes = true;
    calls.length = 0;
    expect(await startDaemonThroughOs(s, run)).toBe("started");
    expect(calls.some((c) => c.startsWith("launchctl bootout"))).toBe(false);
  });

  test("macOS: a bootstrap that fails once right after the bootout is failed; the next start, the job no longer loaded, bootstraps it", async () => {
    const s = spec("darwin");
    mkdirSync(join(loginUnitPath(s)!, ".."), { recursive: true });
    writeFileSync(loginUnitPath(s)!, renderLaunchdPlist(s));
    let loaded = true, bootstraps = 0;
    const calls: string[] = [];
    const run: Runner = async (argv) => {
      const line = argv.join(" ");
      calls.push(line);
      if (/^launchctl print gui\/\d+\/com\.waifucave/.test(line)) return loaded ? { ok: true, out: "\tspawn type = background (5)\n\tstate = not running\n" } : { ok: false, out: "" };
      if (line.startsWith("launchctl bootout")) { loaded = false; return { ok: true, out: "" }; }
      if (line.startsWith("launchctl kickstart")) return { ok: loaded, out: "" };
      if (line.startsWith("launchctl bootstrap")) { if (++bootstraps === 1) return { ok: false, out: "" }; loaded = true; return { ok: true, out: "" }; }
      return { ok: true, out: "" };
    };
    expect(await startDaemonThroughOs(s, run)).toBe("failed");
    calls.length = 0;
    expect(await startDaemonThroughOs(s, run)).toBe("started");
    expect(calls.some((c) => c.startsWith("launchctl bootout"))).toBe(false);
    expect(calls.filter((c) => /^launchctl (kickstart|bootstrap)/.test(c)).map((c) => c.split(" ")[1])).toEqual(["kickstart", "bootstrap"]);
  });

  test("Linux and Windows: start the unit or run the task; tell a missing one from a failure", async () => {
    expect(await startDaemonThroughOs(spec("linux"), recorder().run)).toBe("started");
    expect(await startDaemonThroughOs(spec("linux"), recorder([["systemctl --user start", false]]).run)).toBe("not-installed");
    const w = recorder();
    expect(await startDaemonThroughOs(spec("win32"), w.run)).toBe("started");
    expect(w.calls).toEqual(["schtasks /Run /TN \\MOSS\\moss-core"]);
    expect(await startDaemonThroughOs(spec("win32"), recorder([["schtasks /Run", false]]).run)).toBe("failed");
    expect(await startDaemonThroughOs(spec("win32"), recorder([["schtasks", false]]).run)).toBe("not-installed");
  });
});

describe("the daemon's way to start the app", () => {
  test("macOS: the bundle from MOSS_APP, or the one the daemon's binary sits in", async () => {
    expect(appBundleOf("/Applications/MOSS Code.app/Contents/Resources/bin/moss-core")).toBe("/Applications/MOSS Code.app");
    expect(appBundleOf("/usr/local/bin/moss-core")).toBeNull();
    const exists = (p: string) => p === "/Applications/MOSS Code.app" || p === "/Users/u/Applications/MOSS Code Dev.app";
    const inside = await resolveAppLauncher({ os: "darwin", profile: "dist", execPath: "/Applications/MOSS Code.app/Contents/MacOS/moss-core", env: {}, exists }, recorder().run);
    expect(inside?.how).toBe("open -n -g -a /Applications/MOSS Code.app");
    const r = recorder();
    const named = await resolveAppLauncher({ os: "darwin", profile: "dev", execPath: "/x/moss-core", env: { MOSS_APP: "/Users/u/Applications/MOSS Code Dev.app" }, exists }, r.run);
    expect(await named!.start()).toBe("started");
    expect(r.calls).toEqual(["open -n -g -a /Users/u/Applications/MOSS Code Dev.app"]);
    expect(await resolveAppLauncher({ os: "darwin", profile: "dist", execPath: "/x/moss-core", env: {}, exists }, recorder().run)).toBeNull();
  });

  test("Linux: only with the app's unit installed, and not before the graphical session", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-app-"));
    const none = await resolveAppLauncher({ os: "linux", profile: "dist", execPath: "/x", env: {}, homedir: home, exists: () => false }, recorder().run);
    expect(none).toBeNull();
    const exists = (p: string) => p === "/usr/lib/systemd/user/moss-app.service";
    const early = recorder([["systemctl --user show-environment", true, "HOME=/home/u\nPATH=/usr/bin\n"]]);
    const l = await resolveAppLauncher({ os: "linux", profile: "dist", execPath: "/x", env: {}, homedir: home, exists }, early.run);
    expect(await l!.start()).toBe("not-ready");
    expect(early.calls.some((c) => c.startsWith("systemctl --user start"))).toBe(false);
    const up = recorder([["systemctl --user show-environment", true, "DISPLAY=:0\nHOME=/home/u\n"]]);
    const l2 = await resolveAppLauncher({ os: "linux", profile: "dist", execPath: "/x", env: {}, homedir: home, exists }, up.run);
    expect(await l2!.start()).toBe("started");
    expect(up.calls.at(-1)).toBe("systemctl --user start moss-app.service");
    expect(hasGraphicalSession("WAYLAND_DISPLAY=wayland-0\n")).toBe(true);
    expect(hasGraphicalSession("DISPLAY=\n")).toBe(false);
  });

  test("Windows: only with the app's task registered", async () => {
    expect(await resolveAppLauncher({ os: "win32", profile: "dist", execPath: "C:\\x", env: {} }, recorder([["schtasks /Query", false]]).run)).toBeNull();
    const r = recorder();
    const w = await resolveAppLauncher({ os: "win32", profile: "dist", execPath: "C:\\x", env: {} }, r.run);
    expect(await w!.start()).toBe("started");
    expect(r.calls.at(-1)).toBe("schtasks /Run /TN \\MOSS\\moss-app");
  });
});
