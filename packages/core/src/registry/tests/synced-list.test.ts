// The synced plugin list (spec §8.5 "Installed plugins", §9.1) on the real signed record stream over the in-memory link
// network: two computers, each with its own MOSS home and plugin registry. A plugin installed on one computer installs on
// the other at the same tree and waits there for that computer's own OK; switches, scopes, computers, order and removals
// follow; a local plugin is copied over the link; a phone and a browser get nothing.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import type { DeviceKind } from "@waifucave/moss-protocol";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { makeLinkCluster, recordFor, type ClusterDevice } from "../../links/testing";
import { pluginRegistryMethods, removeForSync } from "../../plugin-host/registry-methods";
import { startPluginListSync, type PluginListSync } from "../../sync/plugins";
import { PLUGIN_COPY_LINK } from "../../sync/plugin-copy";
import { openPluginRegistry, type OpenedRegistry } from "../open";
import { validatePluginFolder } from "../validate";
import type { IndexFetch } from "../indexes/client";
import { unpackTarGz } from "../indexes/unpack";
import { canonicalJson, type SyncedPlugin } from "../synced-list";
import { tgz, type TarEntry } from "../indexes/tests/tar-fixture";

setDefaultTimeout(30_000);
const clock = new SystemClock();
const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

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

async function waitFor(what: string, cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

interface Computer {
  name: string;
  d: ClusterDevice;
  home: string;
  opened: OpenedRegistry;
  m: ReturnType<typeof pluginRegistryMethods>;
  sync: PluginListSync;
  ticks: Map<string, boolean>;
  notices: string[];
  stop(): void;
}

/** Computers on one in-memory link network, paired with each other; `others` (a phone, a browser) paired with each. */
async function world(names: string[], others: { name: string; kind: DeviceKind }[] = []) {
  const c = await makeLinkCluster([...names, ...others.map((o) => o.name)], { clock, pairAll: false });
  stops.push(() => c.close());
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) await c.pair(names[i]!, names[j]!);
  for (const o of others) {
    const od = c.devices.get(o.name)!;
    for (const n of names) {
      const nd = c.devices.get(n)!;
      await nd.registry.add({ ...recordFor(od.key, o.name), kind: o.kind, runsCore: false, computer: undefined } as never, { via: "terminal" });
      await od.registry.add(recordFor(nd.key, n), { via: "terminal" });
    }
  }
  const files = new Map<string, Uint8Array>();
  const fetch: IndexFetch = async (url, max) => {
    const b = files.get(url);
    if (b === undefined) throw new Error("it answered 404");
    if (b.byteLength > max) throw new Error("too large");
    return b;
  };
  const publish = (url: string, value: unknown) => void files.set(url, new TextEncoder().encode(JSON.stringify(value)));
  // The shared clock: every reading later than the last.
  let t = Date.UTC(2026, 11, 10, 12);
  const now = () => (t += 1_000);
  const computers = new Map<string, Computer>();
  const open = async (name: string, home = temp(`moss-sync-${name}-`)): Promise<Computer> => {
    const d = c.devices.get(name)!;
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const secrets = new MemorySecretStore();
    const opened = await openPluginRegistry({
      mossHome: home, os: "macos", broker, secrets, unsigned: false, settleMs: 50,
      indexes: { cacheDir: join(home, "plugins-state", "index-cache"), fetch },
    });
    if (!opened.indexes!.urls().includes(INDEX)) opened.indexes!.add(INDEX);
    await opened.indexes!.refresh();
    const ticks = new Map<string, boolean>();
    const notices: string[] = [];
    let sync: PluginListSync | undefined;
    const removal = { opened, home, host: {}, indexes: opened.indexes!, updater: opened.updater!, onRemoved: (id: string) => sync?.removed(id) };
    sync = await startPluginListSync({
      opened, home, os: "macos", self: d.id, key: d.key, name: () => name, secrets, transport: d.transport, devices: d.registry, now,
      remove: (id) => removeForSync(removal, id),
      ticks: { set: (server, on) => void ticks.set(server, on) },
      notices: { add: (n) => void notices.push(`${n.kind}: ${n.text}`) },
    });
    const m = pluginRegistryMethods({
      opened, host: { restart: async () => {} }, home, indexes: opened.indexes!, updater: opened.updater!,
      pluginList: sync.list, computerNames: () => names, onRemoved: (id) => sync!.removed(id),
    });
    const me: Computer = { name, d, home, opened, m, sync, ticks, notices, stop: () => { sync!.stop(); opened.close(); } };
    computers.set(name, me);
    stops.push(() => me.stop());
    return me;
  };
  /** Links two computers: each pulls what the other holds. */
  const link = async (a: Computer, b: Computer) => {
    await a.d.transport.connect(b.d.id);
    await a.sync.stream.catchUpFrom(b.d.id);
    await b.sync.stream.catchUpFrom(a.d.id);
  };
  return { c, files, publish, open, link };
}

type World = Awaited<ReturnType<typeof world>>;

async function onIndex(w: World, id: string, entries: TarEntry[]) {
  const hash = await hashOf(entries);
  const url = `https://plugins.example.test/${id}-${hash.slice(7, 15)}.tar.gz`;
  w.files.set(url, tgz(entries));
  return { hash, url, version: "1.0.0" };
}

async function installOn(a: Computer, id: string): Promise<string> {
  const r = (await a.m["plugin.install"]!({ source: { from: "index", id } }, APP)) as { treeHash: string };
  await a.opened.registry.approve(id, r.treeHash);
  return r.treeHash;
}

/** A and B, linked, with luna on the index. */
async function twoWithLuna(entries = tree("luna")) {
  const w = await world(["Alpha", "Beta"]);
  const luna = await onIndex(w, "luna", entries);
  w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
  const a = await w.open("Alpha");
  const b = await w.open("Beta");
  await w.link(a, b);
  return { w, a, b, luna };
}

describe("the synced plugin list on the record stream", () => {
  test("a plugin installed from an index on A installs on B at the same tree hash, and waits there for B's own OK", async () => {
    const { w, a, b } = await twoWithLuna();
    const hash = await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined && b.opened.registry.okCards().length > 0);
    expect(canonicalJson(a.sync.list.read("luna"))).not.toContain("okHash");
    const onB = b.opened.registry.get("luna")!;
    console.log(`row: B holds luna at ${onB.treeHash}, state ${onB.state}, okHash ${onB.okHash ?? "none"}, card waiting ${b.opened.registry.okCards().some((c) => c.id === "luna")}, written by A=${b.sync.stream.meta("luna")?.by === a.d.id}`);
    expect([onB.treeHash, onB.state, onB.okHash, onB.provenance.index]).toEqual([hash, "found", undefined, { url: INDEX, version: "1.0.0" }]);
    expect(b.opened.registry.okCards().map((c) => [c.id, c.treeHash])).toEqual([["luna", hash]]);
    expect(b.opened.store.load().plugins.luna?.okHash).toBeUndefined();
    // B starts again: still waiting for its OK.
    b.stop();
    const b2 = await w.open("Beta", b.home);
    console.log(`row: after B's restart, luna is ${b2.opened.registry.get("luna")?.state}`);
    expect(b2.opened.registry.get("luna")!.state).toBe("found");
  });

  test("from npm too: installed on B from the package, pinned to A's tree hash", async () => {
    const w = await world(["Alpha", "Beta"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const tar = tgz(tree("nova").map((e) => ({ ...e, path: `package/${e.path}` })));
    w.files.set("https://registry.example.test/nova.tgz", tar);
    const integrity = `sha512-${createHash("sha512").update(tar).digest("base64")}`;
    w.publish("https://registry.npmjs.org/nova-plugin", { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { dist: { tarball: "https://registry.example.test/nova.tgz", integrity } } } });
    const a = await w.open("Alpha");
    const b = await w.open("Beta");
    await w.link(a, b);
    const r = (await a.m["plugin.install"]!({ source: { from: "npm", name: "nova-plugin" } }, APP)) as { treeHash: string };
    await waitFor("nova on B", () => b.opened.registry.get("nova") !== undefined);
    const onB = b.opened.registry.get("nova")!;
    console.log(`row: B holds nova from npm at ${onB.treeHash}, state ${onB.state}`);
    expect([onB.treeHash, onB.state, onB.provenance.npm]).toEqual([r.treeHash, "found", { name: "nova-plugin", version: "1.0.0" }]);
  });

  test("a tree hash that doesn't match is refused on B: nothing installed, and an engine notice says why", async () => {
    const w = await world(["Alpha", "Beta"]);
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha");
    await installOn(a, "luna");
    // The index now serves another tree under the same version; B joins after.
    const swapped = await onIndex(w, "luna", tree("luna", {}, [{ path: "bin/run.sh", data: "#!/bin/sh\necho changed\n", mode: 0o755 }]));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [swapped] }] });
    const b = await w.open("Beta");
    await w.link(a, b);
    await waitFor("B's refusal", () => b.sync.list.problems().length > 0);
    console.log(`row: B refused luna; notice: ${b.notices.join(" | ")}`);
    expect(b.opened.registry.get("luna")).toBeUndefined();
    expect(existsSync(join(b.home, "plugins", "luna"))).toBe(false);
    expect(b.sync.list.problems()[0]?.why).toContain("another tree");
    expect(b.notices.join("\n")).toContain("plugin-sync: The plugin luna from your other computer wasn't added here: its index lists another tree");
    // Its record is still B's to pass on, as it arrived.
    expect(b.sync.list.read("luna")).toEqual(a.sync.list.read("luna")!);
  });

  test("switching off on A switches off on B, a child's switch too; B's later switch wins on A", async () => {
    const { a, b } = await twoWithLuna(tree("luna", {}, [{ path: "plugins/deck/moss.json", data: JSON.stringify({ manifest: 1, name: "Deck", version: "1.0.0" }) }]));
    await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna/deck") !== undefined);
    await a.m["plugin.setEnabled"]!({ id: "luna", enabled: false }, APP);
    await a.m["plugin.setEnabled"]!({ id: "luna/deck", enabled: false }, APP);
    await waitFor("B switched off", () => b.opened.registry.get("luna")!.enabled === false && b.opened.registry.get("luna/deck")!.enabled === false);
    console.log(`row: after A's switches, B's luna enabled=${b.opened.registry.get("luna")!.enabled}, luna/deck enabled=${b.opened.registry.get("luna/deck")!.enabled}`);
    const offAt = b.sync.stream.meta("luna")!.ts;
    b.opened.registry.setSwitches("luna", { enabled: true });
    await waitFor("A switched on", () => a.opened.registry.get("luna")!.enabled === true);
    const meta = a.sync.stream.meta("luna")!;
    console.log(`row: B's later switch won on A: A's luna enabled=${a.opened.registry.get("luna")!.enabled}, by B=${meta.by === b.d.id}, later=${meta.ts > offAt}`);
    expect([meta.by, meta.ts > offAt]).toEqual([b.d.id, true]);
    // A switch is never an OK: B's luna still waits for its card.
    expect(b.opened.registry.get("luna")!.state).toBe("found");
  });

  test("removing on A removes on B, and B keeps the plugin's data", async () => {
    const { a, b } = await twoWithLuna();
    await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    mkdirSync(join(b.home, "plugin-data", "luna"), { recursive: true });
    writeFileSync(join(b.home, "plugin-data", "luna", "notes.txt"), "kept");
    await a.m["plugin.remove"]!({ id: "luna" }, APP);
    await waitFor("luna gone from B", () => b.opened.registry.get("luna") === undefined);
    const kept = readdirSync(join(b.home, "plugin-data", ".removed", "luna"));
    console.log(`row: after A's removal, B holds luna=${b.opened.registry.get("luna") !== undefined}, folder=${existsSync(join(b.home, "plugins", "luna"))}, data kept=${existsSync(join(b.home, "plugin-data", ".removed", "luna", kept[0]!, "notes.txt"))}, tombstone on B=${b.sync.stream.meta("luna")?.deleted}`);
    expect(existsSync(join(b.home, "plugins", "luna"))).toBe(false);
    expect(existsSync(join(b.home, "plugin-data", ".removed", "luna", kept[0]!, "notes.txt"))).toBe(true);
    expect([a.sync.list.read("luna"), b.sync.list.read("luna"), b.sync.stream.meta("luna")?.deleted]).toEqual([undefined, undefined, true]);
  });

  test("plugin.setScope is served for the user only, read as the plugin's scope, and synced; null goes back to the manifest's", async () => {
    const { a, b } = await twoWithLuna();
    await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    const bot = await Promise.resolve(a.m["plugin.setScope"]!({ id: "luna", scope: "agents" }, BOT)).then(() => "applied", (e: Error) => e.message);
    console.log(`row: setScope from a bot's session: ${bot}`);
    expect(bot).not.toBe("applied");
    expect(await a.m["plugin.setScope"]!({ id: "luna", scope: "agents" }, APP)).toEqual({ applied: true });
    await waitFor("scope on B", () => b.opened.registry.get("luna")!.scope === "agents");
    console.log(`row: scope after setScope on A: A=${a.opened.registry.get("luna")!.scope}, B=${b.opened.registry.get("luna")!.scope}`);
    await a.m["plugin.setScope"]!({ id: "luna", scope: null }, APP);
    await waitFor("scope back on B", () => b.opened.registry.get("luna")!.scope === "both");
  });

  test("plugin.setComputers is served for the user only and synced; B ticks its server only once B's own OK is given", async () => {
    const server = { mcpServers: { cards: { type: "stdio", command: "bin/run.sh" } } };
    const { a, b } = await twoWithLuna(tree("luna", { contributes: server, engines: { moss: `^${PLUGIN_API_VERSION}` } }, [{ path: "bin/run.sh", data: "#!/bin/sh\necho hi\n", mode: 0o755 }]));
    const hash = await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    const refused = async (p: unknown, ctx: never) => Promise.resolve(a.m["plugin.setComputers"]!(p, ctx)).then(() => "applied", (e: Error) => e.message);
    const bot = await refused({ id: "luna", target: "cards", computers: ["Beta"] }, BOT);
    const wrong = await refused({ id: "luna", target: "nope", computers: ["Beta"] }, APP);
    const stranger = await refused({ id: "luna", target: "cards", computers: ["Gamma"] }, APP);
    console.log(`row: setComputers refused: from a bot "${bot}"; an unknown server "${wrong}"; an unknown computer "${stranger}"`);
    expect([bot === "applied", wrong, stranger]).toEqual([false, expect.stringContaining("no local server"), expect.stringContaining("not one of your computers")]);
    expect(await a.m["plugin.setComputers"]!({ id: "luna", target: "cards", computers: ["Beta"] }, APP)).toEqual({ applied: true });
    await waitFor("computers on B", () => b.sync.list.computersOf("luna") !== undefined);
    const detail = (await b.m["plugin.get"]!({ id: "luna" }, APP)) as { plugin: { computers?: unknown } };
    console.log(`row: computers on B ${JSON.stringify(detail.plugin.computers)}; ticks before B's OK: A=${JSON.stringify([...a.ticks])} B=${JSON.stringify([...b.ticks])}`);
    expect(detail.plugin.computers).toEqual({ cards: ["Beta"] });
    expect([a.ticks.get("luna-cards"), b.ticks.has("luna-cards")]).toEqual([false, false]);
    await b.opened.registry.approve("luna", hash);
    await waitFor("B ticks", () => b.ticks.get("luna-cards") === true);
    console.log(`row: ticks after B's OK: B=${JSON.stringify([...b.ticks])}`);
    // Mirror: every computer.
    await a.m["plugin.setComputers"]!({ id: "luna", target: "cards", computers: ["Alpha", "Beta"] }, APP);
    await waitFor("both tick", () => a.ticks.get("luna-cards") === true && b.ticks.get("luna-cards") === true);
  });

  test("development folders and pins never sync", async () => {
    const { a, b } = await twoWithLuna();
    await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    const before = a.sync.stream.meta("luna")!;
    await a.m["plugin.pin"]!({ id: "luna", pinned: true }, APP);
    a.sync.list.refreshLocal();
    await a.sync.stream.scan();
    a.opened.registry.put({ id: "sketch", manifest: { manifest: 1, id: "sketch", name: "Sketch", version: "0.1.0" } as never, source: "dev", dev: true, approved: true, folder: join(a.home, "dev", "sketch") });
    await a.sync.stream.scan();
    await Bun.sleep(100);
    console.log(`row: pinned on A=${a.opened.indexes!.isPinned("luna")}, on B=${b.opened.indexes!.isPinned("luna")}, no new version=${a.sync.stream.meta("luna")!.ts === before.ts}; dev folder held on A=${a.opened.registry.get("sketch") !== undefined}, in the stream=${a.sync.stream.ids().includes("sketch")}, on B=${b.opened.registry.get("sketch") !== undefined}`);
    expect(a.sync.stream.meta("luna")!.ts).toBe(before.ts);
    expect(b.opened.indexes!.isPinned("luna")).toBe(false);
    expect(a.sync.stream.ids()).not.toContain("sketch");
    expect(b.opened.registry.get("sketch")).toBeUndefined();
  });

  test("a phone and a browser get nothing: no heads, their pull is refused, and so is a plugin copy", async () => {
    const w = await world(["Alpha", "Beta"], [{ name: "Phone", kind: "phone" }, { name: "Browser", kind: "browser" }]);
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha");
    const hash = await installOn(a, "luna");
    await waitFor("luna in A's stream", () => a.sync.stream.meta("luna") !== undefined);
    for (const n of ["Phone", "Browser"]) {
      const link = await w.c.devices.get(n)!.transport.connect(a.d.id);
      const heads = await link.request("sync.heads", { prefixes: ["plugins:"] });
      const pull = await link.request("sync.pull", { stream: "plugins:all" }).then(() => "answered", (e: Error) => e.message);
      const copy = await link.request(PLUGIN_COPY_LINK.files, { id: "luna", treeHash: hash }).then(() => "answered", (e: Error) => e.message);
      console.log(`row: ${n}: heads ${JSON.stringify(heads)}; pull "${pull}"; copy "${copy}"`);
      expect(heads).toEqual({ heads: {} });
      expect(pull).toContain("only a paired computer syncs");
      expect(copy).toContain("only a paired computer copies a plugin");
    }
  });

  test("a hand-made plugin is copied A→B over the link, its tree hash checked; it waits for B's OK", async () => {
    const w = await world(["Alpha", "Beta"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const a = await w.open("Alpha");
    const b = await w.open("Beta");
    await w.link(a, b);
    const src = join(temp("moss-src-"), "hand");
    mkdirSync(join(src, "skills", "tarot"), { recursive: true });
    mkdirSync(join(src, "bin"), { recursive: true });
    writeFileSync(join(src, "moss.json"), MANIFEST("hand"));
    writeFileSync(join(src, "skills", "tarot", "SKILL.md"), "---\nname: tarot\ndescription: Reads cards\n---\nShuffle.\n");
    writeFileSync(join(src, "bin", "big.dat"), Buffer.alloc(1_300_000, 7));
    const r = (await a.m["plugin.install"]!({ source: { from: "folder", path: src } }, APP)) as { treeHash: string };
    await a.opened.registry.approve("hand", r.treeHash);
    await waitFor("hand on B", () => b.opened.registry.get("hand") !== undefined);
    const onB = b.opened.registry.get("hand")!;
    console.log(`row: B copied hand over the link: tree ${onB.treeHash} (A's ${r.treeHash}), state ${onB.state}, source ${onB.source}`);
    expect([onB.treeHash, onB.state]).toEqual([r.treeHash, "found"]);
  });

  test("the list's order follows the records' ranks, the same on each computer", async () => {
    const w = await world(["Alpha", "Beta"]);
    const one = await onIndex(w, "one", tree("one"));
    const two = await onIndex(w, "two", tree("two"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "one", versions: [one] }, { id: "two", versions: [two] }] });
    const a = await w.open("Alpha");
    const b = await w.open("Beta");
    await w.link(a, b);
    await installOn(a, "one");
    await installOn(a, "two");
    await waitFor("both on B", () => b.opened.registry.get("one") !== undefined && b.opened.registry.get("two") !== undefined);
    const tops = (c: Computer) => c.opened.registry.list().filter((r) => r.parent === undefined && (r.id === "one" || r.id === "two")).map((r) => r.id);
    expect([tops(a), tops(b)]).toEqual([["one", "two"], ["one", "two"]]);
    // A record that ranks "one" after "two" (as another computer's write would): applied on each computer.
    const v: SyncedPlugin = { ...a.sync.list.read("one")!, rank: a.sync.list.read("two")!.rank + 1 };
    a.sync.list.apply("one", v, { writer: b.d.id, via: b.d.id });
    b.sync.list.apply("one", v, { writer: a.d.id, via: a.d.id });
    await a.sync.list.settled();
    await b.sync.list.settled();
    console.log(`row: order on A ${tops(a).join(",")}; on B ${tops(b).join(",")}`);
    expect([tops(a), tops(b)]).toEqual([["two", "one"], ["two", "one"]]);
  });
});
