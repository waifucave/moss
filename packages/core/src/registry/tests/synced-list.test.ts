// The synced plugin list (spec §8.5 "Installed plugins", §9.1) on the real signed record stream over the in-memory link
// network: two computers, each with its own MOSS home and plugin registry. A plugin installed on one computer installs on
// the other at the same tree and waits there for that computer's own OK; switches, scopes, computers, order and removals
// follow; a local plugin is copied over the link; a phone and a browser get nothing.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import type { DeviceKind } from "@waifucave/moss-protocol";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { makeLinkCluster, recordFor, type ClusterDevice } from "../../links/testing";
import { pluginRegistryMethods, removeForSync } from "../../plugin-host/registry-methods";
import { computerDeviceOf, startPluginListSync, syncComputerNames, type PluginListSync } from "../../sync/plugins";
import { treeEntries } from "../tree";
import { PLUGIN_COPY_LINK } from "../../sync/plugin-copy";
import { OLD_PLUGIN_MANIFEST } from "../../old-names";
import { openPluginRegistry, type OpenedRegistry } from "../open";
import { validatePluginFolder } from "../validate";
import type { IndexFetch } from "../indexes/client";
import { unpackTarGz } from "../indexes/unpack";
import { canonicalJson, type SyncedPlugin } from "../synced-list";
import { fsWriteIo } from "../../file-writes";
import type { RecordIo } from "../state";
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
  const open = async (name: string, home = temp(`moss-sync-${name}-`), o: { background?: boolean; recordIo?: RecordIo; bundledDirs?: string[] } = {}): Promise<Computer> => {
    const d = c.devices.get(name)!;
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const secrets = secretsOf.get(name) ?? new MemorySecretStore();
    secretsOf.set(name, secrets);
    const opened = await openPluginRegistry({
      mossHome: home, os: "macos", broker, secrets, unsigned: false, settleMs: 50, ...(o.recordIo ? { recordIo: o.recordIo } : {}), ...(o.bundledDirs ? { bundledDirs: o.bundledDirs } : {}),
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
      notices: { add: (n) => void notices.push(`${n.kind}: ${n.text}${n.where?.computer ? ` [${n.where.computer}]` : ""}`) }, conflictBurstMs: 100,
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
async function twoWithLuna(entries = tree("luna"), names: [string, string] = ["Alpha", "Beta"]) {
  const w = await world(names);
  const luna = await onIndex(w, "luna", entries);
  w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
  const a = await w.open(names[0]);
  const b = await w.open(names[1]);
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
    expect(b.notices.join("\n")).toContain("plugin-sync: The plugin luna from your other environment wasn't added here: its index lists another tree");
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

  test("a part macOS allowed on A stays A's alone, while an ordinary part's switch goes to B", async () => {
    const bundled = temp("moss-sync-bundled-");
    const put = (dir: string, m: object) => { mkdirSync(join(bundled, dir), { recursive: true }); writeFileSync(join(bundled, dir, "moss.json"), JSON.stringify({ manifest: 1, name: "Part", engines: { moss: "^1.0.0" }, ...m })); };
    put("moss", { id: "moss", name: "MOSS", version: "1.0.0" });
    put("moss/plugins/deck", { enabledByDefault: false });
    put("moss/plugins/mac-diary", { enabledByDefault: false, helper: { of: "moss/deck", asks: "diary" } });
    const w = await world(["Alpha", "Beta"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const a = await w.open("Alpha", undefined, { bundledDirs: [bundled] }), b = await w.open("Beta", undefined, { bundledDirs: [bundled] });
    await w.link(a, b);
    const on = (c: Computer) => ["moss/mac-diary", "moss/deck"].map((id) => c.opened.registry.get(id)?.enabled);
    expect([on(a), on(b)]).toEqual([[false, false], [false, false]]);
    a.opened.registry.setSwitches("moss/mac-diary", { enabled: true });
    a.opened.registry.setSwitches("moss/deck", { enabled: true });
    await waitFor("the ordinary part on B", () => on(b)[1] === true);
    expect([on(a), on(b)]).toEqual([[true, true], [false, true]]);
    // B's own change comes back to A, which keeps its own part on.
    b.opened.registry.setSwitches("moss/deck", { enabled: false });
    await waitFor("the ordinary part off on A", () => on(a)[1] === false);
    expect([on(a), on(b)]).toEqual([[true, false], [false, false]]);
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

  test("plugin.setPlace is the person's for a plugin with a server on a device, read on its page, and synced; null goes back to the manifest's", async () => {
    const server = { mcpServers: { cards: { type: "stdio", command: "bin/run.sh" } } };
    const { a, b } = await twoWithLuna(tree("luna", { contributes: server, engines: { moss: `^${PLUGIN_API_VERSION}` } }, [{ path: "bin/run.sh", data: "#!/bin/sh\necho hi\n", mode: 0o755 }]));
    await installOn(a, "luna", false);
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    const place = async (m: typeof a.m) => ((await m["plugin.get"]!({ id: "luna" }, APP)) as { plugin: { place?: string } }).plugin.place;
    expect(await place(a.m)).toBe("attached");
    expect(await Promise.resolve(a.m["plugin.setPlace"]!({ id: "luna", place: "home" }, BOT)).then(() => "applied", () => "refused")).toBe("refused");
    expect(await a.m["plugin.setPlace"]!({ id: "luna", place: "home" }, APP)).toEqual({ applied: true });
    await waitFor("the place on B", () => b.opened.registry.get("luna")!.placeChoice === "home");
    expect([await place(a.m), await place(b.m)]).toEqual(["home", "home"]);
    await a.m["plugin.setPlace"]!({ id: "luna", place: null }, APP);
    await waitFor("the place back on B", () => b.opened.registry.get("luna")!.placeChoice === undefined);
    expect(await place(b.m)).toBe("attached");
  });

  test("plugin.setPlace is refused for a plugin with no server on a device", async () => {
    const { a } = await twoWithLuna();
    await installOn(a, "luna");
    expect(await Promise.resolve(a.m["plugin.setPlace"]!({ id: "luna", place: "home" }, APP)).then(() => "applied", (e: Error) => e.message)).not.toBe("applied");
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
    console.log(`row: setComputers refused: from a bot "${bot}"; an unknown server "${wrong}"; an unknown environment "${stranger}"`);
    expect([bot === "applied", wrong, stranger]).toEqual([false, expect.stringContaining("no local server"), expect.stringContaining("not one of your environments")]);
    expect(await a.m["plugin.setComputers"]!({ id: "luna", target: "cards", computers: ["Beta"] }, APP)).toEqual({ applied: true });
    await waitFor("environments on B", () => b.sync.list.computersOf("luna") !== undefined);
    const detail = (await b.m["plugin.get"]!({ id: "luna" }, APP)) as { plugin: { computers?: unknown } };
    console.log(`row: environments on B ${JSON.stringify(detail.plugin.computers)}; ticks before B's OK: A=${JSON.stringify([...a.ticks])} B=${JSON.stringify([...b.ticks])}`);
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
    // No second computer: one that is paired and never there holds a new list's first reading for FIRST_CATCH_UP_MS (10 s), as long as the wait below.
    const w = await world(["Alpha"], [{ name: "Phone", kind: "phone" }, { name: "Browser", kind: "browser" }]);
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
      expect(pull).toContain("only a paired environment syncs");
      expect(copy).toContain("only a paired environment copies a plugin");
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

  test("the list's order follows the records' ranks, the same on each environment", async () => {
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

describe("a newer tree from another environment is held back, never overwritten", () => {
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

  test("a plugin's switch changed on both environments while apart tells the person, naming the kept environment", async () => {
    const { w, a, b } = await apartWithLuna();
    a.opened.registry.setSwitches("luna", { enabled: false });
    await a.sync.stream.changed("luna");
    b.opened.registry.setSwitches("luna", { appParts: false });
    await b.sync.stream.changed("luna");
    await w.link(a, b);
    await waitFor("a notice", () => [...a.notices, ...b.notices].some((n) => n.startsWith("plugin-sync-conflict:")));
    await Bun.sleep(300);
    const winner = a.sync.stream.meta("luna")!.by;
    const kept = winner === b.d.id ? b.name : a.name;
    const name = a.opened.registry.get("luna")!.manifest?.name;
    const text = `plugin-sync-conflict: Your ${name} in your plugin list was changed on two of your environments at about the same time; the one from the environment shown is kept. [${kept}]`;
    console.log(`row: ${a.notices.join(" | ")}`);
    expect(a.notices.filter((n) => n.startsWith("plugin-sync-conflict:"))).toEqual([text]);
  });

  test("a change made on one environment only tells nothing", async () => {
    const { a, b } = await twoWithLuna();
    await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    a.opened.registry.setSwitches("luna", { enabled: false });
    await waitFor("B switched off", () => b.opened.registry.get("luna")!.enabled === false);
    await Bun.sleep(300);
    expect([...a.notices, ...b.notices].filter((n) => n.startsWith("plugin-sync-conflict:"))).toEqual([]);
  });
});

describe("opting an environment out", () => {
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

describe("each environment's own reading of an install settles", () => {
  test("a folder found on two environments settles, with no further writes", async () => {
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
  test("is copied again from the environment that sent its record", async () => {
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
  test("served for the user only (a bot or a plugin is refused), by environment name; the environment named leaves the plugin off", async () => {
    const { a, b } = await twoWithLuna();
    await installOn(a, "luna");
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    const call = (p: unknown, ctx: never) => Promise.resolve(a.m["plugin.setOptedOut"]!(p, ctx)).then((r) => JSON.stringify(r), (e: Error) => e.message);
    const bot = await call({ id: "luna", computer: "Beta", out: true }, BOT);
    const plugin = await call({ id: "luna", computer: "Beta", out: true }, { caller: { kind: "plugin", pluginId: "luna" } } as never);
    const stranger = await call({ id: "luna", computer: "Gamma", out: true }, APP);
    const ok = await call({ id: "luna", computer: "Beta", out: true }, APP);
    await waitFor("luna gone from B", () => b.opened.registry.get("luna") === undefined);
    console.log(`row: plugin.setOptedOut: from a bot "${bot}"; from a plugin "${plugin}"; an unknown environment "${stranger}"; Beta ${ok}, B holds luna=${b.opened.registry.get("luna") !== undefined}, A holds luna=${a.opened.registry.get("luna") !== undefined}`);
    expect([bot.includes("only the user"), plugin.includes("only the user"), stranger, ok, a.opened.registry.get("luna") !== undefined]).toEqual([true, true, "not one of your environments: Gamma", JSON.stringify({ applied: true }), true]);
  });
});

describe("which environment a name means", () => {
  test("a paired desktop resolves; a phone, a browser or a revoked environment named as the environment is not one of yours", async () => {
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
    expect(answers).toEqual(["not one of your environments: Pocket", "not one of your environments: Tabs", "not one of your environments: Gamma", "luna isn't in the synced plugin list"]);
  });
});

// ---- the person's OK carried with the record (the owner's word of 2026-12-12) -----------------------------------------

/** A version of a plugin on the index, with its own version number. */
async function onIndexAs(w: World, id: string, entries: TarEntry[], version: string) {
  const hash = await hashOf(entries);
  const url = `https://plugins.example.test/${id}-${version}-${hash.slice(7, 15)}.tar.gz`;
  w.files.set(url, tgz(entries));
  return { hash, url, version };
}

/** A hand-made plugin folder installed on `a` (the person's OK on `a` only when `ok`). */
/** The plugin gains a local server with a script in its folder on `c` (it now runs code: a change that asks for the OK again), read now. */
async function addServer(c: Computer, id: string): Promise<string> {
  const dir = join(c.home, "plugins", id);
  writeFileSync(join(dir, "moss.json"), MANIFEST(id, { contributes: SERVER, engines: { moss: `^${PLUGIN_API_VERSION}` } }));
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", "run.sh"), "#!/bin/sh\necho hi\n", { mode: 0o755 });
  await c.opened.folders.refresh(dir);
  return c.opened.registry.get(id)!.treeHash!;
}

async function installHand(a: Computer, id: string, ok: boolean): Promise<string> {
  const src = join(temp("moss-src-"), id);
  mkdirSync(join(src, "skills", "tarot"), { recursive: true });
  writeFileSync(join(src, "moss.json"), MANIFEST(id));
  writeFileSync(join(src, "skills", "tarot", "SKILL.md"), "---\nname: tarot\ndescription: Reads cards\n---\nShuffle.\n");
  const r = (await a.m["plugin.install"]!({ source: { from: "folder", path: src } }, APP)) as { treeHash: string };
  if (ok) await a.opened.registry.approve(id, r.treeHash);
  return r.treeHash;
}

/** `host` answers a plugin copy with another tree than the one it holds (`tamper` changes a file's bytes). */
function serveAnotherTree(host: Computer, id: string, tamper: (path: string, data: Buffer) => Buffer): void {
  const folder = join(host.home, "plugins", id);
  const files = new Map(treeEntries(folder).map((e) => {
    const data = tamper(e.path, readFileSync(join(folder, ...e.path.split("/"))));
    return [e.path, { data, executable: e.executable, sha256: createHash("sha256").update(data).digest("hex") }] as const;
  }));
  host.d.transport.handle(PLUGIN_COPY_LINK.files, () => ({ files: [...files].map(([path, f]) => ({ path, size: f.data.length, executable: f.executable, sha256: f.sha256 })) }));
  host.d.transport.handle(PLUGIN_COPY_LINK.read, (raw) => ({ data: files.get((raw as { path: string }).path)!.data.toString("base64"), eof: true }));
}

const SERVER = { mcpServers: { cards: { type: "stdio", command: "bin/run.sh" } } };
const withServer = () => tree("luna", { contributes: SERVER, engines: { moss: `^${PLUGIN_API_VERSION}` } }, [{ path: "bin/run.sh", data: "#!/bin/sh\necho hi\n", mode: 0o755 }]);

describe("the person's OK carried with the record", () => {
  test("a plugin OK'd on the laptop counts on the desktop for the same tree hash: no card, and it turns on there", async () => {
    const { a, b } = await twoWithLuna(withServer(), ["Laptop", "Desktop"]);
    const hash = await installOn(a, "luna");
    await a.m["plugin.setComputers"]!({ id: "luna", target: "cards", computers: ["Desktop"] }, APP);
    await waitFor("B holds the OK", () => b.opened.registry.get("luna")?.okHash === hash);
    await waitFor("B ticks its server", () => b.ticks.get("luna-cards") === true);
    await b.sync.list.settled();
    const onB = b.opened.registry.get("luna")!;
    console.log(`row: desktop holds luna at ${onB.treeHash}: state ${onB.state}, okHash same=${onB.okHash === hash}, OK cards ${b.opened.registry.okCards().length}, snapshot kept=${b.opened.store.loadOk("luna")?.okHash === hash}, ticked ${JSON.stringify([...b.ticks])}, came from ${b.sync.list.okFromOf("luna")}`);
    expect([onB.treeHash, onB.okHash, onB.state === "found", b.opened.registry.okCards().length]).toEqual([hash, hash, false, 0]);
    expect(b.opened.store.loadOk("luna")?.okHash).toBe(hash);
    expect(b.sync.list.problems()).toEqual([]);
    // Nothing is written back and forth afterwards.
    const [ta, tb] = [a.sync.stream.meta("luna")!.ts, b.sync.stream.meta("luna")!.ts];
    await Bun.sleep(300);
    expect([a.sync.stream.meta("luna")!.ts, b.sync.stream.meta("luna")!.ts]).toEqual([ta, tb]);
    expect(a.sync.list.read("luna")!.ok).toEqual({ treeHash: hash, device: a.d.id });
    expect(b.sync.list.read("luna")!.ok).toEqual({ treeHash: hash, device: a.d.id });
    expect([...a.notices, ...b.notices].filter((n) => n.startsWith("plugin-sync-conflict"))).toEqual([]);
  });

  test("a plugin switched off on the laptop reaches the desktop off, and never runs there on the way in", async () => {
    const w = await world(["Laptop", "Desktop"]);
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const a = await w.open("Laptop");
    const hash = await installOn(a, "luna");
    a.opened.registry.setSwitches("luna", { enabled: false });
    const b = await w.open("Desktop");
    const seen: string[] = [];
    b.opened.registry.watch((c) => { if (c.type === "plugin" && c.id === "luna") seen.push(c.state); });
    await w.link(a, b);
    await waitFor("B holds the OK", () => b.opened.registry.get("luna")?.okHash === hash);
    await b.sync.list.settled();
    console.log(`row: switched off on the laptop: desktop luna ${b.opened.registry.get("luna")!.state}, enabled ${b.opened.registry.get("luna")!.enabled}, states seen ${JSON.stringify(seen)}`);
    expect([b.opened.registry.get("luna")!.enabled, seen.includes("running")]).toEqual([false, false]);
  });

  test("the hash that is compared is the one computed from the files here: a record naming a tree whose files here hash differently brings no OK", async () => {
    const { a, b } = await twoWithLuna();
    const t = await installOn(a, "luna", false);
    await waitFor("luna on B behind its card", () => b.opened.registry.okCards().some((c) => c.id === "luna"));
    // The files on B change on disk; at once, a record arrives that names the old tree with the OK.
    writeFileSync(join(b.home, "plugins", "luna", "skills", "tarot", "SKILL.md"), "---\nname: tarot\ndescription: Reads cards\n---\nChanged on B.\n");
    b.sync.list.apply("luna", { ...b.sync.list.read("luna")!, ok: { treeHash: t, device: a.d.id } }, { writer: a.d.id, via: a.d.id });
    await b.sync.list.settled("luna");
    const onB = b.opened.registry.get("luna")!;
    console.log(`row: record names ${t.slice(0, 15)} with an OK, files on B hash differently: okHash ${onB.okHash ?? "none"}, state ${onB.state}`);
    expect([onB.okHash, onB.state, b.sync.list.okFromOf("luna")]).toEqual([undefined, "found", undefined]);
  });

  test("an OK named by an environment that is no longer paired counts for nothing, and neither does one named by a phone", async () => {
    const w = await world(["Alpha", "Beta", "Gamma"], [{ name: "Pocket", kind: "phone" }]);
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    const [a, b, c] = [await w.open("Alpha"), await w.open("Beta"), await w.open("Gamma")];
    await w.link(a, b);
    const hash = await installOn(a, "luna");
    await waitFor("B holds the OK", () => b.opened.registry.get("luna")?.okHash === hash);
    // Gamma no longer has Alpha as a computer of the person's; Beta, which vouches for Alpha's OK, still does.
    await c.d.registry.revoke(a.d.id);
    b.opened.registry.setSwitches("luna", { enabled: false });
    await w.link(b, c);
    await waitFor("luna on C", () => c.opened.registry.get("luna") !== undefined && c.opened.registry.okCards().length > 0);
    await c.sync.list.settled();
    expect(c.sync.list.read("luna")!.ok).toEqual({ treeHash: hash, device: a.d.id });
    const onC = c.opened.registry.get("luna")!;
    console.log(`row: Gamma, which no longer has Alpha: luna ${onC.state}, okHash ${onC.okHash ?? "none"}, card waiting ${c.opened.registry.okCards().length > 0}`);
    expect([onC.okHash, onC.state]).toEqual([undefined, "found"]);
    // A phone named in the OK counts for nothing either.
    const pocket = w.c.devices.get("Pocket")!.id;
    b.sync.list.apply("luna", { ...b.sync.list.read("luna")!, ok: { treeHash: hash, device: pocket } }, { writer: a.d.id, via: a.d.id });
    c.sync.list.apply("luna", { ...c.sync.list.read("luna")!, ok: { treeHash: hash, device: pocket } }, { writer: b.d.id, via: b.d.id });
    await c.sync.list.settled("luna");
    expect(c.opened.registry.get("luna")!.okHash).toBeUndefined();
  });

  test("a switch the person makes while a record is still being applied is kept and sent", async () => {
    const w = await world(["Alpha", "Beta", "Gamma"]);
    const luna = await onIndex(w, "luna", tree("luna"));
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna] }] });
    // Beta's OK records are held on their way to disk until let go: the apply of the record that carries Alpha's OK waits
    // there, at its end, after the record's switches went in.
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    const held: string[] = [];
    const recordIo: RecordIo = {
      ...fsWriteIo,
      writeFile: async (file, text, mode) => {
        if (file.includes(`${sep}oks${sep}`)) {
          held.push(file);
          await gate;
        }
        return fsWriteIo.writeFile(file, text, mode);
      },
    };
    const [a, b, c] = [await w.open("Alpha"), await w.open("Beta", undefined, { recordIo }), await w.open("Gamma")];
    await w.link(a, b);
    const hash = await installOn(a, "luna");
    await waitFor("Beta's apply waits on its OK record", () => held.length > 0 && b.opened.registry.get("luna")?.okHash === hash);
    b.opened.registry.setSwitches("luna", { enabled: false });
    letGo();
    await b.sync.list.settled("luna");
    console.log(`row: switched off on Beta during the apply's end: Beta ${b.opened.registry.get("luna")!.enabled ? "on" : "off"}, its list ${b.sync.list.read("luna")!.enabled ? "on" : "off"}`);
    expect([b.opened.registry.get("luna")!.enabled, b.sync.list.read("luna")!.enabled]).toEqual([false, false]);
    await w.link(b, c);
    await waitFor("luna on C, off", () => c.opened.registry.get("luna")?.enabled === false && c.sync.list.read("luna")?.enabled === false);
    await waitFor("luna off on A", () => a.opened.registry.get("luna")?.enabled === false);
  });

  test("only an OK travels: a refusal or a held card on one environment is not carried", async () => {
    const { a, b } = await twoWithLuna();
    await installOn(a, "luna", false);
    await waitFor("luna on B behind its card", () => b.opened.registry.okCards().some((c) => c.id === "luna"));
    // A has a card waiting; the person refuses it on A.
    expect(a.opened.registry.okCards().map((c) => c.id)).toEqual(["luna"]);
    await a.opened.registry.refuse("luna");
    a.sync.list.refreshLocal();
    await Bun.sleep(100);
    const rec = a.sync.list.read("luna")!;
    console.log(`row: A refused luna: its record's keys ${Object.keys(rec).sort().join(",")}; B ${b.opened.registry.get("luna")!.state} with a card waiting ${b.opened.registry.okCards().length > 0}`);
    expect("ok" in rec).toBe(false);
    expect(canonicalJson(rec)).not.toMatch(/refus|card/);
    expect([b.opened.registry.get("luna")!.state, b.opened.registry.okCards().length, b.opened.registry.get("luna")!.okHash]).toEqual(["found", 1, undefined]);
    // A refusal given on B for the tree stands over an OK that arrives for it.
    await b.opened.registry.refuse("luna");
    const t = b.opened.registry.get("luna")!.treeHash!;
    b.sync.list.apply("luna", { ...b.sync.list.read("luna")!, ok: { treeHash: t, device: a.d.id } }, { writer: a.d.id, via: a.d.id });
    await b.sync.list.settled("luna");
    expect([b.opened.registry.get("luna")!.state, b.opened.registry.get("luna")!.okHash]).toEqual(["refused", undefined]);
  });

  test("the OK survives another environment rewriting the record (a switch flipped elsewhere)", async () => {
    const { a, b } = await twoWithLuna(tree("luna"), ["Laptop", "Desktop"]);
    const hash = await installOn(a, "luna");
    await waitFor("B holds the OK", () => b.opened.registry.get("luna")?.okHash === hash);
    const before = a.sync.stream.meta("luna")!.ts;
    // The desktop flips a switch: its record is a new version, written by the desktop, still saying who OK'd it.
    b.opened.registry.setSwitches("luna", { enabled: false });
    await waitFor("A switched off", () => a.opened.registry.get("luna")!.enabled === false);
    await a.sync.list.settled();
    console.log(`row: after the desktop's switch: the record on the laptop says ${JSON.stringify(a.sync.list.read("luna")!.ok)} (new version ${a.sync.stream.meta("luna")!.ts !== before}), written by the desktop ${a.sync.stream.meta("luna")!.by === b.d.id}`);
    expect(a.sync.stream.meta("luna")!.by).toBe(b.d.id);
    expect(a.sync.list.read("luna")!.ok).toEqual({ treeHash: hash, device: a.d.id });
    expect(b.sync.list.read("luna")!.ok).toEqual({ treeHash: hash, device: a.d.id });
    // Each computer still holds its own OK, and neither rewrites it any more.
    expect([a.opened.registry.get("luna")!.okHash, b.opened.registry.get("luna")!.okHash]).toEqual([hash, hash]);
    const ts = a.sync.stream.meta("luna")!.ts;
    await Bun.sleep(300);
    expect(a.sync.stream.meta("luna")!.ts).toBe(ts);
    expect([...a.notices, ...b.notices].filter((n) => n.startsWith("plugin-sync-conflict"))).toEqual([]);
  });

  test("the Plugins page view says OK'd on <environment> for a carried OK, and nothing for a local OK", async () => {
    const { a, b } = await twoWithLuna(tree("luna"), ["Laptop", "Desktop"]);
    const hash = await installOn(a, "luna");
    await waitFor("B holds the OK", () => b.opened.registry.get("luna")?.okHash === hash);
    await b.sync.list.settled("luna");
    const view = async (c: Computer) => ((await c.m["plugin.get"]!({ id: "luna" }, APP)) as { plugin: { okFrom?: string } }).plugin.okFrom;
    console.log(`row: the page's view: desktop okFrom ${await view(b)}, laptop okFrom ${await view(a)}`);
    expect([await view(b), await view(a)]).toEqual(["Laptop", undefined]);
    // The person's own OK on the desktop for a tree it holds (here a refusal first, so the OK is given on this computer).
    await b.opened.registry.refuse("luna");
    b.sync.list.refreshLocal();
    await b.opened.registry.installed("luna", "app");
    await b.opened.registry.approve("luna", hash);
    b.sync.list.refreshLocal();
    expect(await view(b)).toBeUndefined();
  });
});

describe("an update follows an OK carried for its new tree", () => {
  test("an index update made and OK'd on the laptop is installed on the desktop pinned to that tree, with no card", async () => {
    const { w, a, b, luna } = await twoWithLuna(tree("luna"), ["Laptop", "Desktop"]);
    const t1 = await installOn(a, "luna");
    await waitFor("B holds the OK", () => b.opened.registry.get("luna")?.okHash === t1);
    // The new version changes its name, which asks for the OK again on the laptop (an update that adds nothing runs on the old OK).
    const v2 = await onIndexAs(w, "luna", tree("luna", { version: "1.1.0", name: "Luna two" }, [{ path: "skills/more/SKILL.md", data: "---\nname: more\ndescription: More\n---\nMore.\n" }]), "1.1.0");
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna, v2] }] });
    await a.opened.indexes!.refresh();
    await a.m["plugin.update"]!({ id: "luna" }, APP);
    await waitFor("A asks again", () => a.opened.registry.get("luna")?.treeHash === v2.hash && a.opened.registry.okCards().some((c) => c.id === "luna"));
    expect(a.opened.registry.get("luna")!.okHash).toBe(t1);
    await waitFor("B holds T2 back, with no OK for it yet", () => b.sync.list.problems().some((p) => p.id === "luna"));
    expect(b.opened.registry.get("luna")!.treeHash).toBe(t1);
    await a.opened.registry.approve("luna", v2.hash);
    await waitFor("B on T2", () => b.opened.registry.get("luna")?.treeHash === v2.hash && b.opened.registry.get("luna")?.okHash === v2.hash);
    await b.sync.list.settled();
    const onB = b.opened.registry.get("luna")!;
    console.log(`row: desktop followed the index update: tree ${onB.treeHash === v2.hash ? "T2" : "?"}, okHash ${onB.okHash === v2.hash ? "T2" : "?"}, state ${onB.state}, version ${onB.version}, index version ${onB.provenance.index?.version}, cards ${b.opened.registry.okCards().length}, problems ${b.sync.list.problems().length}`);
    expect([onB.version, onB.provenance.index?.version, onB.state === "found", b.opened.registry.okCards().length, b.sync.list.problems().length]).toEqual(["1.1.0", "1.1.0", false, 0, 0]);
    expect(b.sync.list.okFromOf("luna")).toBe("Laptop");
    expect(b.opened.store.loadOk("luna")?.okHash).toBe(v2.hash);
  });

  test("an npm update made and OK'd on the laptop is installed on the desktop pinned to that tree, with no card", async () => {
    const w = await world(["Laptop", "Desktop"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const pack = (entries: TarEntry[]) => tgz(entries.map((e) => ({ ...e, path: `package/${e.path}` })));
    const publishNpm = (versions: Record<string, { url: string; tar: Uint8Array }>, latest: string) => {
      for (const v of Object.values(versions)) w.files.set(v.url, v.tar);
      w.publish("https://registry.npmjs.org/nova-plugin", {
        "dist-tags": { latest },
        versions: Object.fromEntries(Object.entries(versions).map(([ver, v]) => [ver, { dist: { tarball: v.url, integrity: `sha512-${createHash("sha512").update(v.tar).digest("base64")}` } }])),
      });
    };
    const one = pack(tree("nova"));
    publishNpm({ "1.0.0": { url: "https://registry.example.test/nova-1.tgz", tar: one } }, "1.0.0");
    const [a, b] = [await w.open("Laptop"), await w.open("Desktop")];
    await w.link(a, b);
    const r = (await a.m["plugin.install"]!({ source: { from: "npm", name: "nova-plugin" } }, APP)) as { treeHash: string };
    await a.opened.registry.approve("nova", r.treeHash);
    await waitFor("B holds the OK", () => b.opened.registry.get("nova")?.okHash === r.treeHash);
    const two = pack(tree("nova", { version: "1.1.0" }, [{ path: "skills/more/SKILL.md", data: "---\nname: more\ndescription: More\n---\nMore.\n" }]));
    publishNpm({ "1.0.0": { url: "https://registry.example.test/nova-1.tgz", tar: one }, "1.1.0": { url: "https://registry.example.test/nova-2.tgz", tar: two } }, "1.1.0");
    await a.m["plugin.update"]!({ id: "nova" }, APP);
    await waitFor("A on 1.1.0", () => a.opened.registry.get("nova")?.version === "1.1.0" && a.opened.registry.get("nova")?.okHash === a.opened.registry.get("nova")?.treeHash);
    const t2 = a.opened.registry.get("nova")!.treeHash!;
    await waitFor("B on 1.1.0 OK'd", () => b.opened.registry.get("nova")?.treeHash === t2 && b.opened.registry.get("nova")?.okHash === t2);
    const onB = b.opened.registry.get("nova")!;
    console.log(`row: desktop followed the npm update: ${onB.version}, npm ${onB.provenance.npm?.version}, state ${onB.state}, cards ${b.opened.registry.okCards().length}`);
    expect([onB.provenance.npm?.version, onB.state === "found", b.opened.registry.okCards().length]).toEqual(["1.1.0", false, 0]);
  });

  test("a local plugin updated and OK'd on the laptop is copied to the desktop from its writer and counts as OK'd", async () => {
    const w = await world(["Laptop", "Desktop"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const [a, b] = [await w.open("Laptop"), await w.open("Desktop")];
    await w.link(a, b);
    const t1 = await installHand(a, "hand", true);
    await waitFor("B holds the OK", () => b.opened.registry.get("hand")?.okHash === t1);
    // A new local server (it now runs code) asks for the OK again on the laptop; the person gives it there.
    const t2 = await addServer(a, "hand");
    expect(a.opened.registry.get("hand")!.okHash).toBe(t1);
    await a.opened.registry.approve("hand", t2);
    await waitFor("B on T2 OK'd", () => b.opened.registry.get("hand")?.treeHash === t2 && b.opened.registry.get("hand")?.okHash === t2);
    await b.sync.list.settled();
    const onB = b.opened.registry.get("hand")!;
    console.log(`row: desktop copied the new tree from the laptop: ${onB.treeHash === t2 ? "T2" : "?"}, OK'd ${onB.okHash === t2}, state ${onB.state}, cards ${b.opened.registry.okCards().length}, folders ${readdirSync(join(b.home, "plugins")).join(",")}`);
    expect([onB.state === "found", b.opened.registry.okCards().length, b.sync.list.problems().length, b.sync.list.okFromOf("hand")]).toEqual([false, 0, 0, "Laptop"]);
    expect(readdirSync(join(b.home, "plugins")).filter((n) => n.startsWith("."))).toEqual([]);
  });

  test("a copy whose hash doesn't match the record is refused and shown; the old tree stays and keeps working", async () => {
    const w = await world(["Laptop", "Desktop"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const [a, b] = [await w.open("Laptop"), await w.open("Desktop")];
    await w.link(a, b);
    const t1 = await installHand(a, "hand", true);
    await waitFor("B holds the OK", () => b.opened.registry.get("hand")?.okHash === t1);
    // The laptop will answer a copy with files that aren't the tree its record names.
    serveAnotherTree(a, "hand", (path, data) => (path.endsWith("SKILL.md") ? Buffer.from(`${data.toString()}\nTampered.\n`) : data));
    const t2 = await editTree(a, "hand", "Shuffle twice.");
    serveAnotherTree(a, "hand", (path, data) => (path.endsWith("SKILL.md") ? Buffer.from(`${data.toString()}\nTampered.\n`) : data));
    await waitFor("B refuses it", () => b.sync.list.problems().some((p) => p.id === "hand" && p.why.includes("isn't the one the synced list names")));
    const onB = b.opened.registry.get("hand")!;
    console.log(`row: tampered copy: ${b.sync.list.problems()[0]!.why.slice(0, 150)}; B keeps ${onB.treeHash === t1 ? "T1" : "?"}, state ${onB.state}, enabled ${onB.enabled}; notice: ${b.notices.length > 0}`);
    expect([onB.treeHash, onB.state, onB.okHash, t2 === t1]).toEqual([t1, "running", t1, false]);
    expect(readdirSync(join(b.home, "plugins")).filter((n) => n.startsWith("."))).toEqual([]);
    expect(b.notices.join("\n")).toContain("hand");
  });

  test("while the writer is off, the desktop keeps its tree and says it updates when <writer> is back", async () => {
    const w = await world(["Laptop", "Desktop"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const [a, b] = [await w.open("Laptop"), await w.open("Desktop")];
    await w.link(a, b);
    const t1 = await installHand(a, "hand", true);
    await waitFor("B holds the OK", () => b.opened.registry.get("hand")?.okHash === t1);
    w.c.net.partition(a.d.key.publicKey, b.d.key.publicKey);
    await waitFor("the link down", () => !b.d.transport.links().some((x) => x.peer === a.d.id && x.up));
    const t2 = await editTree(a, "hand", "Shuffle twice.");
    // The record reaches the desktop by another way (here, handed over) while the laptop can't be reached.
    b.sync.list.apply("hand", a.sync.list.read("hand")!, { writer: a.d.id, via: a.d.id });
    await b.sync.list.settled("hand");
    const onB = b.opened.registry.get("hand")!;
    console.log(`row: writer off: B keeps ${onB.treeHash === t1 ? "T1" : "?"} (${onB.state}); says: ${b.sync.list.problems().map((p) => p.why).join(" | ")}`);
    expect([onB.treeHash, onB.state, b.sync.list.problems().map((p) => p.why)]).toEqual([t1, "running", ["hand updates when Laptop is back"]]);
    // The laptop is back: the update follows.
    w.c.net.heal(a.d.key.publicKey, b.d.key.publicKey);
    for (let i = 0; i < 50; i++) {
      try {
        await a.d.transport.connect(b.d.id);
        break;
      } catch {
        await Bun.sleep(100);
      }
    }
    await waitFor("B on T2", () => b.opened.registry.get("hand")?.treeHash === t2 && b.opened.registry.get("hand")?.okHash === t2, 15_000);
    expect(b.sync.list.problems()).toEqual([]);
  });

  test("a record written by an environment that has since been revoked brings no OK, even on a retry", async () => {
    const w = await world(["Laptop", "Desktop", "Gamma"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const [a, b] = [await w.open("Laptop"), await w.open("Desktop")];
    await w.link(a, b);
    const t1 = await installHand(a, "hand", true);
    await waitFor("B holds the OK", () => b.opened.registry.get("hand")?.okHash === t1);
    w.c.net.partition(a.d.key.publicKey, b.d.key.publicKey);
    await waitFor("the link down", () => !b.d.transport.links().some((x) => x.peer === a.d.id && x.up));
    const t2 = await editTree(a, "hand", "Shuffle twice.");
    // The record names Gamma (still one of the person's computers) as the one that OK'd it, and the laptop wrote it.
    const rec = { ...a.sync.list.read("hand")!, ok: { treeHash: t2, device: w.c.devices.get("Gamma")!.id } };
    b.sync.list.apply("hand", rec, { writer: a.d.id, via: a.d.id });
    await b.sync.list.settled("hand");
    expect(b.sync.list.problems().map((p) => p.why)).toEqual(["hand updates when Laptop is back"]);
    // The laptop is revoked on the desktop; its link comes up and what waited for it is tried again.
    await b.d.registry.revoke(a.d.id);
    b.sync.list.peerBack(a.d.id);
    await b.sync.list.settled("hand");
    const why = b.sync.list.problems()[0]?.why ?? "";
    console.log(`row: writer revoked, retried: B keeps ${b.opened.registry.get("hand")!.treeHash === t1 ? "T1" : "?"}; says: ${why.slice(0, 120)}`);
    expect([b.opened.registry.get("hand")!.treeHash, b.opened.registry.get("hand")!.okHash]).toEqual([t1, t1]);
    expect(why).toContain("no OK for that change counts here");
  });

  test("a newer record arriving while an earlier one is still applying is not overwritten", async () => {
    const { a, b } = await twoWithLuna(tree("luna"), ["Laptop", "Desktop"]);
    const t1 = await installOn(a, "luna", false);
    await waitFor("luna on B", () => b.opened.registry.get("luna") !== undefined);
    await b.sync.list.settled();
    // Take luna off B, then hand it its record twice: the second arrives while the first's install is running.
    const first = a.sync.list.read("luna")!;
    await b.m["plugin.remove"]!({ id: "luna" }, APP);
    await waitFor("luna gone from B", () => b.opened.registry.get("luna") === undefined);
    await b.sync.list.settled();
    const from = { writer: a.d.id, via: a.d.id };
    // The second record arrives at the moment the first one's plugin appears in the registry: the first is still applying.
    let sent = false;
    const off = b.opened.registry.watch((c) => {
      if (c.type === "plugin" && c.id === "luna" && !sent) {
        sent = true;
        b.sync.list.apply("luna", { ...first, enabled: false }, from);
      }
    });
    b.sync.list.apply("luna", first, from);
    await waitFor("B's install ran", () => sent);
    off();
    await b.sync.list.settled("luna");
    console.log(`row: a second record while the first applied: B's record enabled=${b.sync.list.read("luna")!.enabled}, B's plugin enabled=${b.opened.registry.get("luna")!.enabled}`);
    expect([b.sync.list.read("luna")!.enabled, b.opened.registry.get("luna")!.enabled, b.opened.registry.get("luna")!.treeHash]).toEqual([false, false, t1]);
  });

  test("an update arriving with the plugin switched off elsewhere lands off, and never runs the new tree", async () => {
    const { w, a, b, luna } = await twoWithLuna(tree("luna"), ["Laptop", "Desktop"]);
    const t1 = await installOn(a, "luna");
    await waitFor("B holds the OK", () => b.opened.registry.get("luna")?.okHash === t1);
    const seen: string[] = [];
    b.opened.registry.watch((c) => {
      if (c.type !== "plugin" || c.id !== "luna") return;
      const r = b.opened.registry.get("luna");
      seen.push(`${r?.state}@${r?.treeHash === t1 ? "T1" : "T2"}`);
    });
    // Switched off on the laptop, then updated there.
    a.opened.registry.setSwitches("luna", { enabled: false });
    await waitFor("B off", () => b.opened.registry.get("luna")?.enabled === false);
    const v2 = await onIndexAs(w, "luna", tree("luna", { version: "1.1.0" }, [{ path: "skills/more/SKILL.md", data: "---\nname: more\ndescription: More\n---\nMore.\n" }]), "1.1.0");
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna, v2] }] });
    await a.opened.indexes!.refresh();
    seen.length = 0;
    await a.m["plugin.update"]!({ id: "luna" }, APP);
    await waitFor("B on T2", () => b.opened.registry.get("luna")?.treeHash === v2.hash && b.opened.registry.get("luna")?.okHash === v2.hash);
    await b.sync.list.settled();
    console.log(`row: update with the plugin off: B enabled=${b.opened.registry.get("luna")!.enabled}, state ${b.opened.registry.get("luna")!.state}, seen ${JSON.stringify(seen)}`);
    expect([b.opened.registry.get("luna")!.enabled, seen.includes("running@T2")]).toEqual([false, false]);
  });

  test("a new tree with no OK in the record is held, and the message names the action that works", async () => {
    const w = await world(["Laptop", "Desktop"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const [a, b] = [await w.open("Laptop"), await w.open("Desktop")];
    await w.link(a, b);
    // A local plugin not OK'd on the laptop, copied to the desktop, then changed on the laptop (still no OK).
    const t1 = await installHand(a, "hand", false);
    await waitFor("hand on B", () => b.opened.registry.get("hand") !== undefined && b.opened.registry.okCards().length > 0);
    const t2 = await editTree(a, "hand", "Shuffle twice.");
    await waitFor("B holds T2 back", () => b.sync.list.problems().some((p) => p.id === "hand"));
    const why = b.sync.list.problems()[0]!.why;
    console.log(`row: no OK for the new tree: ${why}`);
    expect(why).toContain("Plugins › Updates");
    expect(why).not.toContain("Update it here from Plugins.");
    expect([b.opened.registry.get("hand")!.treeHash, b.sync.list.read("hand")!.treeHash]).toEqual([t1, t2]);
    // The action works: plugin.update copies the laptop's tree, hash-checked, and asks on the desktop's own card.
    const offered = (await b.m["plugin.update"]!({ list: true }, APP)) as { offered?: { id: string }[] };
    expect(offered.offered?.map((o) => o.id)).toEqual(["hand"]);
    const done = (await b.m["plugin.update"]!({ id: "hand" }, APP)) as { updated: { id: string }[] };
    await b.sync.list.settled("hand");
    const onB = b.opened.registry.get("hand")!;
    console.log(`row: plugin.update on the desktop: updated ${done.updated.map((u) => u.id)}, tree ${onB.treeHash === t2 ? "T2" : "?"}, state ${onB.state}, OK card ${b.opened.registry.okCards().some((c) => c.id === "hand")}`);
    expect([done.updated.map((u) => u.id), onB.treeHash, onB.state, onB.okHash, b.opened.registry.okCards().some((c) => c.id === "hand")]).toEqual([["hand"], t2, "found", undefined, true]);
    await waitFor("no more problems", () => b.sync.list.problems().length === 0);
  });

  test("updating a held local plugin whose new files are in place but can't be read says the new files are in place", async () => {
    const w = await world(["Laptop", "Desktop"]);
    w.publish(INDEX, { index: 1, name: "Index", plugins: [] });
    const [a, b] = [await w.open("Laptop"), await w.open("Desktop")];
    await w.link(a, b);
    await installHand(a, "hand", false);
    await waitFor("hand on B", () => b.opened.registry.get("hand") !== undefined && b.opened.registry.okCards().length > 0);
    const t2 = await editTree(a, "hand", "Shuffle twice.");
    await waitFor("B holds T2 back", () => b.sync.list.problems().some((p) => p.id === "hand"));
    // The copy goes in, then reading the folder fails.
    const folders = b.opened.folders as { refresh: (dir: string) => Promise<unknown> };
    folders.refresh = async () => { throw new Error("the folder couldn't be read"); };
    let message = "";
    let code = "";
    try {
      await b.m["plugin.update"]!({ id: "hand" }, APP);
    } catch (err) {
      message = (err as Error).message;
      code = (err as { data?: { code?: string } }).data?.code ?? "";
    }
    delete (folders as { refresh?: unknown }).refresh;
    console.log(`row: held local update, files in place but unreadable: ${code}: ${message}`);
    expect(code).toBe("failed");
    expect(message).toContain("the new files are already in place here, but reading them failed (the folder couldn't be read)");
    expect(readFileSync(join(b.home, "plugins", "hand", "skills", "tarot", "SKILL.md"), "utf8")).toContain("Shuffle twice.");
    expect(typeof t2).toBe("string");
  });

  test("an update that adds a part switched off elsewhere lands with that part off", async () => {
    const { w, a, b, luna } = await twoWithLuna(tree("luna"), ["Laptop", "Desktop"]);
    const t1 = await installOn(a, "luna");
    await waitFor("B holds the OK", () => b.opened.registry.get("luna")?.okHash === t1);
    // The added part runs code (a local server with a script), so the update asks again on B's read and the carried OK lands only in `#countOk`.
    const deck = [
      { path: "plugins/deck/moss.json", data: JSON.stringify({ manifest: 1, name: "Deck", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, contributes: SERVER }) },
      { path: "plugins/deck/bin/run.sh", data: "#!/bin/sh\necho hi\n", mode: 0o755 },
    ];
    const v2 = await onIndexAs(w, "luna", tree("luna", { version: "1.1.0" }, deck), "1.1.0");
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna, v2] }] });
    await b.opened.indexes!.refresh();
    // While luna is OK'd at the new tree on B, its new part must already be off.
    const onWhileOkd: string[] = [];
    // The read of the new tree does not OK it: the OK lands only afterwards, in `#countOk`.
    const okAtRead: (string | undefined)[] = [];
    b.opened.registry.watch(() => {
      const r = b.opened.registry.get("luna");
      const d = b.opened.registry.get("luna/deck");
      if (r?.treeHash === v2.hash && okAtRead.length === 0) okAtRead.push(r.okHash === v2.hash ? "ok'd" : "not ok'd");
      if (r?.okHash === v2.hash && d !== undefined && d.enabled !== false) onWhileOkd.push(d.state);
    });
    // The record of the update names the new part as switched off.
    const rec = a.sync.list.read("luna")!;
    b.sync.list.apply("luna", { ...rec, treeHash: v2.hash, version: "1.1.0", index: { url: INDEX, version: "1.1.0" }, ok: { ...rec.ok!, treeHash: v2.hash }, switches: { "luna/deck": false } }, { writer: a.d.id, via: a.d.id });
    await waitFor("B on T2", () => b.opened.registry.get("luna")?.treeHash === v2.hash && b.opened.registry.get("luna")?.okHash === v2.hash);
    await b.sync.list.settled("luna");
    console.log(`row: update adding a part switched off elsewhere: B's luna/deck enabled=${b.opened.registry.get("luna/deck")?.enabled}, seen on while OK'd ${JSON.stringify(onWhileOkd)}, OK state when the new tree was first read ${JSON.stringify(okAtRead)}`);
    expect(okAtRead).toEqual(["not ok'd"]);
    expect([b.opened.registry.get("luna/deck")?.enabled, onWhileOkd]).toEqual([false, []]);
  });

  test("a plugin pinned on the desktop is not moved by a carried OK; the page says why", async () => {
    const { w, a, b, luna } = await twoWithLuna(tree("luna"), ["Laptop", "Desktop"]);
    const t1 = await installOn(a, "luna");
    await waitFor("B holds the OK", () => b.opened.registry.get("luna")?.okHash === t1);
    await b.m["plugin.pin"]!({ id: "luna", pinned: true }, APP);
    const v2 = await onIndexAs(w, "luna", tree("luna", { version: "1.1.0" }, [{ path: "skills/more/SKILL.md", data: "---\nname: more\ndescription: More\n---\nMore.\n" }]), "1.1.0");
    w.publish(INDEX, { index: 1, name: "Index", plugins: [{ id: "luna", versions: [luna, v2] }] });
    await a.opened.indexes!.refresh();
    await a.m["plugin.update"]!({ id: "luna" }, APP);
    await waitFor("B says it is pinned", () => b.sync.list.problems().some((p) => p.id === "luna"));
    console.log(`row: pinned on B: ${b.sync.list.problems()[0]!.why}`);
    expect([b.opened.registry.get("luna")!.treeHash, b.sync.list.problems()[0]!.why]).toEqual([t1, expect.stringContaining("it is pinned here")]);
  });

  test("a development folder of the same id is never replaced", async () => {
    const { a, b } = await twoWithLuna(tree("luna"), ["Laptop", "Desktop"]);
    const t1 = await installOn(a, "luna");
    await waitFor("B holds the OK", () => b.opened.registry.get("luna")?.okHash === t1);
    // A development folder of the same id stands over it on the desktop.
    const dev = join(b.home, "dev", "luna");
    mkdirSync(dev, { recursive: true });
    writeFileSync(join(dev, "moss.json"), MANIFEST("luna", { version: "0.0.1" }));
    b.opened.registry.put({ id: "luna", manifest: { manifest: 1, id: "luna", name: "luna", version: "0.0.1" } as never, source: "dev", dev: true, approved: true, folder: dev });
    const installedFolder = join(b.home, "plugins", "luna");
    const before = readdirSync(installedFolder, { recursive: true }).length;
    const t2 = await editTree(a, "luna", "Shuffle twice.");
    expect(a.opened.registry.get("luna")!.okHash).toBe(t2);
    await waitFor("B names the folder", () => b.sync.list.problems().some((p) => p.id === "luna"), 10_000);
    await b.sync.list.settled();
    console.log(`row: development folder on B: ${b.sync.list.problems()[0]!.why.slice(0, 120)}; its folder untouched ${readFileSync(join(dev, "moss.json"), "utf8").includes("0.0.1")}`);
    expect([b.opened.registry.get("luna")!.dev, readFileSync(join(dev, "moss.json"), "utf8").includes("0.0.1"), readdirSync(installedFolder, { recursive: true }).length]).toEqual([true, true, before]);
    expect(b.sync.list.problems()[0]!.why).toContain("development folder");
  });
});
