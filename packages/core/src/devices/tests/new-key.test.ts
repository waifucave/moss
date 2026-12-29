// A computer that was removed gets a new key at its next start (devices/new-key.ts): what it keeps under its own id goes on under the new one, the devices the
// person removed stay removed, and a start that was cut off halfway is finished by the next.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { ACCOUNT_SESSION_REF } from "../../identity/account";
import { DeviceKey } from "../../identity/device-key";
import { generateEd25519 } from "../../identity/keys";
import { formerIds, newKeyDue, noteNewKeyDue, takeNewKey } from "../new-key";
import { FileDeviceRegistry } from "../registry";

const clock = { now: () => Date.now() };
const other = async (name: string) => {
  const k = await DeviceKey.fromKey(generateEd25519());
  return { id: k.id, name, kind: "desktop" as const, runsCore: true, publicKey: k.publicKeyBase64 };
};

async function home() {
  const dir = mkdtempSync(join(tmpdir(), "moss-new-key-")), store = new MemorySecretStore();
  const key = await DeviceKey.loadOrCreate(store);
  const registry = await FileDeviceRegistry.open({ home: dir, key, clock, self: { name: "Laptop", os: "linux", hasDisplay: true } });
  const put = (path: string, value: unknown) => { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), JSON.stringify(value)); };
  const read = (path: string) => JSON.parse(readFileSync(join(dir, path), "utf8")) as Record<string, any>;
  const start = async () => { await takeNewKey({ home: dir, store }); const k = await DeviceKey.loadOrCreate(store); return { key: k, registry: await FileDeviceRegistry.open({ home: dir, key: k, clock, self: { name: "another name" } }) }; };
  return { dir, store, key, registry, put, read, start };
}

describe("a new key for a computer that was removed", () => {
  test("nothing is made while none is due", async () => {
    const h = await home();
    expect(await takeNewKey({ home: h.dir, store: h.store })).toBe(false);
    expect((await DeviceKey.loadOrCreate(h.store)).id).toBe(h.key.id);
    expect([newKeyDue(h.dir), formerIds(h.dir)]).toEqual([undefined, []]);
  });

  test("what the computer keeps under its own id goes on under the new one", async () => {
    const h = await home(), old = h.key.id;
    const lost = await other("Lost one"), kept = await other("Studio");
    await h.registry.add(lost, { via: "terminal" });
    await h.registry.revoke(lost.id);
    await h.registry.add(kept, { via: "terminal" });
    // The Studio removed this computer, which is alone then.
    h.registry.setBelong({ ...h.registry.belong(), leftBehind: [kept.id] });
    await h.registry.partFrom([kept.id]);
    const was = h.registry.self();
    await h.store.set(ACCOUNT_SESSION_REF, "a session", { synced: false });
    h.put("lease/main.json", { device: old, at: 5, via: "user", lastRunner: old, later: 1 });
    h.put("sync/sign-in-roles.json", { v: 1, roles: { "named:a": { refresher: old, mac: "m" }, "named:b": { refresher: kept.id, mac: "n" } } });
    h.put("devices/program-keys.json", { v: 1, keys: { [old]: { moss: {} }, [kept.id]: { moss: {} } }, revoked: [] });
    noteNewKeyDue(h.dir, old);
    const { key, registry } = await h.start();
    expect(key.id).not.toBe(old);
    expect(registry.self()).toMatchObject({ id: key.id, publicKey: key.publicKeyBase64, name: "Laptop", os: "linux", computer: was.computer!, addedAt: was.addedAt });
    expect(registry.list().map((d) => d.id)).toEqual([key.id]);
    // The one the person removed is still out; the one this computer was taken from can be paired again as it is.
    expect(registry.get(lost.id)?.revokedAt).toBeDefined();
    expect(registry.get(kept.id)).toBeUndefined();
    expect(h.read("lease/main.json")).toEqual({ device: key.id, at: 5, via: "user", lastRunner: key.id, later: 1 });
    expect(h.read("sync/sign-in-roles.json").roles).toEqual({ "named:a": { refresher: key.id, mac: "m" }, "named:b": { refresher: kept.id, mac: "n" } });
    expect(Object.keys(h.read("devices/program-keys.json").keys)).toEqual([kept.id]);
    expect([await h.store.get(ACCOUNT_SESSION_REF), formerIds(h.dir), newKeyDue(h.dir)]).toEqual([null, [old], undefined]);
    // The next start keeps it.
    expect((await h.start()).key.id).toBe(key.id);
  });

  test("a start that ended after the key was made and before the rest is finished by the next", async () => {
    const h = await home(), old = h.key.id;
    noteNewKeyDue(h.dir, old);
    await takeNewKey({ home: h.dir, store: { get: (r) => h.store.get(r), set: (r, v, o) => h.store.set(r, v, o), delete: () => Promise.reject(new Error("the machine went off here")) } }).catch(() => undefined);
    const made = (await DeviceKey.loadOrCreate(h.store)).id;
    expect([made === old, newKeyDue(h.dir)]).toEqual([false, old]);
    const { key, registry } = await h.start();
    expect([key.id, registry.self().id, existsSync(join(h.dir, "devices", "new-key.json"))]).toEqual([made, made, false]);
  });

  test("a store that is locked keeps the old key and the note, and the next try makes the new one", async () => {
    const h = await home(), old = h.key.id;
    noteNewKeyDue(h.dir, old);
    await expect(takeNewKey({ home: h.dir, store: { get: () => Promise.reject(new Error("locked")), set: () => Promise.reject(new Error("locked")), delete: () => Promise.reject(new Error("locked")) } })).rejects.toThrow("locked");
    expect([(await DeviceKey.loadOrCreate(h.store)).id, newKeyDue(h.dir)]).toEqual([old, old]);
    expect((await h.start()).key.id).not.toBe(old);
  });
});
