// A removal that stopped part-way is finished at the engine's start (`completePendingRemovals`), under the checks
// `plugin.remove` makes: the data folder the person kept stays, a plugin put in again since is never touched, and one that
// still can't be finished stays marked and is listed as partly removed.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetRemovedPlugin, hasRemovingMark, pendingRemovals, RemovalIncomplete, settleMarkedRemoval } from "../../registry/leftovers";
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
  const err = await forgetRemovedPlugin({ home: w.home, secrets: failing, record: { id: ID, source: "local", ...OLD } as never, children: [], folder: w.folder, now: () => 1 }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(RemovalIncomplete);
  // It is said by the step and its code; what the store threw stays beside it, for the log.
  expect((err as Error).message).toContain("failed (EIO). Removing it again finishes the job.");
  expect((err as Error).message).not.toContain("the keychain refused");
  expect((err as RemovalIncomplete).why).toBe("the keychain refused");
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

/** The folder gone and made again under the same path: another folder (waits a moment so a reused inode still has a new birth time). */
async function putBackBySameTree(w: ReturnType<typeof world>) {
  rmSync(w.folder, { recursive: true, force: true });
  await new Promise((r) => setTimeout(r, 25));
  mkdirSync(w.folder, { recursive: true });
  writeFileSync(join(w.folder, "moss.json"), "{}");
}

describe("a plugin installed again with the SAME tree since the removal stopped", () => {
  test("its folder is not the one the mark was made on: the start never removes it, nor its keys, and the mark is dropped", async () => {
    const w = world();
    await stopPartWay(w);
    await putBackBySameTree(w);
    const deleted: string[] = [];
    const secrets = ({ list: async () => [{ ref: "r1" }], delete: async (r: string) => { deleted.push(r); return true; } }) as never;
    // The registry holds it again under the same hashes.
    expect(await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets })).toEqual([]);
    expect(existsSync(w.folder)).toBe(true);
    expect(deleted).toEqual([]);
    expect(existsSync(join(w.home, "settings", "plugins", `${ID}.json`))).toBe(true);
    expect(pendingRemovals(w.home)).toEqual([]);
  });

  test("the install landing under the id clears the old removal's leftovers first, from its mark, and the mark goes", async () => {
    const w = world();
    await stopPartWay(w);
    // The old folder is gone and the registry lost the record: the mark waits for the id's next install.
    rmSync(w.folder, { recursive: true, force: true });
    w.records.delete(ID);
    expect(await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: working })).toEqual([]);
    expect(pendingRemovals(w.home)).toEqual([ID]);
    const deleted: string[] = [];
    await settleMarkedRemoval({ home: w.home, secrets: ({ list: async () => [{ ref: "r1" }], delete: async (r: string) => { deleted.push(r); return true; } }) as never, id: ID });
    expect(deleted).toEqual(["r1"]);
    expect(pendingRemovals(w.home)).toEqual([]);
    expect(existsSync(join(w.home, "settings", "plugins", `${ID}.json`))).toBe(false);
    // Nothing is left to settle for the next install.
    expect(await settleMarkedRemoval({ home: w.home, id: ID })).toBe(false);
  });
});

describe("the start's completion beside a person's own steps", () => {
  test("an install landing during the completion (the folder replaced while its processes stop): nothing of the new install is removed", async () => {
    const w = world();
    await stopPartWay(w);
    const deleted: string[] = [];
    const secrets = ({ list: async () => [{ ref: "r1" }], delete: async (r: string) => { deleted.push(r); return true; } }) as never;
    const host = { stop: async () => { await putBackBySameTree(w); } };
    const logs: string[] = [];
    const done = await completePendingRemovals({ opened: w.opened, host, home: w.home, secrets, log: (l) => logs.push(l) });
    expect(done).toEqual([]);
    expect(existsSync(w.folder)).toBe(true);
    expect(deleted).toEqual([]);
    expect(logs.join("\n")).toContain("changed while its removal was being finished");
  });

  test("two completions of one id run one after the other: the second finds nothing left", async () => {
    const w = world();
    await stopPartWay(w);
    const [a, b] = await Promise.all([
      completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: working }),
      completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets: working }),
    ]);
    expect([...a, ...b]).toEqual([ID]);
    expect(existsSync(w.folder)).toBe(false);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("the plugin's folder goes before the mark: a folder that can't be removed leaves the mark, never a folder without one", async () => {
    const w = world();
    const pluginsDir = join(w.home, "plugins");
    chmodSync(pluginsDir, 0o500);
    try {
      const err = await forgetRemovedPlugin({ home: w.home, secrets: working, record: { id: ID, source: "local", ...OLD } as never, children: [], folder: w.folder, now: () => 1 }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(RemovalIncomplete);
      expect((err as RemovalIncomplete).step).toContain("folder");
      expect(pendingRemovals(w.home)).toEqual([ID]);
      expect(existsSync(w.folder)).toBe(true);
    } finally {
      chmodSync(pluginsDir, 0o700);
    }
  });
});

describe("a mark with no binding to an install (written by an earlier build)", () => {
  /** The mark as an earlier build wrote it: the record's hashes and no install. */
  function unbind(w: ReturnType<typeof world>) {
    const file = join(w.home, "plugin-data", ".removing", `${ID}.json`);
    const m = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    delete m["install"];
    writeFileSync(file, JSON.stringify(m));
  }

  test("a record with the same hashes is not removed at start, the mark stays and the page still says partly removed", async () => {
    const w = world();
    await stopPartWay(w);
    unbind(w);
    const deleted: string[] = [];
    const secrets = ({ list: async () => [{ ref: "r1" }], delete: async (r: string) => { deleted.push(r); return true; } }) as never;
    expect(await completePendingRemovals({ opened: w.opened, host: {}, home: w.home, secrets })).toEqual([]);
    expect(existsSync(w.folder)).toBe(true);
    expect(deleted).toEqual([]);
    expect(pendingRemovals(w.home)).toEqual([ID]);
    expect([...partlyRemovedIds(w.home, [...w.records.values()] as never)]).toEqual([ID]);
  });

  test("a person's own Remove still finishes it", async () => {
    const w = world();
    await stopPartWay(w);
    unbind(w);
    await forgetRemovedPlugin({ home: w.home, secrets: working, record: { id: ID, source: "local", ...OLD } as never, children: [], folder: w.folder, now: () => 2 });
    expect(existsSync(w.folder)).toBe(false);
    expect(pendingRemovals(w.home)).toEqual([]);
  });
});
