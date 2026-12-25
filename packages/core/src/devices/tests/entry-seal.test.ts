// What makes an entry of the device list count (devices/entry-seal.ts): a device comes in by a confirmed pairing or the group's signed word, and the file is only
// where that is kept. On real files, each start as the engine makes it.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { DeviceKey } from "../../identity/device-key";
import { generateEd25519 } from "../../identity/keys";
import { belongRecordOf, signIn } from "../belong";
import { DeviceListSeal, LIST_SEALED_REF } from "../entry-seal";
import { FileDeviceRegistry } from "../registry";

type Entry = Record<string, unknown> & { id: string };
type File = { devices: Entry[]; seals?: Record<string, string>; belong?: Record<string, unknown> };

async function world() {
  const dir = mkdtempSync(join(tmpdir(), "moss-seal-")), store = new MemorySecretStore(), clock = new FakeClock(), said: string[] = [];
  const key = await DeviceKey.loadOrCreate(store), file = join(dir, "devices", "registry.json");
  const start = async (o: { sealed?: boolean; store?: MemorySecretStore | { get: () => Promise<never>; set: () => Promise<never> } } = {}) => {
    const r = await FileDeviceRegistry.open({ home: dir, key, clock, self: { name: "Studio", os: "macos" }, log: (l) => { said.push(l); }, ...(o.sealed === false ? {} : { seal: new DeviceListSeal(key, (o.store ?? store) as MemorySecretStore) }) });
    await r.kept();
    return r;
  };
  const read = (): File => JSON.parse(readFileSync(file, "utf8")) as File;
  const edit = (fn: (f: File) => void): void => { const f = read(); fn(f); writeFileSync(file, JSON.stringify(f)); };
  const device = async (name: string) => {
    const k = await DeviceKey.fromKey(generateEd25519());
    return { key: k, record: { id: k.id, name, kind: "desktop" as const, runsCore: true, computer: name, publicKey: k.publicKeyBase64 } };
  };
  return { store, key, clock, said, start, read, edit, device };
}
const names = (r: FileDeviceRegistry): string[] => r.list().map((d) => d.name).sort();

describe("the device list", () => {
  test("a paired device is there after a start, and its name, its place and its last visit may change without that", async () => {
    const w = await world(), r = await w.start(), laptop = await w.device("Laptop");
    await r.add(laptop.record, { via: "terminal" });
    await r.rename(laptop.record.id, "Travel");
    r.seen(laptop.record.id);
    await r.kept();
    expect(Object.keys(w.read().seals ?? {})).toEqual([laptop.record.id]);
    const again = await w.start();
    expect(names(again)).toEqual(["Studio", "Travel"]);
    expect(again.unconfirmed()).toEqual([]);
  });

  test("the first start that seals takes the list as it is; the next ones only read it", async () => {
    const w = await world(), before = await w.start({ sealed: false }), a = await w.device("Laptop"), b = await w.device("Server");
    await before.add(a.record, { via: "terminal" });
    await before.add(b.record, { via: "terminal" });
    expect(w.read().seals).toBeUndefined();
    expect(names(await w.start())).toEqual(["Laptop", "Server", "Studio"]);
    expect(Object.keys(w.read().seals ?? {}).sort()).toEqual([a.record.id, b.record.id].sort());
    expect(await w.store.get(LIST_SEALED_REF)).not.toBeNull();
    expect(names(await w.start())).toEqual(["Laptop", "Server", "Studio"]);
  });

  test("an entry written into the file from outside is let in nowhere, is shown apart, and the others go on", async () => {
    const w = await world(), r = await w.start(), laptop = await w.device("Laptop"), other = await w.device("Unknown");
    await r.add(laptop.record, { via: "terminal" });
    w.edit((f) => { f.devices.push({ ...other.record, addedAt: 5, addedBy: "terminal" }); });
    const again = await w.start();
    expect(names(again)).toEqual(["Laptop", "Studio"]);
    expect([again.get(other.record.id), again.all().some((d) => d.id === other.record.id), await again.verify(other.record.id, new Uint8Array(3), other.key.sign(new Uint8Array(3)))]).toEqual([undefined, false, false]);
    expect(again.unconfirmed()).toEqual([{ id: other.record.id, name: "Unknown", kind: "desktop", addedAt: 5 }]);
    // It stays apart through later changes and starts, with a seal of another entry too.
    await again.rename(laptop.record.id, "Travel");
    w.edit((f) => { f.seals![other.record.id] = f.seals![laptop.record.id]!; });
    const third = await w.start();
    expect([names(third), third.unconfirmed().map((d) => d.name)]).toEqual([["Studio", "Travel"], ["Unknown"]]);
  });

  test("what isn't an entry at all keeps nobody out", async () => {
    const w = await world(), r = await w.start(), laptop = await w.device("Laptop");
    await r.add(laptop.record, { via: "terminal" });
    w.edit((f) => { (f.devices as unknown[]).push(null, 7, { name: "No id" }, { id: "x" }, { id: (laptop.record.id), name: 4 }); });
    const again = await w.start();
    expect([names(again), again.unconfirmed()]).toEqual([["Laptop", "Studio"], [{ id: laptop.record.id, name: "Unnamed device", kind: "desktop", addedAt: 0 }]]);
  });

  test("an entry whose key, kind or answer key was changed in the file doesn't count either", async () => {
    for (const change of [{ publicKey: "swap" }, { kind: "phone", runsCore: false, app: "moss" }, { answerKey: { publicKey: "swap", held: "keychain" } }] as const) {
      const w = await world(), r = await w.start(), laptop = await w.device("Laptop"), other = await w.device("Other");
      await r.add(laptop.record, { via: "terminal" });
      w.edit((f) => { Object.assign(f.devices.find((d) => d.id === laptop.record.id)!, JSON.parse(JSON.stringify(change).replaceAll("swap", other.record.publicKey))); });
      const again = await w.start();
      expect([names(again), again.unconfirmed().length]).toEqual([["Studio"], 1]);
    }
  });

  test("a sealed list without its seals lets nobody in", async () => {
    const w = await world(), r = await w.start(), laptop = await w.device("Laptop");
    await r.add(laptop.record, { via: "terminal" });
    w.edit((f) => { delete f.seals; });
    const again = await w.start();
    expect([names(again), again.unconfirmed().map((d) => d.name)]).toEqual([["Studio"], ["Laptop"]]);
  });

  test("one of them paired again is back like any other; taken out, it is gone from the file", async () => {
    const w = await world(), r = await w.start(), a = await w.device("Laptop"), b = await w.device("Unknown");
    await r.add((await w.device("Server")).record, { via: "terminal" });
    w.edit((f) => { for (const d of [a, b]) f.devices.push({ ...d.record, addedAt: 5, addedBy: "terminal" }); });
    const again = await w.start(), told: string[] = [];
    again.watch((c) => { told.push(c.type); });
    await again.add(a.record, { via: "terminal" });
    expect(again.forgetUnconfirmed(b.record.id)).toBe(true);
    expect(again.forgetUnconfirmed(b.record.id)).toBe(false);
    await again.kept();
    expect(told).toEqual(["added", "revoked"]);
    expect(w.read().devices.map((d) => d.name).sort()).toEqual(["Laptop", "Server", "Studio"]);
    const last = await w.start();
    expect([names(last), last.unconfirmed()]).toEqual([["Laptop", "Server", "Studio"], []]);
  });

  test("the group's word in the file counts by its signature: one this device signed does, one it didn't doesn't", async () => {
    const w = await world(), r = await w.start(), a = await w.device("Laptop"), b = await w.device("Unknown");
    const good = signIn(w.key, 0, belongRecordOf({ ...a.record, addedAt: 1, addedBy: "terminal" }), 0), odd = { ...signIn(w.key, 0, belongRecordOf({ ...b.record, addedAt: 1, addedBy: "terminal" }), 0), sig: good.sig };
    r.setBelong({ ...r.belong(), ins: [good] });
    await r.kept();
    w.edit((f) => { (f.belong!.ins as unknown[]).push(odd); });
    const again = await w.start();
    expect(again.belong().ins.map((i) => i.device.name)).toEqual(["Laptop"]);
    expect(w.said.some((l) => l.includes("1 statement(s) about the devices"))).toBe(true);
    // What the group says is sealed as it comes in.
    expect(again.addFromGroup(good.device)?.name).toBe("Laptop");
    await again.kept();
    expect(names(await w.start())).toEqual(["Laptop", "Studio"]);
  });

  test("with no answer from the key store the paired devices go on, and nothing in the list is lost", async () => {
    const w = await world(), before = await w.start({ sealed: false }), laptop = await w.device("Laptop"), phone = await w.device("Server");
    await before.add(laptop.record, { via: "terminal" });
    const silent = { get: () => Promise.reject(new Error("no answer")), set: () => Promise.reject(new Error("no answer")) };
    const r = await w.start({ store: silent });
    expect(names(r)).toEqual(["Laptop", "Studio"]);
    await r.add(phone.record, { via: "terminal" });
    expect(w.read().seals).toBeUndefined();
    // It answers at the next start: all of it is sealed then. A sealed list needs no answer.
    expect(names(await w.start())).toEqual(["Laptop", "Server", "Studio"]);
    expect(names(await w.start({ store: silent }))).toEqual(["Laptop", "Server", "Studio"]);
  });
});
