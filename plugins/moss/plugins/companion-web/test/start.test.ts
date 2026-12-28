// Startup with a local pair store and a stand-in for the handshake. No socket or network.
import { expect, test } from "bun:test";
import { MemoryPairStore, type DeviceChange, type DeviceRegistryLike } from "../src/contracts";
import { WebLinkHost } from "../src/web-host";

const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const id = (n: number) => Buffer.from(bytes(n)).toString("base64url");
const browser = (device: string) => ({ id: device, kind: "browser" as const });

async function saved(devices: string[], list: DeviceRegistryLike["list"]) {
  const store = new MemoryPairStore(), names = new Map<string, string>();
  const listening: string[] = [], ended: string[] = [], warnings: string[] = [];
  const opened = Promise.withResolvers<void>();
  let changed: ((change: DeviceChange) => void) | undefined;
  for (const device of devices) {
    const pair = id(16);
    names.set(pair, device);
    await store.put({ pair, device, seed: bytes(32), secret: bytes(32), browserKey: id(32), name: device, pairedAt: Date.now() });
  }
  const host = new WebLinkHost({
    client: { pair: (pair: string) => ({
      socket: () => ({ start() { listening.push(names.get(pair)!); opened.resolve(); return this; }, stop() {} }),
      end: () => { ended.push(names.get(pair)!); return new Promise<void>(() => {}); },
    }) } as never,
    registry: { list, add: async () => {}, watch: fn => { changed = fn; return () => { changed = undefined; }; } },
    store, computerName: "Studio", webOrigin: "https://companion.invalid", rtc: {} as never,
    confirm: async () => ({ confirmed: false, card: "" }), adopt: () => {},
    log: (_, line) => { warnings.push(line); },
  });
  return { host, listening, ended, warnings, opened: opened.promise, kept: async () => (await store.list()).map(r => r.device),
    revoke: (device: string) => changed?.({ type: "revoked", id: device }) };
}

test("startup keeps only paired browsers and does not wait for the handshake to finish removal", async () => {
  const w = await saved(["removed", "paired"], () => [browser("paired")]);
  try {
    await w.host.start();
    expect(w.listening).toEqual(["paired"]);
    expect(await w.kept()).toEqual(["paired"]);
    expect(w.ended).toEqual(["removed"]);
  } finally { w.host.stop(); }
});

test("startup uses the current list when a browser is removed during the read", async () => {
  const reading = Promise.withResolvers<void>(), first = Promise.withResolvers<ReturnType<typeof browser>[]>();
  let reads = 0;
  const w = await saved(["leaving", "paired"], () => {
    if (++reads > 1) return [browser("paired")];
    reading.resolve();
    return first.promise;
  });
  try {
    const starting = w.host.start();
    await reading.promise;
    w.revoke("leaving");
    first.resolve([browser("leaving"), browser("paired")]);
    await starting;
    expect(reads).toBe(2);
    expect(w.listening).toEqual(["paired"]);
    expect(await w.kept()).toEqual(["paired"]);
    expect(w.ended).toEqual(["leaving"]);
  } finally { w.host.stop(); }
});

test("the companion waits for a readable list and then listens to the paired browser", async () => {
  let available = false;
  const w = await saved(["paired"], async () => {
    if (!available) throw new Error("private diagnostic detail");
    return [browser("paired")];
  });
  try {
    await w.host.start();
    expect(w.listening).toEqual([]);
    expect(w.ended).toEqual([]);
    expect(await w.kept()).toEqual(["paired"]);
    expect(w.warnings).toEqual(["web companion: could not read the paired devices. Waiting to try again."]);
    available = true;
    await w.opened;
    expect(w.listening).toEqual(["paired"]);
    expect(await w.kept()).toEqual(["paired"]);
  } finally { w.host.stop(); }
});
