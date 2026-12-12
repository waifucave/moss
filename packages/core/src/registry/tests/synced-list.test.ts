// The synced plugin list (spec §8.5 "Installed plugins", §9.1) on the real signed record stream over the in-memory link
// network: two computers, each with its own MOSS home and plugin registry. A plugin installed on one computer installs on
// the other at the same tree and waits there for that computer's own OK; switches, scopes, computers, order and removals
// follow; a local plugin is copied over the link; a phone and a browser get nothing.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import type { DeviceKind } from "@waifucave/moss-protocol";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { makeLinkCluster, recordFor, type ClusterDevice } from "../../links/testing";
import { pluginRegistryMethods, removeForSync } from "../../plugin-host/registry-methods";
import { computerDeviceOf, startPluginListSync, syncComputerNames, type PluginListSync } from "../../sync/plugins";
import { PLUGIN_COPY_LINK } from "../../sync/plugin-copy";
import { OLD_PLUGIN_MANIFEST } from "../../old-names";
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
  secrets: MemorySecretStore;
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
  // Each computer's secret store, kept across its restarts (the registry's signing key and the stream's digest key).
  const secretsOf = new Map<string, MemorySecretStore>();
  /** `background`: started as the daemon starts it (its first look not waited for). */
  const open = async (name: string, home = temp(`moss-sync-${name}-`), o: { background?: boolean } = {}): Promise<Computer> => {
    const d = c.devices.get(name)!;
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const secrets = secretsOf.get(name) ?? new MemorySecretStore();
    secretsOf.set(name, secrets);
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
      ...(o.background ? { firstScanInBackground: true } : {}),
      remove: (id) => removeForSync(removal, id),
      ticks: { set: (server, on) => void ticks.set(server, on) },
      notices: { add: (n) => void notices.push(`${n.kind}: ${n.text}`) }, conflictBurstMs: 100,
    });
    const m = pluginRegistryMethods({
      opened, host: { restart: async () => {} }, home, indexes: opened.indexes!, updater: opened.updater!,
      pluginList: sync.list, computerNames: () => names, onRemoved: (id) => sync!.removed(id),
      deviceOfComputer: (n) => computerDeviceOf(d.registry.list(), n),
    });
    const me: Computer = { name, d, home, opened, m, sync, ticks, notices, secrets, stop: () => { sync!.stop(); opened.close(); } };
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

/** Installs `id` from the index on `a`; `ok` (the default) gives the person's OK there too. */
async function installOn(a: Computer, id: string, ok = true): Promise<string> {
  const r = (await a.m["plugin.install"]!({ source: { from: "index", id } }, APP)) as { treeHash: string };
  if (ok) await a.opened.registry.approve(id, r.treeHash);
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
    const hash = await installOn(a, "luna", false);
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
    await installOn(a, "luna", false);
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
    const hash = await installOn(a, "luna", false);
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
    // Not OK'd on A: the plugin waits for B's own OK (an OK given on A is carried; see the carried-OK rows).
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

/** Edits a file of an installed plugin on one computer and reads its folder again: its tree moves on. */
async function editTree(c: Computer, id: string, text: string): Promise<string> {
  writeFileSync(join(c.home, "plugins", id, "skills", "tarot", "SKILL.md"), `---\nname: tarot\ndescription: Reads cards\n---\n${text}\n`);
  await c.opened.folders.refresh(join(c.home, "plugins", id));
  return c.opened.registry.get(id)!.treeHash!;
}

describe("a newer tree from another computer is held back, never overwritten", () => {
  test("held on B; B's switch while held reaches A under A's tree; a restart of B doesn't flip it back; B updating settles it", async () => {
    const { w, a, b } = await twoWithLuna();
    const t1 = await installOn(a, "luna", false);
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    const t2 = await editTree(a, "luna", "Shuffle twice.");
    expect(t2).not.toBe(t1);
    await waitFor("B holds T2 back", () => b.sync.list.problems().some((p) => p.id === "luna"));
    console.log(`row: held on B: B's tree ${b.opened.registry.get("luna")!.treeHash === t1 ? "T1" : "?"}, B's record ${b.sync.list.read("luna")!.treeHash === t2 ? "T2" : "?"}; ${b.sync.list.problems()[0]!.why}`);
    expect([b.opened.registry.get("luna")!.treeHash, b.sync.list.read("luna")!.treeHash]).toEqual([t1, t2]);
    expect(b.sync.list.problems()[0]!.why).toContain("Update it here from Plugins › Updates");
    // B's switch while held: it reaches A, under T2.
    b.opened.registry.setSwitches("luna", { enabled: false });
    await waitFor("A switched off", () => a.opened.registry.get("luna")!.enabled === false);
    console.log(`row: B's switch while held reached A: A's luna enabled=${a.opened.registry.get("luna")!.enabled}, A's record tree ${a.sync.list.read("luna")!.treeHash === t2 ? "T2" : "T1"}, A's own tree ${a.opened.registry.get("luna")!.treeHash === t2 ? "T2" : "T1"}`);
    expect([a.sync.list.read("luna")!.treeHash, a.opened.registry.get("luna")!.treeHash]).toEqual([t2, t2]);
    // B starts again while held: nothing of T1 goes out.
    const before = a.sync.stream.meta("luna")!;
    b.stop();
    const b2 = await w.open("Beta", b.home);
    await w.link(a, b2);
    await Bun.sleep(200);
    const after = a.sync.stream.meta("luna")!;
    console.log(`row: after B's restart while held: A's record tree ${a.sync.list.read("luna")!.treeHash === t2 ? "T2" : "T1"}, new version on A=${after.ts !== before.ts}, B still held=${b2.sync.list.read("luna")!.treeHash === t2 && b2.opened.registry.get("luna")!.treeHash === t1}`);
    expect([a.sync.list.read("luna")!.treeHash, after.ts, b2.sync.list.read("luna")!.treeHash]).toEqual([t2, before.ts, t2]);
    // B updates to T2 (the same edit): the record applies again, and nothing is held.
    const bt = await editTree(b2, "luna", "Shuffle twice.");
    expect(bt).toBe(t2);
    await waitFor("B settled", () => b2.sync.list.problems().length === 0);
    await b2.sync.list.settled();
    console.log(`row: B updated to T2: held=${b2.sync.list.problems().length > 0}, A's record tree ${a.sync.list.read("luna")!.treeHash === t2 ? "T2" : "T1"}, B's luna enabled=${b2.opened.registry.get("luna")!.enabled}`);
    expect([a.sync.list.read("luna")!.treeHash, b2.sync.list.read("luna")!.treeHash, b2.opened.registry.get("luna")!.enabled]).toEqual([t2, t2, false]);
  });
});

describe("a clash on the plugin list", () => {
  const apartWithLuna = async () => {
    const w = await world(["Alpha", "Beta"]);
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha");
    const b = await w.open("Beta");
    // Each computer installs it on its own before they meet, then switches it its own way (B's change is the later).
    await installOn(a, "luna");
    await installOn(b, "luna");
    return { w, a, b };
  };

  test("a plugin's switch changed on both computers while apart tells the person, naming the kept computer", async () => {
    const { w, a, b } = await apartWithLuna();
    a.opened.registry.setSwitches("luna", { enabled: false });
    await a.sync.stream.changed("luna");
    b.opened.registry.setSwitches("luna", { appParts: false });
    await b.sync.stream.changed("luna");
    await w.link(a, b);
    await waitFor("a notice", () => [...a.notices, ...b.notices].some((n) => n.startsWith("plugin-sync-conflict:")));
    await Bun.sleep(300);
    const winner = a.sync.stream.meta("luna")!.by;
    const [kept, dropped] = winner === b.d.id ? [b.name, a.name] : [a.name, b.name];
    const name = a.opened.registry.get("luna")!.manifest?.name;
    const text = `plugin-sync-conflict: Your ${name} in your plugin list was changed on ${kept} and ${dropped} at about the same time; the one from ${kept} is kept.`;
    console.log(`row: ${a.notices.join(" | ")}`);
    expect(a.notices.filter((n) => n.startsWith("plugin-sync-conflict:"))).toEqual([text]);
  });

  test("a change made on one computer only tells nothing", async () => {
    const { a, b } = await twoWithLuna();
    await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    a.opened.registry.setSwitches("luna", { enabled: false });
    await waitFor("B switched off", () => b.opened.registry.get("luna")!.enabled === false);
    await Bun.sleep(300);
    expect([...a.notices, ...b.notices].filter((n) => n.startsWith("plugin-sync-conflict:"))).toEqual([]);
  });
});

describe("opting a computer out", () => {
  test("B opted out: B removes the plugin (its data kept) and doesn't install it; A keeps it; opted back in, B installs it again", async () => {
    const { a, b } = await twoWithLuna();
    await installOn(a, "luna", false);
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    mkdirSync(join(b.home, "plugin-data", "luna"), { recursive: true });
    writeFileSync(join(b.home, "plugin-data", "luna", "notes.txt"), "kept");
    const bad = (() => { try { a.sync.list.setOptedOut("luna", "not a device", true); return "set"; } catch (e) { return (e as Error).message; } })();
    expect(bad).toContain("isn't a device id");
    a.sync.list.setOptedOut("luna", b.d.id, true);
    await waitFor("luna gone from B", () => b.opened.registry.get("luna") === undefined);
    await b.sync.list.settled();
    console.log(`row: opted B out: B holds luna=${b.opened.registry.get("luna") !== undefined}, B's data kept=${readdirSync(join(b.home, "plugin-data", ".removed", "luna")).length === 1}, A holds luna=${a.opened.registry.get("luna") !== undefined}, record kept on both=${a.sync.list.read("luna") !== undefined && b.sync.list.read("luna") !== undefined}, optedOut=${JSON.stringify(a.sync.list.read("luna")!.optedOut) === JSON.stringify([b.d.id])}`);
    expect([a.opened.registry.get("luna") !== undefined, a.sync.stream.meta("luna")!.deleted, b.sync.list.read("luna")!.optedOut]).toEqual([true, false, [b.d.id]]);
    a.sync.list.setOptedOut("luna", b.d.id, false);
    await waitFor("luna back on B", () => b.opened.registry.get("luna") !== undefined);
    console.log(`row: opted B back in: B's luna ${b.opened.registry.get("luna")!.state}`);
    expect(b.opened.registry.get("luna")!.state).toBe("found");
  });
});

describe("the plugin copy method refuses what it doesn't serve", () => {
  test("an id not in the list, a development folder, a child, a hash that changed since, and a link out of the folder", async () => {
    const { a, b } = await twoWithLuna(tree("luna", {}, [{ path: "plugins/deck/moss.json", data: JSON.stringify({ manifest: 1, name: "Deck", version: "1.0.0" }) }]));
    const t1 = await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    a.opened.registry.put({ id: "sketch", manifest: { manifest: 1, id: "sketch", name: "Sketch", version: "0.1.0" } as never, source: "dev", dev: true, approved: true, folder: join(a.home, "dev", "sketch") });
    const link = await b.d.transport.connect(a.d.id);
    const ask = (m: string, p: unknown) => link.request<{ data?: string; files?: { path: string }[] }>(m, p).then((r) => r, (e: Error) => e.message);
    const nobody = await ask(PLUGIN_COPY_LINK.files, { id: "nobody", treeHash: t1 });
    const dev = await ask(PLUGIN_COPY_LINK.files, { id: "sketch", treeHash: t1 });
    const child = await ask(PLUGIN_COPY_LINK.files, { id: "luna/deck", treeHash: t1 });
    const listed = await ask(PLUGIN_COPY_LINK.files, { id: "luna", treeHash: t1 });
    expect(typeof listed === "object" && listed.files!.map((f) => f.path)).toContain("skills/tarot/SKILL.md");
    // A listed file swapped for a link out of the folder (before the folder is read again): never served.
    const outside = join(temp("moss-outside-"), "secret.txt");
    writeFileSync(outside, "PROBE_SECRET=dummy123");
    const skill = join(a.home, "plugins", "luna", "skills", "tarot", "SKILL.md");
    unlinkSync(skill);
    symlinkSync(outside, skill);
    const linked = await ask(PLUGIN_COPY_LINK.read, { id: "luna", treeHash: t1, path: "skills/tarot/SKILL.md", offset: 0 });
    const served = typeof linked === "object" && Buffer.from(linked.data ?? "", "base64").toString().includes("dummy123");
    // The folder read again: its tree changed, so the old hash is refused.
    await a.opened.folders.refresh(join(a.home, "plugins", "luna"));
    const stale = await ask(PLUGIN_COPY_LINK.files, { id: "luna", treeHash: t1 });
    console.log(`row: copy refused: not in the list "${nobody}"; development folder "${dev}"; child "${child}"; link out "${typeof linked === "string" ? linked : "answered"}" (dummy visible=${served}); changed since "${stale}"`);
    expect(nobody).toContain("isn't in the synced plugin list");
    expect(dev).toContain("isn't in the synced plugin list");
    expect(child).toContain("bad params");
    expect(linked).toContain("leaves the plugin's folder");
    expect(served).toBe(false);
    expect(typeof stale === "string").toBe(true);
  });

  test("a hand-made plugin whose manifest still has its old name is copied, under the same tree hash", async () => {
    const w = await world(["Alpha", "Beta"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const a = await w.open("Alpha");
    const b = await w.open("Beta");
    await w.link(a, b);
    // A plugin from before the rename, in A's plugins folder with its old-named manifest.
    const src = join(a.home, "plugins", "olden");
    mkdirSync(join(src, "skills", "tarot"), { recursive: true });
    writeFileSync(join(src, OLD_PLUGIN_MANIFEST), MANIFEST("olden"));
    writeFileSync(join(src, "skills", "tarot", "SKILL.md"), "---\nname: tarot\ndescription: Reads cards\n---\nShuffle.\n");
    await a.opened.folders.refresh(src);
    const r = { treeHash: a.opened.registry.get("olden")!.treeHash! };
    // Not OK'd on A: the plugin waits for B's own OK (an OK given on A is carried; see the carried-OK rows).
    const onDisk = readdirSync(join(a.home, "plugins", "olden"));
    await waitFor("olden on B", () => b.opened.registry.get("olden") !== undefined || b.sync.list.problems().length > 0);
    console.log(`row: old-named manifest on A (${onDisk.filter((f) => f.endsWith(".json")).join(",")}): B's olden tree ${b.opened.registry.get("olden")?.treeHash === r.treeHash ? "= A's" : "differs"}, state ${b.opened.registry.get("olden")?.state}; problems ${JSON.stringify(b.sync.list.problems())}`);
    expect([b.opened.registry.get("olden")?.treeHash, b.opened.registry.get("olden")?.state]).toEqual([r.treeHash, "found"]);
  });
});

describe("each computer's own reading of an install settles", () => {
  test("a folder found on two computers settles, with no further writes", async () => {
    const w = await world(["Alpha", "Beta"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const a = await w.open("Alpha");
    const b = await w.open("Beta");
    for (const c of [a, b]) {
      const dir = join(c.home, "plugins", "found");
      mkdirSync(join(dir, "skills", "tarot"), { recursive: true });
      writeFileSync(join(dir, "moss.json"), MANIFEST("found"));
      writeFileSync(join(dir, "skills", "tarot", "SKILL.md"), "---\nname: tarot\ndescription: Reads cards\n---\nShuffle.\n");
      await c.opened.folders.refresh(dir);
    }
    await w.link(a, b);
    await waitFor("one record on both", () => a.sync.stream.meta("found") !== undefined && b.sync.stream.meta("found") !== undefined);
    await Bun.sleep(300);
    const at = [a.sync.stream.meta("found")!, b.sync.stream.meta("found")!];
    await Bun.sleep(500);
    const later = [a.sync.stream.meta("found")!, b.sync.stream.meta("found")!];
    console.log(`row: a folder found on both: same version on both=${at[0]!.ts === at[1]!.ts && at[0]!.by === at[1]!.by}, no further writes=${later[0]!.ts === at[0]!.ts && later[1]!.ts === at[1]!.ts}, provenance A ${a.opened.registry.get("found")!.provenance.by}, B ${b.opened.registry.get("found")!.provenance.by}`);
    expect([later[0]!.ts, later[1]!.ts, at[0]!.ts]).toEqual([at[0]!.ts, at[1]!.ts, at[1]!.ts]);
  });

  test("a wrapped plugin copied to B keeps what it was made from, and settles", async () => {
    const w = await world(["Alpha", "Beta"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const a = await w.open("Alpha");
    const b = await w.open("Beta");
    await w.link(a, b);
    const src = join(temp("moss-wrap-src-"), "pdf");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "SKILL.md"), "---\nname: PDF Tools\ndescription: Fill and merge PDFs\n---\n# PDF tools\n");
    const r = (await a.m["plugin.install"]!({ source: { from: "wrap", kind: "skill-folder", value: src } }, APP)) as { id: string; treeHash: string };
    await waitFor("the wrapped plugin on B", () => b.opened.registry.get(r.id) !== undefined || b.sync.list.problems().length > 0);
    await Bun.sleep(300);
    const at = a.sync.stream.meta(r.id)!.ts;
    await Bun.sleep(500);
    const onB = b.opened.registry.get(r.id)!;
    console.log(`row: wrapped ${r.id} on B: tree = A's ${onB.treeHash === r.treeHash}, made from ${onB.provenance.wrapped?.from}, state ${onB.state}, no further writes=${a.sync.stream.meta(r.id)!.ts === at}`);
    expect([onB.treeHash, onB.provenance.wrapped?.from, onB.state, a.sync.stream.meta(r.id)!.ts]).toEqual([r.treeHash, "skill-folder", "found", at]);
  });
});

describe("a local plugin opted back in on B itself", () => {
  test("is copied again from the computer that sent its record", async () => {
    const w = await world(["Alpha", "Beta"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const a = await w.open("Alpha");
    const b = await w.open("Beta");
    await w.link(a, b);
    const src = join(temp("moss-src-"), "hand");
    mkdirSync(join(src, "skills", "tarot"), { recursive: true });
    writeFileSync(join(src, "moss.json"), MANIFEST("hand"));
    writeFileSync(join(src, "skills", "tarot", "SKILL.md"), "---\nname: tarot\ndescription: Reads cards\n---\nShuffle.\n");
    const r = (await a.m["plugin.install"]!({ source: { from: "folder", path: src } }, APP)) as { treeHash: string };
    await waitFor("hand on B", () => b.opened.registry.get("hand") !== undefined);
    b.sync.list.setOptedOut("hand", b.d.id, true);
    await waitFor("hand off B", () => b.opened.registry.get("hand") === undefined);
    b.sync.list.setOptedOut("hand", b.d.id, false);
    await waitFor("hand back on B", () => b.opened.registry.get("hand") !== undefined || b.sync.list.problems().length > 0);
    console.log(`row: B opted itself back in to a local plugin: B's hand tree = A's ${b.opened.registry.get("hand")?.treeHash === r.treeHash}, state ${b.opened.registry.get("hand")?.state}; problems ${JSON.stringify(b.sync.list.problems())}`);
    expect([b.opened.registry.get("hand")?.treeHash, b.opened.registry.get("hand")?.state]).toEqual([r.treeHash, "found"]);
  });
});

describe("started as the daemon starts it", () => {
  test("a plugin added on A arrives on B as found behind B's OK card; B's store unlocking catches up, and not after the stop", async () => {
    const w = await world(["Alpha", "Beta"]);
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Alpha", undefined, { background: true });
    const b = await w.open("Beta", undefined, { background: true });
    await w.link(a, b);
    const hash = await installOn(a, "luna", false);
    await waitFor("luna on B behind its card", () => b.opened.registry.get("luna") !== undefined && b.opened.registry.okCards().some((c) => c.id === "luna"));
    const onB = b.opened.registry.get("luna")!;
    let catchUps = 0;
    const stream = b.sync.stream;
    const catchUp = stream.catchUp.bind(stream);
    stream.catchUp = () => { catchUps++; return catchUp(); };
    b.secrets.lock();
    b.secrets.unlock();
    await waitFor("a catch-up on unlock", () => catchUps > 0);
    const afterUnlock = catchUps;
    b.sync.stop();
    b.secrets.lock();
    b.secrets.unlock();
    await Bun.sleep(50);
    console.log(`row: daemon-started B holds luna, tree = A's ${onB.treeHash === hash}, state ${onB.state}, OK card waiting ${b.opened.registry.okCards().some((c) => c.id === "luna")}, ticked on B ${[...b.ticks.values()].some(Boolean)}; catch-ups on unlock ${afterUnlock}, after the stop ${catchUps - afterUnlock}`);
    expect([onB.treeHash, onB.state, onB.okHash]).toEqual([hash, "found", undefined]);
    expect(afterUnlock).toBeGreaterThan(0);
    expect(catchUps - afterUnlock).toBe(0);
  });
});

describe("plugin.setOptedOut", () => {
  test("served for the user only (a bot or a plugin is refused), by computer name; the computer named leaves the plugin off", async () => {
    const { a, b } = await twoWithLuna();
    await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    const call = (p: unknown, ctx: never) => Promise.resolve(a.m["plugin.setOptedOut"]!(p, ctx)).then((r) => JSON.stringify(r), (e: Error) => e.message);
    const bot = await call({ id: "luna", computer: "Beta", out: true }, BOT);
    const plugin = await call({ id: "luna", computer: "Beta", out: true }, { caller: { kind: "plugin", pluginId: "luna" } } as never);
    const stranger = await call({ id: "luna", computer: "Gamma", out: true }, APP);
    const ok = await call({ id: "luna", computer: "Beta", out: true }, APP);
    await waitFor("luna gone from B", () => b.opened.registry.get("luna") === undefined);
    console.log(`row: plugin.setOptedOut: from a bot "${bot}"; from a plugin "${plugin}"; an unknown computer "${stranger}"; Beta ${ok}, B holds luna=${b.opened.registry.get("luna") !== undefined}, A holds luna=${a.opened.registry.get("luna") !== undefined}`);
    expect([bot.includes("only the user"), plugin.includes("only the user"), stranger, ok, a.opened.registry.get("luna") !== undefined]).toEqual([true, true, "not one of your computers: Gamma", JSON.stringify({ applied: true }), true]);
  });
});

describe("which computer a name means", () => {
  test("a paired desktop resolves; a phone, a browser or a revoked computer named as the computer is not one of yours", async () => {
    const w = await world(["Alpha", "Beta", "Gamma"], [{ name: "Pocket", kind: "phone" }, { name: "Tabs", kind: "browser" }]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const a = await w.open("Alpha");
    const list = a.d.registry.list().map((d) => (d.id === w.c.devices.get("Gamma")!.id ? { ...d, revokedAt: Date.UTC(2026, 11, 11) } : d));
    const of = (n: string) => computerDeviceOf(list, n);
    console.log(`row: by name: Beta resolves ${of("Beta") === w.c.devices.get("Beta")!.id}, Alpha (this one) ${of("Alpha") === a.d.id}, Pocket ${of("Pocket") ?? "none"}, Tabs ${of("Tabs") ?? "none"}, revoked Gamma ${of("Gamma") ?? "none"}; names ${JSON.stringify(syncComputerNames(list))}`);
    expect([of("Beta"), of("Alpha"), of("Pocket"), of("Tabs"), of("Gamma"), of("Nowhere")]).toEqual([w.c.devices.get("Beta")!.id, a.d.id, undefined, undefined, undefined, undefined]);
    expect(syncComputerNames(list).sort()).toEqual(["Alpha", "Beta"]);
    // Through the method, Gamma revoked for real: each of them is refused by name; Beta passes the name check (and
    // luna, never installed here, isn't in the list).
    const call = (computer: string) => Promise.resolve(a.m["plugin.setOptedOut"]!({ id: "luna", computer, out: true }, APP)).then((r) => JSON.stringify(r), (e: Error) => e.message);
    await a.d.registry.revoke(w.c.devices.get("Gamma")!.id);
    const answers = [await call("Pocket"), await call("Tabs"), await call("Gamma"), await call("Beta")];
    console.log(`row: plugin.setOptedOut by name: ${answers.join(" | ")}`);
    expect(answers).toEqual(["not one of your computers: Pocket", "not one of your computers: Tabs", "not one of your computers: Gamma", "luna isn't in the synced plugin list"]);
  });
});
