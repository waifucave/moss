// The scene store and the host half's working core: keys the store accepts, edits saved and announced one after another,
// and the oldest scenes pruned when the plugin's one store is full.
import { describe, expect, test } from "bun:test";
import { EVENT_CHANGED, UNREADABLE } from "../shared/contract";
import { storeKey, TOUCHED_KEY } from "../host/store";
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

describe("a full store", () => {
  test("the oldest untouched scene goes first, never the one being written; the index forgets it", async () => {
    let t = 1_000;
    const f = fakeScenes({ now: () => t });
    const [a, b, c] = [{ session: "a" }, { session: "b" }, { session: "c" }];
    await f.scenes.apply(a, add);
    t = 100_000;
    await f.scenes.apply(b, add);
    t = 200_000;
    await f.scenes.apply(c, add);
    expect(f.store.get(TOUCHED_KEY)).toEqual({ [storeKey(a)]: 1_000, [storeKey(b)]: 100_000, [storeKey(c)]: 200_000 });
    f.state.limit = f.size() + 40;
    t = 300_000;
    const r = await f.scenes.apply(c, add);
    expect(r).toMatchObject({ ok: true, id: "n2", dropped: 1 });
    expect(f.store.has(storeKey(a))).toBe(false);
    expect(f.store.has(storeKey(b))).toBe(true);
    expect((await f.scenes.read(c)).nodes).toHaveLength(2);
    expect(f.store.get(TOUCHED_KEY)).toEqual({ [storeKey(b)]: 100_000, [storeKey(c)]: 300_000 });
  });

  test("a scene the index doesn't know counts as the oldest", async () => {
    let t = 50_000;
    const f = fakeScenes({ now: () => t });
    const [a, c] = [{ session: "a" }, { session: "c" }];
    await f.scenes.apply(a, add);
    await f.scenes.apply(c, add);
    await f.api.storage.synced.set("scene.s.stray-0000000000", { v: 1, rev: 1, next: 1, nodes: [], pad: "x".repeat(600) });
    f.state.limit = f.size() + 10;
    t = 120_000;
    expect(await f.scenes.apply(c, add)).toMatchObject({ ok: true });
    expect(f.store.has("scene.s.stray-0000000000")).toBe(false);
    expect(f.store.has(storeKey(a))).toBe(true);
  });

  test("when nothing else can be removed the refusal says the store is full and nothing was announced", async () => {
    const f = fakeScenes({ limit: 50 });
    const r = await f.scenes.apply({ session: "s1" }, add);
    expect(r).toMatchObject({ ok: false });
    expect(r.ok ? "" : r.error).toMatch(/the 3D store is full/);
    expect(f.sent).toHaveLength(0);
    expect(f.store.size).toBe(0);
  });

  test("a save that fails for another reason is not pruned for", async () => {
    const f = fakeScenes();
    await f.scenes.apply({ session: "a" }, add);
    const orig = f.api.storage.synced.set;
    f.api.storage.synced.set = async () => { throw new Error("disk trouble"); };
    const r = await f.scenes.apply({ session: "b" }, add);
    expect(r).toEqual({ ok: false, error: "disk trouble" });
    f.api.storage.synced.set = orig;
    expect(f.store.has(storeKey({ session: "a" }))).toBe(true);
  });
});
