// The screen helper on Windows and Linux: where it is, how it is started (directly, as the engine's own child), which desktop session a
// Linux helper gets, what the grants answer on each OS (nothing to allow on Windows and X11), and `os` on the display list. Fake
// helpers and fake session text only: no screen, no real desktop, no user manager.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOSS_PROTOCOL_VERSION } from "@waifucave/moss-protocol";
import { SessionProcesses } from "../../src/auth/moss-caller";
import { MossTokens } from "../../src/auth/moss-tokens";
import { createMossServer, laneMethodHandlers } from "../../src/ipc/moss";
import { ScreenHost, mountScreen } from "../../src/screen";
import { bundledScreenBinary, screenHelperFor, type ScreenHelperChoice } from "../../src/screen/binary";
import { DESKTOP_SESSION_VARS, NO_DESKTOP_SESSION, desktopSessionFrom, parseShowEnvironment, type DesktopSession } from "../../src/screen/desktop-session";
import type { ScreenHelperStart } from "../../src/screen/helper";
import { directCommand, spawnHelperDirect, windowsHelperEnv } from "../../src/screen/process";
import { FakeHelper, FakeTransport, until } from "./fakes";
import { grantingHelper } from "./permissions-fake";

const NOT_INSTALLED = { unavailable: "the screen helper isn't installed with this program" };
const A = "a".repeat(32);

const made: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0).reverse()) c();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("where the helper is, per OS", () => {
  test("Windows: moss-screen.exe in the engine's real folder; Linux: moss-screen in it; the engine's links are resolved first", () => {
    expect(bundledScreenBinary({ execPath: "C:\\Users\\u\\.moss\\bin\\daemon\\moss-core.exe", platform: "win32", realpath: (p) => p })).toBe("C:\\Users\\u\\.moss\\bin\\daemon\\moss-screen.exe");
    expect(bundledScreenBinary({ execPath: "/home/u/.moss/bin/daemon/moss-core", platform: "linux", realpath: (p) => p })).toBe("/home/u/.moss/bin/daemon/moss-screen");
    expect(bundledScreenBinary({ execPath: "/usr/bin/moss", platform: "linux", realpath: () => "/opt/moss/moss-core" })).toBe("/opt/moss/moss-screen");
  });

  test("the Mac's path is unchanged", () => {
    expect(bundledScreenBinary({ execPath: "/app/moss-core", platform: "darwin", realpath: (p) => p })).toBe("/app/MOSS Screen.app/Contents/MacOS/moss-screen");
  });

  test("a missing file, or an engine run from source, says the helper isn't installed with this program", () => {
    for (const platform of ["win32", "linux"] as const) {
      expect(screenHelperFor({ platform, execPath: "/x/moss-core", realpath: (p) => p, exists: () => false })).toEqual(NOT_INSTALLED);
      expect(screenHelperFor({ platform, execPath: "/x/bun", realpath: (p) => p, exists: () => false })).toEqual(NOT_INSTALLED);
    }
  });

  test("with the file there, Windows and Linux have a helper that knows its OS", () => {
    const w = screenHelperFor({ platform: "win32", execPath: "C:\\a\\moss-core.exe", realpath: (p) => p, exists: () => true }) as ScreenHelperStart;
    const l = screenHelperFor({ platform: "linux", execPath: "/a/moss-core", realpath: (p) => p, exists: () => true }) as ScreenHelperStart;
    expect([w.os, l.os]).toEqual(["windows", "linux"]);
    expect(typeof w.desktop).toBe("undefined");
    expect(typeof l.desktop).toBe("function");
  });
});

describe("the direct start", () => {
  test("the argv is the helper's file alone, started hidden on Windows, in its own folder", () => {
    const w = directCommand("C:\\a\\moss-screen.exe", "win32", { SystemRoot: "C:\\Windows" });
    expect(w).toEqual({ argv: ["C:\\a\\moss-screen.exe"], env: { SystemRoot: "C:\\Windows" }, cwd: "C:\\a", windowsHide: true });
    const l = directCommand("/a/moss-screen", "linux", { DISPLAY: ":0" });
    expect(l).toEqual({ argv: ["/a/moss-screen"], env: { DISPLAY: ":0" }, cwd: "/a", windowsHide: false });
  });

  test("a Windows helper's environment is SystemRoot and nothing else of the engine's", () => {
    expect(windowsHelperEnv({ SystemRoot: "D:\\Win", PATH: "x", USERPROFILE: "y" })).toEqual({ SystemRoot: "D:\\Win" });
    expect(windowsHelperEnv({})).toEqual({ SystemRoot: "C:\\Windows" });
  });

  test("a started helper gets the environment it is given and none of the engine's, and its output reaches the engine", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-screen-direct-"));
    made.push(dir);
    const file = join(dir, "moss-screen");
    writeFileSync(file, '#!/bin/sh\nprintf "%s|%s|%s" "$DISPLAY" "${HOME-unset}" "${MOSS_PROBE_DUMMY-unset}"\n');
    chmodSync(file, 0o755);
    process.env.MOSS_PROBE_DUMMY = "dummy123";
    let out = "";
    let exited = false;
    try {
      spawnHelperDirect(file, { data: (b) => { out += new TextDecoder().decode(b); }, exit: () => { exited = true; } }, "linux", { DISPLAY: ":7" });
      await until(() => exited, 3000);
    } finally {
      delete process.env.MOSS_PROBE_DUMMY;
    }
    expect(out).toBe(":7|unset|unset");
  });
});

describe("what a directly started helper says on stderr", () => {
  test("each line reaches the engine's log hook, and the output on stdout is still the wire's", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-screen-stderr-"));
    made.push(dir);
    const file = join(dir, "moss-screen");
    writeFileSync(file, '#!/bin/sh\nprintf "vaapi h264 offered\\nsecond line\\n" >&2\nprintf "out"\n');
    chmodSync(file, 0o755);
    let out = "";
    const err: string[] = [];
    let exited = false;
    spawnHelperDirect(file, { data: (b) => { out += new TextDecoder().decode(b); }, stderr: (l) => err.push(l), exit: () => { exited = true; } }, "linux", { DISPLAY: ":0" });
    await until(() => exited && err.length === 2, 3000);
    expect(err).toEqual(["vaapi h264 offered", "second line"]);
    expect(out).toBe("out");
  });

  test("the helper's ready may carry a video field: it is logged and nothing is refused", async () => {
    const f = new FakeHelper();
    const lines: string[] = [];
    const h = new ScreenHost({ helper: { spawn: (io) => { const p = f.spawn(io); queueMicrotask(() => f.event({ ev: "ready", version: 1, pid: 1, video: { encoder: "vaapi", vaapiH264: true } })); return p; } }, transport: new FakeTransport(), log: (l) => lines.push(l), helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 } });
    closers.push(() => h.close());
    f.silent = true;
    expect((await h.displays()).displays.map((d) => d.id)).toEqual([1, 2]);
    expect(lines.some((l) => l.includes("helper ready: video") && l.includes("vaapi"))).toBe(true);
  });
});

describe("the helper's note about its video", () => {
  async function control(video: unknown, log?: string[]) {
    const f = new FakeHelper();
    const transport = new FakeTransport();
    const h = new ScreenHost({
      helper: { spawn: (io) => { const p = f.spawn(io); queueMicrotask(() => f.event({ ev: "ready", version: 1, pid: 1, ...(video !== undefined ? { video } : {}) })); return p; } },
      transport, newId: () => "sc_1", ...(log !== undefined ? { log: (l: string) => log.push(l) } : {}), helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 },
    });
    closers.push(() => h.close());
    f.silent = true;
    transport.onStream("screen.control", (s, meta, from) => h.attachControl(s, meta, from));
    await h.watch({ device: A, display: 1 });
    return transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
  }

  test("a note in ready is written once on the control stream as a notice", async () => {
    const c = await control({ encoder: "stills", vaapiH264: false, note: "install libopenh264-7 for smooth video" });
    await until(() => c.lines().length > 0);
    expect(c.lines().filter((l) => l.ev === "notice")).toEqual([{ ev: "notice", text: "install libopenh264-7 for smooth video" }]);
  });

  test("no note, or no video field at all (a Mac), writes no notice", async () => {
    for (const video of [undefined, { encoder: "openh264", vaapiH264: false }]) {
      const c = await control(video);
      await new Promise((r) => setTimeout(r, 20));
      expect(c.lines().filter((l) => l.ev === "notice")).toEqual([]);
    }
  });

  test("a note over 200 units, or empty, is dropped, not clipped: no line on the stream and one log line; control characters become spaces", async () => {
    const lines: string[] = [];
    const c = await control({ encoder: "stills", vaapiH264: false, note: "x".repeat(201) }, lines);
    await new Promise((r) => setTimeout(r, 20));
    expect(c.lines().filter((l) => l.ev === "notice")).toEqual([]);
    expect(lines.filter((l) => l.includes("helper notice dropped"))).toHaveLength(1);
    const ok = await control({ encoder: "stills", vaapiH264: false, note: `a\u0007b${"x".repeat(197)}` });
    await until(() => ok.lines().length > 0);
    const text = (ok.lines().find((l) => l.ev === "notice") as { text: string }).text;
    expect(text.length).toBe(200);
    expect(text.startsWith("a b")).toBe(true);
  });

  test("a viewer joining the same capture later gets the line once on its own stream, and the first doesn't get it again", async () => {
    const f = new FakeHelper();
    const transport = new FakeTransport();
    let n = 0;
    const h = new ScreenHost({
      helper: { spawn: (io) => { const p = f.spawn(io); queueMicrotask(() => f.event({ ev: "ready", version: 1, pid: 1, video: { encoder: "stills", vaapiH264: false, note: "install libopenh264-7 for smooth video" } })); return p; } },
      transport, newId: () => `sc_${++n}`, helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 },
    });
    closers.push(() => h.close());
    f.silent = true;
    transport.onStream("screen.control", (s, meta, from) => h.attachControl(s, meta, from));
    const [da, db] = ["a".repeat(32), "b".repeat(32)];
    await h.watch({ device: da, display: 1 });
    const ca = transport.openFromViewer("screen.control", { stream: "sc_1" }, da);
    await until(() => ca.lines().length > 0);
    await h.watch({ device: db, display: 1 });
    const cb = transport.openFromViewer("screen.control", { stream: "sc_2" }, db);
    await until(() => cb.lines().length > 0);
    const notices = (c: typeof ca) => c.lines().filter((l) => l.ev === "notice");
    expect([notices(ca).length, notices(cb).length]).toEqual([1, 1]);
  });
});

describe("a notice the helper sends while the watch goes on", () => {
  async function rig(viewers: number, logged: string[] = []) {
    const f = new FakeHelper();
    const transport = new FakeTransport();
    let t = 1000;
    let n = 0;
    const h = new ScreenHost({ helper: { spawn: f.spawn }, transport, now: () => t, newId: () => `sc_${++n}`, helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 }, log: (l) => logged.push(l) });
    closers.push(() => h.close());
    transport.onStream("screen.control", (s, meta, from) => h.attachControl(s, meta, from));
    const devices = ["a", "b"].map((c) => c.repeat(32)).slice(0, viewers);
    const controls: ReturnType<FakeTransport["openFromViewer"]>[] = [];
    for (const [i, d] of devices.entries()) {
      await h.watch({ device: d, display: 1 });
      controls.push(transport.openFromViewer("screen.control", { stream: `sc_${i + 1}` }, d));
    }
    const say = (text: unknown, more: { brief?: true; over?: string } = {}) => f.event({ ev: "notice", text, ...more });
    const lines = () => controls.map((c) => c.lines().filter((l) => l.ev === "notice"));
    const notices = () => controls.map((c) => c.lines().filter((l) => l.ev === "notice").map((l) => l.text));
    return { say, lines, notices, advance: (ms: number) => { t += ms; } };
  }

  test("one notice event is one line on each viewer's control stream", async () => {
    const r = await rig(2);
    r.say("this environment is locked or showing a Windows security prompt; the view comes back when it closes");
    await until(() => r.notices().every((n) => n.length === 1));
    expect(r.notices()).toEqual([["this environment is locked or showing a Windows security prompt; the view comes back when it closes"], ["this environment is locked or showing a Windows security prompt; the view comes back when it closes"]]);
  });

  test("the same text twice within 10 s is one line; after 10 s, or a different text, a new one; control characters are stripped", async () => {
    const r = await rig(1);
    r.say("locked");
    r.say("locked");
    await until(() => r.notices()[0]!.length === 1);
    r.say("an administrator window can't be controlled");
    await until(() => r.notices()[0]!.length === 2);
    r.advance(10_001);
    r.say("locked");
    await until(() => r.notices()[0]!.length === 3);
    r.say("a\u0007b");
    await until(() => r.notices()[0]!.length === 4);
    expect(r.notices()[0]).toEqual(["locked", "an administrator window can't be controlled", "locked", "a b"]);
  });

  test("a line that is over is taken back each time, and said again when it holds again, however soon; one nobody was told of is not", async () => {
    const r = await rig(1);
    r.say("the view is back", { brief: true, over: "locked" });
    for (let i = 0; i < 2; i++) { r.say("locked"); r.say("the view is back", { brief: true, over: "locked" }); }
    await until(() => r.lines()[0]!.length >= 4);
    const locked = { ev: "notice", text: "locked" }, back = { ev: "notice", text: "the view is back", brief: true, over: true };
    expect(r.lines()[0]).toEqual([locked, back, locked, back]);
  });

  test("a line about what the person just did takes nothing back, and what else holds is said again after a line that is over", async () => {
    const r = await rig(1);
    r.say("no video encoder");
    r.say("locked");
    r.say("that window takes no presses", { brief: true });
    r.say("no video encoder");
    r.say("the view is back", { brief: true, over: "locked" });
    await until(() => r.lines()[0]!.length >= 5);
    expect(r.lines()[0]).toEqual([
      { ev: "notice", text: "no video encoder" }, { ev: "notice", text: "locked" }, { ev: "notice", text: "that window takes no presses", brief: true },
      { ev: "notice", text: "the view is back", brief: true, over: true }, { ev: "notice", text: "no video encoder" },
    ]);
  });

  test("what held before a viewer's control stream opened is said as it opens, the newest last; what is over by then is not", async () => {
    const f = new FakeHelper(), transport = new FakeTransport();
    let n = 0;
    const h = new ScreenHost({ helper: { spawn: f.spawn }, transport, newId: () => `sc_${++n}`, helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 } });
    closers.push(() => h.close());
    transport.onStream("screen.control", (s, meta, from) => h.attachControl(s, meta, from));
    const [a, b] = ["a", "b"].map((c) => c.repeat(32)) as [string, string];
    const texts = (c: ReturnType<FakeTransport["openFromViewer"]>) => c.lines().filter((l) => l.ev === "notice").map((l) => l.text);
    await h.watch({ device: a, display: 1 });
    f.event({ ev: "notice", text: "sent as still pictures" });
    f.event({ ev: "notice", text: "locked" });
    f.event({ ev: "notice", text: "that window takes no presses", brief: true });
    const first = transport.openFromViewer("screen.control", { stream: "sc_1" }, a);
    await until(() => texts(first).length >= 2);
    expect(texts(first)).toEqual(["sent as still pictures", "locked"]);
    f.event({ ev: "notice", text: "the view is back", brief: true, over: "locked" });
    f.event({ ev: "notice", text: "it sends video again", brief: true, over: "sent as still pictures" });
    await h.watch({ device: b, display: 1 });
    const second = transport.openFromViewer("screen.control", { stream: "sc_2" }, b);
    await new Promise((res) => setTimeout(res, 20));
    expect(texts(second)).toEqual([]);
    expect(texts(first)).toEqual(["sent as still pictures", "locked", "the view is back", "sent as still pictures", "it sends video again"]);
  });

  test("with no viewer nothing is written, and an empty, non-text or too long notice is dropped with one log line", async () => {
    const f = new FakeHelper();
    const h = new ScreenHost({ helper: { spawn: f.spawn }, transport: new FakeTransport(), helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 } });
    closers.push(() => h.close());
    await h.displays();
    f.event({ ev: "notice", text: "locked" });
    const logged: string[] = [];
    const r = await rig(1, logged);
    r.say("");
    r.say(7);
    r.say("y".repeat(201));
    await new Promise((res) => setTimeout(res, 20));
    expect(r.notices()).toEqual([[]]);
    // Three dropped notices, one log line: "helper notice dropped" is said once.
    expect(logged.filter((l) => l.includes("helper notice dropped"))).toHaveLength(1);
  });
});

describe("the desktop session a Linux helper gets", () => {
  const MANAGER = [
    "DISPLAY=:1", "XAUTHORITY=/run/user/1000/gdm/Xauthority", "WAYLAND_DISPLAY=wayland-0", "XDG_RUNTIME_DIR=/run/user/1000",
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus", "XDG_SESSION_TYPE=x11", "XDG_CURRENT_DESKTOP=GNOME", "HOME=/home/u", "SECRET_TOKEN=dummy123", "PATH=/usr/bin",
  ].join("\n");

  test("only the seven variables are taken, read from the user manager's text", () => {
    const s = desktopSessionFrom(MANAGER)!;
    expect(Object.keys(s.env).sort()).toEqual([...DESKTOP_SESSION_VARS].sort());
    expect(s.env.DISPLAY).toBe(":1");
    expect(JSON.stringify(s.env)).not.toContain("dummy123");
  });

  test("XDG_SESSION_TYPE picks X11 or Wayland; without it a Wayland display means Wayland", () => {
    expect(desktopSessionFrom("DISPLAY=:0\nXDG_SESSION_TYPE=x11")!.type).toBe("x11");
    expect(desktopSessionFrom("DISPLAY=:0\nWAYLAND_DISPLAY=wayland-0\nXDG_SESSION_TYPE=wayland")!.type).toBe("wayland");
    expect(desktopSessionFrom("WAYLAND_DISPLAY=wayland-0")!.type).toBe("wayland");
    expect(desktopSessionFrom("DISPLAY=:0")!.type).toBe("x11");
  });

  test("no display in the manager: the engine's own environment if it has one, else no session", () => {
    expect(desktopSessionFrom("HOME=/home/u", { DISPLAY: ":3", HOME: "/x" })).toEqual({ type: "x11", env: { DISPLAY: ":3" } });
    expect(desktopSessionFrom("HOME=/home/u", { HOME: "/x" })).toBeUndefined();
    expect(desktopSessionFrom("")).toBeUndefined();
  });

  test("a quoted value is skipped and a line without a name is ignored", () => {
    expect(parseShowEnvironment("A=1\n=2\nB=$'x\\ny'\nnoequals\nC=")).toEqual({ A: "1" });
  });

  test("the Linux choice starts the helper in the session read now, and with none refuses with the plain words", async () => {
    let now: DesktopSession | undefined;
    const choice = screenHelperFor({ platform: "linux", execPath: "/a/moss-core", realpath: (p) => p, exists: () => true, desktop: async () => now }) as ScreenHelperStart;
    expect(await choice.desktop!()).toBeUndefined();
    expect(() => choice.spawn({ data: () => {}, exit: () => {} })).toThrow(NO_DESKTOP_SESSION);
  });
});

function host(helper: ScreenHelperChoice, platform: NodeJS.Platform) {
  const h = new ScreenHost({ helper, platform, transport: new FakeTransport(), tuning: { idleMs: 25 }, helperTimeouts: { readyMs: 200, displaysMs: 200, startMs: 200, stopMs: 200, permissionsMs: 200 } });
  closers.push(() => h.close());
  return h;
}
const both = { available: true, screenRecording: true, accessibility: true };
const winBoth = { ...both, os: "windows" as const };
const x11Both = { ...both, os: "linux" as const, session: "x11" as const };

describe("permissions and ask, per OS", () => {
  test("Windows: both true, at once, and the helper is never started (ask raises nothing)", async () => {
    const f = new FakeHelper();
    const h = host({ os: "windows", spawn: f.spawn }, "win32");
    expect(await h.permissions()).toEqual(winBoth);
    expect(await h.ask()).toEqual(winBoth);
    expect(f.spawned).toBe(0);
  });

  test("Linux X11: both true, nothing started; no desktop: not available, in plain words; Wayland: the helper's own answer", async () => {
    const f = new FakeHelper();
    const x11 = host({ os: "linux", spawn: f.spawn, desktop: async () => ({ type: "x11", env: { DISPLAY: ":0" } }) }, "linux");
    expect(await x11.permissions()).toEqual(x11Both);
    expect(await x11.ask()).toEqual(x11Both);
    expect(f.spawned).toBe(0);

    const none = host({ os: "linux", spawn: f.spawn, desktop: async () => undefined }, "linux");
    expect(await none.permissions()).toEqual({ available: false, reason: NO_DESKTOP_SESSION, screenRecording: false, accessibility: false, os: "linux" as const });

    const g = grantingHelper({ grants: { screenRecording: false, accessibility: true } });
    const way = host({ os: "linux", spawn: g.spawn, desktop: async () => ({ type: "wayland", env: { WAYLAND_DISPLAY: "wayland-0" } }) }, "linux");
    expect(await way.permissions()).toEqual({ available: true, screenRecording: false, accessibility: true, os: "linux" as const, session: "wayland" as const });
  });

  test("a helper that isn't installed answers not available, with its reason, on both", async () => {
    const h = host({ unavailable: NOT_INSTALLED.unavailable }, "win32");
    expect(await h.permissions()).toMatchObject({ available: false, reason: NOT_INSTALLED.unavailable });
    expect(await h.ask()).toMatchObject({ available: false, reason: NOT_INSTALLED.unavailable });
  });
});

describe("a Linux watch with no one signed in", () => {
  test("the list and the watch are refused with 'no one is signed in to a desktop on this environment', and no helper is started", async () => {
    const f = new FakeHelper();
    const h = host({ os: "linux", spawn: f.spawn, desktop: async () => undefined }, "linux");
    expect(await h.displays()).toEqual({ displays: [], reason: NO_DESKTOP_SESSION });
    const refused = (await h.watch({ device: A, display: 1 }).catch((e: unknown) => e)) as Error;
    expect(refused.message).toBe(NO_DESKTOP_SESSION);
    expect(f.spawned).toBe(0);
  });

  test("with a session the helper starts and lists", async () => {
    const f = new FakeHelper();
    const h = host({ os: "linux", spawn: f.spawn, desktop: async () => ({ type: "x11", env: { DISPLAY: ":0" } }) }, "linux");
    expect((await h.displays()).displays.map((d) => d.id)).toEqual([1, 2]);
  });
});

describe("os on the display list", () => {
  async function answer(platform: NodeJS.Platform, unavailable?: string): Promise<unknown> {
    const mounted = mountScreen({
      transport: new FakeTransport(), platform, helper: unavailable !== undefined ? { unavailable } : { spawn: new FakeHelper().spawn },
      tuning: { idleMs: 25 }, helperTimeouts: { readyMs: 200, displaysMs: 200, startMs: 200, stopMs: 200 },
    });
    closers.push(() => mounted.close());
    const tokens = new MossTokens({ appToken: "a".repeat(43), verifyCli: async () => false });
    const server = createMossServer({ tokens, processes: new SessionProcesses(), serverVersion: "test", deviceId: "d".repeat(32), handlers: laneMethodHandlers(mounted.handlers) });
    closers.push(() => server.dispose());
    const hello = { protocolVersion: MOSS_PROTOCOL_VERSION, role: "remote", device: A, clientName: "iPhone", token: tokens.mint({ role: "remote", device: A }) };
    const conn = (await server.linkHello(1, hello, { device: A, role: "remote" }, () => {})).conn;
    return server.handle(conn, "screen.displays", {});
  }

  test("the engine fills it from its platform: windows, linux, macos", async () => {
    expect(((await answer("win32")) as { os: string }).os).toBe("windows");
    expect(((await answer("linux")) as { os: string }).os).toBe("linux");
    expect(((await answer("darwin")) as { os: string }).os).toBe("macos");
  });

  test("an environment with no helper still says what kind it is", async () => {
    expect(await answer("win32", "the screen helper isn't installed with this program")).toEqual({ displays: [], reason: "the screen helper isn't installed with this program", os: "windows" });
  });
});

describe("what is copied on the other environment goes on this one's clipboard", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  // A stand-in for the helper's `--copy`: it keeps what came, its arguments and its environment beside itself.
  const standIn = (): { dir: string; binary: string } => {
    const dir = mkdtempSync(join(tmpdir(), "moss-copy-"));
    dirs.push(dir);
    const binary = join(dir, "moss-screen");
    writeFileSync(binary, `#!/bin/sh\ncat > "${dir}/came"\necho "$1 $2 $DISPLAY" > "${dir}/how"\n`, { mode: 0o755 });
    return { dir, binary };
  };
  const clip = { type: "text" as const, data: Buffer.from("žlutý").toString("base64") };

  test("on Linux with X11 it goes through the helper, in the person's session; a Wayland desktop says it can't", async () => {
    // The stand-in is a shell script.
    if (process.platform === "win32") return;
    const { dir } = standIn();
    const on = (type: "x11" | "wayland") => screenHelperFor({ platform: "linux", execPath: join(dir, "moss-core"), realpath: (p) => p, exists: () => true, desktop: async () => ({ type, env: { DISPLAY: ":7" } }) }) as ScreenHelperStart;
    await on("x11").copy!(clip);
    expect(readFileSync(join(dir, "came"), "utf8")).toBe("žlutý");
    expect(readFileSync(join(dir, "how"), "utf8")).toBe("--copy text :7\n");
    await expect(on("wayland").copy!(clip)).rejects.toThrow("the clipboard couldn't be written");
  });

  test("Windows has it too", () => {
    const w = screenHelperFor({ platform: "win32", execPath: "C:\\a\\moss-core.exe", realpath: (p) => p, exists: () => true }) as ScreenHelperStart;
    expect(w.copy).toBeDefined();
  });
});
