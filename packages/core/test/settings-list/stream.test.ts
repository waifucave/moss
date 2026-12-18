// The one settings list between environments (G1), over real links and the real record stream: a change made on one
// environment for another lands in the other's handler and comes back to the first as its record; a record about an
// environment that another one wrote is not taken.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LINK_FEATURE_SETTINGS } from "@waifucave/moss-protocol";
import { SystemClock } from "../../src/clock/system-clock";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import { makeLinkCluster, type ClusterDevice } from "../../src/links/testing";
import { RecordStream, type RecordSource } from "../../src/sync/record-stream";
import type { SettingsSources } from "../../src/settings-list/entries";
import { mountSettingsLink } from "../../src/settings-list/rpc";
import { recordEntries, SettingsList, type StoredSettingsRecord } from "../../src/settings-list/service";
import { SETTINGS_LIST_STREAM_PREFIX } from "@waifucave/moss-protocol";

const clock = new SystemClock();
setDefaultTimeout(20_000);
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

async function waitFor(cond: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

function sourcesFor(name: string, device: string) {
  let appearance = "system";
  const sources: SettingsSources = {
    self: () => ({ name, device, os: "macos", level: "ask-risky" }),
    mainName: () => "Studio",
    async call(method, params) {
      if (method === "ui.settings") return { picks: [], lists: [], appearance };
      if (method === "ui.set") { appearance = (params as { patch: { appearance: string } }).patch.appearance; return { applied: true }; }
      if (method === "device.relay.get") return { mode: "n0" };
      return {};
    },
    async setLevel() {},
    attach: () => undefined,
    async setAttach() {},
    pluginsWithSettings: () => [],
    storedKeys: async () => [],
    botsHere: async () => [],
  };
  return { sources, get appearance() { return appearance; } };
}

async function world() {
  const names = ["Studio", "Beta", "Gamma"];
  const c = await makeLinkCluster(names, { clock });
  stops.push(() => c.close());
  const d = (n: string): ClusterDevice => c.devices.get(n)!;
  const all = names.map((n) => ({ name: n, device: d(n).id }));
  const make = async (n: string) => {
    const home = mkdtempSync(join(tmpdir(), "moss-settings-stream-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const src = sourcesFor(n, d(n).id);
    let records: Record<string, StoredSettingsRecord> = {};
    const events: { computer: string; ids: string[] }[] = [];
    let stream: RecordStream<string> | undefined;
    const list = new SettingsList({
      sources: src.sources,
      computers: () => all.map((x) => ({ ...x, self: x.name === n, online: true })),
      peerFeatures: () => [LINK_FEATURE_SETTINGS],
      request: async (device, method, params) => (await d(n).transport.connect(device)).request(method, params),
      recordTime: (device) => stream?.meta(device)?.ts,
      store: { read: () => ({ ...records }), write: (x) => { records = x; } },
      published: (device) => void stream?.changed(device),
      emit: (e) => events.push({ computer: e.computer, ids: e.ids }),
      now: () => clock.now(),
    });
    stops.push(mountSettingsLink(d(n).transport, { list: () => list, isPairedComputer: (x) => d(n).registry.get(x)?.runsCore === true, peerFeatures: () => [LINK_FEATURE_SETTINGS] }));
    stream = await RecordStream.start<string>({
      home, prefix: SETTINGS_LIST_STREAM_PREFIX, fileName: "settings-list-records", self: d(n).id, key: d(n).key, store: new MemorySecretStore(),
      transport: d(n).transport, registry: d(n).registry, now: () => clock.now(), source: list.recordSource(),
    });
    stops.push(() => stream?.close());
    await list.refresh();
    return { list, src, events, get records() { return records; } };
  };
  return { c, d, make };
}

describe("the settings list between environments", () => {
  test("a change made on Studio for Beta lands in Beta's handler, and Studio lists it from Beta's record", async () => {
    const w = await world();
    const studio = await w.make("Studio");
    const beta = await w.make("Beta");
    await w.d("Studio").transport.connect(w.d("Beta").id);
    await waitFor(() => studio.records[w.d("Beta").id] !== undefined);

    const r = await studio.list.set({ kind: "app" }, { computer: "Beta", id: "ui.appearance", value: "dark" });
    expect(r.entry.value).toBe("dark");
    expect(beta.src.appearance).toBe("dark");
    // Beta announces its own change, and its record reaches Studio, which announces it for Beta.
    expect(beta.events.some((e) => e.computer === "Beta" && e.ids.includes("ui.appearance"))).toBe(true);
    const betaId = w.d("Beta").id;
    await waitFor(() => recordEntries(studio.records[betaId]?.text ?? "[]").find((e) => e.id === "ui.appearance")?.value === "dark");
    expect(studio.events.at(-1)).toEqual({ computer: "Beta", ids: expect.arrayContaining(["ui.appearance"]) });
    const [listed] = await studio.list.list({ kind: "phone", device: "f".repeat(32) }, "Beta");
    expect(listed!.entries.find((e) => e.id === "ui.appearance")!.value).toBe("dark");
    expect(listed!.asOf).toBeGreaterThan(0);
  });

  test("a record about Beta that Gamma wrote is not taken; Beta's own record still arrives", async () => {
    const w = await world();
    const studio = await w.make("Studio");
    const betaId = w.d("Beta").id;
    // Gamma holds a record under Beta's id (its stream signs it as Gamma's).
    const home = mkdtempSync(join(tmpdir(), "moss-settings-gamma-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const items = new Map<string, string>([[betaId, JSON.stringify([{ id: "ui.appearance", section: "appearance", title: "Light or dark", apps: ["moss"], kind: "choice", value: "purple", belongs: "computer", rule: "open" }])]]);
    const gammaSource: RecordSource<string> = {
      list: () => [...items.keys()], read: (id) => items.get(id), apply: (id, v) => { if (v === undefined) items.delete(id); else items.set(id, v); },
      encode: (v) => v, decode: (t) => t, accepts: () => true,
    };
    const gamma = await RecordStream.start<string>({
      home, prefix: SETTINGS_LIST_STREAM_PREFIX, fileName: "settings-list-records", self: w.d("Gamma").id, key: w.d("Gamma").key, store: new MemorySecretStore(),
      transport: w.d("Gamma").transport, registry: w.d("Gamma").registry, now: () => clock.now(), source: gammaSource,
    });
    stops.push(() => gamma.close());
    await gamma.changed(betaId);
    await w.d("Gamma").transport.connect(w.d("Studio").id);
    await Bun.sleep(300);
    expect(studio.records[betaId]).toBeUndefined();

    await w.make("Beta");
    await w.d("Studio").transport.connect(betaId);
    await waitFor(() => studio.records[betaId] !== undefined);
    const shown = recordEntries(studio.records[betaId]!.text).find((e) => e.id === "ui.appearance");
    expect(shown?.value).toBe("system");
  });
});
