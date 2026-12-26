// Two paired computers on a LAN with no internet and no directory, both restarted: each keeps, beside the registry, the
// addresses its authenticated links were seen on, and dials them at its next start. The file is a place to knock and
// nothing more: a dial still has to prove the paired device's key.
import { fileLanded, fileWritesSettled } from "../../file-writes";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { SystemClock } from "../../clock/system-clock";
import { readJsonFile } from "../../devices/json-file";
import { KNOWN_DEVICES, KNOWN_PER_DEVICE, KnownAddresses, knownAddressesFile, parseAddress, withKnownAddresses } from "../known-addresses";
import { MemoryNetwork } from "../memory-wire";
import type { HandshakeClient } from "../handshake";
import { fallbackDialTarget, type DeviceLinks, startDeviceLinks } from "../node";
import { makeDeviceKey, recordFor } from "../testing";
import { toHex } from "../../identity/bytes";
import { ALPN_LINK, CLOSE_UNPAIRED } from "../wire";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const A_ADDR = "192.168.1.10:41000";
const B_ADDR = "192.168.1.11:41001";

function homeOf(name: string): string {
  return mkdtempSync(join(tmpdir(), `moss-lk3-${name}-`));
}

interface Daemon { links: DeviceLinks; home: string; store: MemorySecretStore }

/** A handshake service that can't be reached: every call fails. */
const UNREACHABLE = new Proxy({}, { get: (_t, name) => (name === "now" ? () => Date.now() : () => Promise.reject(new Error("the handshake service can't be reached"))) }) as unknown as HandshakeClient;

async function daemon(net: MemoryNetwork, name: string, home = homeOf(name), store = new MemorySecretStore(), handshake?: HandshakeClient): Promise<Daemon> {
  const links = await startDeviceLinks({ home, store, clock, self: { name, os: "macos" }, wire: (key) => net.endpoint(key.publicKey), ...(handshake ? { handshake } : {}) });
  stops.push(() => links.close());
  return { links, home, store };
}

async function pair(a: DeviceLinks, b: DeviceLinks): Promise<void> {
  const view = await a.pairing.begin();
  const joined = await b.pairing.join(view.qr!);
  await waitFor(() => a.pairing.get(view.pairingId)?.status === "words");
  await Promise.all([a.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), b.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
  await waitFor(() => a.registry.get(b.key.id) !== undefined && b.registry.get(a.key.id) !== undefined);
}

const recorded = (home: string, device: string): string[] => readJsonFile<{ devices: Record<string, string[]> }>(knownAddressesFile(home))?.devices[device] ?? [];
const isUp = (d: Daemon, peer: string): boolean => d.links.transport.links().some((v) => v.peer === peer && v.up);

describe("the addresses a device was last reached on", () => {
  test("a plain address is kept newest first within its bound; anything else is ignored; a device's entry can go", async () => {
    const home = homeOf("book");
    const book = KnownAddresses.open(home, () => true);
    book.record("d1", "10.0.0.1:1000");
    book.record("d1", "10.0.0.2:1000");
    book.record("d1", "10.0.0.1:1000");
    expect(book.list("d1")).toEqual(["10.0.0.1:1000", "10.0.0.2:1000"]);
    for (let i = 3; i < 3 + KNOWN_PER_DEVICE; i++) book.record("d1", `10.0.0.${i}:1000`);
    expect(book.list("d1")).toHaveLength(KNOWN_PER_DEVICE);
    expect(book.list("d1")[0]).toBe(`10.0.0.${2 + KNOWN_PER_DEVICE}:1000`);
    for (const bad of ["https://relay.example/", "[fe80::1%2]:5", "10.0.0.1:0", "10.0.0.1:70000", "10.0.0.1", "999.1.1.1:5", "[::1:5", 42, undefined, "1".repeat(80)]) book.record("d2", bad);
    expect(book.list("d2")).toEqual([]);
    await fileWritesSettled();
    expect(existsSync(knownAddressesFile(home))).toBe(true);
    expect(parseAddress("[fd00::5]:4000")).toBe("[fd00::5]:4000");
    // Kept for the next start, and forgotten when the device goes.
    expect(KnownAddresses.open(home, () => true).list("d1")).toEqual(book.list("d1"));
    book.forget("d1");
    expect(KnownAddresses.open(home, () => true).list("d1")).toEqual([]);
  });

  test("at most KNOWN_DEVICES devices are kept, the least recently seen going first", () => {
    const book = KnownAddresses.open(homeOf("many"), () => true);
    for (let i = 0; i < KNOWN_DEVICES + 3; i++) book.record(`d${i}`, `10.0.1.${i % 250}:2000`);
    expect(book.list("d0")).toEqual([]);
    expect(book.list(`d${KNOWN_DEVICES + 2}`)).toHaveLength(1);
  });

  test("a file that can't be used is no addresses, said once; an entry for a device that isn't paired is dropped at the open", async () => {
    const home = homeOf("bad");
    const file = knownAddressesFile(home);
    KnownAddresses.open(home, () => true).record("d1", "10.0.0.1:1000");
    await fileWritesSettled();
    writeFileSync(file, "{ not json");
    const lines: string[] = [];
    expect(KnownAddresses.open(home, () => true, (l) => lines.push(l)).list("d1")).toEqual([]);
    expect(lines).toHaveLength(1);
    writeFileSync(file, JSON.stringify({ version: 1, devices: { d1: ["10.0.0.1:1000", "https://x/", 5], d2: ["10.0.0.2:2000"] } }));
    const book = KnownAddresses.open(home, (id) => id === "d1");
    expect(book.list("d1")).toEqual(["10.0.0.1:1000"]);
    expect(book.list("d2")).toEqual([]);
    await fileWritesSettled();
    expect(recorded(home, "d2")).toEqual([]);
    writeFileSync(file, "x".repeat(70 * 1024));
    expect(KnownAddresses.open(home, () => true, () => undefined).list("d1")).toEqual([]);
  });

  test("a dial target names the recorded addresses after the directory's, each once, private ones as lan", async () => {
    const key = (await makeDeviceKey()).publicKey;
    const isPrivate = (a: string) => a.startsWith("192.168.");
    const t = withKnownAddresses({ key, lan: ["192.168.1.11:41001"], direct: ["8.8.8.8:5"] }, ["192.168.1.11:41001", "192.168.1.12:41002", "8.8.4.4:6", "8.8.8.8:5"], isPrivate);
    expect(t.lan).toEqual(["192.168.1.11:41001", "192.168.1.12:41002"]);
    expect(t.direct).toEqual(["8.8.8.8:5", "8.8.4.4:6"]);
    expect(withKnownAddresses({ key }, [], isPrivate)).toEqual({ key });
  });

  test("with no directory, the fallback target names the recorded addresses", async () => {
    const net = new MemoryNetwork();
    const a = await daemon(net, "Studio");
    const b = await daemon(net, "Laptop");
    await pair(a.links, b.links);
    const asRegistry = a.links.registry;
    expect(fallbackDialTarget(asRegistry, b.links.key.id)?.lan).toBeUndefined();
    expect(fallbackDialTarget(asRegistry, b.links.key.id, [B_ADDR])?.lan).toEqual([B_ADDR]);
    expect(fallbackDialTarget(asRegistry, "nobody", [B_ADDR])).toBeUndefined();
  });
});

describe("two environments that both restart with no directory", () => {
  /** Two paired daemons whose links have come up once, each at an address of its own, then both stopped. */
  async function pairedAndStopped(net: MemoryNetwork) {
    const a = await daemon(net, "Studio");
    const b = await daemon(net, "Laptop");
    net.setAddress(a.links.key.publicKey, A_ADDR);
    net.setAddress(b.links.key.publicKey, B_ADDR);
    await pair(a.links, b.links);
    await waitFor(() => isUp(a, b.links.key.id) && isUp(b, a.links.key.id));
    // Each recorded where the other was reached, once its hello was done.
    await waitFor(() => recorded(a.home, b.links.key.id).length > 0 && recorded(b.home, a.links.key.id).length > 0);
    const ids = { a: a.links.key.id, b: b.links.key.id };
    await a.links.close();
    await b.links.close();
    // recorded() also sees queued text. Like daemon shutdown, finish the writes before a restart
    // checks the files on disk (KnownAddresses.open stats each file before reading it).
    await Promise.all([fileLanded(knownAddressesFile(a.home)), fileLanded(knownAddressesFile(b.home))]);
    expect(recorded(a.home, ids.b)).toEqual([B_ADDR]);
    expect(recorded(b.home, ids.a)).toEqual([A_ADDR]);
    return { a, b, ids };
  }

  test("both engines restart and the link comes back from the recorded addresses", async () => {
    const net = new MemoryNetwork();
    const { a, b, ids } = await pairedAndStopped(net);
    // From here a peer is found only by an address a dial names: no directory, no relay, no lookup.
    net.addressOnly = true;
    const a2 = await daemon(net, "Studio", a.home, a.store);
    const b2 = await daemon(net, "Laptop", b.home, b.store);
    await waitFor(() => isUp(a2, ids.b) && isUp(b2, ids.a));
  });

  test("a handshake service that can't be reached still leaves the recorded addresses to dial", async () => {
    const net = new MemoryNetwork();
    const { a, b, ids } = await pairedAndStopped(net);
    net.addressOnly = true;
    const a2 = await daemon(net, "Studio", a.home, a.store, UNREACHABLE);
    const b2 = await daemon(net, "Laptop", b.home, b.store, UNREACHABLE);
    await waitFor(() => isUp(a2, ids.b) && isUp(b2, ids.a));
  });

  test("with nothing recorded the same restart stays offline", async () => {
    const net = new MemoryNetwork();
    const { a, b, ids } = await pairedAndStopped(net);
    rmSync(knownAddressesFile(a.home));
    rmSync(knownAddressesFile(b.home));
    net.addressOnly = true;
    const a2 = await daemon(net, "Studio", a.home, a.store);
    const b2 = await daemon(net, "Laptop", b.home, b.store);
    await Bun.sleep(400);
    expect(isUp(a2, ids.b)).toBe(false);
    expect(isUp(b2, ids.a)).toBe(false);
  });

  test("an address is recorded after an authenticated link and not after a failed dial", async () => {
    const net = new MemoryNetwork();
    const a = await daemon(net, "Studio");
    const b = await daemon(net, "Laptop");
    // Desk is paired but isn't running: Studio's dials to it fail.
    const c = await makeDeviceKey();
    net.setAddress(a.links.key.publicKey, A_ADDR);
    net.setAddress(b.links.key.publicKey, B_ADDR);
    net.setAddress(c.publicKey, "192.168.1.12:41002");
    await a.links.registry.add(recordFor(c, "Desk"), { via: "terminal" });
    await Bun.sleep(300);
    expect(isUp(a, c.id)).toBe(false);
    expect(recorded(a.home, c.id)).toEqual([]);
    await pair(a.links, b.links);
    await waitFor(() => isUp(a, b.links.key.id));
    await waitFor(() => recorded(a.home, b.links.key.id).length > 0);
    expect(recorded(a.home, b.links.key.id)).toEqual([B_ADDR]);
    expect(recorded(a.home, c.id)).toEqual([]);
  });

  test("a device that is unpaired has its recorded addresses removed, in memory and in the file", async () => {
    const net = new MemoryNetwork();
    const { a, b, ids } = await pairedAndStopped(net);
    const a2 = await daemon(net, "Studio", a.home, a.store);
    expect(recorded(a.home, ids.b)).toEqual([B_ADDR]);
    await a2.links.registry.revoke(ids.b, "unpaired");
    expect(recorded(a.home, ids.b)).toEqual([]);
    await fileLanded(knownAddressesFile(a.home));
    expect(readFileSync(knownAddressesFile(a.home), "utf8")).not.toContain(B_ADDR);
    // And an entry left in the file for a device the registry no longer holds is dropped at the next start.
    writeFileSync(knownAddressesFile(b.home), JSON.stringify({ version: 1, devices: { [ids.a]: [A_ADDR], ghost: ["10.9.9.9:1"] } }));
    await daemon(net, "Laptop", b.home, b.store);
    expect(recorded(b.home, "ghost")).toEqual([]);
    expect(recorded(b.home, ids.a)).toEqual([A_ADDR]);
  });

  test("a peer that can't prove the key is refused: another device at the recorded address, and an unpaired device dialling in", async () => {
    const net = new MemoryNetwork();
    const { a, b, ids } = await pairedAndStopped(net);
    // The laptop comes back at another address, and a device that isn't paired now holds its old one.
    const eve = await makeDeviceKey();
    net.setAddress(eve.publicKey, B_ADDR);
    net.setAddress(b.links.key.publicKey, "192.168.1.99:41999");
    net.addressOnly = true;
    const a2 = await daemon(net, "Studio", a.home, a.store);
    const eveEndpoint = net.endpoint(eve.publicKey);
    // Studio dials the recorded address, finds a device with another key there, and makes no link with it.
    expect(a2.links.whereIs(ids.b).addrs).toContain(B_ADDR);
    await expect(a2.links.transport.connect(ids.b)).rejects.toThrow(/isn't the one dialled/);
    expect(isUp(a2, ids.b)).toBe(false);
    expect(a2.links.registry.get(eve.id)).toBeUndefined();
    expect(net.dials.some((d) => d.to === toHex(eve.publicKey).slice(0, 8))).toBe(false);
    expect(recorded(a.home, ids.b)).toEqual([B_ADDR]);
    // The unpaired device dialling Studio in is closed as not paired, and leaves no address behind.
    const conn = await eveEndpoint.dial({ key: a2.links.key.publicKey, lan: [A_ADDR] }, { alpn: ALPN_LINK });
    const closed = await conn.closed;
    expect(closed.code).toBe(CLOSE_UNPAIRED);
    expect(recorded(a.home, eve.id)).toEqual([]);
    expect(isUp(a2, eve.id)).toBe(false);
  });
});

async function waitFor(cond: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}
