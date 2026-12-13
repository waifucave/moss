// The two macOS grants the screen helper (MOSS Screen) holds, on a helper that speaks the wire in memory: what the engine reads
// of it (never a prompt), what it refuses in words (Screen Recording off), the one line when control has no Accessibility, a stream
// macOS ended for want of permission, and the two app calls (`screen.permissions`, `screen.ask`).
import { afterEach, describe, expect, test } from "bun:test";
import { SCREEN_PERMISSION_METHODS, ScreenControlEvent, ScreenControlNotice, allowedMethods } from "@waifucave/moss-protocol";
import { SessionProcesses } from "../../src/auth/moss-caller";
import { MossTokens } from "../../src/auth/moss-tokens";
import { createMossServer, laneMethodHandlers } from "../../src/ipc/moss";
import { ScreenHost, ScreenError, mountScreen } from "../../src/screen";
import type { SpawnHelper } from "../../src/screen/helper";
import { ACCESSIBILITY_OFF, PERMISSION_STOPPED, SCREEN_RECORDING_OFF } from "../../src/screen/permissions";
import { FakeHelper, FakeTransport, configFrame, flush, until, type Op } from "./fakes";

const A = "a".repeat(32);

let closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0).reverse()) c();
});

/** A helper that says in its `ready` whether it is its own responsible process (what a helper that answers `permissions` does), and answers
 *  `permissions` and `ask` from `state`: an `ask` gives `afterAsk` (the person said yes at macOS's prompt). */
function grantingHelper(state: { grants: { screenRecording: boolean; accessibility: boolean }; afterAsk?: { screenRecording: boolean; accessibility: boolean }; responsible?: boolean; reportsGrants?: boolean }) {
  const helper = new FakeHelper();
  const asks: number[] = [];
  const spawn: SpawnHelper = (io) => {
    helper.silent = true;
    const proc = helper.spawn(io);
    queueMicrotask(() => helper.event({ ev: "ready", version: 1, pid: 4242, ...(state.reportsGrants === false ? {} : { responsible: state.responsible ?? true }) }));
    return {
      kill: () => proc.kill(),
      write(bytes) {
        proc.write(bytes);
        const last = helper.received[helper.received.length - 1] as Op;
        if (state.reportsGrants === false) return;
        if (last.op === "ask") {
          asks.push(1);
          if (state.afterAsk !== undefined) state.grants = state.afterAsk;
        }
        if (last.op === "permissions" || last.op === "ask") queueMicrotask(() => helper.event({ ev: "permissions", ...state.grants }));
      },
    };
  };
  return { helper, spawn, asks };
}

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
    const events: { type: string; message?: string; reason?: string }[] = [];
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

  test("are the app's own calls, the person's alone, and no phone or other computer has them", () => {
    for (const spec of Object.values(SCREEN_PERMISSION_METHODS)) expect([spec.name, [...spec.roles], spec.userOnly]).toEqual([spec.name, ["app"], true]);
    expect(SCREEN_PERMISSION_METHODS.screenAsk.windowOnly).toBe(true);
    for (const role of ["remote", "peer", "layer", "cli", "web"] as const) {
      expect([role, allowedMethods(role).has("screen.permissions")]).toEqual([role, false]);
      expect([role, allowedMethods(role).has("screen.ask")]).toEqual([role, false]);
    }
    expect(allowedMethods("remote").size).toBe(62);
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
    expect(s.helper.ops("permissions")).toHaveLength(1);
  });

  test("ask is refused to anyone who is not the user, and the helper is not asked", async () => {
    const s = server({ grants: { screenRecording: false, accessibility: false } });
    const refused = await s.mounted.handlers["screen.ask"]!({}, { caller: { kind: "core" } as never }).catch((e: unknown) => e);
    expect((refused as { code?: number }).code).toBeDefined();
    expect(s.helper.ops("ask")).toEqual([]);
  });

  test("where the computer has no helper, they say so and ask nothing", async () => {
    const mounted = mountScreen({ transport: new FakeTransport(), helper: { unavailable: "screen control isn't on Linux yet" } });
    closers.push(() => mounted.close());
    const ctx = { caller: { kind: "user", client: "app" } as never };
    const expected = { available: false, reason: "screen control isn't on Linux yet", screenRecording: false, accessibility: false };
    expect(await mounted.handlers["screen.permissions"]!({}, ctx)).toEqual(expected);
    expect(await mounted.handlers["screen.ask"]!({}, ctx)).toEqual(expected);
  });
});
