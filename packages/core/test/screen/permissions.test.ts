// The two macOS grants the screen helper (MOSS Screen) holds, on a helper that speaks the wire in memory: what the engine reads
// of it (never a prompt), what it refuses in words (Screen Recording off), the one line when control has no Accessibility, a stream
// macOS ended for want of permission, and the two app calls (`screen.permissions`, `screen.ask`).
import { afterEach, describe, expect, test } from "bun:test";
import { SCREEN_PERMISSION_METHODS, ScreenControlEvent, ScreenControlNotice, allowedMethods } from "@waifucave/moss-protocol";
import { SessionProcesses } from "../../src/auth/moss-caller";
import { MossTokens } from "../../src/auth/moss-tokens";
import { createMossServer, laneMethodHandlers } from "../../src/ipc/moss";
import { ScreenHost, ScreenError, mountScreen } from "../../src/screen";
import { GRANT_PAGES, showGrantList } from "../../src/screen/binary";
import { ACCESSIBILITY_OFF, PERMISSION_STOPPED, SCREEN_RECORDING_OFF, olderEntry } from "../../src/screen/permissions";
import { FakeTransport, configFrame, flush, until } from "./fakes";
import { grantingHelper } from "./permissions-fake";

const A = "a".repeat(32);

let closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0).reverse()) c();
});

function setup(state: Parameters<typeof grantingHelper>[0]) {
  const g = grantingHelper(state);
  const transport = new FakeTransport();
  const host = new ScreenHost({
    helper: { spawn: g.spawn },
    transport,
    tuning: { idleMs: 25 },
    helperTimeouts: { readyMs: 200, displaysMs: 200, startMs: 200, stopMs: 200, permissionsMs: 200 },
    newId: (() => { let n = 0; return () => `sc_${++n}`; })(),
  });
  closers.push(() => host.close());
  transport.onStream("screen.control", (s, meta, from) => host.attachControl(s, meta, from));
  return { ...g, transport, host };
}

describe("Screen Recording is off", () => {
  test("one read replaces a stale process exactly once without a prompt or a timer restart", async () => {
    const stale = grantingHelper({ grants: { screenRecording: false, accessibility: false } });
    const fresh = grantingHelper({ grants: { screenRecording: true, accessibility: true } });
    let starts = 0;
    const host = new ScreenHost({ transport: new FakeTransport(), helper: { spawn: io => (++starts === 1 ? stale : fresh).spawn(io) }, tuning: { idleMs: 10 } });
    closers.push(() => host.close());
    expect(starts).toBe(0);
    expect(await host.permissions()).toEqual({ available: true, screenRecording: true, accessibility: true });
    expect(stale.helper.ops("shutdown")).toHaveLength(1);
    expect([...stale.asks, ...fresh.asks]).toEqual([]);
    await Bun.sleep(30);
    expect(starts).toBe(2);
  });

  function reads(first: { screenRecording: boolean; accessibility: boolean; restart?: boolean }) {
    const state = { grants: first };
    const clock = { t: 1_000_000 };
    let starts = 0;
    const g = grantingHelper(state);
    const host = new ScreenHost({ transport: new FakeTransport(), now: () => clock.t, helper: { spawn: (io) => { starts++; return g.spawn(io); } } });
    closers.push(() => host.close());
    return { state, clock, host, g, starts: () => starts };
  }

  test("a helper that reads macOS's record itself is asked again and again without a new start, until the record changes", async () => {
    const r = reads({ screenRecording: false, accessibility: false, restart: false });
    for (let i = 0; i < 30; i++) { await r.host.permissions(); r.clock.t += 10_000; }
    expect(r.starts()).toBe(1);
    r.state.grants = { screenRecording: false, accessibility: false, restart: true };
    await r.host.permissions();
    expect(r.starts()).toBe(2);
    // A new start that didn't help is not made again at every read.
    for (let i = 0; i < 5; i++) { await r.host.permissions(); r.clock.t += 10_000; }
    expect(r.starts()).toBe(2);
  });

  test("a helper that can't read it is started anew once a minute at most", async () => {
    const r = reads({ screenRecording: false, accessibility: false });
    for (let i = 0; i < 12; i++) { await r.host.permissions(); r.clock.t += 10_000; }
    expect(r.starts()).toBe(3);
  });

  test("the settings list's reads take the kept answer; one that needs this moment's state reads", async () => {
    const r = reads({ screenRecording: true, accessibility: true });
    for (let i = 0; i < 20; i++) { await r.host.permissions({ kept: true }); r.clock.t += 10_000; }
    expect(r.g.helper.ops("permissions")).toHaveLength(1);
    await r.host.permissions();
    expect(r.g.helper.ops("permissions")).toHaveLength(2);
  });

  test("the helper that asked stays while macOS's question is up", async () => {
    const s = setup({ grants: { screenRecording: false, accessibility: false } });
    await s.host.ask();
    await Bun.sleep(60);
    expect(s.helper.ops("shutdown")).toHaveLength(0);
  });

  test("a viewer and its input survive an ask and a stale read until capture stops", async () => {
    const state = { grants: { screenRecording: true, accessibility: true } };
    const s = setup(state);
    await s.host.watch({ device: A, display: 1 });
    const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    state.grants.screenRecording = false;
    await s.host.ask();
    await s.host.permissions();
    c.send({ kind: "move", x: 1, y: 1 });
    expect(s.helper.ops("input")).toHaveLength(1);
    expect(s.helper.spawned).toBe(1);
    expect(s.helper.ops("shutdown")).toHaveLength(0);
  });

  test("the display list is empty and says what to allow and where; the helper is not asked for displays", async () => {
    const s = setup({ grants: { screenRecording: false, accessibility: true } });
    const listed = await s.host.displays();
    expect(listed).toEqual({ displays: [], reason: SCREEN_RECORDING_OFF });
    expect(SCREEN_RECORDING_OFF).toContain("Screen Recording");
    expect(SCREEN_RECORDING_OFF).toContain("MOSS Screen");
    expect(s.helper.ops("displays")).toEqual([]);
  });

  test("a watch is refused in the same words, and nothing is started or opened", async () => {
    const s = setup({ grants: { screenRecording: false, accessibility: true } });
    const refused = await s.host.watch({ device: A, display: 1 }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ScreenError);
    expect((refused as ScreenError).message).toBe(SCREEN_RECORDING_OFF);
    expect(s.helper.ops("start")).toEqual([]);
    expect(s.transport.connected).toEqual([]);
    expect(s.host.sessions()).toEqual([]);
  });

  test("once it is allowed the same host lists and watches", async () => {
    const state = { grants: { screenRecording: false, accessibility: true } };
    const s = setup(state);
    expect((await s.host.displays()).displays).toEqual([]);
    state.grants = { screenRecording: true, accessibility: true };
    expect((await s.host.displays()).displays.map((d) => d.id)).toEqual([1, 2]);
    expect((await s.host.watch({ device: A, display: 1 })).stream).toBe("sc_1");
  });
});

describe("Accessibility is off", () => {
  test("viewing works, and the control stream answers input with one plain line and sends nothing to the helper", async () => {
    const s = setup({ grants: { screenRecording: true, accessibility: false } });
    await s.host.watch({ device: A, display: 1 });
    const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    c.send({ kind: "move", x: 5, y: 5 });
    c.send({ kind: "down", button: "left", x: 5, y: 5 }, { kind: "text", text: "hi" });
    await flush();
    expect(c.lines().filter((l) => l.ev === "notice")).toEqual([{ ev: "notice", text: ACCESSIBILITY_OFF }]);
    expect(ACCESSIBILITY_OFF).toContain("Accessibility");
    expect(ACCESSIBILITY_OFF).toContain("MOSS Screen");
    expect(s.helper.ops("input")).toEqual([]);
    expect(s.host.sessions()).toHaveLength(1);
  });

  test("the line is not a cursor event, so no viewer is made to know it: the relay's parse of control events skips it", () => {
    expect(ScreenControlNotice.safeParse({ ev: "notice", text: ACCESSIBILITY_OFF }).success).toBe(true);
    expect(ScreenControlEvent.safeParse({ ev: "notice", text: ACCESSIBILITY_OFF }).success).toBe(false);
  });

  function midSession() {
    const state = { grants: { screenRecording: true, accessibility: false } };
    const g = grantingHelper(state);
    const clock = { t: 1_000 };
    const transport = new FakeTransport();
    const host = new ScreenHost({
      helper: { spawn: g.spawn }, transport, now: () => clock.t, tuning: { idleMs: 25 },
      helperTimeouts: { readyMs: 200, displaysMs: 200, startMs: 200, stopMs: 200, permissionsMs: 200 }, newId: () => "sc_1",
    });
    closers.push(() => host.close());
    transport.onStream("screen.control", (s, meta, from) => host.attachControl(s, meta, from));
    return { state, g, clock, transport, host };
  }

  test("withdrawal during control refuses new input, then losing recording ends the stream", async () => {
    const m = midSession();
    m.state.grants.accessibility = true;
    await m.host.watch({ device: A, display: 1 });
    const c = m.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    m.state.grants.accessibility = false;
    m.clock.t += 2000;
    c.send({ kind: "move", x: 4, y: 4 });
    await until(() => c.lines().some(l => l.ev === "notice"));
    expect(m.g.helper.ops("input")).toHaveLength(0);
    m.state.grants.screenRecording = false;
    m.clock.t += 2000;
    c.send({ kind: "move", x: 5, y: 5 });
    await until(() => m.g.helper.ops("stop").length === 1);
    expect(m.host.sessions()).toEqual([]);
    expect(m.g.helper.spawned).toBe(1);
  });

  test("a grant turned on mid-session works: the next input re-reads before refusing, in order, and nothing is reopened", async () => {
    const m = midSession();
    await m.host.watch({ device: A, display: 1 });
    const c = m.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    // Within 2 s of the read the watch made: refused (one line), and no new read.
    c.send({ kind: "move", x: 5, y: 5 });
    expect(m.g.helper.ops("permissions")).toHaveLength(1);
    expect(c.lines().filter((l) => l.ev === "notice")).toHaveLength(1);
    // The person turns it on in System Settings; 2 s on, the next input re-reads, and what waited for it goes, down before up.
    m.state.grants = { screenRecording: true, accessibility: true };
    m.clock.t += 2_000;
    c.send({ kind: "down", button: "left", x: 6, y: 6 }, { kind: "up", button: "left", x: 6, y: 6 });
    await until(() => m.g.helper.ops("input").length === 2);
    expect(m.g.helper.ops("permissions")).toHaveLength(2);
    expect(m.g.helper.ops("input").map((o) => o.kind)).toEqual(["down", "up"]);
    // From then on input goes at once, with no read.
    c.send({ kind: "move", x: 7, y: 7 });
    expect(m.g.helper.ops("input")).toHaveLength(3);
    expect(m.g.helper.ops("permissions")).toHaveLength(2);
    expect(c.lines().filter((l) => l.ev === "notice")).toHaveLength(1);
  });

  test("while input comes the grants are read again beside it, so the next input goes at once; a withdrawal seen there refuses it", async () => {
    const m = midSession();
    m.state.grants.accessibility = true;
    await m.host.watch({ device: A, display: 1 });
    const c = m.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    c.send({ kind: "move", x: 1, y: 1 });
    expect(m.g.helper.ops("permissions")).toHaveLength(1);
    m.clock.t += 1_500;
    m.g.helper.event({ ev: "stats", captured: 1, busy: 0 });
    await until(() => m.g.helper.ops("permissions").length === 2);
    await flush();
    m.clock.t += 1_500;
    c.send({ kind: "move", x: 2, y: 2 });
    expect(m.g.helper.ops("input")).toHaveLength(2);
    m.state.grants.accessibility = false;
    m.g.helper.event({ ev: "stats", captured: 2, busy: 0 });
    await until(() => m.g.helper.ops("permissions").length === 3);
    await flush();
    c.send({ kind: "move", x: 3, y: 3 });
    expect(m.g.helper.ops("input")).toHaveLength(2);
    expect(c.lines().filter((l) => l.ev === "notice")).toHaveLength(1);
  });

  test("while the read is in flight a full hold gives up moves, never the button's up", async () => {
    const m = midSession();
    await m.host.watch({ device: A, display: 1 });
    const c = m.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    m.state.grants = { screenRecording: true, accessibility: true };
    m.clock.t += 2_000;
    const moves = Array.from({ length: 70 }, (_, i) => ({ kind: "move" as const, x: i, y: i }));
    c.send({ kind: "down", button: "left", x: 1, y: 1 }, ...moves, { kind: "up", button: "left", x: 2, y: 2 });
    await until(() => m.g.helper.ops("input").length === 64);
    await flush();
    const kinds = m.g.helper.ops("input").map((o) => o.kind);
    expect(kinds).toHaveLength(64);
    expect(kinds[0]).toBe("down");
    expect(kinds[kinds.length - 1]).toBe("up");
  });

  test("with it still off, the re-read is at most once in 2 s and the line is not written again", async () => {
    const m = midSession();
    await m.host.watch({ device: A, display: 1 });
    const c = m.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    c.send({ kind: "move", x: 1, y: 1 });
    m.clock.t += 2_000;
    c.send({ kind: "move", x: 2, y: 2 }, { kind: "move", x: 3, y: 3 });
    await flush();
    await flush();
    expect(m.g.helper.ops("permissions")).toHaveLength(2);
    c.send({ kind: "move", x: 4, y: 4 });
    await flush();
    expect(m.g.helper.ops("permissions")).toHaveLength(2);
    expect(m.g.helper.ops("input")).toEqual([]);
    expect(c.lines().filter((l) => l.ev === "notice")).toHaveLength(1);
  });

  test("with Accessibility on, input reaches the helper and no line is written", async () => {
    const s = setup({ grants: { screenRecording: true, accessibility: true } });
    await s.host.watch({ device: A, display: 1 });
    const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    c.send({ kind: "move", x: 5, y: 5 });
    expect(s.helper.ops("input")).toHaveLength(1);
    expect(c.lines().filter((l) => l.ev === "notice")).toEqual([]);
  });
});

describe("macOS ends the capture because the permission was declined or is pending", () => {
  test("a stream that was running ends with words that say someone must click Allow on that Mac, and the device hears it", async () => {
    const s = setup({ grants: { screenRecording: true, accessibility: true } });
    const events: { type: string; stream?: string; display?: number; message?: string; reason?: string }[] = [];
    const host = new ScreenHost({
      helper: { spawn: s.spawn }, transport: s.transport, tuning: { idleMs: 25 }, helperTimeouts: { readyMs: 200, displaysMs: 200, startMs: 200, stopMs: 200, permissionsMs: 200 },
      emit: (_d, e) => events.push(e), newId: () => "sc_p",
    });
    closers.push(() => host.close());
    await host.watch({ device: A, display: 1 });
    const stream = s.transport.streams[s.transport.streams.length - 1]!;
    s.helper.video(configFrame());
    // The helper's own words: the stop first, no `ended` frame behind it.
    s.helper.event({ ev: "stopped", reason: "permission" });
    await flush();
    expect(stream.lastEnded()).toEqual({ kind: "ended", reason: "failed", message: PERMISSION_STOPPED });
    expect(PERMISSION_STOPPED).toContain("Allow");
    expect(PERMISSION_STOPPED).toContain("that Mac");
    expect(events).toEqual([{ type: "screen_ended", stream: "sc_p", display: 1, reason: "failed", message: PERMISSION_STOPPED }]);
    expect(host.sessions()).toEqual([]);
  });

  test("a start that macOS refuses the same way fails at once with those words, not after the start timeout", async () => {
    const s = setup({ grants: { screenRecording: true, accessibility: true } });
    s.helper.holdStart = true;
    const watching = s.host.watch({ device: A, display: 1 }).catch((e: unknown) => e);
    await until(() => s.helper.ops("start").length === 1);
    const t0 = Date.now();
    s.helper.event({ ev: "stopped", reason: "permission" });
    const refused = await watching;
    expect((refused as ScreenError).message).toBe(PERMISSION_STOPPED);
    expect(Date.now() - t0).toBeLessThan(150);
  });
});

describe("a helper that doesn't report its grants", () => {
  test("is neither asked nor refused: the screen goes as it did", async () => {
    const s = setup({ grants: { screenRecording: false, accessibility: false }, reportsGrants: false });
    expect((await s.host.displays()).displays.map((d) => d.id)).toEqual([1, 2]);
    expect(s.helper.ops("permissions")).toEqual([]);
    expect((await s.host.permissions()).available).toBe(false);
  });
});

describe("screen.permissions and screen.ask", () => {
  function server(state: Parameters<typeof grantingHelper>[0]) {
    const g = grantingHelper(state);
    const mounted = mountScreen({ transport: new FakeTransport(), helper: { spawn: g.spawn }, tuning: { idleMs: 25 }, helperTimeouts: { readyMs: 200, displaysMs: 200, startMs: 200, stopMs: 200, permissionsMs: 200 } });
    closers.push(() => mounted.close());
    const tokens = new MossTokens({ appToken: "a".repeat(43), verifyCli: async () => false });
    const srv = createMossServer({ tokens, processes: new SessionProcesses(), serverVersion: "test", deviceId: "d".repeat(32), handlers: laneMethodHandlers(mounted.handlers) });
    closers.push(() => srv.dispose());
    return { ...g, srv, mounted };
  }

  test("are the app's own calls, the person's alone, and no phone or other environment has them", () => {
    for (const spec of Object.values(SCREEN_PERMISSION_METHODS)) expect([spec.name, [...spec.roles], spec.userOnly]).toEqual([spec.name, ["app"], true]);
    expect(SCREEN_PERMISSION_METHODS.screenAsk.windowOnly).toBe(true);
    for (const role of ["remote", "peer", "layer", "cli", "web"] as const) {
      expect([role, allowedMethods(role).has("screen.permissions")]).toEqual([role, false]);
      expect([role, allowedMethods(role).has("screen.ask")]).toEqual([role, false]);
    }
    expect(allowedMethods("remote").has("session.organize")).toBe(true);
    expect(allowedMethods("remote").has("session.files")).toBe(true);
    expect(allowedMethods("remote").has("secret.pending")).toBe(true);
    expect(allowedMethods("remote").has("secret.submit")).toBe(true);
    expect(allowedMethods("remote").has("phone.push")).toBe(true);
    expect(allowedMethods("remote").has("agent.finishProject")).toBe(true);
    expect(allowedMethods("remote").size).toBe(97); // The prior 79, and the eighteen Settings calls a paired phone makes (docs/phone-doors.md): plugins, notifications, tools, reads, saved secrets and a provider's key.
  });

  test("permissions reads and never asks; ask asks once and answers what macOS then says", async () => {
    const s = server({ grants: { screenRecording: false, accessibility: false }, afterAsk: { screenRecording: true, accessibility: false } });
    const ctx = { caller: { kind: "user", client: "app" } as never };
    const read = (await s.mounted.handlers["screen.permissions"]!({}, ctx)) as { available: boolean; screenRecording: boolean; accessibility: boolean };
    expect(read).toEqual({ available: true, screenRecording: false, accessibility: false });
    expect(s.helper.ops("ask")).toEqual([]);
    const asked = await s.mounted.handlers["screen.ask"]!({}, ctx);
    expect(asked).toEqual({ available: true, screenRecording: true, accessibility: false });
    expect(s.helper.ops("ask")).toHaveLength(1);
    // The read before looked with a new start; the helper that asked stays, for macOS's question is its own.
    expect(s.helper.ops("permissions")).toHaveLength(2);
    expect(s.helper.ops("shutdown")).toHaveLength(1);
  });

  test("by hand: nothing is asked, the person is shown the app beside macOS's list", async () => {
    const g = grantingHelper({ grants: { screenRecording: false, accessibility: false } });
    const shown: unknown[] = [];
    const host = new ScreenHost({ transport: new FakeTransport(), helper: { spawn: g.spawn, showList: async (...a) => { shown.push(a); } } });
    closers.push(() => host.close());
    expect(await host.ask({ byHand: true })).toEqual({ available: true, screenRecording: false, accessibility: false });
    expect(shown).toEqual([["screenRecording", true]]);
    expect(g.asks).toEqual([]);
    const opened: string[][] = [];
    const open = async (args: string[]) => { opened.push(args); };
    await showGrantList("/a/MOSS Screen.app/Contents/MacOS/moss-screen", "screenRecording", true, open);
    await showGrantList("/a/MOSS Screen.app/Contents/MacOS/moss-screen", "accessibility", false, open);
    expect(opened).toEqual([[GRANT_PAGES.screenRecording], ["-R", "/a/MOSS Screen.app"], [GRANT_PAGES.accessibility]]);
  });

  test("macOS has an entry of an older copy: the press finds it, says so and shows the app beside the list; an entry that is off only opens the list", async () => {
    for (const older of [true, false]) {
      const state = { grants: { screenRecording: false, accessibility: false, restart: false, refused: "screenRecording", id: "com.example.screen" } as Parameters<typeof grantingHelper>[0]["grants"] };
      const g = grantingHelper(state);
      const shown: unknown[] = [], looked: unknown[] = [];
      const host = new ScreenHost({ transport: new FakeTransport(), helper: { spawn: g.spawn, showList: async (...a) => { shown.push(a); }, olderEntry: async (...a) => { looked.push(a); return older; } } });
      closers.push(() => host.close());
      // A read alone doesn't look in the log.
      expect((await host.permissions()).entry).toBe("off");
      expect(looked).toEqual([]);
      expect((await host.ask()).entry).toBe(older ? "older" : "off");
      expect(looked).toEqual([["com.example.screen", "screenRecording"]]);
      expect(shown).toEqual([["screenRecording", older]]);
      expect((await host.permissions()).entry).toBe(older ? "older" : "off");
      state.grants = { screenRecording: true, accessibility: true };
      expect(await host.permissions()).toEqual({ available: true, screenRecording: true, accessibility: true });
    }
  });

  test("the older entry is read from the line macOS writes about this app and this permission, and from nothing else", async () => {
    const line = "Failed to match existing code requirement for subject com.example.screen and service kTCCServiceScreenCapture";
    const asked: string[][] = [];
    const log = async (argv: string[]) => { asked.push(argv); return `2026-12-22 tccd[1:2] [com.apple.TCC:access] ${line}\n`; };
    expect(await olderEntry("com.example.screen", "screenRecording", log)).toBe(true);
    expect(await olderEntry("com.example.screen", "accessibility", log)).toBe(false);
    expect(await olderEntry("com.example", "screenRecording", log)).toBe(false);
    expect(await olderEntry("com.example.screen", "screenRecording", async () => { throw new Error("no log"); })).toBe(false);
    asked.length = 0;
    expect(await olderEntry('x" OR process == "y', "screenRecording", log)).toBe(false);
    expect(asked).toEqual([]);
  });

  test("ask is refused to anyone who is not the user, and the helper is not asked", async () => {
    const s = server({ grants: { screenRecording: false, accessibility: false } });
    const refused = await s.mounted.handlers["screen.ask"]!({}, { caller: { kind: "core" } as never }).catch((e: unknown) => e);
    expect((refused as { code?: number }).code).toBeDefined();
    expect(s.helper.ops("ask")).toEqual([]);
  });

  test("where the environment has no helper, they say so and ask nothing", async () => {
    const mounted = mountScreen({ transport: new FakeTransport(), helper: { unavailable: "screen control isn't on Linux yet" } });
    closers.push(() => mounted.close());
    const ctx = { caller: { kind: "user", client: "app" } as never };
    const expected = { available: false, reason: "screen control isn't on Linux yet", screenRecording: false, accessibility: false };
    expect(await mounted.handlers["screen.permissions"]!({}, ctx)).toEqual(expected);
    expect(await mounted.handlers["screen.ask"]!({}, ctx)).toEqual(expected);
  });
});
