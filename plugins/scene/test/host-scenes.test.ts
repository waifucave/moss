// The scene store and the host half's working core: keys the store accepts, edits saved and announced one after another,
// and every scene kept in the plugin's data folder.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVENT_CHANGED, UNREADABLE } from "../shared/contract";
import { storeKey } from "../host/store";
import { fakeScenes, STORE_KEY } from "./host-fakes";

const add = { op: "add", kind: { type: "primitive", shape: "box" } };

describe("the store key of a scope", () => {
  test("a key the store accepts, whatever the id holds, at most 128 characters; a session and a bot of one id differ", () => {
    for (const scope of [{ session: "s1" }, { session: "a/b:c.d" }, { bot: "bots/my-bot" }, { session: "x".repeat(128) }, { bot: "é☃" }]) expect(storeKey(scope)).toMatch(STORE_KEY);
    expect(storeKey({ session: "x" })).not.toBe(storeKey({ bot: "x" }));
    expect(storeKey({ session: "a/b" })).not.toBe(storeKey({ session: "a_b" }));
    expect(storeKey({ session: "same" })).toBe(storeKey({ session: "same" }));
  });
});

describe("applying operations", () => {
  test("an applied operation is saved under its scope and announced with the whole scene; a refusal saves and announces nothing", async () => {
    const { scenes, store, sent } = fakeScenes();
    const a = { session: "s1" }, b = { bot: "b1" };
    const r = await scenes.apply(a, add);
    expect(r).toMatchObject({ ok: true, id: "n1" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ event: EVENT_CHANGED, data: { scope: a, doc: { rev: 1, nodes: [{ id: "n1" }] } } });
    expect(store.has(storeKey(a))).toBe(true);
    expect(await scenes.read(a)).toMatchObject({ rev: 1 });
    expect((await scenes.read(b)).nodes).toHaveLength(0);
    const no = await scenes.apply(a, { op: "remove", ref: "nope" });
    expect(no).toMatchObject({ ok: false });
    expect(sent).toHaveLength(1);
    await scenes.apply(b, add);
    expect(sent.at(-1)!.data.scope).toEqual(b);
    expect((await scenes.read(a)).nodes).toHaveLength(1);
  });

  test("a failed announcement never undoes a saved scene", async () => {
    const f = fakeScenes();
    f.api.ui.send = () => { throw new Error("rate limit"); };
    expect(await f.scenes.apply({ session: "s1" }, add)).toMatchObject({ ok: true });
    expect((await f.scenes.read({ session: "s1" })).nodes).toHaveLength(1);
  });

  test("edits at the same moment are applied one after another, none lost", async () => {
    const { scenes, sent } = fakeScenes();
    const scope = { session: "s1" };
    const all = await Promise.all(Array.from({ length: 15 }, () => scenes.apply(scope, add)));
    expect(all.every((r) => r.ok)).toBe(true);
    expect(new Set(all.map((r) => (r.ok ? r.id : ""))).size).toBe(15);
    expect((await scenes.read(scope)).nodes).toHaveLength(15);
    expect(sent.map((s) => s.data.doc.rev)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
  });
});

describe("a stored scene this build can't read", () => {
  test("it is said, never shown as an empty scene, and no change is written over it", async () => {
    const f = fakeScenes(), scope = { session: "s1" };
    const newer = { v: 2, rev: 41, next: 9, nodes: [{ id: "n1", bones: 12 }] };
    await f.api.storage.synced.set(storeKey(scope), newer);
    await expect(f.scenes.read(scope)).rejects.toThrow(UNREADABLE);
    for (const op of [add, { op: "clear" }]) expect(await f.scenes.apply(scope, op)).toEqual({ ok: false, error: UNREADABLE });
    expect(f.store.get(storeKey(scope))).toEqual(newer);
    expect(f.sent).toHaveLength(0);
    // Another session's scene is no part of it.
    expect(await f.scenes.apply({ session: "s2" }, add)).toMatchObject({ ok: true });
  });
});

describe("where scenes are kept", () => {
  const folders: string[] = [];
  const folder = () => { const d = mkdtempSync(join(tmpdir(), "moss-scenes-")); folders.push(d); return d; };
  afterEach(() => { for (const d of folders.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const fileOf = (d: string, scope: Parameters<typeof storeKey>[0]) => join(d, "scenes", `${storeKey(scope)}.json`);
  const nodes = async (f: ReturnType<typeof fakeScenes>, scope: Parameters<typeof storeKey>[0]) => (await f.scenes.read(scope)).nodes.length;
  const [a, b, c] = [{ session: "a" }, { session: "b" }, { bot: "c" }];

  test("a full synced store costs no scene: the ones left alone longest leave it, each still opens, and the newest are carried", async () => {
    let t = 1_000;
    const f = fakeScenes({ now: () => t, dataFolder: folder() });
    for (const s of [a, b, c]) { await f.scenes.apply(s, add); t += 100_000; }
    f.state.limit = f.size() + 40;
    expect(await f.scenes.apply(c, add)).toMatchObject({ ok: true, id: "n2" });
    expect([f.store.has(storeKey(a)), f.store.has(storeKey(b)), f.store.has(storeKey(c))]).toEqual([false, true, true]);
    f.state.limit = 60;
    for (let i = 0; i < 5; i++) expect(await f.scenes.apply(b, add)).toMatchObject({ ok: true });
    expect([await nodes(f, a), await nodes(f, b), await nodes(f, c)]).toEqual([1, 6, 2]);
  });

  test("scenes of the old store are written to files at the start, one this build can't read too, none leaves the store for it", async () => {
    const d = folder(), old = fakeScenes(), newer = { v: 2, rev: 41, next: 9, nodes: [{ id: "n1", bones: 12 }] };
    for (const s of [a, a, b]) await old.scenes.apply(s, add);
    const f = fakeScenes({ dataFolder: d });
    for (const [k, v] of old.store) f.store.set(k, v);
    f.store.set(storeKey(c), newer);
    await f.scenes.store.start();
    expect([a, b, c].map((s) => JSON.parse(readFileSync(fileOf(d, s), "utf8")))).toEqual([a, b, c].map((s) => f.store.get(storeKey(s))));
    f.store.clear();
    expect([await nodes(f, a), await nodes(f, b)]).toEqual([2, 1]);
    await expect(f.scenes.read(c)).rejects.toThrow(UNREADABLE);
    expect(await f.scenes.apply(c, add)).toEqual({ ok: false, error: UNREADABLE });
    expect(JSON.parse(readFileSync(fileOf(d, c), "utf8"))).toEqual(newer);
  });

  test("a scene changed on another environment is taken over and written here; an older copy of one is not", async () => {
    const f = fakeScenes({ dataFolder: folder() });
    await f.scenes.store.start();
    await f.scenes.apply(a, add);
    const older = f.store.get(storeKey(a));
    await f.scenes.apply(a, add);
    f.store.set(storeKey(a), older);
    expect(await nodes(f, a)).toBe(2);
    const far = fakeScenes();
    for (let i = 0; i < 4; i++) await far.scenes.apply(a, add);
    f.store.set(storeKey(a), far.store.get(storeKey(a)));
    for (const w of f.watchers) w(storeKey(a));
    expect(await nodes(f, a)).toBe(4);
    await f.scenes.apply(b, add);
    f.store.delete(storeKey(a));
    expect(await nodes(f, a)).toBe(4);
  });

  test("a damaged file is no empty scene, and a folder that can't be written says so and changes nothing", async () => {
    const d = folder(), f = fakeScenes({ dataFolder: d });
    mkdirSync(join(d, "scenes"));
    writeFileSync(fileOf(d, a), '{"v":1,"rev":3,"no');
    await expect(f.scenes.read(a)).rejects.toThrow(UNREADABLE);
    expect(await f.scenes.apply(a, add)).toMatchObject({ ok: false });
    expect(readFileSync(fileOf(d, a), "utf8")).toBe('{"v":1,"rev":3,"no');
    const file = join(d, "a file"), g = fakeScenes({ dataFolder: file });
    writeFileSync(file, "x");
    expect(await g.scenes.apply(b, add)).toMatchObject({ ok: false });
    expect([g.sent, g.store.size]).toEqual([[], 0]);
  });

  test("without a data folder a full store refuses the change and removes no scene", async () => {
    const f = fakeScenes();
    await f.scenes.apply(a, add);
    f.state.limit = f.size() + 10;
    const r = await f.scenes.apply(b, add);
    expect(r.ok ? "" : r.error).toContain("No scene was removed");
    expect([f.store.has(storeKey(a)), f.sent.length]).toEqual([true, 1]);
    f.api.storage.synced.set = async () => { throw new Error("disk trouble"); };
    expect(await f.scenes.apply(b, add)).toEqual({ ok: false, error: "disk trouble" });
  });
});
