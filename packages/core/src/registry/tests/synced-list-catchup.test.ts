// The synced plugin list on a computer whose list is empty at start (its file lost, or restored from an older copy): it
// meets the person's other computers first (one bounded pull from each linked one) and only then reads its own plugins
// into the list, so what the others hold, a removal included, is taken before this computer sends a record of its own.
// Two computers on the in-memory link network, each with its own MOSS home and plugin registry.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { makeLinkCluster, type ClusterDevice } from "../../links/testing";
import { pluginRegistryMethods, removeForSync } from "../../plugin-host/registry-methods";
import { PLUGIN_LIST_SCAN_MS, startPluginListSync, type PluginListSync } from "../../sync/plugins";
import { openPluginRegistry, type OpenedRegistry } from "../open";
import { validatePluginFolder } from "../validate";
import type { IndexFetch } from "../indexes/client";
import { unpackTarGz } from "../indexes/unpack";
import { canonicalJson } from "../synced-list";
import { tgz, type TarEntry } from "../indexes/tests/tar-fixture";
import { fileWritesSettled } from "../../file-writes";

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
const tree = (id: string): TarEntry[] => [
  { path: "moss.json", data: JSON.stringify({ manifest: 1, id, name: id, version: "1.0.0" }) },
  { path: "skills/tarot/SKILL.md", data: "---\nname: tarot\ndescription: Reads cards\n---\nShuffle.\n" },
];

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
  logs: string[];
  /** Set `hidden` to show this computer's stream no links (nothing is pushed or pulled), with no event either way. */
  view: { hidden: boolean };
  stop(): void;
}

/** A computer's transport that can show its stream no links; the link itself stays up. */
function hideable(real: ClusterDevice["transport"], view: { hidden: boolean }): Pick<ClusterDevice["transport"], "connect" | "handle" | "links" | "watch"> {
  return {
    connect: (peer, opts) => real.connect(peer, opts), handle: (method, fn) => real.handle(method, fn),
    links: () => (view.hidden ? [] : real.links()), watch: (fn) => real.watch(fn),
  };
}

/** One computer's whole life: `open` starts it (as the daemon does, the first look in the background), `stop` ends it. */
async function world(names: string[], ids: string[]) {
  const c = await makeLinkCluster(names, { clock, pairAll: false });
  stops.push(() => c.close());
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) await c.pair(names[i]!, names[j]!);
  const files = new Map<string, Uint8Array>();
  const fetch: IndexFetch = async (url) => {
    const b = files.get(url);
    if (b === undefined) throw new Error("it answered 404");
    return b;
  };
  const plugins: { id: string; versions: { version: string; url: string; hash: string }[] }[] = [];
  for (const id of ids) {
    const entries = tree(id);
    const dir = join(temp("moss-hash-"), "p");
    unpackTarGz(tgz(entries), dir);
    const treeHash = (await validatePluginFolder(dir)).treeHash!;
    const url = `https://plugins.example.test/${id}.tar.gz`;
    files.set(url, tgz(entries));
    plugins.push({ id, versions: [{ version: "1.0.0", url, hash: treeHash }] });
  }
  files.set(INDEX, new TextEncoder().encode(JSON.stringify({ index: 1, name: "Index", plugins })));
  let t = Date.UTC(2026, 11, 10, 12);
  const now = () => (t += 1_000);
  const secretsOf = new Map<string, MemorySecretStore>();
  const open = async (name: string, home = temp(`moss-catchup-${name}-`), o: { firstCatchUpMs?: number; firstCatchUpGraceMs?: number } = {}): Promise<Computer> => {
    const d = c.devices.get(name)!;
    const secrets = secretsOf.get(name) ?? new MemorySecretStore();
    secretsOf.set(name, secrets);
    const opened = await openPluginRegistry({
      mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, unsigned: false, settleMs: 50,
      indexes: { cacheDir: join(home, "plugins-state", "index-cache"), fetch },
    });
    if (!opened.indexes!.urls().includes(INDEX)) opened.indexes!.add(INDEX);
    await opened.indexes!.refresh();
    const logs: string[] = [];
    const view = { hidden: false };
    let sync: PluginListSync | undefined;
    const removal = { opened, home, host: {}, indexes: opened.indexes!, updater: opened.updater!, onRemoved: (id: string) => sync?.removed(id) };
    sync = await startPluginListSync({
      opened, home, os: "macos", self: d.id, key: d.key, name: () => name, secrets, transport: hideable(d.transport, view), devices: d.registry, now,
      firstScanInBackground: true, firstCatchUpMs: 3_000, firstCatchUpGraceMs: 100, ...o,
      remove: (id) => removeForSync(removal, id),
      log: (l) => void logs.push(l),
    });
    const m = pluginRegistryMethods({
      opened, host: { restart: async () => {} }, home, indexes: opened.indexes!, updater: opened.updater!,
      pluginList: sync.list, computerNames: () => names, onRemoved: (id) => sync!.removed(id),
    });
    const me: Computer = { name, d, home, opened, m, sync, logs, view, stop: () => { sync!.stop(); opened.close(); } };
    stops.push(() => me.stop());
    return me;
  };
  const link = async (a: Computer, b: Computer) => void (await a.d.transport.connect(b.d.id));
  return { c, open, link };
}

const install = async (x: Computer, id: string) => {
  const r = (await x.m["plugin.install"]!({ source: { from: "index", id } }, APP)) as { treeHash: string };
  await x.opened.registry.approve(id, r.treeHash);
};
/** The file the list keeps its records in, lost; `streamToo` also loses the stream's own copy of the records. */
const loseList = (home: string, streamToo = false) => {
  unlinkSync(join(home, "plugins-state", "synced.json"));
  if (streamToo) unlinkSync(join(home, "sync", "plugin-list.json"));
};
const caughtUpLine = (x: Computer) => x.logs.filter((l) => l.includes("none of your other environments answered"));

/** A and B linked (Gamma paired with both, never started), luna installed on A with Gamma opted out of it and nova beside
 *  it; B has both. Then B stops and its list file is lost. */
async function bLostItsList(streamToo = false) {
  const w = await world(["Alpha", "Beta", "Gamma"], ["luna", "nova"]);
  const a = await w.open("Alpha");
  const b0 = await w.open("Beta");
  await w.link(a, b0);
  await install(a, "luna");
  await install(a, "nova");
  await waitFor("A's records", () => a.sync.list.read("luna") !== undefined && a.sync.list.read("nova") !== undefined);
  a.sync.list.setOptedOut("luna", w.c.devices.get("Gamma")!.id, true);
  await a.m["plugin.setScope"]!({ id: "nova", scope: "agents" }, APP);
  await waitFor("both on B", () => b0.sync.list.read("luna")?.optedOut !== undefined && b0.sync.list.read("nova")?.scopes !== undefined);
  await b0.sync.list.settled();
  b0.stop();
  // Both files are written behind: one still on its way would put the lost file back (the engine's stop waits for them too).
  await fileWritesSettled();
  expect(existsSync(join(b0.home, "plugins-state", "synced.json")) && existsSync(join(b0.home, "sync", "plugin-list.json"))).toBe(true);
  loseList(b0.home, streamToo);
  return { w, a, b0 };
}

describe("an empty plugin list meets the other environments first", () => {
  for (const streamToo of [false, true]) test(`a plugin removed on A while B's list was lost stays removed: B takes the removal, A does not get it back (${streamToo ? "the stream's own state lost too" : "only the list file lost"})`, async () => {
    const { w, a, b0 } = await bLostItsList(streamToo);
    await a.m["plugin.remove"]!({ id: "luna" }, APP);
    const b = await w.open("Beta", b0.home);
    expect(b.opened.registry.get("luna")).toBeDefined();
    await b.sync.firstReading;
    await b.sync.list.settled();
    await Bun.sleep(500);
    console.log(`row: A removed luna while B's list was lost: B holds luna=${b.opened.registry.get("luna") !== undefined}, A holds luna=${a.opened.registry.get("luna") !== undefined}, A's record deleted=${a.sync.stream.meta("luna")?.deleted}`);
    expect([b.opened.registry.get("luna") !== undefined, a.opened.registry.get("luna") !== undefined, a.sync.stream.meta("luna")?.deleted, b.sync.stream.meta("luna")?.deleted]).toEqual([false, false, true, true]);
    expect(b.opened.registry.get("nova")).toBeDefined();
    expect(caughtUpLine(b)).toEqual([]);
  });

  test("the per-computer choices and the order on A's record survive B's empty start", async () => {
    const { w, a, b0 } = await bLostItsList(true);
    const before = { luna: canonicalJson(a.sync.list.read("luna")), nova: canonicalJson(a.sync.list.read("nova")) };
    const stamps = [a.sync.stream.meta("luna")!.ts, a.sync.stream.meta("nova")!.ts];
    const b = await w.open("Beta", b0.home);
    await b.sync.firstReading;
    await b.sync.list.settled();
    await Bun.sleep(300);
    console.log(`row: A's choices after B's empty start: optedOut=${JSON.stringify(a.sync.list.read("luna")?.optedOut)}, scopes=${JSON.stringify(a.sync.list.read("nova")?.scopes)}, ranks=${a.sync.list.read("luna")?.rank},${a.sync.list.read("nova")?.rank}; B holds the same=${canonicalJson(b.sync.list.read("luna")) === before.luna}`);
    expect([canonicalJson(a.sync.list.read("luna")), canonicalJson(a.sync.list.read("nova"))]).toEqual([before.luna, before.nova]);
    expect([a.sync.stream.meta("luna")!.ts, a.sync.stream.meta("nova")!.ts]).toEqual(stamps);
    expect([canonicalJson(b.sync.list.read("luna")), canonicalJson(b.sync.list.read("nova"))]).toEqual([before.luna, before.nova]);
    expect(caughtUpLine(b)).toEqual([]);
  });

  test("nobody linked within the bound: it goes on as today, a plugin only B has is sent, and one log line says so", async () => {
    const w = await world(["Alpha", "Beta"], ["nova"]);
    const b = await w.open("Beta", undefined, { firstCatchUpMs: 3_000 });
    await install(b, "nova");
    expect(b.sync.stream.ids()).toEqual([]);
    const t0 = Date.now();
    await b.sync.firstReading;
    await waitFor("nova in B's stream", () => b.sync.stream.meta("nova") !== undefined);
    console.log(`row: no link for ${Date.now() - t0} ms; log: ${JSON.stringify(caughtUpLine(b))}; nova in B's list=${b.sync.list.read("nova") !== undefined}`);
    expect(caughtUpLine(b)).toEqual(["plugins sync: none of your other environments answered within 3 s; this environment's plugins go into the list without their records"]);
    expect(b.sync.list.read("nova")).toBeDefined();
  });

  test("no other paired environment, or a list that has entries: no wait and no log line", async () => {
    const solo = await world(["Solo"], ["nova"]);
    const s = await solo.open("Solo", undefined, { firstCatchUpMs: 5_000 });
    await install(s, "nova");
    await s.sync.firstReading;
    await waitFor("nova in its list", () => s.sync.list.read("nova") !== undefined);
    const w = await world(["Alpha", "Beta"], ["nova"]);
    const b1 = await w.open("Beta", undefined, { firstCatchUpMs: 50 });
    await install(b1, "nova");
    await b1.sync.firstReading;
    await waitFor("nova in B's list", () => b1.sync.list.read("nova") !== undefined);
    b1.stop();
    const t1 = Date.now();
    const b2 = await w.open("Beta", b1.home, { firstCatchUpMs: 5_000 });
    await b2.sync.firstReading;
    console.log(`row: restart with a list ready in ${Date.now() - t1} ms; log lines: solo ${s.logs.filter((l) => l.includes("answered")).length}, restarted ${caughtUpLine(b2).length}`);
    expect(Date.now() - t1).toBeLessThan(2_000);
    expect([...caughtUpLine(s), ...caughtUpLine(b2)]).toEqual([]);
  });

  test("a link that comes up during the bound is pulled from; a local install during the wait goes out after the catch-up, not ahead of it", async () => {
    const w = await world(["Alpha", "Beta"], ["luna", "nova"]);
    const a = await w.open("Alpha");
    await install(a, "luna");
    await waitFor("luna in A's list", () => a.sync.list.read("luna") !== undefined);
    const b = await w.open("Beta", undefined, { firstCatchUpMs: 5_000 });
    await install(b, "nova");
    await Bun.sleep(300);
    console.log(`row: during the wait: B's list has ${JSON.stringify(b.sync.list.list())}, B's stream has ${JSON.stringify(b.sync.stream.ids())}, A holds nova=${a.opened.registry.get("nova") !== undefined}`);
    expect([b.sync.list.list(), b.sync.stream.ids()]).toEqual([[], []]);
    await b.d.transport.connect(a.d.id);
    await b.sync.firstReading;
    await waitFor("luna on B and nova on A", () => b.opened.registry.get("luna") !== undefined && a.opened.registry.get("nova") !== undefined);
    console.log(`row: after the link came up: luna on B=${b.opened.registry.get("luna") !== undefined}, nova on A=${a.opened.registry.get("nova") !== undefined}`);
    expect(caughtUpLine(b)).toEqual([]);
  });

  test("stopped during the wait: nothing is read into the list afterwards, and nothing is left unhandled", async () => {
    const w = await world(["Alpha", "Beta"], ["nova"]);
    const b = await w.open("Beta", undefined, { firstCatchUpMs: 5_000 });
    await install(b, "nova");
    b.sync.stop();
    await b.sync.firstReading;
    await Bun.sleep(300);
    console.log(`row: stopped during the wait: list ${JSON.stringify(b.sync.list.list())}, stream ${JSON.stringify(b.sync.stream.ids())}, log lines ${caughtUpLine(b).length}`);
    expect([b.sync.list.list(), b.sync.stream.ids(), caughtUpLine(b)]).toEqual([[], [], []]);
  });

  test("the wait ends at once when every paired environment has answered, not after the grace or the bound", async () => {
    const w = await world(["Alpha", "Beta"], ["luna"]);
    const a = await w.open("Alpha");
    await install(a, "luna");
    await waitFor("luna in A's list", () => a.sync.list.read("luna") !== undefined);
    const b = await w.open("Beta", undefined, { firstCatchUpMs: 20_000, firstCatchUpGraceMs: 20_000 });
    await b.d.transport.connect(a.d.id);
    const t0 = Date.now();
    await b.sync.firstReading;
    console.log(`row: the only other environment answered; the first reading came after ${Date.now() - t0} ms of a 20 s bound`);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(caughtUpLine(b)).toEqual([]);
  });
});

/** Runs `fn` with every `setInterval(…, from)` it starts made `to` ms (a stand-in for waiting out the real interval). */
async function withIntervalsOf<T>(from: number, to: number, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.setInterval;
  globalThis.setInterval = ((f: () => void, ms?: number, ...r: unknown[]) => real(f, ms === from ? to : ms, ...r)) as typeof setInterval;
  try {
    return await fn();
  } finally {
    globalThis.setInterval = real;
  }
}

describe("the plugin list's own timer", () => {
  test("a plugin-list change a linked environment missed while the link stayed up arrives at the next tick, with no link change", async () => {
    const w = await world(["Alpha", "Beta", "Gamma"], ["luna"]);
    const gamma = w.c.devices.get("Gamma")!.id;
    const a = await w.open("Alpha");
    await install(a, "luna");
    await waitFor("luna in A's list", () => a.sync.list.read("luna") !== undefined);
    // B is started as the daemon starts it, with no interval given: the stream's timer is the default one, run here every 100 ms.
    const b = await withIntervalsOf(PLUGIN_LIST_SCAN_MS, 100, () => w.open("Beta"));
    await w.link(b, a);
    await b.sync.firstReading;
    await waitFor("luna on B", () => b.sync.list.read("luna") !== undefined);
    // Both computers' streams are shown no links: A's change is not pushed and B's tick has nobody to pull from.
    a.view.hidden = true;
    b.view.hidden = true;
    a.sync.list.setOptedOut("luna", gamma, true);
    await Bun.sleep(400);
    const missed = b.sync.list.read("luna")?.optedOut === undefined;
    b.view.hidden = false;
    await waitFor("A's change on B at a tick", () => b.sync.list.read("luna")?.optedOut !== undefined, 5_000);
    console.log(`row: A's change missed while the link stayed up: B lacked it before the tick=${missed}; B holds it after=${JSON.stringify(b.sync.list.read("luna")?.optedOut)}`);
    expect(missed).toBe(true);
    expect(canonicalJson(b.sync.list.read("luna"))).toBe(canonicalJson(a.sync.list.read("luna")));
    expect(b.logs.filter((l) => l.includes("(busy)"))).toEqual([]);
  });

  test("without scanEveryMs the stream is given PLUGIN_LIST_SCAN_MS", async () => {
    const w = await world(["Alpha"], []);
    const seen: (number | undefined)[] = [];
    const real = globalThis.setInterval;
    globalThis.setInterval = ((fn: () => void, ms?: number, ...r: unknown[]) => (seen.push(ms), real(fn, ms, ...r))) as typeof setInterval;
    try {
      await w.open("Alpha");
    } finally {
      globalThis.setInterval = real;
    }
    console.log(`row: intervals started by startPluginListSync: ${JSON.stringify(seen)} (PLUGIN_LIST_SCAN_MS=${PLUGIN_LIST_SCAN_MS})`);
    expect(seen).toContain(PLUGIN_LIST_SCAN_MS);
  });
});
