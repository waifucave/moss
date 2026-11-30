// A removal that stopped part-way is finished at the engine's start (`completePendingRemovals`), under the checks
// `plugin.remove` makes: the data folder the person kept stays, a plugin put in again since is never touched, and one that
// still can't be finished stays marked and is listed as partly removed.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetRemovedPlugin, hasRemovingMark, pendingRemovals, RemovalIncomplete } from "../../registry/leftovers";
import { completePendingRemovals, partlyRemovedIds } from "../registry-methods";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const ID = "tarot";
const OLD = { treeHash: "sha256:old", okHash: "sha256:okold" };

/** A home with a plugin installed (folder, data, settings), and a registry that holds its record. */
function world(tree: { treeHash: string; okHash: string } = OLD) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-pending-removal-")));
  temps.push(home);
  const folder = join(home, "plugins", ID);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "moss.json"), "{}");
  const data = join(home, "plugin-data", ID);
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "keep.txt"), "the person's own");
  mkdirSync(join(home, "settings", "plugins"), { recursive: true });
  writeFileSync(join(home, "settings", "plugins", `${ID}.json`), "{}");
  const records = new Map<string, Record<string, unknown>>();
  records.set(ID, { id: ID, source: "local", dev: false, enabled: true, folder, provenance: {}, ...tree });
  const refreshed: string[] = [];
  const disabled: string[] = [];
  const opened = {
    registry: {
      get: (id: string) => records.get(id),
      list: () => [...records.values()],
      setEnabled: (id: string) => { disabled.push(id); },
    },
    folders: { refresh: async (f: string) => { refreshed.push(f); } },
  } as never;
  return { home, folder, data, records, opened, refreshed, disabled };
}

const failing = ({ list: async () => [{ ref: "r1" }] as never, delete: async () => { throw Object.assign(new Error("the keychain refused"), { code: "EIO" }); } }) as never;
const working = ({ list: async () => [{ ref: "r1" }], delete: async () => true }) as never;

/** The removal's first attempt, which stops at the keys: the data is moved aside, the mark is kept. */
async function stopPartWay(w: ReturnType<typeof world>) {
  const err = await forgetRemovedPlugin({ home: w.home, secrets: failing, record: { id: ID, source: "local", ...OLD } as never, children: [], now: () => 1 }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(RemovalIncomplete);
  expect(pendingRemovals(w.home)).toEqual([ID]);
}

describe("finishing a removal that stopped part-way, at start", () => {
  test("the marked removal is completed: the plugin's folder, mark, settings and keys go, with its data kept aside", async () => {
    const w = world();
    await stopPartWay(w);
    const logs: string[] = [];
    const done = await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: working, log: (l) => logs.push(l) });
    expect(done).toEqual([ID]);
    expect(existsSync(w.folder)).toBe(false);
    expect(pendingRemovals(w.home)).toEqual([]);
    expect(existsSync(join(w.home, "settings", "plugins", `${ID}.json`))).toBe(false);
    expect(w.refreshed).toEqual([w.folder]);
    expect(logs.join("\n")).toContain(`finished removing ${ID}`);
  });

  test("the data the person kept stays: it is in plugin-data/.removed, untouched, and a data folder that is back is moved aside, never deleted", async () => {
    const w = world();
    await stopPartWay(w);
    const keptRoot = join(w.home, "plugin-data", ".removed", ID);
    const kept = join(keptRoot, readdirSync(keptRoot)[0]!);
    expect(readFileSync(join(kept, "keep.txt"), "utf8")).toBe("the person's own");
    // A folder at the id's data path again (whatever made it): finishing moves it aside too.
    mkdirSync(w.data, { recursive: true });
    writeFileSync(join(w.data, "later.txt"), "newer");
    await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: working });
    expect(readFileSync(join(kept, "keep.txt"), "utf8")).toBe("the person's own");
    const all = readdirSync(keptRoot).map((d) => join(keptRoot, d));
    expect(all.length).toBe(2);
    expect(all.some((d) => existsSync(join(d, "later.txt")))).toBe(true);
    expect(existsSync(w.data)).toBe(false);
  });

  test("a plugin installed again since is never removed: its mark is for another tree, and is dropped", async () => {
    const w = world({ treeHash: "sha256:new", okHash: "sha256:oknew" });
    await stopPartWay(w);
    const secretsDeleted: string[] = [];
    const done = await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: ({ list: async () => [{ ref: "r1" }], delete: async (r: string) => { secretsDeleted.push(r); return true; } }) as never });
    expect(done).toEqual([]);
    expect(existsSync(w.folder)).toBe(true);
    expect(secretsDeleted).toEqual([]);
    expect(pendingRemovals(w.home)).toEqual([]);
    expect(w.refreshed).toEqual([]);
  });

  test("a mark with no plugin in the registry, a bundled one and a development folder are left alone", async () => {
    const w = world();
    await stopPartWay(w);
    w.records.delete(ID);
    expect(await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: working })).toEqual([]);
    expect(pendingRemovals(w.home)).toEqual([ID]);
    w.records.set(ID, { id: ID, source: "bundled", dev: false, enabled: true, folder: w.folder, ...OLD });
    expect(await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: working })).toEqual([]);
    w.records.set(ID, { id: ID, source: "local", dev: true, enabled: true, folder: w.folder, ...OLD });
    expect(await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: working })).toEqual([]);
    expect(existsSync(w.folder)).toBe(true);
  });

  test("one that still can't be finished stays switched off and marked, and is listed as partly removed; finishing later works", async () => {
    const w = world();
    await stopPartWay(w);
    const logs: string[] = [];
    const done = await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: failing, log: (l) => logs.push(l) });
    expect(done).toEqual([]);
    expect(w.disabled).toEqual([ID]);
    expect(existsSync(w.folder)).toBe(true);
    expect(hasRemovingMark(w.home, ID, w.records.get(ID) as never)).toBe(true);
    expect(logs.join("\n")).toContain(`${ID} is still only partly removed`);
    expect([...partlyRemovedIds(w.home, [...w.records.values()] as never)]).toEqual([ID]);
    // The keychain answers next time: the next start finishes it.
    expect(await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: working })).toEqual([ID]);
    expect(existsSync(w.folder)).toBe(false);
    expect(partlyRemovedIds(w.home, [])).toEqual(new Set());
  });

  test("the page's list marks only a plugin whose mark is for the install it holds now", async () => {
    const w = world();
    expect([...partlyRemovedIds(w.home, [...w.records.values()] as never)]).toEqual([]);
    await stopPartWay(w);
    expect([...partlyRemovedIds(w.home, [...w.records.values()] as never)]).toEqual([ID]);
    expect([...partlyRemovedIds(w.home, [{ id: ID, treeHash: "sha256:other", okHash: "sha256:x" }])]).toEqual([]);
  });
});
