// The same host, list and transcript exchange as daemon-two-engines, with the first disk flush held across link-up.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeDeviceRegistry } from "../../contracts/fakes/device-registry";
import { FakeLinkNetwork } from "../../contracts/fakes/link-transport";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { hostForSync } from "../../daemon-session-sync";
import { DurableSessionHost } from "../../sessions/durable-host";
import { logFlushForTests } from "../../sessions/event-log";
import { SessionLists } from "../../sessions/kept-there";
import { SessionRecordSync } from "../../sync/session-records";

const stops: (() => unknown)[] = [];
afterEach(async () => {
  logFlushForTests();
  for (const stop of stops.splice(0).reverse()) await stop();
});

async function pairing(id: string) {
  const net = new FakeLinkNetwork(), clock = new FakeClock();
  const side = async (name: string) => {
    const { registry, device } = await FakeDeviceRegistry.create({ clock, name });
    const transport = net.endpoint(device.id);
    const host = new DurableSessionHost({ home: mkdtempSync(join(tmpdir(), "moss-first-sync-")), clock, computer: name });
    const first = Promise.withResolvers<void>();
    const sync = new SessionRecordSync({
      self: device.id, computer: () => name, registry, transport, host: hostForSync(host),
      log: (line) => { if (line.includes("first sync with")) first.resolve(); },
    });
    const lists = new SessionLists({
      host, up: () => transport.links().filter((l) => l.up).map((l) => registry.get(l.peer)!.computer!),
      offer: async (computer, p) => (await transport.connect(registry.list().find((d) => d.computer === computer)!.id)).request("session.offer", p),
    });
    transport.handle("session.offer", (raw, from) => lists.hear(registry.get(from)!.computer!, raw));
    const off = transport.watch((l) => { if (l.up) void lists.up(registry.get(l.peer)!.computer!); });
    stops.push(() => host.close(), () => transport.close(), () => sync.close(), () => lists.close(), off);
    return { registry, transport, host, sync, first: first.promise };
  };
  const a = await side("Alpha"), b = await side("Beta");
  await a.registry.add(b.registry.self(), { via: "terminal" });
  await b.registry.add(a.registry.self(), { via: "terminal" });
  const drive = Promise.withResolvers<void>();
  stops.push(drive.resolve);
  logFlushForTests(() => drive.promise);
  b.host.open({ id, kind: "coding", computer: "Beta", title: "On Beta", root: "home/Beta/work" }, new FakeSessionDriver());
  b.host.recordCore(id, { type: "assistant_message", threadId: id, text: "Which colour?" });
  const link = await a.transport.connect(b.transport.self);
  await Promise.all([a.first, b.first]);
  expect(a.host.runsElsewhere(id)).toBe(true);
  expect(a.host.get(id)?.listed).toBe(true);
  expect([b.host.head(id), b.host.length(id), a.host.length(id)]).toEqual([2, 0, 0]);
  const confirm = async () => {
    logFlushForTests();
    drive.resolve();
    await flush();
    expect(b.host.length(id)).toBe(2);
  };
  return { a, b, link, confirm };
}

test("a host session listed as the link comes up sends its first reply and keeps sending after the list", async () => {
  const id = "c_onbeta003";
  const { a, b, link, confirm } = await pairing(id);
  await confirm();
  expect(a.host.history(id)).toMatchObject([{ seq: 0, type: "status" }, { seq: 1, event: { text: "Which colour?" } }]);
  expect(a.host.get(id)?.listed).toBeUndefined();
  b.host.recordCore(id, { type: "assistant_message", threadId: id, text: "Green" });
  await flush();
  expect(a.host.history(id, { afterSeq: 1 })).toMatchObject([{ seq: 2, event: { text: "Green" } }]);
  const stream = `transcript:${id}`;
  expect(await link.request("sync.heads", { streams: [stream] })).toMatchObject({ heads: { [stream]: { seq: 2 } } });
});

test("an agent session opened from the first list brings its conversation as soon as the drive holds it", async () => {
  const id = "agent_onbeta003";
  const { a, b, confirm } = await pairing(id);
  const opened = a.sync.fetch(b.transport.self, id).then(() => "opened", (err: Error) => err.message);
  // The fake link delivers on microtasks. Let the read reach Beta before the write is confirmed.
  await new Promise<void>((done) => setImmediate(done));
  expect(a.host.history(id)).toEqual([]);
  await confirm();
  expect(await opened).toBe("opened");
  expect(a.host.history(id)).toMatchObject([{ seq: 0, type: "status" }, { seq: 1, event: { text: "Which colour?" } }]);
  expect(a.host.get(id)?.listed).toBeUndefined();
  b.host.recordCore(id, { type: "assistant_message", threadId: id, text: "Green" });
  await flush();
  expect(a.host.history(id, { afterSeq: 1 })).toMatchObject([{ seq: 2, event: { text: "Green" } }]);
});

test("an agent session left unopened on the first list stays there without its conversation", async () => {
  const id = "agent_onbeta004";
  const { a, link, confirm } = await pairing(id);
  await confirm();
  expect(a.host.get(id)?.listed).toBe(true);
  expect(a.host.history(id)).toEqual([]);
  expect(await link.request("sync.heads", { streams: [`transcript:${id}`] })).toEqual({ heads: {} });
});
