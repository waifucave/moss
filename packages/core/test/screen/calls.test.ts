// The screen's calls as a paired phone and another computer make them: a phone through the real MOSS server's link
// hello and its allow list, another computer through `peer.call`, and the daemon's own mount (`mountScreen`) taking the
// link transport the way `daemon-parts.ts` gives it. The wire is in memory: no network, no helper process, no screen.
import { afterEach, describe, expect, test } from "bun:test";
import { ERR, MOSS_ERR, MOSS_PROTOCOL_VERSION, SCREEN_LINK_METHODS, SCREEN_METHODS, SCREEN_RELAY_NOTICE, allowedMethods, peerCallVerdict, type Caller } from "@waifucave/moss-protocol";
import { SessionProcesses } from "../../src/auth/moss-caller";
import { MossTokens } from "../../src/auth/moss-tokens";
import { createMossServer, laneMethodHandlers, type MossConn } from "../../src/ipc/moss";
import { peerCall, type PeerCallDeps } from "../../src/links/peer-call";
import { mountScreen, type MountedScreen } from "../../src/screen";
import { encodeScreenAck } from "../../src/screen/ack";
import { FakeHelper, FakeTransport, MAIN, SIDE, configFrame, flush, frameBytes, until } from "./fakes";

const PHONE = "p".repeat(32);
const PHONE2 = "q".repeat(32);
const LAPTOP = "l".repeat(32);

let disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0).reverse()) d();
});

function setup(o: { helper?: FakeHelper; unavailable?: string } = {}) {
  const helper = o.helper ?? new FakeHelper();
  const transport = new FakeTransport();
  const emitted: { type: string; [k: string]: unknown }[] = [];
  const mounted: MountedScreen = mountScreen({
    transport,
    ...(o.unavailable !== undefined ? { helper: { unavailable: o.unavailable } } : { helper: { spawn: helper.spawn } }),
    tuning: { idleMs: 25 },
    helperTimeouts: { readyMs: 200, displaysMs: 200, startMs: 200, stopMs: 200 },
    emit: (_device, event) => emitted.push(event),
    newId: (() => { let n = 0; return () => `sc_${++n}`; })(),
  });
  disposers.push(() => mounted.close());
  const tokens = new MossTokens({ appToken: "a".repeat(43), verifyCli: async () => false });
  const server = createMossServer({
    tokens, processes: new SessionProcesses(), serverVersion: "test", deviceId: "d".repeat(32),
    handlers: laneMethodHandlers(mounted.handlers),
  });
  disposers.push(() => server.dispose());
  let connId = 0;
  const phone = async (device = PHONE): Promise<MossConn> => {
    const hello = { protocolVersion: MOSS_PROTOCOL_VERSION, role: "remote", device, clientName: "iPhone", token: tokens.mint({ role: "remote", device }) };
    return (await server.linkHello(++connId, hello, { device, role: "remote" }, () => {})).conn;
  };
  const peerDeps: PeerCallDeps = {
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: (method, params, caller, role) => server.dispatch(method, params, { caller, role }),
  };
  const fromPeer = (method: string, params: unknown, as: Caller, from = LAPTOP) => peerCall(peerDeps, { method, params, as, role: "remote" }, from);
  return { helper, transport, mounted, server, phone, fromPeer, emitted };
}

describe("a paired phone", () => {
  test("lists the displays, watches one, gets its frames, controls it, and stops", async () => {
    const s = setup();
    const conn = await s.phone();
    const listed = (await s.server.handle(conn, "screen.displays", {})) as { displays: { id: number }[]; reason?: string };
    expect(listed.displays.map((d) => d.id)).toEqual([MAIN.id, SIDE.id]);

    const watched = (await s.server.handle(conn, "screen.watch", { display: 1, window: 4 })) as { stream: string; display: number; window: number };
    expect(watched).toEqual({ stream: "sc_1", display: 1, window: 4 });
    // The computer opened the stream to the phone's own device.
    expect(s.transport.connected).toEqual([PHONE]);
    const video = s.transport.streams[0]!;
    expect([video.label, video.priority, video.meta]).toEqual(["screen.stream", "screenshots", { v: 1, stream: "sc_1", display: 1, acks: true, window: 4 }]);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 10));
    await flush();
    expect(video.kinds()).toEqual(["config", "key"]);
    video.push(encodeScreenAck(10));
    expect(s.helper.ops("ack").map((o) => o.timestamp)).toEqual([10]);

    const control = s.transport.openFromViewer("screen.control", { stream: watched.stream }, PHONE);
    control.send({ kind: "move", x: 5, y: 6 });
    expect(s.helper.ops("input")).toEqual([{ op: "input", kind: "move", x: 5, y: 6 }]);

    expect(await s.server.handle(conn, "screen.stop", { stream: watched.stream })).toEqual({ ok: true });
    await flush();
    expect(video.lastEnded()?.reason).toBe("stopped");
    expect(control.ended).toBe(true);
    await until(() => s.helper.ops("stop").length === 1);
  });

  test("a phone on a relayed link is told so, in the words it shows, and gets stills", async () => {
    const s = setup();
    s.transport.paths.set(PHONE, "relay");
    const conn = await s.phone();
    expect(await s.server.handle(conn, "screen.watch", { display: 1 })).toEqual({ stream: "sc_1", display: 1, window: 1, relayed: true, mode: "stills" });
    expect(s.helper.ops("start")[0]).toMatchObject({ codec: "jpeg", scale: 0.5, fps: 1, quality: 0.6 });
    expect(s.transport.streams[0]!.meta).toMatchObject({ relayed: true, mode: "stills" });
    expect(SCREEN_RELAY_NOTICE).toBe("Connected through a slow relay: video is not available");
    expect(SCREEN_METHODS.screenWatch.result.safeParse({ stream: "sc_1", display: 1, window: 1, relayed: true, mode: "stills" }).success).toBe(true);
    expect(SCREEN_METHODS.screenWatch.result.safeParse({ stream: "sc_1", display: 1, window: 2, relayed: false }).success).toBe(false);
    expect(SCREEN_METHODS.screenWatch.result.safeParse({ stream: "sc_1", display: 1, window: 2, mode: "video" }).success).toBe(false);
    // Input works on a relay: its messages are tiny.
    const control = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, PHONE);
    control.send({ kind: "move", x: 5, y: 6 });
    expect(s.helper.ops("input")).toEqual([{ op: "input", kind: "move", x: 5, y: 6 }]);
  });

  test("another phone's stream id is no session of its own, and its control stream is refused", async () => {
    const s = setup();
    const one = await s.phone(PHONE);
    const two = await s.phone(PHONE2);
    await s.server.handle(one, "screen.watch", { display: 1 });
    await expect(s.server.handle(two, "screen.stop", { stream: "sc_1" })).rejects.toMatchObject({ code: ERR.NOT_FOUND });
    const control = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, PHONE2);
    expect(control.aborted).toBeDefined();
    expect(s.mounted.host.sessions().map((x) => x.device)).toEqual([PHONE]);
  });

  test("a watch's refusals come as the calls' codes: no such display, no helper, a device that can't be reached", async () => {
    const s = setup();
    const conn = await s.phone();
    const code = async (params: unknown) => ((await s.server.handle(conn, "screen.watch", params).catch((e: unknown) => e)) as { code: number }).code;
    expect(await code({ display: 77 })).toBe(ERR.INVALID_PARAMS);
    s.transport.offline.add(PHONE);
    expect(await code({ display: 1 })).toBe(MOSS_ERR.COMPUTER_OFFLINE);
    expect(await code({ display: "1" })).toBe(ERR.INVALID_PARAMS);
    expect(await code({ display: 1, window: 9 })).toBe(ERR.INVALID_PARAMS);
  });

  test("on an environment with no helper the list is empty with a reason and a watch is refused as not on this environment yet", async () => {
    const s = setup({ unavailable: "screen control isn't on Linux yet" });
    const conn = await s.phone();
    expect(await s.server.handle(conn, "screen.displays", {})).toMatchObject({ displays: [], reason: "screen control isn't on Linux yet" });
    const refused = (await s.server.handle(conn, "screen.watch", { display: 1 }).catch((e: unknown) => e)) as Error;
    expect(refused.message).toContain("not on this environment yet");
    expect(s.helper.spawned).toBe(0);
  });

  test("the helper stopping ends the session and the phone hears screen_ended", async () => {
    const s = setup();
    const conn = await s.phone();
    await s.server.handle(conn, "screen.watch", { display: 1 });
    s.helper.exit(1);
    await flush();
    expect(s.emitted).toHaveLength(1);
    expect(s.emitted[0]).toMatchObject({ type: "screen_ended", stream: "sc_1", display: 1, reason: "failed" });
    expect(s.transport.streams[0]!.lastEnded()?.reason).toBe("failed");
  });
});

describe("another environment", () => {
  test("lists displays as the user's own call, with no signed answer", async () => {
    const s = setup();
    const out = (await s.fromPeer("screen.displays", {}, { kind: "user", client: "app" })) as { result: { displays: unknown[] } };
    expect(out.result.displays).toHaveLength(2);
  });

  test("a watch made as the person gets a stream, to the device the link authenticated and not one the params name", async () => {
    const s = setup();
    expect(peerCallVerdict("screen.watch", "remote", { kind: "user" })).toBe("allowed");
    const out = (await s.fromPeer("screen.watch", { display: 1, window: 3 }, { kind: "user", client: "app" })) as { result: { stream: string; display: number; window: number } };
    expect(out.result).toEqual({ stream: "sc_1", display: 1, window: 3 });
    expect(s.transport.connected).toEqual([LAPTOP]);
    expect(s.transport.streams[0]!.meta).toEqual({ v: 1, stream: "sc_1", display: 1, acks: true, window: 3 });
    // Its control stream is its own device's, and stopping it is the same person's call.
    expect(s.transport.openFromViewer("screen.control", { stream: "sc_1" }, LAPTOP).aborted).toBeUndefined();
    expect(s.transport.openFromViewer("screen.control", { stream: "sc_1" }, PHONE).aborted).toBeDefined();
    expect(await s.fromPeer("screen.stop", { stream: "sc_1" }, { kind: "user", client: "app" })).toEqual({ result: { ok: true } });
  });

  test("a watch made for another environment's session, plugin or core is refused and starts nothing", async () => {
    const s = setup();
    for (const as of [{ kind: "session", sessionId: "s_1", sessionKind: "agent" }, { kind: "plugin", pluginId: "some-plugin" }, { kind: "core" }] as Caller[]) {
      const refused = await s.fromPeer("screen.watch", { display: 1 }, as).catch((e: unknown) => e);
      expect(String((refused as Error).message)).toMatch(/can't be called/);
    }
    expect(s.helper.spawned).toBe(0);
    expect(s.transport.connected).toEqual([]);
  });

  test("the displays, a watch and a stop are the person's own calls: another environment's session, plugin or core is refused", async () => {
    const s = setup();
    for (const method of ["screen.displays", "screen.watch", "screen.stop"]) {
      for (const as of [{ kind: "session", sessionId: "s_1", sessionKind: "agent" }, { kind: "plugin", pluginId: "some-plugin" }, { kind: "core" }] as Caller[]) {
        expect([method, peerCallVerdict(method, "remote", as)]).toEqual([method, "refused"]);
      }
      expect([method, peerCallVerdict(method, "remote", { kind: "user" })]).toEqual([method, "allowed"]);
    }
    const refused = await s.fromPeer("screen.displays", {}, { kind: "session", sessionId: "s_1", sessionKind: "agent" }).catch((e: unknown) => e);
    expect(String((refused as Error).message)).toMatch(/can't be called/);
    expect(s.helper.spawned).toBe(0);
  });
});

describe("who may call", () => {
  test("only the phone's role and the peer's reach screen control; no app, terminal, plugin, web page or host does", () => {
    for (const spec of Object.values(SCREEN_LINK_METHODS)) expect([spec.name, [...spec.roles]]).toEqual([spec.name, ["remote", "peer"]]);
    for (const role of ["app", "cli", "layer", "plugin-host", "bridge", "web"] as const) {
      for (const name of ["screen.displays", "screen.watch", "screen.stop"]) expect([role, name, allowedMethods(role).has(name)]).toEqual([role, name, false]);
    }
    for (const spec of Object.values(SCREEN_LINK_METHODS)) expect([spec.name, spec.noSessions, spec.userOnly]).toEqual([spec.name, true, false]);
  });

  test("a call that didn't come on a device's link is refused: the screen goes to a device", async () => {
    const s = setup();
    const refused = await s.server.dispatch("screen.displays", {}, { caller: { kind: "user", client: "app" }, role: "remote" }).catch((e: unknown) => e);
    expect((refused as { code?: number }).code).toBe(MOSS_ERR.ROLE_REFUSED);
  });
});

describe("the daemon's mount", () => {
  test("serves the three calls, the app's two for the grants and the control stream, and its close takes them away and ends the helper", async () => {
    const s = setup();
    expect(Object.keys(s.mounted.handlers).sort()).toEqual(["screen.ask", "screen.displays", "screen.permissions", "screen.stop", "screen.watch"]);
    expect(s.transport.hasHandler("screen.control")).toBe(true);
    const conn = await s.phone();
    await s.server.handle(conn, "screen.watch", { display: 1 });
    s.mounted.close();
    expect(s.transport.hasHandler("screen.control")).toBe(false);
    expect(s.transport.streams[0]!.lastEnded()?.reason).toBe("stopped");
    await until(() => s.helper.ops("shutdown").length === 1);
  });
});
