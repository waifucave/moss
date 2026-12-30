// One person's two environments, each with its own store and files. The core syncs a plugin's store as one record: a later store takes the
// other's place whole. Whatever arrives in whatever order, no scene is lost, and what a person sees says what happened.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVENT_CHANGED, type Scope } from "../shared/contract";
import { runSceneTool } from "../host/tools";
import { storeKey } from "../host/store";
import { fakeScenes } from "./host-fakes";

const folders: string[] = [];
const folder = () => { const d = mkdtempSync(join(tmpdir(), "moss-two-")); folders.push(d); return d; };
afterEach(() => { for (const d of folders.splice(0)) rmSync(d, { recursive: true, force: true }); });

let clock = 0;
type Env = ReturnType<typeof fakeScenes>;
async function two(o: { limit?: number } = {}): Promise<[Env, Env]> {
  clock = Date.UTC(2026, 11, 1);
  const made = ["Studio", "Laptop"].map((computer) => fakeScenes({ computer, dataFolder: folder(), now: () => clock, ...o })) as [Env, Env];
  for (const e of made) await e.scenes.store.start();
  return made;
}
const day = (n: number) => { clock = Date.UTC(2026, 11, n); };
const X: Scope = { session: "x" }, Y: Scope = { bot: "y" };
const add = async (e: Env, scope: Scope, name: string) => { const r = await e.scenes.apply(scope, { op: "add", name, kind: { type: "primitive", shape: "box" } }); if (!r.ok) throw new Error(r.error); clock += 1_000; };
const names = async (e: Env, scope: Scope) => (await e.scenes.read(scope)).nodes.map((n) => n.name);
/** The two stores meet: `from`'s takes the other's place, and what the other puts back goes to `from`, until both hold the same. */
async function sync(from: Env, to: Env): Promise<void> {
  for (let i = 0; i < 12; i++) {
    to.arrive(from.store);
    await to.scenes.store.settled();
    await to.scenes.store.settled();
    if (JSON.stringify([...to.store].sort()) === JSON.stringify([...from.store].sort())) return;
    [from, to] = [to, from];
  }
  throw new Error("the two stores never came to rest");
}
/** What the panel shows of a scope: its nodes, and its kept copies as `name of the environment: when`. */
const shown = async (e: Env, scope: Scope) => {
  const g = await e.scenes.get(scope);
  return [g.doc.nodes.map((n) => n.name), (g.copies ?? []).map((c) => `${c.by}: ${new Date(c.at).getUTCDate()}`)];
};

describe("two environments", () => {
  test("a scene changed on one goes to the other, and back, with nothing kept beside it", async () => {
    const [a, b] = await two();
    await add(a, X, "table");
    await sync(a, b);
    await add(b, X, "chair");
    await sync(b, a);
    await add(a, X, "lamp");
    await sync(a, b);
    for (const e of [a, b]) expect(await shown(e, X)).toEqual([["table", "chair", "lamp"], []]);
  });

  test("while apart, a scene changed on each: the store that comes later undoes neither, and both have both", async () => {
    const [a, b] = await two();
    await add(a, X, "table");
    await add(a, Y, "tree");
    await sync(a, b);
    await add(a, X, "chair");
    await add(b, Y, "bird");
    await sync(b, a);
    for (const e of [a, b]) expect([await shown(e, X), await shown(e, Y)]).toEqual([[["table", "chair"], []], [["tree", "bird"], []]]);
  });

  test("the same scene changed on both while apart: the later one is shown, however few its changes, the other is kept with its environment and time, on both", async () => {
    for (const first of [0, 1]) {
      const [a, b] = await two();
      await add(a, X, "table");
      await sync(a, b);
      day(5);
      for (let i = 1; i <= 10; i++) await add(a, X, `old ${i}`);
      day(12);
      await add(b, X, "new");
      await (first === 0 ? sync(a, b) : sync(b, a));
      for (const e of [a, b]) expect(await shown(e, X)).toEqual([["table", "new"], ["Studio: 5"]]);
      // The panels that were open are told, with the copy.
      expect((first === 0 ? b : a).sent.filter((s) => s.event === EVENT_CHANGED).at(-1)!.data).toMatchObject({ scope: X, copies: [{ by: "Studio" }] });
      // It goes on from there on either side, as one scene.
      await add(a, X, "next");
      await sync(a, b);
      expect([await names(b, X), await names(a, X)]).toEqual([["table", "new", "next"], ["table", "new", "next"]]);
    }
  });

  test("successive unseen conflicts keep the whole later copy, and a seen copy stays separate", async () => {
    const [a, b] = await two();
    day(14); await add(b, X, "shown");
    const arrive = async (label: string) => {
      await add(a, X, label);
      b.arrive(a.store);
      await b.scenes.store.settled();
      await b.scenes.store.settled();
      return b.scenes.store.copies(X);
    };
    day(2);
    const first = (await arrive("box"))[0]!;
    const second = await arrive("chair");
    expect(second).toHaveLength(1);
    expect(second[0]!.id).not.toBe(first.id);
    expect((await b.scenes.removeCopy(X, first.id)).ok).toBe(false);
    await b.scenes.store.seen(X);
    expect(await arrive("lamp")).toHaveLength(2);
    expect((await b.scenes.swap(X, second[0]!.id)).ok).toBe(true);
    expect(await names(b, X)).toEqual(["box", "chair"]);
  });

  test("a copy already seen here stays available when another environment advances its slot", async () => {
    const [studio, laptop] = await two();
    const desk = fakeScenes({ computer: "Desk", dataFolder: folder(), now: () => clock });
    await desk.scenes.store.start();
    day(14); await add(laptop, X, "shown");
    day(2);
    for (const label of ["chair", "lamp"]) {
      await add(studio, X, label);
      laptop.arrive(studio.store);
      await laptop.scenes.store.settled();
      await laptop.scenes.store.settled();
      desk.arrive(laptop.store);
      await desk.scenes.store.settled();
      await desk.scenes.store.seen(X);
    }
    expect(await laptop.scenes.store.copies(X)).toHaveLength(1);
    const copies = await desk.scenes.store.copies(X);
    expect(copies).toHaveLength(2);
    expect((await desk.scenes.swap(X, copies[1]!.id)).ok).toBe(true);
    expect(await names(desk, X)).toEqual(["chair"]);
  });

  test("removing a kept version survives another store arrival and keeps the current scene", async () => {
    const [a, b] = await two();
    await add(a, X, "earlier");
    day(4); await add(b, X, "shown");
    await sync(a, b);
    const snapshot = new Map(a.store);
    const copy = (await b.scenes.store.copies(X))[0]!;
    expect((await b.scenes.removeCopy(X, copy.id)).ok).toBe(true);
    expect((await b.scenes.swap(X, copy.id)).ok).toBe(false);
    b.arrive(snapshot);
    await b.scenes.store.settled();
    await sync(b, a);
    for (const e of [a, b]) expect(await shown(e, X)).toEqual([["shown"], []]);
  });

  test("older copies stay reachable past the panel's first page", async () => {
    const [a, b] = await two();
    day(21); await add(b, X, "shown");
    day(2);
    for (let i = 0; i < 22; i++) {
      await add(a, X, "version " + i);
      b.arrive(a.store);
      await b.scenes.store.settled();
      await b.scenes.store.seen(X);
    }
    const all = await b.scenes.store.copies(X);
    expect(all).toHaveLength(22);
    const page = await b.scenes.get(X);
    expect(page.copies).toHaveLength(20);
    expect(page.moreCopies).toBe(true);
    expect((await b.scenes.removeCopy(X, all[21]!.id)).ok).toBe(true);
    expect(await b.scenes.store.copies(X)).toHaveLength(21);
  }, 30_000);

  test("the kept one can be shown instead, on both, and what was shown is kept in its place", async () => {
    const [a, b] = await two();
    await add(a, X, "from the studio");
    day(3);
    await add(b, X, "from the laptop");
    await sync(a, b);
    const { copies } = await b.scenes.get(X);
    await b.scenes.store.seen(X);
    expect((await b.scenes.get(X)).copies).toEqual([{ ...copies![0]!, seen: true }]);
    expect(await b.scenes.swap(X, copies![0]!.id)).toMatchObject({ ok: true, doc: { nodes: [{ name: "from the studio" }] } });
    await sync(b, a);
    for (const e of [a, b]) expect(await shown(e, X)).toEqual([["from the studio"], ["Laptop: 3"]]);
    expect(await b.scenes.swap(X, "nothing!")).toEqual({ ok: false, error: "there is no such copy" });
  });

  test("a scene cleared on one while the other goes on with it: the work is there on both", async () => {
    const [a, b] = await two();
    await add(a, X, "table");
    await sync(a, b);
    await add(a, X, "chair");
    day(9);
    await b.scenes.apply(X, { op: "clear" });
    await sync(b, a);
    for (const e of [a, b]) expect(await shown(e, X)).toEqual([[], ["Studio: 1"]]);
  });

  test("an environment without 3D open takes in what came, and gives what it has, when 3D starts", async () => {
    const [a, b] = await two();
    await add(a, X, "table");
    a.scenes.stop();
    await add(b, Y, "tree");
    a.arrive(b.store);
    expect(await names(a, X)).toEqual(["table"]);
    await a.scenes.store.start();
    await sync(a, b);
    expect([await names(a, Y), await names(b, X)]).toEqual([["tree"], ["table"]]);
  });

  test("a scene that left the full store before it got here says where it is, to the person and the bot; a change there brings it", async () => {
    const [a, b] = await two({ limit: 1_300 });
    await add(a, X, "table");
    day(2);
    for (let i = 0; i < 3; i++) await add(a, Y, "a tree with a long name ".repeat(3));
    expect(a.store.has(storeKey(X))).toBe(false);
    await sync(a, b);
    const g = await b.scenes.get(X);
    expect(g).toMatchObject({ doc: { nodes: [] }, elsewhere: { by: "Studio", at: Date.UTC(2026, 11, 1) } });
    const said = await runSceneTool("scene_read", {}, { scopeOfCall: async () => X, read: (s) => b.scenes.read(s), beside: async (s) => ({ copies: await b.scenes.store.copies(s), elsewhere: await b.scenes.store.elsewhere(s) }), apply: (s, op) => b.scenes.apply(s, op), modelInfo: () => undefined, snapshot: async () => undefined });
    expect((said.content[0] as { text: string }).text).toContain("is on another environment (Studio, 2026-12-01T00:00:00.000Z)");
    day(3);
    await add(a, X, "chair");
    await sync(a, b);
    expect(await shown(b, X)).toEqual([["table", "chair"], []]);
    expect((await b.scenes.get(X)).elsewhere).toBeUndefined();
    expect(await names(a, Y)).toHaveLength(3);
  });

  test("a store of a MOSS before this one: its scenes and its changes are taken as they are", async () => {
    const [a, b] = await two();
    const old = fakeScenes();
    for (const n of ["table", "chair"]) await old.scenes.apply(X, { op: "add", name: n, kind: { type: "primitive", shape: "box" } });
    a.arrive(old.store);
    await a.scenes.store.settled();
    expect(await shown(a, X)).toEqual([["table", "chair"], []]);
    await add(a, X, "lamp");
    await sync(a, b);
    // The old one goes on with what it got, and says nothing of it in the index.
    const doc = structuredClone(b.store.get(storeKey(X))) as { rev: number; nodes: { name: string }[] };
    doc.rev++;
    doc.nodes[0]!.name = "desk";
    const changed = new Map(b.store).set(storeKey(X), doc);
    for (const e of [a, b]) { e.arrive(changed); await e.scenes.store.settled(); }
    for (const e of [a, b]) expect(await shown(e, X)).toEqual([["desk", "chair", "lamp"], []]);
  });

  test("a change made while another environment's scene arrives is made on that one", async () => {
    const [a, b] = await two();
    await add(a, X, "table");
    await sync(a, b);
    await add(a, X, "chair");
    const { save } = b.scenes.store;
    b.scenes.store.save = async function (scope, doc) { b.scenes.store.save = save; b.arrive(a.store); return save.call(this, scope, doc); };
    await add(b, X, "lamp");
    expect(await shown(b, X)).toEqual([["table", "chair", "lamp"], []]);
  });

  test("a version too large for the full store: the older copy of it there is taken for nothing, here or on the other environment", async () => {
    const [a, b] = await two({ limit: 1_500 });
    await add(a, X, "table");
    await sync(a, b);
    for (let i = 0; i < 9; i++) await add(a, X, `chair ${i} ${"with a long name ".repeat(3)}`);
    expect([await names(a, X), a.store.has(storeKey(X))]).toEqual([expect.objectContaining({ length: 10 }), false]);
    await sync(a, b);
    expect(await names(a, X)).toHaveLength(10);
    expect(await b.scenes.get(X)).toMatchObject({ doc: { nodes: [{ name: "table" }] }, elsewhere: { by: "Studio" } });
  });

  test("many scenes and a small store: both environments come to rest and every scene is on one of them, none empty without a word", async () => {
    const [a, b] = await two({ limit: 6_000 });
    const scopes = Array.from({ length: 24 }, (_, i): Scope => ({ session: `s${i}` }));
    for (const [i, s] of scopes.entries()) { day(1 + i); await add(i % 2 === 0 ? a : b, s, `scene ${i}`); }
    await sync(a, b);
    for (const [i, s] of scopes.entries()) {
      const both = [await a.scenes.get(s), await b.scenes.get(s)];
      expect([i, both.some((g) => g.doc.nodes[0]?.name === `scene ${i}`), both.every((g) => g.doc.nodes.length > 0 || g.elsewhere !== undefined)]).toEqual([i, true, true]);
    }
    expect(folders.flatMap((d) => readdirSync(join(d, "scenes"))).some((n) => n.endsWith(".part"))).toBe(false);
  });
});
