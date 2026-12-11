// The synced plugin list (spec §8.5 "Installed plugins", §9.1): two computers, each with its own MOSS home and registry,
// joined by a small in-memory stand-in for the record stream (last writer wins per record by a shared counter). A
// plugin installed on one computer installs on the other at the same tree and waits there for that computer's own OK;
// switches, scopes, computers, order and removals follow.
import { afterAll, describe, expect, test } from "bun:test";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { pluginRegistryMethods, removeForSync } from "../../plugin-host/registry-methods";
import { openPluginRegistry, type OpenedRegistry } from "../open";
import { validatePluginFolder } from "../validate";
import type { IndexFetch } from "../indexes/client";
import { unpackTarGz } from "../indexes/unpack";
import { canonicalJson, SyncedPluginList, type RecordChanges, type SyncedPlugin } from "../synced-list";
import { startPluginListSync, treeCopier } from "../../sync/plugins";
import { tgz, type TarEntry } from "../indexes/tests/tar-fixture";

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const INDEX = "https://plugins.example.test/index.json";
const APP = { caller: { kind: "user", client: "app" } } as never;
const BOT = { caller: { kind: "session", session: "ses_0123456789abcdef", bot: "luna" } } as never;
const MANIFEST = (id: string, extra: Record<string, unknown> = {}) => JSON.stringify({ manifest: 1, id, name: id, version: "1.0.0", ...extra });
const tree = (id: string, extra: Record<string, unknown> = {}, files: TarEntry[] = []): TarEntry[] => [
  { path: "moss.json", data: MANIFEST(id, extra) },
  { path: "skills/tarot/SKILL.md", data: "---\nname: tarot\ndescription: Reads cards\n---\nShuffle.\n" },
  ...files,
];

async function hashOf(entries: TarEntry[]): Promise<string> {
  const dir = join(temp("moss-hash-"), "p");
  unpackTarGz(tgz(entries), dir);
  return (await validatePluginFolder(dir)).treeHash!;
}

/** The record stream's stand-in: every record carries the shared counter at its last write, and a computer takes a
 *  record only when it is later than the one it holds (last writer wins per record). */
class StandInStream {
  #clock = 0;
  readonly #nodes = new Map<string, { list: SyncedPluginList; stamps: Map<string, number> }>();
  readonly #work: Promise<unknown>[] = [];

  mount(device: string, list: SyncedPluginList): RecordChanges & { stop(): void } {
    this.#nodes.set(device, { list, stamps: new Map() });
    return { changed: (id) => this.#push(device, id), stop: () => void this.#nodes.delete(device) };
  }

  #push(device: string, id: string): void {
    const n = this.#nodes.get(device)!;
    const stamp = ++this.#clock;
    n.stamps.set(id, stamp);
    const value = n.list.read(id);
    for (const [other, o] of this.#nodes) {
      if (other === device || (o.stamps.get(id) ?? 0) > stamp) continue;
      o.stamps.set(id, stamp);
      this.#work.push(Promise.resolve(o.list.apply(id, value === undefined ? undefined : structuredClone(value), device)));
    }
  }

  /** Everything sent has been applied, and whatever that sent too. */
  async flush(): Promise<void> {
    for (let i = 0; i < 50 && this.#work.length > 0; i++) await Promise.all(this.#work.splice(0));
    for (const n of this.#nodes.values()) await n.list.settled();
  }
}

interface Computer {
  name: string;
  device: string;
  home: string;
  broker: FakeApprovalBroker;
  opened: OpenedRegistry;
  m: ReturnType<typeof pluginRegistryMethods>;
  list: SyncedPluginList;
  ticks: Map<string, boolean>;
  shown: string[];
  stop(): void;
}

async function world() {
  const files = new Map<string, Uint8Array>();
  const fetch: IndexFetch = async (url, max) => {
    const b = files.get(url);
    if (b === undefined) throw new Error("it answered 404");
    if (b.byteLength > max) throw new Error("too large");
    return b;
  };
  const stream = new StandInStream();
  const publish = (url: string, value: unknown) => void files.set(url, new TextEncoder().encode(JSON.stringify(value)));
  const computers: Computer[] = [];
  const open = async (name: string, device: string, home = temp(`moss-sync-${name}-`), secrets = new MemorySecretStore()): Promise<Computer> => {
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const opened = await openPluginRegistry({
      mossHome: home, os: "macos", broker, secrets, settleMs: 50,
      indexes: { cacheDir: join(home, "plugins-state", "index-cache"), fetch },
    });
    if (!opened.indexes!.urls().includes(INDEX)) opened.indexes!.add(INDEX);
    await opened.indexes!.refresh();
    const ticks = new Map<string, boolean>();
    const shown: string[] = [];
    let sync: ReturnType<typeof startPluginListSync> | undefined;
    const deps = { opened, home, host: {}, indexes: opened.indexes!, updater: opened.updater!, onRemoved: (id: string) => sync?.removed(id) };
    sync = startPluginListSync({
      opened, home, os: "macos",
      self: () => ({ device, name }),
      remove: (id) => removeForSync(deps, id),
      ticks: { set: (server, on) => void ticks.set(server, on) },
      show: (id, why) => void shown.push(`${id}: ${why}`),
      stream: (_name, source) => stream.mount(device, source as SyncedPluginList),
    });
    const m = pluginRegistryMethods({
      opened, host: { restart: async () => {} }, home, indexes: opened.indexes!, updater: opened.updater!,
      pluginList: sync.list, computerNames: () => computers.map((c) => c.name), onRemoved: (id) => sync!.removed(id),
    });
    const c: Computer = { name, device, home, broker, opened, m, list: sync.list, ticks, shown, stop: () => { sync!.stop(); opened.close(); } };
    computers.push(c);
    return c;
  };
  return { files, publish, stream, open, computers };
}

const DEV_A = "aaaaaaaaaaaaaaaa";
const DEV_B = "bbbbbbbbbbbbbbbb";

/** A plugin on the index: its tree, its tarball and its listing. */
async function onIndex(w: Awaited<ReturnType<typeof world>>, id: string, entries: TarEntry[]) {
  const hash = await hashOf(entries);
  const url = `https://plugins.example.test/${id}-1.0.0.tar.gz`;
  w.files.set(url, tgz(entries));
  return { hash, url, version: "1.0.0" };
}

async function installOnA(w: Awaited<ReturnType<typeof world>>, a: Computer, id: string) {
  const r = (await a.m["plugin.install"]!({ source: { from: "index", id } }, APP)) as { id: string; treeHash: string };
  await a.opened.registry.approve(id, r.treeHash);
  await w.stream.flush();
  return r.treeHash;
}

describe("the synced plugin list", () => {
  test("a plugin installed from an index on A installs on B at the same tree hash, and waits there for B's own OK", async () => {
    const w = await world();
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha", DEV_A);
    const b = await w.open("Beta", DEV_B);
    try {
      const hash = await installOnA(w, a, "luna");
      expect(a.opened.registry.get("luna")!.state).not.toBe("found");
      // The record carries no OK of A's.
      expect(canonicalJson(a.list.read("luna"))).not.toContain("okHash");
      const onB = b.opened.registry.get("luna")!;
      console.log(`row: B holds luna at ${onB.treeHash}, state ${onB.state}, okHash ${onB.okHash ?? "none"}, card waiting ${b.opened.registry.okCards().some((c) => c.id === "luna")}`);
      expect([onB.treeHash, onB.state, onB.okHash, onB.provenance.index]).toEqual([hash, "found", undefined, { url: INDEX, version: "1.0.0" }]);
      expect(b.opened.registry.okCards().map((c) => [c.id, c.treeHash])).toEqual([["luna", hash]]);
      expect(b.opened.store.load().plugins.luna?.okHash).toBeUndefined();
      expect(b.list.read("luna")!.treeHash).toBe(hash);
      // B's start again: still waiting for its OK (nothing in B's records approves it).
      b.stop();
      const b2 = await w.open("Beta", DEV_B + "2", b.home);
      expect(b2.opened.registry.get("luna")!.state).toBe("found");
      b2.stop();
    } finally {
      a.stop();
    }
  });

  test("from npm too: installed on B from the package, pinned to A's tree hash", async () => {
    const w = await world();
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const entries = tree("nova").map((e) => ({ ...e, path: `package/${e.path}` }));
    const tar = tgz(entries);
    w.files.set("https://registry.example.test/nova.tgz", tar);
    const integrity = `sha512-${createHash("sha512").update(tar).digest("base64")}`;
    w.publish("https://registry.npmjs.org/nova-plugin", { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { dist: { tarball: "https://registry.example.test/nova.tgz", integrity } } } });
    const a = await w.open("Alpha", DEV_A);
    const b = await w.open("Beta", DEV_B);
    try {
      const r = (await a.m["plugin.install"]!({ source: { from: "npm", name: "nova-plugin" } }, APP)) as { treeHash: string };
      await a.opened.registry.approve("nova", r.treeHash);
      await w.stream.flush();
      const onB = b.opened.registry.get("nova")!;
      console.log(`row: B holds nova from npm at ${onB.treeHash}, state ${onB.state}`);
      expect([onB.treeHash, onB.state, onB.provenance.npm]).toEqual([r.treeHash, "found", { name: "nova-plugin", version: "1.0.0" }]);
    } finally {
      a.stop();
      b.stop();
    }
  });

  test("a tree hash that doesn't match is refused on B: nothing installed, and the reason shown", async () => {
    const w = await world();
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha", DEV_A);
    try {
      await installOnA(w, a, "luna");
      // The index now serves another tree under the same version; B joins after.
      const swapped = await onIndex(w, "luna", tree("luna", {}, [{ path: "bin/run.sh", data: "#!/bin/sh\necho changed\n", mode: 0o755 }]));
      w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [swapped] }] });
      const b = await w.open("Beta", DEV_B);
      try {
        await b.list.apply("luna", a.list.read("luna"), DEV_A);
        console.log(`row: B refused luna: ${b.list.problems().map((p) => p.why).join("; ")}`);
        expect(b.opened.registry.get("luna")).toBeUndefined();
        expect(existsSync(join(b.home, "plugins", "luna"))).toBe(false);
        expect(b.list.problems()[0]?.why).toContain("another tree");
        expect(b.shown.join("\n")).toContain("luna: its index lists another tree");
        // Its record is still B's to pass on, as it arrived.
        expect(b.list.read("luna")).toEqual(a.list.read("luna")!);
        // The same check at the install: a tarball whose tree isn't the record's, though the index lists the record's hash.
        w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [{ ...swapped, hash: luna.hash }] }] });
        await b.list.apply("luna", { ...a.list.read("luna")!, rank: 7 }, DEV_A);
        console.log(`row: B refused a swapped tarball: ${b.list.problems().map((p) => p.why).join("; ")}`);
        expect(b.list.problems()[0]?.why).toContain("isn't the one the synced list names");
        expect(b.opened.registry.get("luna")).toBeUndefined();
      } finally {
        b.stop();
      }
    } finally {
      a.stop();
    }
  });

  test("switching off on A switches off on B; a child's switch too; the later write wins per record", async () => {
    const w = await world();
    const entries = tree("luna", {}, [{ path: "plugins/deck/moss.json", data: JSON.stringify({ manifest: 1, name: "Deck", version: "1.0.0" }) }]);
    const luna = await onIndex(w, "luna", entries);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha", DEV_A);
    const b = await w.open("Beta", DEV_B);
    try {
      await installOnA(w, a, "luna");
      expect(a.opened.registry.get("luna/deck")).toBeDefined();
      await a.m["plugin.setEnabled"]!({ id: "luna", enabled: false }, APP);
      await a.m["plugin.setEnabled"]!({ id: "luna/deck", enabled: false }, APP);
      await w.stream.flush();
      console.log(`row: after A's switches, B's luna enabled=${b.opened.registry.get("luna")!.enabled}, luna/deck enabled=${b.opened.registry.get("luna/deck")!.enabled}`);
      expect([b.opened.registry.get("luna")!.enabled, b.opened.registry.get("luna/deck")!.enabled]).toEqual([false, false]);
      // Switching B's on, after A's off, wins on A too (B's write is the later one).
      b.opened.registry.setSwitches("luna", { enabled: true });
      await w.stream.flush();
      console.log(`row: after B's later switch, A's luna enabled=${a.opened.registry.get("luna")!.enabled}`);
      expect([a.opened.registry.get("luna")!.enabled, b.opened.registry.get("luna")!.enabled]).toEqual([true, true]);
      // The switch is never an OK: B's luna still waits for its card.
      expect(b.opened.registry.get("luna")!.state).toBe("found");
    } finally {
      a.stop();
      b.stop();
    }
  });

  test("removing on A removes on B, and B keeps the plugin's data", async () => {
    const w = await world();
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha", DEV_A);
    const b = await w.open("Beta", DEV_B);
    try {
      await installOnA(w, a, "luna");
      mkdirSync(join(b.home, "plugin-data", "luna"), { recursive: true });
      writeFileSync(join(b.home, "plugin-data", "luna", "notes.txt"), "kept");
      await a.m["plugin.remove"]!({ id: "luna" }, APP);
      await w.stream.flush();
      const kept = existsSync(join(b.home, "plugin-data", ".removed", "luna")) ? readdirSync(join(b.home, "plugin-data", ".removed", "luna")) : [];
      console.log(`row: after A's removal, B holds luna=${b.opened.registry.get("luna") !== undefined}, folder=${existsSync(join(b.home, "plugins", "luna"))}, data kept=${kept.length === 1 && existsSync(join(b.home, "plugin-data", ".removed", "luna", kept[0]!, "notes.txt"))}`);
      expect(b.opened.registry.get("luna")).toBeUndefined();
      expect(existsSync(join(b.home, "plugins", "luna"))).toBe(false);
      expect(kept.length).toBe(1);
      expect(existsSync(join(b.home, "plugin-data", ".removed", "luna", kept[0]!, "notes.txt"))).toBe(true);
      expect([a.list.read("luna"), b.list.read("luna")]).toEqual([undefined, undefined]);
    } finally {
      a.stop();
      b.stop();
    }
  });

  test("plugin.setScope is served for the user only, read as the plugin's scope, and synced; null goes back to the manifest's", async () => {
    const w = await world();
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha", DEV_A);
    const b = await w.open("Beta", DEV_B);
    try {
      await installOnA(w, a, "luna");
      const bot = await Promise.resolve(a.m["plugin.setScope"]!({ id: "luna", scope: "agents" }, BOT)).then(() => "applied", (e: Error) => e.message);
      console.log(`row: setScope from a bot's session: ${bot}`);
      expect(bot).not.toBe("applied");
      expect(await a.m["plugin.setScope"]!({ id: "luna", scope: "agents" }, APP)).toEqual({ applied: true });
      await w.stream.flush();
      console.log(`row: scope after setScope on A: A=${a.opened.registry.get("luna")!.scope}, B=${b.opened.registry.get("luna")!.scope}`);
      expect([a.opened.registry.get("luna")!.scope, b.opened.registry.get("luna")!.scope]).toEqual(["agents", "agents"]);
      await a.m["plugin.setScope"]!({ id: "luna", scope: null }, APP);
      await w.stream.flush();
      expect([a.opened.registry.get("luna")!.scope, b.opened.registry.get("luna")!.scope]).toEqual(["both", "both"]);
    } finally {
      a.stop();
      b.stop();
    }
  });

  test("plugin.setComputers is served for the user only and synced; B ticks its server only once B's own OK is given", async () => {
    const w = await world();
    const server = { mcpServers: { cards: { type: "stdio", command: "bin/run.sh" } } };
    const luna = await onIndex(w, "luna", tree("luna", { contributes: server, engines: { moss: `^${PLUGIN_API_VERSION}` } }, [{ path: "bin/run.sh", data: "#!/bin/sh\necho hi\n", mode: 0o755 }]));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha", DEV_A);
    const b = await w.open("Beta", DEV_B);
    try {
      const hash = await installOnA(w, a, "luna");
      const bot = await Promise.resolve(a.m["plugin.setComputers"]!({ id: "luna", target: "cards", computers: ["Beta"] }, BOT)).then(() => "applied", (e: Error) => e.message);
      expect(bot).not.toBe("applied");
      const wrong = await Promise.resolve(a.m["plugin.setComputers"]!({ id: "luna", target: "nope", computers: ["Beta"] }, APP)).then(() => "applied", (e: Error) => e.message);
      const stranger = await Promise.resolve(a.m["plugin.setComputers"]!({ id: "luna", target: "cards", computers: ["Gamma"] }, APP)).then(() => "applied", (e: Error) => e.message);
      console.log(`row: setComputers refused: from a bot "${bot}"; an unknown server "${wrong}"; an unknown computer "${stranger}"`);
      expect(wrong).toContain("no local server");
      expect(stranger).toContain("not one of your computers");
      // Only Beta: Alpha unticks it, Beta waits for its own OK before it ticks.
      expect(await a.m["plugin.setComputers"]!({ id: "luna", target: "cards", computers: ["Beta"] }, APP)).toEqual({ applied: true });
      await w.stream.flush();
      const detail = (await b.m["plugin.get"]!({ id: "luna" }, APP)) as { plugin: { computers?: unknown } };
      console.log(`row: computers on B ${JSON.stringify(detail.plugin.computers)}; ticks before B's OK: A=${JSON.stringify([...a.ticks])} B=${JSON.stringify([...b.ticks])}`);
      expect(detail.plugin.computers).toEqual({ cards: ["Beta"] });
      expect(a.ticks.get("luna-cards")).toBe(false);
      expect(b.ticks.has("luna-cards")).toBe(false);
      await b.opened.registry.approve("luna", hash);
      await w.stream.flush();
      console.log(`row: ticks after B's OK: B=${JSON.stringify([...b.ticks])}`);
      expect(b.ticks.get("luna-cards")).toBe(true);
      // Mirror: every computer.
      await a.m["plugin.setComputers"]!({ id: "luna", target: "cards", computers: ["Alpha", "Beta"] }, APP);
      await w.stream.flush();
      expect([a.ticks.get("luna-cards"), b.ticks.get("luna-cards")]).toEqual([true, true]);
    } finally {
      a.stop();
      b.stop();
    }
  });

  test("development folders and pins never sync", async () => {
    const w = await world();
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha", DEV_A);
    const b = await w.open("Beta", DEV_B);
    try {
      await installOnA(w, a, "luna");
      const before = canonicalJson(a.list.read("luna"));
      await a.m["plugin.pin"]!({ id: "luna", pinned: true }, APP);
      a.list.refreshLocal();
      await w.stream.flush();
      console.log(`row: pinned on A=${a.opened.indexes!.isPinned("luna")}, on B=${b.opened.indexes!.isPinned("luna")}, record unchanged=${canonicalJson(a.list.read("luna")) === before}`);
      expect(canonicalJson(a.list.read("luna"))).toBe(before);
      expect(b.opened.indexes!.isPinned("luna")).toBe(false);
      // A development folder on A: held by A's registry, never in the list.
      a.opened.registry.put({ id: "sketch", manifest: { manifest: 1, id: "sketch", name: "Sketch", version: "0.1.0" } as never, source: "dev", dev: true, approved: true, folder: join(a.home, "dev", "sketch") });
      await w.stream.flush();
      console.log(`row: dev folder held on A=${a.opened.registry.get("sketch") !== undefined}, in A's list=${a.list.list().includes("sketch")}, on B=${b.opened.registry.get("sketch") !== undefined}`);
      expect(a.list.list()).not.toContain("sketch");
      expect(b.list.read("sketch")).toBeUndefined();
    } finally {
      a.stop();
      b.stop();
    }
  });

  test("the list's order is the records' ranks, the same on each computer", async () => {
    const w = await world();
    const one = await onIndex(w, "one", tree("one"));
    const two = await onIndex(w, "two", tree("two"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "one", versions: [one] }, { id: "two", versions: [two] }] });
    const a = await w.open("Alpha", DEV_A);
    const b = await w.open("Beta", DEV_B);
    try {
      await installOnA(w, a, "one");
      await installOnA(w, a, "two");
      const tops = (c: Computer) => c.opened.registry.list().filter((r) => r.parent === undefined && (r.id === "one" || r.id === "two")).map((r) => r.id);
      expect([tops(a), tops(b)]).toEqual([["one", "two"], ["one", "two"]]);
      // Another computer's record moves "one" after "two": both computers order it so.
      const v: SyncedPlugin = { ...a.list.read("one")!, rank: a.list.read("two")!.rank + 1 };
      await a.list.apply("one", v, DEV_B);
      await b.list.apply("one", v, DEV_A);
      console.log(`row: order on A ${tops(a).join(",")}; on B ${tops(b).join(",")}`);
      expect(tops(a)).toEqual(["two", "one"]);
      expect(tops(b)).toEqual(["two", "one"]);
    } finally {
      a.stop();
      b.stop();
    }
  });

  test("a local plugin is copied from the computer that holds it, checked against the record's tree hash", async () => {
    const w = await world();
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const a = await w.open("Alpha", DEV_A);
    const b = await w.open("Beta", DEV_B);
    try {
      // A hand-made plugin on A, installed from a folder.
      const src = join(temp("moss-src-"), "hand");
      mkdirSync(join(src, "skills", "tarot"), { recursive: true });
      writeFileSync(join(src, "moss.json"), MANIFEST("hand"));
      writeFileSync(join(src, "skills", "tarot", "SKILL.md"), "---\nname: tarot\ndescription: Reads cards\n---\nShuffle.\n");
      const r = (await a.m["plugin.install"]!({ source: { from: "folder", path: src } }, APP)) as { treeHash: string };
      await a.opened.registry.approve("hand", r.treeHash);
      await w.stream.flush();
      // Without a copier B waits, and says why.
      console.log(`row: B without a copier: ${b.list.problems().map((p) => p.why).join("; ")}`);
      expect(b.list.problems()[0]?.why).toContain("local plugin");
      // A copier over a stand-in of the folder tree, reading A's plugins folder.
      const fsTree = {
        list: async (path: string) => {
          const real = join(a.home, "plugins", path.split("/plugins/")[1]!);
          return readdirSync(real, { withFileTypes: true }).map((d) => ({ path: `${path}/${d.name}`, type: d.isDirectory() ? "dir" : "file", size: d.isDirectory() ? 0 : Bun.file(join(real, d.name)).size, modifiedAt: 0, executable: false })) as never;
        },
        readPart: async (path: string) => ({ encoding: "base64" as const, data: Buffer.from(await Bun.file(join(a.home, "plugins", path.split("/plugins/")[1]!)).arrayBuffer()).toString("base64") }),
      };
      const copier = treeCopier({ tree: fsTree as never, as: { kind: "core" } as never, computerOf: (d) => (d === DEV_A ? "Alpha" : undefined) });
      const list = new SyncedPluginList({ registry: b.opened.registry, folders: b.opened.folders, store: b.opened.store, home: b.home, self: () => ({ device: DEV_B, name: "Beta" }), copyFrom: copier });
      await list.apply("hand", a.list.read("hand"), DEV_A);
      const onB = b.opened.registry.get("hand");
      console.log(`row: B copied hand: tree ${onB?.treeHash}, state ${onB?.state}`);
      expect([onB?.treeHash, onB?.state]).toEqual([r.treeHash, "found"]);
    } finally {
      a.stop();
      b.stop();
    }
  });
});
