// The app's view reaches `ScreenRemote` over the engine's real core stream hub: two engines on the in-memory link network, the
// hub's own flow control, and a view that reads the downlink and writes acks and inputs on the uplink, as a plugin's component
// would (through the same hub endpoints). No process, no screen, no network.
import { afterEach, expect, test } from "bun:test";
import { SCREEN_FRAME_INPUT } from "@waifucave/moss-protocol";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import { peerCall } from "../../src/links/peer-call";
import { mountScreen, RemoteHubPorts, ScreenRemote, encodeJsonFrame } from "../../src/screen";
import { encodeScreenAck } from "../../src/screen/ack";
import { StreamHub, type StreamEvent } from "../../src/streams/hub";
import { FakeHelper, configFrame, flush, frameBytes, until } from "./fakes";

let stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.splice(0).reverse()) s();
});

test("frames reach a view on the core streams byte for byte, its acks and inputs go back, and stop ends both streams", async () => {
  const net = new FakeLinkNetwork();
  const helper = new FakeHelper();
  const b = mountScreen({ transport: net.endpoint("B"), helper: { spawn: helper.spawn }, tuning: { idleMs: 25 }, helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 } });
  net.endpoint("B").handle("peer.call", (params, from) => peerCall({
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: async (method, p, caller) => b.handlers[method]!(p, { caller }),
  }, params, from));
  const remote = new ScreenRemote({ transport: net.endpoint("A"), deviceOf: (n) => (n === "Studio" ? "B" : undefined), streamWaitMs: 300 });
  const hub = new StreamHub();
  const ports = new RemoteHubPorts({ hub, remote });
  stops.push(() => { remote.close(); b.close(); hub.close(); });

  const answer = await remote.watch(1, { computer: "Studio", display: 1 });
  const who = { pluginId: "moss-view", side: "ui" as const };
  const got: Uint8Array[] = [];
  let down: string | undefined;
  let ended = false;
  ports.downlink(who, `${answer.session}/${answer.viewer}`, (e: StreamEvent) => {
    if (e.type === "opened") down = e.id;
    if (e.type === "chunk") {
      got.push(e.data);
      hub.ack(e.id, who, e.data.length); // the view consumed it
    }
    if (e.type === "end" || e.type === "aborted") ended = true;
  });
  let up: string | undefined;
  ports.uplink(who, `${answer.session}/${answer.viewer}`, (e: StreamEvent) => {
    if (e.type === "open") up = e.id;
  });
  await until(() => up !== undefined);

  const config = configFrame();
  const key = frameBytes(true, 1000, Array(70_000).fill(5)); // over one stream piece
  const delta = frameBytes(false, 2000);
  helper.video(config);
  helper.video(key);
  helper.video(delta);
  await until(() => got.reduce((n, c) => n + c.byteLength, 0) >= config.byteLength + key.byteLength + delta.byteLength);
  const all = new Uint8Array(got.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of got) {
    all.set(c, at);
    at += c.byteLength;
  }
  expect(all).toEqual(new Uint8Array([...config, ...key, ...delta]));

  // The view's acks and an input go up the uplink in one write: B's helper hears them.
  const upBytes = new Uint8Array([...encodeScreenAck(1000), ...encodeScreenAck(2000), ...encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "move", x: 3, y: 4 })]);
  await hub.write(up!, who, upBytes);
  await until(() => helper.ops("input").length === 1 && helper.ops("ack").length === 2);
  expect(helper.ops("ack").map((o) => o.timestamp)).toEqual([1000, 2000]);
  expect(helper.ops("input")).toEqual([{ op: "input", kind: "move", x: 3, y: 4 }]);

  remote.stop(1, answer.session);
  await until(() => ended);
  await until(() => helper.ops("stop").length === 1);
  await until(() => !hub.has(down!) && !hub.has(up!));
  await flush();
});

test("a second downlink for one session is refused, and the view's streams ending end the session on both environments", async () => {
  const net = new FakeLinkNetwork();
  const helper = new FakeHelper();
  const b = mountScreen({ transport: net.endpoint("B"), helper: { spawn: helper.spawn }, tuning: { idleMs: 25 }, helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 } });
  net.endpoint("B").handle("peer.call", (params, from) => peerCall({
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: async (method, p, caller) => b.handlers[method]!(p, { caller }),
  }, params, from));
  const remote = new ScreenRemote({ transport: net.endpoint("A"), deviceOf: (n) => (n === "Studio" ? "B" : undefined), streamWaitMs: 300 });
  const hub = new StreamHub();
  const ports = new RemoteHubPorts({ hub, remote });
  stops.push(() => { remote.close(); b.close(); hub.close(); });
  const answer = await remote.watch(1, { computer: "Studio", display: 1 });
  const who = { pluginId: "moss-view", side: "ui" as const };
  const name = `${answer.session}/${answer.viewer}`;
  const stopDown = ports.downlink(who, name, () => {});
  expect(() => ports.downlink(who, name, () => {})).toThrow(/already open/);
  ports.uplink(who, name, () => {});
  expect(remote.list()[0]!.attached).toBe(true);
  stopDown();
  await until(() => remote.list().length === 0);
  await until(() => b.host.sessions().length === 0);
});

test("a session whose view opened only one half and never the other ends with an ended frame, and nothing is left of it", async () => {
  const net = new FakeLinkNetwork();
  const helper = new FakeHelper();
  const b = mountScreen({ transport: net.endpoint("B"), helper: { spawn: helper.spawn }, tuning: { idleMs: 25 }, helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 } });
  net.endpoint("B").handle("peer.call", (params, from) => peerCall({
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: async (method, p, caller) => b.handlers[method]!(p, { caller }),
  }, params, from));
  const remote = new ScreenRemote({ transport: net.endpoint("A"), deviceOf: (n) => (n === "Studio" ? "B" : undefined), streamWaitMs: 300, attachMs: 40 });
  const hub = new StreamHub();
  const ports = new RemoteHubPorts({ hub, remote });
  stops.push(() => { remote.close(); b.close(); hub.close(); });
  const answer = await remote.watch(1, { computer: "Studio", display: 1 });
  const who = { pluginId: "moss-view", side: "ui" as const };
  const got: Uint8Array[] = [];
  let ended = false;
  let id: string | undefined;
  const name = `${answer.session}/${answer.viewer}`;
  ports.downlink(who, name, (e: StreamEvent) => {
    if (e.type === "opened") id = e.id;
    if (e.type === "chunk") {
      got.push(e.data);
      hub.ack(e.id, who, e.data.length);
    }
    if (e.type === "end") ended = true;
  });
  // The uplink is never opened: the attach wait runs out.
  await until(() => ended, 1000);
  const all = new Uint8Array(got.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of got) {
    all.set(c, at);
    at += c.byteLength;
  }
  expect(all[1]).toBe(3); // an `ended` frame (kind 3)
  await until(() => !hub.has(id!));
  expect(remote.list()).toEqual([]);
  // Nothing of it is left: the same name is an unknown session now.
  expect(() => ports.uplink(who, name, () => {})).toThrow(/no such screen session/);
  await until(() => b.host.sessions().length === 0);
});

test("a disposed port set no longer hears sessions end", async () => {
  const net = new FakeLinkNetwork();
  const remote = new ScreenRemote({ transport: net.endpoint("A"), deviceOf: () => undefined, streamWaitMs: 100 });
  const hub = new StreamHub();
  const ports = new RemoteHubPorts({ hub, remote });
  stops.push(() => { remote.close(); hub.close(); });
  let heard = 0;
  const off = remote.onEnded(() => { heard++; });
  ports.dispose();
  // Only the listener of the test is left on the remote: the ports' own is gone.
  expect((remote as unknown as { endedFns: Set<unknown> }).endedFns.size).toBe(1);
  off();
  expect((remote as unknown as { endedFns: Set<unknown> }).endedFns.size).toBe(0);
  expect(heard).toBe(0);
});
