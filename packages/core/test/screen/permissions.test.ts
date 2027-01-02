// The two macOS grants the screen helper (MOSS Screen) holds, on a helper that speaks the wire in memory: what the engine reads
// of it (never a prompt), what it refuses in words (Screen Recording off), the one line when control has no Accessibility, a stream
// macOS ended for want of permission, and the two app calls (`screen.permissions`, `screen.ask`).
import { afterEach, describe, expect, test } from "bun:test";
import { SCREEN_PERMISSION_METHODS, ScreenControlEvent, ScreenControlNotice, allowedMethods } from "@waifucave/moss-protocol";
import { SessionProcesses } from "../../src/auth/moss-caller";
import { MossTokens } from "../../src/auth/moss-tokens";
import { createMossServer, laneMethodHandlers } from "../../src/ipc/moss";
import { ScreenHost, ScreenError, mountScreen } from "../../src/screen";
import { grantsNow, openGuide } from "../../src/screen/binary";
import type { HelperIo, ScreenHelperStart } from "../../src/screen/helper";
import { ACCESSIBILITY_OFF, ACCESSIBILITY_ON, PERMISSION_STOPPED, SCREEN_RECORDING_OFF } from "../../src/screen/permissions";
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
    expect(SCREEN_RECORDING_OFF).toContain("press Allow");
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
  test("viewing works, and the control stream says so in one plain line as it opens; input then sends nothing to the helper and says nothing more", async () => {
    const s = setup({ grants: { screenRecording: true, accessibility: false } });
    await s.host.watch({ device: A, display: 1 });
    const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    await flush();
    expect(c.lines().filter((l) => l.ev === "notice")).toEqual([{ ev: "notice", text: ACCESSIBILITY_OFF }]);
    c.send({ kind: "move", x: 5, y: 5 });
    c.send({ kind: "down", button: "left", x: 5, y: 5 }, { kind: "text", text: "hi" });
    await flush();
    expect(c.lines().filter((l) => l.ev === "notice")).toEqual([{ ev: "notice", text: ACCESSIBILITY_OFF }]);
    expect(ACCESSIBILITY_OFF).toContain("press Allow");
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
    expect(c.lines().filter((l) => l.ev === "notice")).toEqual([{ ev: "notice", text: ACCESSIBILITY_OFF }, { ev: "notice", text: ACCESSIBILITY_ON, brief: true, over: true }]);
  });

  test("who only watches after reading that control isn't allowed is told once it is, with no input", async () => {
    const m = midSession();
    await m.host.watch({ device: A, display: 1 });
    const c = m.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    c.send({ kind: "move", x: 5, y: 5 });
    m.state.grants = { screenRecording: true, accessibility: true };
    m.clock.t += 2_000;
    m.g.helper.event({ ev: "stats", kbps: 1, maxKbps: 1, sent: 1, bytes: 1 });
    await until(() => c.lines().filter((l) => l.ev === "notice").length === 2);
    expect(c.lines().filter((l) => l.ev === "notice")[1]).toEqual({ ev: "notice", text: ACCESSIBILITY_ON, brief: true, over: true });
    expect(m.g.helper.ops("input")).toEqual([]);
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
    expect(allowedMethods("remote").has("library.files")).toBe(true);
    expect(allowedMethods("remote").has("session.setManyAgents")).toBe(true);
    expect(allowedMethods("remote").has("session.phoneFeatures")).toBe(true);
    expect(allowedMethods("remote").has("session.toolPreview")).toBe(true);
    expect(allowedMethods("remote").has("session.findFiles")).toBe(true);
    expect(allowedMethods("remote").has("library.create")).toBe(true);
    expect(allowedMethods("remote").has("talk.phoneOpen")).toBe(true);
    expect(allowedMethods("remote").has("session.watchSimulator")).toBe(true);
    expect(allowedMethods("remote").has("mcpApp.open")).toBe(true);
    expect(allowedMethods("remote").has("mcpApp.request")).toBe(true);
    expect(allowedMethods("remote").has("routine.create")).toBe(true);
    expect(allowedMethods("remote").has("session.delete")).toBe(true);
    expect(allowedMethods("remote").has("bot.figure")).toBe(true);
    expect(allowedMethods("remote").has("bot.figureRead")).toBe(true);
    expect(allowedMethods("remote").has("bot.delete")).toBe(false);
    for (const name of ["session.programs", "session.folderOpen", "session.simulatorInput"]) expect(allowedMethods("remote").has(name)).toBe(true);
    expect(allowedMethods("remote").size).toBe(267); // The card an agent leaves as its turn ends is put away (session.putAway), 12-31. A bot's character and its files (bot.figure, bot.figureRead), 12-30. The last of what MOSS Code's window has: the settings file, the account's sign-in and sign-out, what other coding agents have set up, one-at-a-time picks and a plugin's panels (protocol remote-start.test.ts), 12-30. A watched tab (browser.picture), 12-29. A bot has no looks of its own any more (bot.looks went), 12-29. A computer in use, by a bot or a coding session (screen.work, screen.works), 12-29. Archive, list archived bots and restore. A file saved from the phone (session.saveFile), a part of a page pointed at and a page shown as a device (browser.point, browser.device), 12-29. What can start a routine (routine.starts), 12-28. A bot's screen, taken over and given back (screen.bot, screen.take, screen.giveBack), 12-27. Confirmed coding session deletion, 12-27. The 40 named MOSS Code phone calls (protocol remote-start.test.ts), 12-26. A connector's page and what it says (mcpApp.open, mcpApp.request), 12-26. A routine made by hand (routine.create), 12-26. Short labels for a session's work (session.labels), 12-26. The card that asks to unlock a screen: what it needs, and the password typed on it (unlock.about, unlock.enter), 12-26. A routine taken away (routine.remove), 12-26. What a bot did by itself (bot.looks), 12-26. Many agents for a session (session.setManyAgents), 12-25. The person's reaction to a message and a thread of replies (session.react, session.thread). A bot's memory to read (memory.list, memory.read) and a small preview of a file of the library (library.preview), 12-24. What an environment used and its plans (usage.rows, usage.plans, beside usage.summary). The files the library keeps: whether a conversation's can be opened now, the person's whole list, one of its files, their space, and deleting them (library.files, library.list, library.read, library.space, library.remove). What a phone does as at a computer (protocol abilities.ts, 12-24: 36 calls). session.answerProposal (a session an agent proposed). The devices' one group (device.leave, device.environments, device.samePhone, device.replacesPhone, 12-24). session.unlinkPr. The move's five calls and session.branch (a chat's message written anew). A coding session's message box (session.offers, session.takeBack, session.sendWaiting, session.compact, session.sideChat, 12-23), as on the desktop; before them: The three of what MOSS's coding agent is told (coding.list, coding.get, coding.set), session.read, and one session's own switches (session.keepAwake, session.setPlugin). The prior 79, `bot.order` and `bot.setOrder`, a routine's three (routine.get, routine.edit, routine.runNow), a coding session's work in eleven (its branch, changes, pull request and tasks), the eighteen Settings calls a paired phone makes (docs/phone-doors.md): plugins, notifications, tools, reads, saved secrets and a provider's key; an app's own icon (settings.icon); and bot.instructions.set (2026-12-22): what a bot should do, changed from a paired phone.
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
    expect(s.helper.ops("permissions")).toHaveLength(3);
  });

  function onAMac(first: { screenRecording: boolean; accessibility: boolean; limited?: true }) {
    const m = { now: first, reads: 0, guides: 0, starts: 0, t: 1_000_000, before: [] as (string | undefined)[] };
    let says: Parameters<NonNullable<ScreenHelperStart["guide"]>>[0] | undefined;
    const ends: (() => void)[] = [];
    const g = grantingHelper({ grants: first });
    const host = new ScreenHost({ transport: new FakeTransport(), now: () => m.t, helper: {
      spawn: (io) => { m.starts++; return g.spawn(io); }, grants: async () => { m.reads++; return m.now; }, guide: async (s, before) => { m.guides++; m.before.push(before); says = s; return { ended: new Promise<void>((r) => { ends.push(r); }) }; },
    } });
    closers.push(() => host.close());
    return { m, host, helper: g.helper, says: () => says!, end: async () => { for (const e of ends.splice(0)) e(); await Promise.resolve(); await Promise.resolve(); } };
  }

  test("on a Mac the press opens the guide once and answers what holds; with both permissions on nothing is opened", async () => {
    const { m, host, end } = onAMac({ screenRecording: false, accessibility: false });
    expect(await host.ask()).toEqual({ available: true, screenRecording: false, accessibility: false });
    expect([m.guides, m.starts]).toEqual([1, 0]);
    await end();
    m.now = { screenRecording: true, accessibility: true, limited: true };
    expect(await host.ask()).toEqual({ available: true, screenRecording: true, accessibility: true, limited: true });
    expect(m.guides).toBe(2);
    await end();
    m.now = { screenRecording: true, accessibility: true };
    await host.ask();
    expect(m.guides).toBe(2);
  });

  test("a part of the app that needs both permissions: with both on it may start and no window opens; without, the window opens by itself once", async () => {
    const { m, host, end } = onAMac({ screenRecording: true, accessibility: true });
    const heard: boolean[] = [];
    host.watchGuide((open) => heard.push(open));
    expect([await host.partAllowed("Old Helper"), m.guides]).toEqual([true, 0]);
    m.now = { screenRecording: true, accessibility: false };
    expect([await host.partAllowed("Old Helper"), m.guides, m.before]).toEqual([false, 1, ["Old Helper"]]);
    // Open: nothing starts beside it, and no second one opens.
    expect([await host.partAllowed(), m.guides, heard]).toEqual([false, 1, [true]]);
    await end();
    expect(heard).toEqual([true, false]);
    // Closed without the permission: it doesn't come back at the bot's next try, only at the person's press.
    expect([await host.partAllowed(), m.guides]).toEqual([false, 1]);
    await host.ask();
    expect(m.guides).toBe(2);
    await end();
    m.now = { screenRecording: true, accessibility: true };
    expect([await host.partAllowed(), heard]).toEqual([true, [true, false, true, false]]);
  });

  test("the settings list, read every few seconds, starts nothing for five minutes; a reader that needs this moment's state asks", async () => {
    const { m, host } = onAMac({ screenRecording: false, accessibility: false });
    for (let i = 0; i < 29; i++) { await host.permissions({ kept: true }); m.t += 10_000; }
    expect([m.reads, m.starts]).toEqual([1, 0]);
    m.now = { screenRecording: true, accessibility: true };
    expect((await host.permissions()).screenRecording).toBe(true);
    expect((await host.permissions({ kept: true })).screenRecording).toBe(true);
    expect(m.reads).toBe(2);
  });

  test("while the permission window is open no copy of MOSS Screen is started beside it: its readings are the answer, and afterwards the engine reads itself", async () => {
    const { m, host, says, end } = onAMac({ screenRecording: false, accessibility: false });
    await host.ask();
    const before = m.reads;
    for (let i = 0; i < 40; i++) { expect((await host.permissions()).screenRecording).toBe(false); m.t += 3_000; }
    expect((await host.displays()).reason).toBe(SCREEN_RECORDING_OFF);
    expect([m.reads - before, m.starts]).toEqual([0, 0]);
    says().grants({ screenRecording: true, accessibility: false });
    expect(await host.permissions()).toEqual({ available: true, screenRecording: true, accessibility: false });
    expect(m.reads).toBe(before);
    await end();
    m.now = { screenRecording: true, accessibility: true };
    expect((await host.permissions()).accessibility).toBe(true);
    expect(m.reads).toBe(before + 1);
  });

  test("a helper that runs with no one watching is put away before the window opens", async () => {
    const { m, host, helper } = onAMac({ screenRecording: false, accessibility: false });
    await host.displays();
    const before = helper.ops("shutdown").length, starts = m.starts;
    await host.ask();
    expect([helper.ops("shutdown").length, m.starts]).toEqual([before + 1, starts]);
  });

  test("a second press starts the window again, which brings the first to the front; the first one's end alone doesn't end the wait", async () => {
    const { m, host, end } = onAMac({ screenRecording: false, accessibility: false });
    await host.ask();
    await host.ask();
    expect(m.guides).toBe(2);
    const before = m.reads;
    await host.permissions();
    expect(m.reads).toBe(before);
    await end();
    await host.permissions();
    expect(m.reads).toBe(before + 1);
  });

  test("the guide is a program of its own inside the helper's app; its lines come in any pieces, and what it did goes to the log", async () => {
    const grants: unknown[] = [], did: string[] = [];
    const says = { grants: (g: unknown) => { grants.push(g); }, did: (l: string) => { did.push(l); } };
    let exe = "", io: HelperIo | undefined, args: readonly string[] = [];
    const { ended } = await openGuide("/a/MOSS Screen.app/Contents/MacOS/moss-screen", says, (e, i, a) => { exe = e; io = i; args = a; });
    expect([exe, args]).toEqual(["/a/MOSS Screen.app/Contents/Helpers/moss-guide", []]);
    await openGuide("/a/MOSS Screen.app/Contents/MacOS/moss-screen", says, (_e, _i, a) => { args = a; }, "Old Helper");
    expect(args).toEqual(["--before", "Old Helper"]);
    const text = '{"accessibility":false,"ev":"permissions","limited":false,"screenRecording":true}\nnot json\n{"did":"clear","ev":"guide","ok":true,"permission":"screen"}\n';
    for (const part of [text.slice(0, 30), text.slice(30, 100), text.slice(100)]) io!.data(new TextEncoder().encode(part));
    expect(grants).toEqual([{ screenRecording: true, accessibility: false }]);
    expect(did).toEqual(['{"did":"clear","ev":"guide","ok":true,"permission":"screen"}']);
    io!.exit({ code: 0 });
    await ended;
    expect(openGuide("/a/MOSS Screen.app/Contents/MacOS/moss-screen", says, () => { throw new Error("no such file"); })).rejects.toThrow("couldn't be opened");
    expect(await grantsNow(async () => '{"ev":"permissions","screenRecording":true,"accessibility":true,"limited":true}\n')).toEqual({ screenRecording: true, accessibility: true, limited: true });
    expect(grantsNow(async () => "")).rejects.toThrow("didn't say");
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
