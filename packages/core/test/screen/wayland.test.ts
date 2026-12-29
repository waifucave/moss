// A Linux helper on a Wayland desktop, as the engine drives it: the restore token the engine keeps (its file, mode 0600, sent back beside
// `start`, `ask` and `permissions`, replaced by each new one, never logged), the `waiting` line while the desktop's dialog is up (the watch
// is answered and the control stream says it), a decline ending the session in words, and the grants (never a gate on a watch). Fake
// helpers only: no desktop, no portal.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScreenHost } from "../../src/screen";
import { WAITING_OVER } from "../../src/screen/host";
import type { ScreenHelperStart } from "../../src/screen/helper";
import { fileRestoreTokenStore, memoryRestoreTokenStore, restoreTokenPath, validRestoreToken, RESTORE_TOKEN_MAX } from "../../src/screen/restore-token";
import { FakeHelper, FakeTransport, until } from "./fakes";

const made: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0).reverse()) c();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "moss-wayland-"));
  made.push(d);
  return d;
};

const WAITING = "waiting for someone at the environment to allow it";
const DEV = "d".repeat(32);
const wayland = async () => ({ type: "wayland" as const, env: { WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "wayland" } });

function rig(o: { token?: string; startMs?: number; portalMs?: number; permissionsMs?: number; idleMs?: number } = {}) {
  const f = new FakeHelper();
  f.displays = [{ id: 0, x: 0, y: 0, width: 1920, height: 1080, pixelWidth: 1920, pixelHeight: 1080, scale: 1, main: true }];
  const store = memoryRestoreTokenStore(o.token);
  const transport = new FakeTransport();
  const logged: string[] = [];
  const ended: { device: string; reason: string; message?: string }[] = [];
  let n = 0;
  const helper: ScreenHelperStart = { os: "linux", spawn: f.spawn, desktop: wayland, restoreToken: store };
  const h = new ScreenHost({
    helper, platform: "linux", transport, newId: () => `sc_${++n}`, log: (l) => logged.push(l),
    emit: (device, ev) => ended.push({ device, reason: ev.reason, ...(ev.message !== undefined ? { message: ev.message } : {}) }),
    tuning: { idleMs: o.idleMs ?? 30_000 },
    helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: o.startMs ?? 300, stopMs: 300, permissionsMs: o.permissionsMs ?? 300, portalMs: o.portalMs ?? 2_000 },
  });
  closers.push(() => h.close());
  transport.onStream("screen.control", (s, meta, from) => h.attachControl(s, meta, from));
  return { f, h, store, transport, logged, ended };
}

describe("the restore token's file", () => {
  test("kept in the home under screen/, mode 0600, read back, replaced by the next, an invalid one ignored", () => {
    const home = tmp();
    const path = restoreTokenPath(home);
    expect(path).toBe(join(home, "screen", "wayland-restore-token"));
    const s = fileRestoreTokenStore(() => path);
    expect(s.read()).toBeUndefined();
    s.write("3f0c1b9e-0001");
    expect(s.read()).toBe("3f0c1b9e-0001");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    s.write("3f0c1b9e-0002");
    expect(readFileSync(path, "utf8")).toBe("3f0c1b9e-0002");
    s.write("has a space");
    s.write("");
    expect(s.read()).toBe("3f0c1b9e-0002");
    writeFileSync(path, "not a token\n");
    expect(s.read()).toBeUndefined();
  });

  test("what counts as a token", () => {
    expect(validRestoreToken("a")).toBe(true);
    expect(validRestoreToken("x".repeat(RESTORE_TOKEN_MAX))).toBe(true);
    for (const bad of ["", "x".repeat(RESTORE_TOKEN_MAX + 1), "a b", "é", 7, undefined, null]) expect(validRestoreToken(bad)).toBe(false);
  });
});

describe("the grants on Wayland", () => {
  test("permissions goes to the helper with the token beside it; without one there is no field", async () => {
    const r = rig({ token: "tok-1" });
    const p = r.h.permissions();
    await until(() => r.f.ops("permissions").length === 1);
    r.f.event({ ev: "permissions", screenRecording: true, accessibility: true });
    expect(await p).toEqual({ available: true, screenRecording: true, accessibility: true, os: "linux", session: "wayland" });
    expect(r.f.ops("permissions")[0]).toEqual({ op: "permissions", restoreToken: "tok-1" });
    const q = rig();
    const p2 = q.h.permissions();
    await until(() => q.f.ops("permissions").length === 1);
    q.f.event({ ev: "permissions", screenRecording: false, accessibility: false });
    expect(await p2).toMatchObject({ available: true, screenRecording: false, accessibility: false });
    expect(q.f.ops("permissions")[0]).toEqual({ op: "permissions" });
  });

  test("ask is answered at once with what holds now; the helper stays up while the dialog is; the token after it is kept and sent next time", async () => {
    const r = rig({ permissionsMs: 50, idleMs: 30 });
    r.f.deaf.add("ask");
    const answered = r.h.ask();
    await until(() => r.f.ops("ask").length === 1 && r.f.ops("permissions").length === 1, 2000);
    expect(r.f.ops("ask")[0]).toEqual({ op: "ask" });
    r.f.event({ ev: "permissions", screenRecording: false, accessibility: false });
    expect(await answered).toMatchObject({ available: true, screenRecording: false });
    // Well past idleMs, the helper is still there (the dialog is up).
    await new Promise((res) => setTimeout(res, 150));
    expect(r.f.received.some((o) => o.op === "shutdown")).toBe(false);
    // The person allowed: the token comes, then the answer.
    r.f.event({ ev: "restoreToken", token: "tok-after-ask" });
    r.f.event({ ev: "permissions", screenRecording: true, accessibility: true });
    await until(() => r.store.read() === "tok-after-ask");
    const next = r.h.permissions();
    await until(() => r.f.ops("permissions").length === 2);
    r.f.event({ ev: "permissions", screenRecording: true, accessibility: true });
    await next;
    expect(r.f.ops("permissions")[1]).toEqual({ op: "permissions", restoreToken: "tok-after-ask" });
    // Once answered, idle shuts it down as usual.
    await until(() => r.f.received.some((o) => o.op === "shutdown"), 2000);
    expect(r.logged.join("\n")).not.toContain("tok-after-ask");
  });
});

describe("a watch while the desktop's dialog is up", () => {
  test("the token rides on start; waiting answers the watch, the control stream says the line, and the start may take portalMs", async () => {
    const r = rig({ token: "tok-2", startMs: 100, portalMs: 3_000 });
    r.f.holdStart = true;
    const watching = r.h.watch({ device: DEV, display: 0 });
    await until(() => r.f.ops("start").length === 1);
    expect(r.f.ops("start")[0]).toMatchObject({ op: "start", display: 0, restoreToken: "tok-2" });
    r.f.event({ ev: "waiting", text: WAITING });
    const answer = await watching;
    expect(answer.stream).toBe("sc_1");
    const c = r.transport.openFromViewer("screen.control", { stream: "sc_1" }, DEV);
    await until(() => c.lines().some((l) => l.ev === "notice"));
    expect(c.lines().filter((l) => l.ev === "notice")).toEqual([{ ev: "notice", text: WAITING }]);
    // Longer than startMs: still waiting, nothing ended.
    await new Promise((res) => setTimeout(res, 250));
    expect(r.ended).toEqual([]);
    expect(r.h.sessions().length).toBe(1);
    r.f.event({ ev: "restoreToken", token: "tok-3" });
    r.f.event({ ev: "started", display: 0, width: 1920, height: 1080, scale: 1, fps: 60, maxKbps: 6000, window: 8, encoder: "openh264", hardware: false });
    await until(() => r.store.read() === "tok-3");
    expect(r.h.sessions().length).toBe(1);
    // It waits no longer: the line doesn't stay.
    await until(() => c.lines().filter((l) => l.ev === "notice").length === 2);
    expect(c.lines().filter((l) => l.ev === "notice")[1]).toEqual({ ev: "notice", text: WAITING_OVER, brief: true, over: true });
    expect(r.logged.some((l) => l.includes("tok-"))).toBe(false);
  });

  test("declined at the computer: the session ends, the device is told in those words", async () => {
    const r = rig();
    r.f.holdStart = true;
    const watching = r.h.watch({ device: DEV, display: 0 });
    await until(() => r.f.ops("start").length === 1);
    expect(r.f.ops("start")[0]!.restoreToken).toBeUndefined();
    r.f.event({ ev: "waiting", text: WAITING });
    await watching;
    r.f.event({ ev: "error", message: "declined at the environment" });
    r.f.event({ ev: "stopped", reason: "failed" });
    await until(() => r.ended.length > 0);
    expect(r.ended[0]).toEqual({ device: DEV, reason: "failed", message: "declined at the environment" });
    await until(() => r.h.sessions().length === 0);
  });

  test("a start refused before any waiting (no PipeWire) is a refused watch, in the helper's words", async () => {
    const r = rig();
    r.f.failStart = "this desktop has no PipeWire, so it can't be watched";
    await expect(r.h.watch({ device: DEV, display: 0 })).rejects.toThrow("this desktop has no PipeWire, so it can't be watched");
    expect(r.h.sessions().length).toBe(0);
  });

  test("a watch is never gated by the grants on Wayland: no permissions read before it", async () => {
    const r = rig();
    await r.h.watch({ device: DEV, display: 0 });
    expect(r.f.ops("permissions").length).toBe(0);
    expect(r.f.ops("start").length).toBe(1);
  });

  test("an invalid token from the helper is not kept", async () => {
    const r = rig({ token: "keep-me" });
    await r.h.displays();
    r.f.event({ ev: "restoreToken", token: "bad token" });
    r.f.event({ ev: "restoreToken", token: 42 });
    await new Promise((res) => setTimeout(res, 20));
    expect(r.store.read()).toBe("keep-me");
    expect(r.store.writes).toBe(0);
  });
});

describe("other environments are unchanged", () => {
  test("a Mac's start carries no token field", async () => {
    const f = new FakeHelper();
    const h = new ScreenHost({ helper: { spawn: f.spawn }, transport: new FakeTransport(), helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 } });
    closers.push(() => h.close());
    await h.watch({ device: DEV, display: 1 });
    expect(Object.keys(f.ops("start")[0]!)).not.toContain("restoreToken");
  });
});
