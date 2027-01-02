// The one settings list's engine side (G1), row by row, over fake handlers.
import { Telemetry } from "../../src/telemetry";
import { deskLevelFrom } from "../../src/notify/desk-notices";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { describe, expect, jest, test } from "bun:test";
import { LINK_FEATURE_SETTINGS, LINK_FEATURE_SETTINGS_ICON, type Level, type SettingsRecordEntry } from "@waifucave/moss-protocol";
import { isContractError } from "../../src/contracts/common";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeComputerRegistry } from "../../src/contracts/fakes/computer-registry";
import type { SettingsSources } from "../../src/settings-list/entries";
import { agentsPerBotFrom, helperLimitFrom, scriptToolFrom, Settings, toolTypeFrom } from "../../src/settings";
import { setRuntimeVersionForTestsOnly } from "../../src/runtime-sdk/versions";
import { SETTINGS_RECORD_MAX_BYTES, SettingsList, recordEntries, type SettingsComputer, type StoredSettingsRecord } from "../../src/settings-list/service";
import { settingsListWiring } from "../../src/settings-list/wiring";
import type { SettingsCaller } from "../../src/settings-list/who";

const SELF = "a".repeat(32);
const BETA = "b".repeat(32);
const GAMMA = "c".repeat(32);
const SECRET = "sk-test-dummy123";

function world(o: { /** The listener's list says there are more. */ open?: true; peerList?: unknown; betaOnline?: boolean; betaFeatures?: string[] | undefined; /** Beta's MOSS takes them by the one door. */ door?: boolean } = {}) {
  const calls: { method: string; params: unknown }[] = [];
  // The level goes to the environments' registry (the contract fake), which refuses a raise without a proof.
  const registry = new FakeComputerRegistry({ clock: new FakeClock(), self: { name: "Studio", device: SELF } });
  void registry.setLevel("Studio", "ask-risky");
  let start: Level | undefined;
  const levelProofs: (string | undefined)[] = [];
  let appearance = "system";
  let attach: string | undefined;
  const sources: SettingsSources = {
    self: () => ({ name: "Studio", device: SELF, os: "macos", level: registry.self().level, codingStart: start ?? registry.self().level }),
    mainName: () => "Studio",
    async call(method, params) {
      calls.push({ method, params });
      switch (method) {
        case "ui.settings": return { picks: [], lists: [], appearance };
        case "ui.set": appearance = (params as { patch: { appearance: string } }).patch.appearance ?? appearance; return { applied: true };
        case "plugin.ui": return { plugins: [] };
        case "plugin.list": return { plugins: [] };
        case "device.relay.get": return { mode: "n0" };
        case "screen.permissions": return { available: true, screenRecording: false, accessibility: false };
        case "models.list": return { models: [{ id: "anthropic/claude-x", name: "Claude X", providerName: "Anthropic" }], default: "anthropic/claude-x" };
        case "plugin.settings.get": return { settings: [
          { key: "speakReplies", type: "boolean", title: "Speak replies", scope: "account", required: false, value: true, set: false },
          { key: "token", type: "secret", title: "Token", scope: "account", required: false, set: true },
          { key: "listener", type: "string", title: "Writes down what you say", scope: "account", required: false, value: "", set: false, choices: true },
        ] };
        case "tool.permissions": return { plugins: [] };
        default: return {};
      }
    },
    async setCodingStart(l) { start = l; },
    async setLevel(l, proof) { start ??= registry.self().level; levelProofs.push(proof); await registry.setLevel("Studio", l, proof ? { via: proof } : undefined); },
    attach: () => attach,
    async setAttach(m) { attach = m; },
    pluginsWithSettings: () => ["moss/voice"],
    pluginChoices: async (pluginId, key) => (pluginId === "moss/voice" && key === "listener" ? [
      { value: "a#mac", title: "This Mac", detail: "free", now: true }, { value: "b#cloud", title: "Cloud", detail: "$1 an hour", help: "Your words go to Cloud." },
      { value: "c#later", title: "Later", off: "add your Later key in Settings first" }, { title: "no value" }, "not a choice", ...(o.open ? [{ more: true }] : []),
    ] : undefined),
    storedKeys: async () => [{ pluginId: "moss/model-anthropic", index: 0, name: "Anthropic" }],
    botsHere: async () => [],
  };
  const events: { computer: string; ids: string[] }[] = [];
  const requests: { device: string; method: string; params: unknown }[] = [];
  let records: Record<string, StoredSettingsRecord> = {};
  let fileReads = 0;
  const computers: SettingsComputer[] = [
    { name: "Studio", device: SELF, self: true, online: true },
    { name: "Beta", device: BETA, self: false, online: o.betaOnline ?? true },
  ];
  const list = new SettingsList({
    sources,
    computers: () => computers,
    peerFeatures: (d) => (d === BETA && (o.betaOnline ?? true) ? ("betaFeatures" in o ? o.betaFeatures : [LINK_FEATURE_SETTINGS]) : undefined),
    ...(o.door ? { carry: async (computer: string, method: string, params: Record<string, unknown>) => { requests.push({ device: computer, method, params }); return method === "settings.set" ? { applied: true, entry: { id: params["id"], section: "appearance", title: "Light or dark", apps: ["moss"], kind: "choice", value: "dark", belongs: "computer", change: "yes", asOf: 5 } } : method === "settings.icon" ? { png: null } : { choices: [] }; } } : {}),
    async request(device, method, params) {
      requests.push({ device, method, params });
      if (method === "settings.choices" && o.peerList !== undefined) return o.peerList;
      return { applied: true, entry: { id: "ui.appearance", section: "appearance", title: "Light or dark", apps: ["moss"], kind: "choice", value: "dark", belongs: "computer", change: "yes", asOf: 5 } };
    },
    store: { read: () => { fileReads++; return { ...records }; }, write: (all) => { records = all; } },
    emit: (e) => events.push({ computer: e.computer, ids: e.ids }),
    now: () => 1_000,
  });
  return { list, sources, calls, events, requests, levelProofs, registry, get fileReads() { return fileReads; }, get level(): Level { return registry.self().level; }, get records() { return records; }, set records(r) { records = r; } };
}

test("the person alone turns on telemetry, and the preview is read live outside the record", async () => {
  const { list, sources } = world();
  const telemetry = sources.telemetry = new Telemetry({ url: "https://example.invalid", maySend: async () => false, save() {} });
  const entries = (await list.list(phone, "Studio"))[0]!.entries.filter(e => e.section === "telemetry");
  expect(entries.filter(e => e.kind === "toggle").map(e => e.value)).toEqual([false, false, false, false]);
  const change = { computer: "Studio", id: "telemetry.tools", value: true };
  expect((await refusal(list.set(app, { ...change, byBot: true }))).code).toBe("refused");
  expect((await list.set(phone, change)).entry.value).toBe(true);
  const before = await list.recordSource().read(SELF);
  telemetry.tool("Read", true);
  expect((await list.choicesHere("telemetry.preview")).map(c => c.title).join("")).toBe(telemetry.preview());
  await list.refresh();
  const record = await list.recordSource().read(SELF);
  expect(record).toContain("telemetry.preview");
  expect(record).toEqual(before);
  await list.set(phone, { ...change, value: false });
  expect(telemetry.preview()).toBe("[]");
});

const app: SettingsCaller = { kind: "app" };
const cli: SettingsCaller = { kind: "cli" };
const phone: SettingsCaller = { kind: "phone", device: GAMMA };

const refusal = async (p: Promise<unknown>): Promise<{ code: string; message: string }> => {
  const e = await p.then(() => undefined, (x: unknown) => x);
  if (!isContractError(e)) throw new Error(`expected a refusal, got ${String(e)}`);
  return { code: e.code, message: e.message };
};

describe("this environment's list", () => {
  test("opening local settings leaves the other environments' file alone", async () => {
    const w = world();
    for (let i = 0; i < 10; i++) await w.list.list(app, "Studio");
    expect(w.fileReads).toBe(0);
    expect(await w.list.list(app)).toHaveLength(2);
    expect(w.fileReads).toBe(1);
  });

  test("a paired phone sets a bot's effort and speed from the model's choices", async () => {
    const w = world();
    w.sources.botsHere = async () => [{ id: "pip", name: "Pip", effort: "high" } as never];
    const call = w.sources.call;
    w.sources.call = async (method, params) => method === "models.list" ? {
      default: "sample/base", models: [
        { id: "sample/base", efforts: ["low", "high"], signedIn: true },
        { id: "sample/fast", efforts: ["low"], variantOf: { model: "sample/base", label: "Fast" }, signedIn: true },
      ],
    } : call(method, params);
    const set = (key: string, value: string) => w.list.set(phone, { computer: "Studio", id: `bot:pip.${key}`, value });
    await set("effort", "low");
    await set("effort", "default");
    await set("speed", "sample/fast");
    expect(w.calls.filter((c) => c.method === "bot.edit").map((c) => c.params)).toEqual([
      { id: "pip", patch: { effort: "low" } }, { id: "pip", patch: { effort: null } },
      { id: "pip", patch: { model: "sample/fast", effort: null } },
    ]);
    expect((await refusal(set("speed", "other"))).code).toBe("invalid");
  });

  test("a paired phone and the CLI can set just the material through settings", async () => {
    const w = world();
    w.sources.botsHere = async () => [{ id: "pip", name: "Pip", mainSession: "s_pip", instructionsBytes: 0, madeBy: { kind: "user" }, createdAt: 1 }];
    for (const material of ["flat", "glow", "clay", "glass", "fold"]) {
      for (const caller of [phone, cli]) {
        await w.list.set(caller, { computer: "Studio", id: "bot:pip.material", value: material });
      }
      const edit = { method: "bot.edit", params: { id: "pip", patch: { face: { material } } } };
      expect(w.calls.filter((c) => c.method === "bot.edit").slice(-2)).toEqual([edit, edit]);
    }
    expect((await refusal(w.list.set(phone, { computer: "Studio", id: "bot:pip.material", value: "unknown" }))).code).toBe("invalid");
    expect(w.calls.filter((c) => c.method === "bot.edit")).toHaveLength(10);
  });

  test("a phone changes only listed face traits and the app reads the saved choices", async () => {
    const w = world();
    const face = { shape: "cup", color: "coral", eyes: "round", temper: "steady", material: "flat", seed: 777 } as const;
    const saved = { ...face };
    w.sources.botsHere = async () => [{ id: "pip", name: "Pip", face: { ...saved }, mainSession: "s_pip", instructionsBytes: 0, madeBy: { kind: "user" }, createdAt: 1 }];
    const call = w.sources.call;
    w.sources.call = async (method, params) => {
      if (method === "bot.edit") Object.assign(saved, (params as { patch: { face: object } }).patch.face);
      return call(method, params);
    };
    for (const [key, value] of Object.entries({ shape: "drop", color: "mint", eyes: "calm", temper: "bright", material: "glow" })) {
      const id = "bot:pip." + key;
      await w.list.set(phone, { computer: "Studio", id, value });
      const [desktop] = await w.list.list(app, "Studio");
      expect(desktop!.entries.find((e) => e.id === id)?.value).toBe(value);
      expect((await refusal(w.list.set(phone, { computer: "Studio", id, value: "unknown" }))).code).toBe("invalid");
    }
    expect(saved.seed).toBe(777);
    expect((await refusal(w.list.set(phone, { computer: "Studio", id: "bot:pip.seed", value: 42 }))).code).toBe("not_found");
    expect((await refusal(w.list.set(phone, { computer: "Studio", id: "bot:pip.name", value: "a".repeat(81) }))).code).toBe("invalid");
    expect(w.calls.filter((c) => c.method === "bot.edit")).toHaveLength(5);
  });

  test("ten idle minutes and unchanged device and lease events schedule no further builds", () => {
    const { registry, sources } = world();
    jest.useFakeTimers();
    try {
      const wire = settingsListWiring({
        home: ".", node: () => ({ registry }), dispatch: sources.call, plugins: () => [],
        attach: sources.attach, setAttach: sources.setAttach, emit() {}, now: Date.now, log() {},
      });
      let builds = 0;
      wire.list.heard = () => { builds++; };
      wire.settingsChanged();
      for (let i = 0; i < 200; i++) {
        jest.advanceTimersByTime(3_000);
        wire.heard("device_changed");
        wire.heard("lease_changed");
      }
      expect(builds).toBe(1);
      wire.heard("plugin_settings_changed");
      expect(builds).toBe(2);
      wire.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  test("desktop and phone opening before links start need no rebuild on ten idle minutes of link updates", async () => {
    const { registry, sources, calls } = world();
    const home = mkdtempSync(join(tmpdir(), "settings-idle-"));
    const wire = settingsListWiring({
      home, node: () => ({ registry }), dispatch: sources.call, plugins: () => [],
      attach: sources.attach, setAttach: sources.setAttach, emit() {}, now: Date.now, log() {},
    });
    const read = () => Promise.all([wire.list.list(app), wire.list.list(phone)]);
    const builds = () => calls.filter((c) => c.method === "ui.settings").length;
    try {
      await read();
      expect(builds()).toBe(1);
      jest.useFakeTimers();
      try {
        for (let i = 0; i < 120; i++) {
          jest.advanceTimersByTime(5_000);
          wire.heard("device_changed");
          wire.heard("lease_changed");
        }
      } finally {
        jest.useRealTimers();
      }
      await read();
      expect(builds()).toBe(1);
      await registry.setLevel("Studio", "read-only");
      wire.heard("computer_changed");
      await read();
      expect(builds()).toBe(2);
    } finally {
      wire.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("idle and concurrent callers share a record, a handler change rebuilds it once", async () => {
    const w = world();
    const builds = () => w.calls.filter((c) => c.method === "ui.settings").length;
    const read = () => w.list.list(app, "Studio");
    await Promise.all([read(), read()]);
    const [remote] = await w.list.list(phone, "Studio");
    expect(remote!.entries.find((e) => e.id === "screen.permissions")?.change).toBe("here");
    expect(builds()).toBe(1);
    await w.sources.call("ui.set", { patch: { appearance: "dark" } });
    w.list.heard();
    const [changed] = await read();
    expect(changed!.entries.find((e) => e.id === "ui.appearance")?.value).toBe("dark");
    await read();
    expect(builds()).toBe(2);
  });

  test("a burst of listings over many bots builds once, reads each plugin's fields once, and never stalls the loop near the limit", async () => {
    const home = mkdtempSync(join(tmpdir(), "settings-burst-"));
    const registry = new FakeComputerRegistry({ clock: new FakeClock(), self: { name: "Studio", device: SELF } });
    void registry.setLevel("Studio", "ask-risky");
    const P = 24, M = 8;
    const plugins = Array.from({ length: P }, (_, i) => ({
      id: `test/p${i}`, enabled: true, state: "running", name: `P${i}`,
      manifest: { settings: { note: { type: "string", title: "Note" }, nick: { type: "string", title: "Nick", scope: "bot" } } },
    }));
    const bots = Array.from({ length: M }, (_, i) => ({ id: `bot${i}`, name: `Bot ${i}`, mainSession: `s${i}`, instructionsBytes: 0, madeBy: { kind: "user" }, createdAt: 1 }));
    // Each read does a little synchronous work (a file read and a manifest walk in the real handler): 12 ms here.
    const busy = () => { const end = Date.now() + 12; while (Date.now() < end) { /* the handler's synchronous stretch */ } };
    const getCalls: string[] = [];
    let builds = 0;
    const dispatch = async (method: string, params: unknown) => {
      const p = params as { id?: string; bot?: string };
      switch (method) {
        case "ui.settings": builds++; return { appearance: "system" };
        case "device.relay.get": return { mode: "n0" };
        case "screen.permissions": return { available: true, screenRecording: false, accessibility: false };
        case "plugin.ui": return { plugins: [] };
        case "models.list": return { default: "m/test", models: [] };
        case "tool.permissions": return { plugins: [] };
        case "bot.records": return { bots };
        case "plugin.settings.get": {
          busy();
          getCalls.push(`${p.id}|${p.bot ?? ""}`);
          return { settings: p.bot
            ? [{ key: "nick", type: "string", title: "Nick", scope: "bot", required: false, value: `n-${p.bot}`, set: true }]
            : [{ key: "note", type: "string", title: "Note", scope: "account", required: false, value: "v", set: true }, { key: "nick", type: "string", title: "Nick", scope: "bot", required: false, set: false }] };
        }
        default: return {};
      }
    };
    const wire = settingsListWiring({
      home, node: () => ({ registry }), dispatch, plugins: () => plugins as never,
      attach: () => undefined, setAttach: async () => {}, emit() {}, now: Date.now, log() {},
    });
    // The loop's own lateness, sampled on a 10 ms probe through the whole burst: the longest stall stays far
    // under the 5 s main-thread limit (a build that re-read everything per answer chained for tens of seconds).
    let maxLate = 0;
    let due = Date.now() + 10;
    const probe = setInterval(() => { const t = Date.now(); maxLate = Math.max(maxLate, t - due); due = t + 10; }, 10);
    const settle = async (wantBuilds: number, wantGets: number) => {
      const t0 = Date.now();
      let last = "";
      for (;;) {
        await new Promise((r) => setTimeout(r, 25));
        const snapshot = `${builds}/${getCalls.length}`;
        if (builds >= wantBuilds && getCalls.length >= wantGets && snapshot === last) return;
        if (snapshot === last && builds >= wantBuilds) return;
        last = snapshot;
        if (Date.now() - t0 > 20_000) throw new Error(`builds never settled at ${snapshot} (want ${wantBuilds}/${wantGets})`);
      }
    };
    try {
      for (let i = 0; i < P; i++) {
        wire.heard("plugin_changed");
        await new Promise((r) => setTimeout(r, 10));
      }
      await settle(1, P + P * M);
      expect(builds).toBe(1);
      expect(getCalls).toHaveLength(P + P * M);
      expect(new Set(getCalls).size).toBe(P + P * M);
      expect(maxLate).toBeLessThan(1_000);
      // A later rebuild that only permissions move reuses the cached fields: no plugin is read again.
      wire.heard("tool_settings_changed");
      await settle(2, P + P * M);
      expect(builds).toBe(2);
      expect(getCalls).toHaveLength(P + P * M);
      const [here] = await wire.list.list(app, "Studio");
      expect(here!.entries.find((e) => e.id === "bot:bot0.plugin:test/p0.nick")?.value).toBe("n-bot0");
    } finally {
      clearInterval(probe);
      wire.stop();
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);

  for (const [pluginCount, botCount] of [[30, 3], [40, 12]] as const) test(`bot faces survive both list bounds with ${pluginCount} plugins and ${botCount} bots`, async () => {
    const home = mkdtempSync(join(tmpdir(), "settings-long-"));
    const registry = new FakeComputerRegistry({ clock: new FakeClock(), self: { name: "Studio", device: SELF } });
    void registry.setLevel("Studio", "ask-risky");
    const plugins = Array.from({ length: pluginCount }, (_, i) => ({ id: `test/p${i}`, enabled: true, state: "running", name: `P${i}`, manifest: { settings: { f0: { type: "string", title: "F" } } } }));
    const bots = Array.from({ length: botCount }, (_, i) => ({ id: `bot${i}`, name: `Bot ${i}`, mainSession: `s${i}`, instructionsBytes: 0, madeBy: { kind: "user" }, createdAt: 1 }));
    const said: string[] = [];
    const dispatch = async (method: string) => {
      switch (method) {
        case "ui.settings": return { appearance: "system" };
        case "device.relay.get": return { mode: "n0" };
        case "screen.permissions": return { available: true, screenRecording: false, accessibility: false };
        case "plugin.ui": case "tool.permissions": return { plugins: [] };
        case "models.list": return { default: "m/test", models: [] };
        case "bot.records": return { bots };
        case "plugin.settings.get": return { settings: Array.from({ length: 10 }, (_, k) => ({ key: `f${k}`, type: "string", title: `Field ${k} ${"long ".repeat(50)}`, scope: "account", required: false, value: "v", set: true })) };
        default: return {};
      }
    };
    const wire = settingsListWiring({ home, node: () => ({ registry }), dispatch, plugins: () => plugins as never, attach: () => undefined, setAttach: async () => {}, emit() {}, now: Date.now, log: (l) => { said.push(l); } });
    try {
      for (const caller of [app, phone]) {
        // One from before the whole list was offered takes 512 of them, with the line; one that asks for it has every one.
        const [all] = await wire.list.list(caller, "Studio");
        expect(all!.entries.some(e => e.id === "settings.partial")).toBe(false);
        expect(all!.entries.filter(e => e.id.startsWith("plugin:test/"))).toHaveLength(pluginCount * 10);
        const [here] = await wire.list.list(caller, "Studio", false, true);
        expect(new TextEncoder().encode(JSON.stringify(here!.entries)).length).toBeGreaterThan(SETTINGS_RECORD_MAX_BYTES);
        expect(here!.entries.length).toBeLessThanOrEqual(512);
        expect(here!.entries.some(e => e.id === "settings.partial")).toBe(pluginCount === 40);
        if (pluginCount === 30) expect(here!.entries.filter(e => e.id.startsWith("plugin:test/"))).toHaveLength(300);
        for (const b of bots) expect(here!.entries.some((e) => e.section === `bot:${b.id}` && e.id.endsWith(".shape"))).toBe(true);
      }
      const record = (await wire.list.recordSource().read(SELF))!;
      expect(new TextEncoder().encode(record).length).toBeLessThanOrEqual(SETTINGS_RECORD_MAX_BYTES);
      const peer = world();
      await peer.list.recordSource().apply(BETA, record, { writer: BETA, via: BETA });
      const remote = (await peer.list.list(phone, "Beta"))[0]!.entries;
      expect(remote.length).toBeGreaterThan(50);
      expect(remote[0]).toMatchObject({ id: "settings.partial", change: "no" });
      for (const b of bots) expect(remote.some(e => e.id === `bot:${b.id}.shape`)).toBe(true);
      expect(said.some((l) => l.includes("for the other environments"))).toBe(true);
    } finally { wire.stop(); rmSync(home, { recursive: true, force: true }); }
  });

  test("a local change beyond the synced subset still refreshes the window", async () => {
    const w = world();
    let changed = false;
    w.sources.pluginsWithSettings = () => Array.from({ length: 100 }, (_, i) => `test/p${i}`);
    const call = w.sources.call;
    w.sources.call = async (method, p) => method !== "plugin.settings.get" ? call(method, p) : {
      settings: [{ key: "words", scope: "account", type: "string", title: "Words", value: (changed && (p as { id: string }).id === "test/p99" ? "b" : "a").repeat(1_000), required: false, set: true }],
    };
    const before = await w.list.list(app, "Studio");
    expect(before[0]!.entries.some(e => e.id === "settings.partial")).toBe(false);
    const id = "plugin:test/p99.words";
    expect(recordEntries((await w.list.recordSource().read(SELF))!).some(e => e.id === id)).toBe(false);
    w.events.length = 0;
    changed = true;
    await w.list.refresh();
    expect(w.events.at(-1)?.ids).toContain(id);
  });

  test("a change outside the event stream is checked before returning the record", async () => {
    const w = world();
    await w.list.list(app);
    await w.sources.setAttach("by-folder");
    const [changed] = await w.list.list(app);
    expect(changed!.entries.find((e) => e.id === "computers.mode")?.value).toBe("by-folder");
    // The mode is read at every look; what tells of its own changes is not asked again for it.
    expect(w.calls.filter((c) => c.method === "ui.settings")).toHaveLength(1);
  });

  test("all themes, languages and tool groups are available past the inline choice limit", async () => {
    const w = world();
    w.sources.appearance = () => Array.from({ length: 40 }, (_, i) => ({
      pluginId: `test/p${i}`, name: `Theme ${i}`, themes: [{ id: "day" }, { id: "night" }], locales: [{ lang: `aa-x-${i}` }, { lang: `ab-x-${i}` }],
    }));
    w.sources.toolRows = () => Array.from({ length: 80 }, (_, i) => ({ pluginId: `test/p${i}`, server: `p${i}`, name: `Tools ${i}`, tools: [] }));
    const entries = (await w.list.list(app, "Studio"))[0]!.entries;
    expect(entries.some(e => e.id === "tools:test/p79")).toBe(true);
    for (const [id, last] of [["ui.theme", "test/p39#night"], ["ui.language", "ab-x-39"]] as const) {
      expect(entries.find(e => e.id === id)?.choicesFrom).toBe(id);
      expect((await w.list.choicesHere(id)).at(-1)?.value).toBe(last);
      await w.list.set(app, { computer: "Studio", id, value: last });
      expect((await refusal(w.list.set(app, { computer: "Studio", id, value: "unknown" }))).code).toBe("invalid");
    }
  });

  test("a choice list beyond the answer limit explains why it cannot be loaded", async () => {
    const w = world();
    w.sources.appearance = () => Array.from({ length: 101 }, (_, i) => ({
      pluginId: `test/p${i}`, name: `Theme ${i}`, themes: Array.from({ length: 100 }, (_, j) => ({ id: `tone-${j}` })), locales: [],
    }));
    await expect(w.list.choicesHere("ui.theme")).rejects.toThrow("This list has more than 10,000 choices. Disable some plugins to shorten it.");
  });

  test("a refresh needs only appearance choices, the default model and stored permissions", async () => {
    const w = world();
    w.sources.appearance = () => [{ pluginId: "test/theme", name: "Dusk", themes: [{ id: "dark" }], locales: [] }];
    w.sources.defaultModel = () => "test/model";
    w.sources.toolRows = () => [{ pluginId: "test/tools", name: "Tools", server: "tools", tools: [{ permission: "deny" }] }];
    const [here] = await w.list.list(app, "Studio");
    const entry = (id: string) => here!.entries.find((e) => e.id === id);
    expect(entry("ui.theme")?.choices?.[0]?.title).toBe("Dusk");
    expect(entry("model.default")?.value).toBe("test/model");
    expect(entry("tools:test/tools")?.value).toBe("deny");
    expect(w.calls.filter((c) => ["plugin.ui", "plugin.list", "models.list", "tool.permissions"].includes(c.method))).toEqual([]);
  });

  test("is in the pages' order, says each entry's change for the caller, and holds no secret", async () => {
    const w = world();
    const [here] = await w.list.list(app, "Studio");
    const sections = here!.entries.map((e) => e.section);
    const order = ["account", "keys", "devices", "appearance", "notifications", "plugins", "tools", "levels"];
    const ranks = sections.filter((s) => order.includes(s)).map((s) => order.indexOf(s));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(sections.indexOf("plugin:moss/voice")).toBeGreaterThan(sections.lastIndexOf("levels"));
    const key = here!.entries.find((e) => e.id === "key:moss/model-anthropic#0")!;
    expect([key.kind, key.set, key.value]).toEqual(["secret", true, undefined]);
    const token = here!.entries.find((e) => e.id === "plugin:moss/voice.token")!;
    expect([token.kind, token.set, "value" in token]).toEqual(["secret", true, false]);
    expect(here!.entries.find((e) => e.id === "computer.level")!.change).toBe("confirm");
    expect(here!.entries.find((e) => e.id === "screen.permissions")!.change).toBe("yes");
  });

  test("the level's Fully automatic is the one choice marked confirm", async () => {
    const w = world();
    const [here] = await w.list.list(app, "Studio");
    const level = here!.entries.find((e) => e.id === "computer.level")!;
    expect(level.choices!.map((c) => [c.value, c.title])).toEqual([["ask-risky", "Ask if risky"], ["automatic", "Fully automatic"]]);
    expect(level.choices!.filter((c) => c.confirm === true).map((c) => c.value)).toEqual(["automatic"]);
  });

  test("no title, help or here line says environment", async () => {
    const w = world();
    const [here] = await w.list.list(app, "Studio");
    for (const e of here!.entries) for (const t of [e.title, e.help ?? "", e.hereLine ?? "", ...(e.choices ?? []).map((c) => c.title)]) expect([e.id, t]).not.toEqual([e.id, expect.stringMatching(/\bcomputers?\b/i)]);
  });
});

describe("settings.set on this environment", () => {
  test("a paired phone can read and set the one personal Code shard and the CLI sees the design", async () => {
    const w = world();
    const id = "plugin:moss/shell.appearance.shard";
    let value = "session-5";
    const call = w.sources.call;
    w.sources.pluginsWithSettings = () => ["moss/shell"];
    w.sources.call = async (method, params) => {
      if (method === "plugin.settings.get") return { settings: [
        { key: "appearance.shard", type: "string", title: "Shard", scope: "account", value, set: true },
      ] };
      if (method === "plugin.settings.set") {
        value = (params as { value: string }).value;
        expect(params).toEqual({ id: "moss/shell", key: "appearance.shard", value });
        return { applied: true };
      }
      return call(method, params);
    };
    const read = async (caller: SettingsCaller) => (await w.list.list(caller, "Studio"))[0]!.entries.find((e) => e.id === id);
    expect(await read(phone)).toMatchObject({ section: "appearance", belongs: "person", apps: ["moss-code"], change: "yes", value });
    const design = JSON.stringify({ seed: "Garden", shape: "tile", pieces: 4, seam: "#E76F81" });
    await w.list.set(phone, { computer: "Studio", id, value: design });
    expect((await read(cli))?.value).toBe(design);
    await w.list.set(cli, { computer: "Studio", id, value: "Field notes" });
    expect((await read(phone))?.value).toBe("Field notes");
  });

  test("the local model is a switch in Models; on a computer that can't run it, a line that says why; with none in the build, nothing", async () => {
    const w = world();
    let now: ReturnType<NonNullable<typeof w.sources.localModel>> = { state: "ready", name: "Small" };
    w.sources.localModel = () => now;
    w.sources.setLocalModel = async (on) => { now = { state: on ? "ready" : "off", name: "Small" }; };
    const entry = async () => { await w.list.refresh(); return (await w.list.list(phone, "Studio"))[0]!.entries.find((e) => e.id === "model.local"); };
    expect(await entry()).toMatchObject({ section: "models", kind: "toggle", value: true, change: "yes" });
    expect((await entry())!.help).toContain("not for big jobs");
    await w.list.set(phone, { computer: "Studio", id: "model.local", value: false });
    expect((await entry())!.value).toBe(false);
    now = { state: "unavailable", name: "Small", reason: "This computer has too little memory for the local model." };
    expect(await entry()).toMatchObject({ kind: "state", value: "This computer has too little memory for the local model.", change: "no" });
    now = { state: "unavailable", reason: "This build of MOSS has no local model." };
    expect(await entry()).toBeUndefined();
  });

  test("the local model's download is one line in Models: where it stands, and what can be done about it; off and with nothing here, no line", async () => {
    const w = world();
    const total = 1_252_647_520, bytes = total * 0.42;
    let files: ReturnType<NonNullable<typeof w.sources.localFiles>> = { at: "coming", bytes, total }, state: "coming" | "ready" | "off" = "coming";
    const did: string[] = [];
    w.sources.localModel = () => ({ state, name: "Small" });
    w.sources.setLocalModel = async () => {};
    w.sources.localFiles = () => files;
    w.sources.setLocalFiles = async (what) => { did.push(what); };
    const line = async () => { await w.list.refresh(); const e = (await w.list.list(phone, "Studio"))[0]!.entries.find((e) => e.id === "model.localFiles"); return e && { now: e.choices!.find((c) => c.value === e.value)?.title, can: e.choices!.filter((c) => c.value !== e.value).map((c) => c.title) }; };
    expect(await line()).toEqual({ now: "Downloading, 42% of 1.2 GB", can: ["Pause", "Remove"] });
    expect((await w.list.list(phone, "Studio"))[0]!.entries.filter(e => ["model.local", "model.localFiles"].includes(e.id)).map(e => e.downloadBytes)).toEqual([total, total]);
    await w.list.set(phone, { computer: "Studio", id: "model.localFiles", value: "coming" });
    // Download pressed in a second window a moment after the first: it is on its way, and nothing more is done.
    expect((await w.list.set(phone, { computer: "Studio", id: "model.localFiles", value: "on" })).entry.value).toBe("coming");
    await w.list.set(phone, { computer: "Studio", id: "model.localFiles", value: "paused" });
    expect(did).toEqual(["paused"]);
    for (const [now, says, can] of [
      [{ at: "waiting", bytes: 0, total }, "Starts by itself in a few minutes", ["Download now", "Pause", "Remove"]],
      [{ at: "waiting", bytes, total }, "Goes on by itself, 42% of 1.2 GB", ["Download now", "Pause", "Remove"]],
      [{ at: "waiting", bytes, total, why: "The battery is low. It waits for the charger." }, "The battery is low. It waits for the charger.", ["Download now", "Pause", "Remove"]],
      [{ at: "paused", bytes, total }, "Paused, 42% of 1.2 GB", ["Go on", "Remove"]],
      [{ at: "stopped", bytes: 0, total, why: "It needs 3 GB of free space, and there is 1.2 GB." }, "It needs 3 GB of free space, and there is 1.2 GB.", ["Try again", "Remove"]],
      [{ at: "removed", total }, "Not on this environment", ["Download, 1.2 GB"]],
      [{ at: "here", total }, "On this environment, 1.2 GB", ["Download again", "Remove"]],
    ] as const) {
      files = now;
      expect(await line()).toEqual({ now: says, can: [...can] });
    }
    // A new copy on its way beside the one that is here: the way out keeps that one. No room for two: the choice says so, and needs his yes.
    files = { at: "coming", bytes, total, beside: true };
    expect(await line()).toEqual({ now: "Downloading, 42% of 1.2 GB", can: ["Pause", "Keep the one here"] });
    files = { at: "here", total, tight: true };
    expect(await line()).toEqual({ now: "On this environment, 1.2 GB", can: ["Download again", "Remove"] });
    const onComputer = (await w.list.list(app, "Studio"))[0]!.entries.find((e) => e.id === "model.localFiles");
    expect(onComputer?.choices?.find((c) => c.value === "again")).toMatchObject({ title: "No room for both: remove it and download again", confirm: true });
    const yes: unknown[] = [];
    w.sources.setLocalFiles = async (what, first) => { yes.push([what, first]); };
    await w.list.refresh();
    for (const confirmed of [false, true]) await w.list.set(phone, { computer: "Studio", id: "model.localFiles", value: "again", confirmed });
    // Older phones say yes to the download size even when they have never asked about removal.
    expect(yes).toEqual([["again", false], ["again", false]]);
    for (const caller of [{ kind: "peer", device: GAMMA } as const, cli, app]) {
      await w.list.set(caller, { computer: "Studio", id: "model.localFiles", value: "again", confirmed: true });
    }
    expect(yes.slice(2)).toEqual([["again", false], ["again", false], ["again", true]]);
    w.sources.setLocalFiles = async (what) => { did.push(what); };
    state = "off";
    // Off: nothing is fetched, so nothing is said to go on, and only what works then is offered.
    expect(await line()).toEqual({ now: "On this environment, 1.2 GB", can: ["Remove"] });
    files = { at: "paused", bytes, total, beside: true };
    expect(await line()).toEqual({ now: "On this environment, 1.2 GB", can: ["Remove"] });
    files = { at: "waiting", bytes, total };
    expect(await line()).toEqual({ now: "Off, with 42% of 1.2 GB downloaded", can: ["Remove"] });
    await expect(w.list.set(phone, { computer: "Studio", id: "model.localFiles", value: "on" })).rejects.toThrow();
    expect(did).toEqual(["paused"]);
    files = { at: "waiting", bytes: 0, total };
    expect(await line()).toBeUndefined();
  });

  test("no internet: two choices in Models, changed like any other; without the local model there is nothing to choose", async () => {
    const w = world();
    const chosen = { when: "ask", routines: "skip" } as ReturnType<NonNullable<typeof w.sources.offline>>;
    w.sources.localModel = () => ({ state: "ready", name: "Small", model: "local/small" });
    w.sources.setLocalModel = async () => {};
    w.sources.offline = () => chosen;
    w.sources.setOffline = async (p) => { if (p.whenOffline) chosen.when = p.whenOffline; if (p.routines) chosen.routines = p.routines; };
    const entry = async (id: string) => { await w.list.refresh(); return (await w.list.list(phone, "Studio"))[0]!.entries.find((e) => e.id === id); };
    const values = (e: Awaited<ReturnType<typeof entry>>) => (e as { choices?: { value: string }[] }).choices!.map((c) => c.value);
    expect(await entry("model.offline")).toMatchObject({ section: "models", kind: "choice", value: "ask", change: "yes" });
    expect(values(await entry("model.offline"))).toEqual(["ask", "always", "never"]);
    expect(values(await entry("model.routinesOffline"))).toEqual(["skip", "local"]);
    await w.list.set(phone, { computer: "Studio", id: "model.offline", value: "never" });
    await w.list.set(phone, { computer: "Studio", id: "model.routinesOffline", value: "local" });
    expect([(await entry("model.offline"))!.value, (await entry("model.routinesOffline"))!.value]).toEqual(["never", "local"]);
    await expect(w.list.set(phone, { computer: "Studio", id: "model.offline", value: "sometimes" })).rejects.toThrow();
    w.sources.localModel = () => ({ state: "off", name: "Small", model: "local/small" });
    expect(await entry("model.offline")).toBeUndefined();
    expect(await entry("model.routinesOffline")).toBeUndefined();
  });

  test("phone and desktop share independent choices for two bots and coding sessions", async () => {
    const w = world();
    const settings = Settings.parse({ schemaVersion: 3 });
    w.sources.botsHere = async () => ["alpha", "juniper"].map((id) => ({ id, name: id } as never));
    w.sources.toolType = (bot) => toolTypeFrom(settings, bot);
    w.sources.setToolType = async (value, bot) => {
      const types: NonNullable<Settings["toolTypes"]> = settings.toolTypes ??= {};
      if (bot === undefined) types.coding = value;
      else (types.bots ??= {})[bot] = value;
    };
    const read = async () => (await w.list.list(phone, "Studio"))[0]!.entries.filter((e) => e.id.endsWith(".toolType"));
    const rows = await read();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.title).toBe("Tool type");
      expect(row.choices?.map((c) => c.title)).toEqual(["Normal tools", "Script tool"]);
      expect(row.value).toBe("normal");
      expect(row.change).toBe("yes");
    }
    await w.list.set(phone, { computer: "Studio", id: "bot:alpha.toolType", value: "script" });
    await w.list.set(app, { computer: "Studio", id: "coding.toolType", value: "script" });
    expect(Object.fromEntries((await read()).map((e) => [e.id, e.value]))).toEqual({
      "bot:alpha.toolType": "script", "bot:juniper.toolType": "normal", "coding.toolType": "script",
    });
    expect((await refusal(w.list.set(phone, { computer: "Studio", id: "bot:alpha.toolType", value: "attached" }))).code).toBe("invalid");
    expect(w.sources.attach()).toBeUndefined();
  });

  test("the script choice stays the person's and Settings explains when this environment lacks its Windows worker", async () => {
    const windows = process.platform === "win32";
    const settings = Settings.parse({ schemaVersion: 3, toolTypes: { coding: "script", bots: { alpha: "script", juniper: "normal" } } });
    expect((["darwin", "linux", "win32"] as const).map((os) => [scriptToolFrom(settings, undefined, os), scriptToolFrom(settings, "alpha", os), scriptToolFrom(settings, "juniper", os)]))
      .toEqual([[true, true, false], [true, true, false], [windows, windows, false]]);
    for (const os of ["macos", "windows"] as const) {
      const w = world();
      const self = w.sources.self;
      w.sources.self = () => ({ ...self(), os });
      w.sources.toolType = (bot) => toolTypeFrom(settings, bot);
      w.sources.setToolType = async () => {};
      const row = (await w.list.list(phone, "Studio"))[0]!.entries.find((e) => e.id === "coding.toolType")!;
      expect([os, row.value, row.help?.includes("MOSS uses normal tools")]).toEqual([os, "script", os === "windows" && !windows]);
    }
  });

  test("a Windows environment without the worker says what runs instead for a bot and for coding", async () => {
    const w = world();
    const self = w.sources.self;
    w.sources.self = () => ({ ...self(), os: "windows" });
    w.sources.botsHere = async () => [{ id: "alpha", name: "Alpha" } as never];
    w.sources.toolType = () => "script";
    w.sources.setToolType = async () => {};
    try {
      setRuntimeVersionForTestsOnly("0.0.160");
      const entries = (await w.list.list(phone, "Studio"))[0]!.entries;
      for (const id of ["coding.toolType", "bot:alpha.toolType"]) {
        const row = entries.find((e) => e.id === id)!;
        expect(row.value).toBe("script");
        expect(row.help).toEndWith("This Windows environment can't start the isolated script worker, so MOSS uses normal tools.");
      }
    } finally { setRuntimeVersionForTestsOnly(undefined); }
  });

  test("New sessions show: standard until changed, one of three, from the desktop and a phone alike", async () => {
    const w = world();
    let view: "short" | "standard" | "all" = "standard";
    let labels = false;
    w.sources.coding = { instructions: async () => "", setInstructions: async () => {}, memory: () => true, setMemory: async () => {}, branchPrefix: () => "moss/", setBranchPrefix: async () => {}, transcript: () => view, setTranscript: async (v) => { view = v; }, statusLabels: () => labels, setStatusLabels: async (on) => { labels = on; } };
    expect((await w.list.list(phone, "Studio"))[0]!.entries.find((e) => e.id === "coding.statusLabels")).toMatchObject({ kind: "toggle", value: false, apps: ["moss-code"] });
    await w.list.set(phone, { computer: "Studio", id: "coding.statusLabels", value: true });
    expect(labels).toBe(true);
    const read = async () => (await w.list.list(phone, "Studio"))[0]!.entries.find((e) => e.id === "coding.transcript");
    expect(await read()).toMatchObject({ section: "coding", kind: "choice", value: "standard", apps: ["moss-code"], change: "yes" });
    await w.list.set(phone, { computer: "Studio", id: "coding.transcript", value: "all" });
    expect([(await read())?.value, view]).toEqual(["all", "all"]);
    await expect(w.list.set(phone, { computer: "Studio", id: "coding.transcript", value: "none" })).rejects.toThrow();
  });

  test("Tell me about coding sessions: needs me and done until changed, one of three, on MOSS Code's Notifications page", async () => {
    const w = world();
    let settings = Settings.parse({ schemaVersion: 3 });
    w.sources.coding = { instructions: async () => "", setInstructions: async () => {}, memory: () => true, setMemory: async () => {}, branchPrefix: () => "moss/", setBranchPrefix: async () => {}, transcript: () => "standard", setTranscript: async () => {}, notices: () => deskLevelFrom(settings), setNotices: async (notices) => { settings = { ...settings, coding: { ...settings.coding, notices } }; } };
    const read = async () => (await w.list.list(phone, "Studio"))[0]!.entries.find((e) => e.id === "coding.notices");
    expect(await read()).toMatchObject({ section: "notifications", kind: "choice", value: "all", apps: ["moss-code"], change: "yes" });
    expect((await read())!.choices?.map((c) => c.value)).toEqual(["all", "needs", "none"]);
    for (const value of ["needs", "none", "all"]) { await w.list.set(phone, { computer: "Studio", id: "coding.notices", value }); expect((await read())?.value).toBe(value); }
    await expect(w.list.set(phone, { computer: "Studio", id: "coding.notices", value: "loud" })).rejects.toThrow();
    // A word a later MOSS wrote reads as the usual.
    expect(deskLevelFrom({ coding: { notices: "sometimes" } })).toBe("all");
  });

  test("the shared helper limit is live on a phone and the desktop and leaves Agents at once alone", async () => {
    const w = world();
    let settings = Settings.parse({ schemaVersion: 3, botAgents: { perBot: 5 } });
    w.sources.helperLimit = () => helperLimitFrom(settings);
    w.sources.setHelperLimit = async (helpers) => { settings = { ...settings, botAgents: { ...settings.botAgents, helpers } }; };
    const read = async () => (await w.list.list(phone, "Studio"))[0]!.entries.find((e) => e.id === "bots.helperLimit");
    expect(await read()).toMatchObject({ kind: "number", value: 60, belongs: "computer", apps: ["moss", "moss-code"] });
    await w.list.set(app, { computer: "Studio", id: "bots.helperLimit", value: 18 });
    expect([(await read())?.value, agentsPerBotFrom(settings)]).toEqual([18, 5]);
    for (const value of [0, 201, 2.5]) await expect(w.list.set(phone, { computer: "Studio", id: "bots.helperLimit", value })).rejects.toThrow();
    expect(helperLimitFrom(settings)).toBe(18);
  });

  test("Agents at once: 6 until changed, a whole number from 1 to 20, from the desktop and a phone alike", async () => {
    const w = world();
    let settings = Settings.parse({ schemaVersion: 3 });
    w.sources.agentsPerBot = () => agentsPerBotFrom(settings);
    w.sources.setAgentsPerBot = async (perBot) => { settings = { ...settings, botAgents: { perBot } }; };
    const read = async () => (await w.list.list(phone, "Studio"))[0]!.entries.find((e) => e.id === "bots.agentsPerBot");
    expect(await read()).toMatchObject({ title: "Agents at once", kind: "number", min: 1, max: 20, value: 6, apps: ["moss", "moss-code"], belongs: "computer", change: "yes" });
    await w.list.set(phone, { computer: "Studio", id: "bots.agentsPerBot", value: 12 });
    expect([(await read())?.value, agentsPerBotFrom(settings)]).toEqual([12, 12]);
    for (const value of [0, 21, 2.5, "8", true]) expect((await refusal(w.list.set(app, { computer: "Studio", id: "bots.agentsPerBot", value }))).code).toBe("invalid");
    expect(agentsPerBotFrom(settings)).toBe(12);
    // A number out of the range, written by hand, is read as the nearest one in it.
    for (const [written, read] of [[0, 1], [400, 20], [7.9, 7]] as const) expect(agentsPerBotFrom({ ...settings, botAgents: { perBot: written } })).toBe(read);
  });

  test("a change goes to the owning handler, answers with the new entry and is announced", async () => {
    const w = world();
    await w.list.refresh();
    w.events.length = 0;
    const r = await w.list.set(app, { computer: "Studio", id: "ui.appearance", value: "dark" });
    expect(w.calls.some((c) => c.method === "ui.set" && JSON.stringify(c.params) === JSON.stringify({ patch: { appearance: "dark" } }))).toBe(true);
    expect([r.applied, r.entry.id, r.entry.value]).toEqual([true, "ui.appearance", "dark"]);
    expect(w.events).toEqual([{ computer: "Studio", ids: ["ui.appearance"] }]);
  });

  test("a value of the wrong kind or outside the choices is refused", async () => {
    const w = world();
    expect((await refusal(w.list.set(app, { computer: "Studio", id: "ui.appearance", value: "purple" }))).code).toBe("invalid");
    expect((await refusal(w.list.set(app, { computer: "Studio", id: "plugin:moss/voice.speakReplies", value: "yes" }))).code).toBe("invalid");
  });

  test("a raise to Fully automatic without confirmed is refused from the app and a phone", async () => {
    for (const c of [app, phone]) {
      const w = world();
      const r = await refusal(w.list.set(c, { computer: "Studio", id: "computer.level", value: "automatic" }));
      expect(r.code).toBe("refused");
      expect(w.level).toBe("ask-risky");
    }
  });

  test("a raise to Fully automatic with confirmed works, and carries the confirmed proof", async () => {
    const w = world();
    await w.list.set(phone, { computer: "Studio", id: "computer.level", value: "automatic", confirmed: true });
    expect([w.level, w.levelProofs]).toEqual(["automatic", ["confirmed"]]);
  });

  test("the cli on its own environment raises without confirmed, as the terminal", async () => {
    const w = world();
    await w.list.set(cli, { computer: "Studio", id: "computer.level", value: "automatic" });
    expect([w.level, w.levelProofs]).toEqual(["automatic", ["terminal"]]);
  });

  test("a bot uses Ask if risky for an old choice without changing the saved level", async () => {
    for (const old of ["ask", "read-only", "accept-edits"] as const) {
      const w = world();
      await w.registry.setLevel("Studio", old, { via: "terminal" });
      const entry = async () => (await w.list.list(phone, "Studio"))[0]!.entries.find((e) => e.id === "computer.level")!;
      expect(await entry()).toMatchObject({ value: "ask-risky", help: expect.stringContaining("previous level") });
      expect(w.level).toBe(old);
      await expect(w.list.set(app, { computer: "Studio", id: "computer.level", value: old })).rejects.toThrow();
      await w.list.set(app, { computer: "Studio", id: "computer.level", value: "automatic", confirmed: true });
      expect((await entry()).help).not.toContain("previous level");
    }
  });

  test("lowering needs no confirmation on desktop, phone or another environment", async () => {
    for (const c of [app, phone, { kind: "peer", device: BETA } as SettingsCaller]) {
      const w = world();
      await w.list.set(cli, { computer: "Studio", id: "computer.level", value: "automatic" });
      await w.list.set(c, { computer: "Studio", id: "computer.level", value: "ask-risky" });
      expect(w.level).toBe("ask-risky");
    }
  });

  test("a confirmation is judged on the level as it is now, not as it was last built", async () => {
    const w = world();
    await w.list.set(cli, { computer: "Studio", id: "computer.level", value: "automatic" });
    await w.registry.setLevel("Studio", "read-only");
    expect((await refusal(w.list.set(phone, { computer: "Studio", id: "computer.level", value: "automatic" }))).code).toBe("refused");
    expect(w.level).toBe("read-only");
  });

  test("a here entry is refused from a phone with its here line", async () => {
    const w = world();
    const r = await refusal(w.list.set(phone, { computer: "Studio", id: "screen.permissions", value: "Allowed" }));
    expect([r.code, r.message]).toEqual(["refused", "Do this on Studio"]);
  });

  test("a shown-only entry is refused", async () => {
    const w = world();
    expect((await refusal(w.list.set(app, { computer: "Studio", id: "devices.main", value: "Beta" }))).code).toBe("refused");
  });

  test("a key goes to the sign-in handler and never comes back", async () => {
    const w = world();
    const r = await w.list.set(phone, { computer: "Studio", id: "key:moss/model-anthropic#0", value: SECRET });
    expect(w.calls.some((c) => c.method === "plugin.auth.signIn")).toBe(true);
    expect(JSON.stringify(r).includes(SECRET)).toBe(false);
    const [here] = await w.list.list(phone, "Studio");
    expect(JSON.stringify(here).includes(SECRET)).toBe(false);
    const own = await w.list.recordSource().read(SELF);
    expect((own ?? "").includes(SECRET)).toBe(false);
  });

  test("a change from another environment is judged as that environment's: a raise needs confirmed", async () => {
    const w = world();
    expect((await refusal(w.list.peerSet({ id: "computer.level", value: "automatic" }, BETA))).code).toBe("refused");
    await w.list.peerSet({ id: "computer.level", value: "automatic", confirmed: true }, BETA);
    expect(w.level).toBe("automatic");
    expect((await refusal(w.list.peerSet({ id: "screen.permissions", value: "x" }, BETA))).message).toBe("Do this on Studio");
  });
});

describe("another environment", () => {
  const betaRecord: SettingsRecordEntry[] = [
    { id: "ui.appearance", section: "appearance", title: "Light or dark", apps: ["moss"], kind: "choice", choices: [{ value: "dark", title: "Dark" }], value: "dark", belongs: "computer", rule: "open" },
    { id: "computer.level", section: "levels", title: "Beta's level", apps: ["moss"], kind: "choice", value: "ask", belongs: "computer", rule: "level" },
    { id: "screen.permissions", section: "devices", title: "Screen viewing", apps: ["moss"], kind: "state", value: "Allowed", belongs: "computer", rule: "here", hereLine: "Do this on Beta" },
    { id: "future.thing", section: "levels", title: "A newer rule", apps: ["moss"], kind: "dial", value: 3, belongs: "computer", rule: "brand-new" },
  ];

  test("its last record is listed, and each change worked out as the link will carry it: even the cli needs the confirmation there", async () => {
    const w = world();
    w.records = { [BETA]: { text: JSON.stringify(betaRecord), at: 777 } };
    const [beta] = await w.list.list(cli, "Beta");
    const change = Object.fromEntries(beta!.entries.map((e) => [e.id, e.change]));
    expect(change).toEqual({ "ui.appearance": "yes", "computer.level": "confirm", "screen.permissions": "here", "future.thing": "here" });
  });

  test("when it is off: listed with its last record, nothing changeable, and a change is refused at once", async () => {
    const w = world({ betaOnline: false });
    w.records = { [BETA]: { text: JSON.stringify(betaRecord), at: 777 } };
    const [beta] = await w.list.list(phone, "Beta");
    expect(beta!.online).toBe(false);
    // Shown with when its record was taken, each entry too.
    expect(beta!.asOf).toBe(777);
    expect(beta!.entries.every((e) => e.asOf === 777)).toBe(true);
    expect(beta!.entries.every((e) => e.change === "no")).toBe(true);
    const r = await refusal(w.list.set(phone, { computer: "Beta", id: "ui.appearance", value: "dark" }));
    expect([r.code, r.message]).toEqual(["computer_offline", "Beta is offline"]);
    expect(w.requests).toEqual([]);
  });

  test("an older MOSS gets the older-MOSS line, and nothing is sent", async () => {
    const w = world({ betaFeatures: ["session-deliver.approval"] });
    const r = await refusal(w.list.set(app, { computer: "Beta", id: "ui.appearance", value: "dark" }));
    expect(r.message).toBe("Beta's MOSS is older: update it to change its settings from here");
    expect(w.requests).toEqual([]);
    const [beta] = await w.list.list(app, "Beta");
    expect(beta!.older).toBe(true);
  });

  test("a change goes over the link, live, to the environment that owns it (a phone's included)", async () => {
    const w = world();
    const r = await w.list.set(phone, { computer: "Beta", id: "ui.appearance", value: "dark", confirmed: true });
    expect(w.requests).toEqual([{ device: BETA, method: "settings.set", params: { id: "ui.appearance", value: "dark", confirmed: true } }]);
    expect(r.entry.value).toBe("dark");
  });

  test("by the one door a change, a choice list and an icon are asked there by their own names, with what the person's card said", async () => {
    const w = world({ door: true, betaFeatures: [LINK_FEATURE_SETTINGS, LINK_FEATURE_SETTINGS_ICON] });
    await w.list.set(app, { computer: "Beta", id: "ui.appearance", value: "dark", byBot: true });
    await w.list.set(app, { computer: "Beta", id: "plugin:x.token", value: SECRET, secretOnly: true });
    await w.list.choices({ computer: "beta", list: "models" });
    await w.list.icon({ computer: "Beta", id: "opensky:x" });
    expect(w.requests.map((r): unknown => ({ ...r, params: { ...(r.params as object), ...((r.params as { value?: string }).value === SECRET ? { value: "<secret>" } : {}) } }))).toEqual([
      { device: "Beta", method: "settings.set", params: { computer: "Beta", id: "ui.appearance", value: "dark", byBot: true } },
      { device: "Beta", method: "settings.set", params: { computer: "Beta", id: "plugin:x.token", value: "<secret>", secretOnly: true } },
      { device: "Beta", method: "settings.choices", params: { computer: "Beta", list: "models" } },
      { device: "Beta", method: "settings.icon", params: { computer: "Beta", id: "opensky:x" } },
    ]);
  });

  test("an unknown environment is not found", async () => {
    const w = world();
    expect((await refusal(w.list.set(app, { computer: "Nowhere", id: "x", value: 1 }))).code).toBe("not_found");
  });
});

describe("settings.choices", () => {
  test("the models list comes from the environment that owns the entry", async () => {
    const w = world();
    expect(await w.list.choices({ computer: "Studio", list: "models" })).toEqual([{ value: "anthropic/claude-x", title: "Claude X · Anthropic" }]);
    expect((await refusal(w.list.choices({ computer: "Studio", list: "nothing" }))).code).toBe("not_found");
  });

  test("a model whose provider has no key or sign-in is not offered", async () => {
    const list = new SettingsList({ sources: { call: async () => ({ models: [
      { id: "a/one", name: "One", providerName: "Alpha", signedIn: true }, { id: "b/two", name: "Two", providerName: "Beta", signedIn: false }, { id: "c/three", name: "Three" },
    ] }) } } as never);
    expect(await list.choicesHere("models")).toEqual([{ value: "a/one", title: "One · Alpha" }, { value: "c/three", title: "Three" }]);
  });

  test("a plugin's own field asks the plugin for its choices; one of them is taken, one that can't be chosen now says why, anything else is refused", async () => {
    const w = world();
    const id = "plugin:moss/voice.listener";
    const here = (await w.list.list(app)).find((c) => c.self)!;
    expect(here.entries.find((e) => e.id === id)).toMatchObject({ kind: "choice", choicesFrom: id, value: "", change: "yes" });
    expect(await w.list.choices({ computer: "Studio", list: id })).toEqual([
      { value: "a#mac", title: "This Mac", detail: "free", now: true }, { value: "b#cloud", title: "Cloud", detail: "$1 an hour", help: "Your words go to Cloud." },
      { value: "c#later", title: "Later", off: "add your Later key in Settings first" },
    ]);
    const set = (value: string | null) => w.list.set(app, { computer: "Studio", id, value });
    expect(await set("b#cloud")).toMatchObject({ applied: true });
    expect((await refusal(set("c#later"))).message).toBe("Later: add your Later key in Settings first");
    expect((await refusal(set("nobody"))).code).toBe("invalid");
    // Back to the plugin's default.
    expect(await set("")).toMatchObject({ applied: true });
    expect((await refusal(w.list.choices({ computer: "Studio", list: "plugin:moss/voice.speakReplies" }))).code).toBe("not_found");
  });

  test("a plugin can offer a reset without reserving any choice value", async () => {
    const w = world();
    const id = "plugin:moss/voice.listener";
    w.sources.pluginChoices = async () => [{ reset: true }, { value: "default", title: "Recording" }];
    expect(await w.list.peerChoices({ list: id })).toEqual({ reset: true, choices: [{ value: "default", title: "Recording" }] });
    await w.list.set(phone, { computer: "Studio", id, value: "default" });
    await w.list.set(phone, { computer: "Studio", id, value: null });
    expect(w.calls.filter(c => c.method === "plugin.settings.set").map(c => (c.params as { value: unknown }).value)).toEqual(["default", null]);
    const peer = world({ peerList: { reset: true, choices: [] } });
    expect(await peer.list.choiceList({ computer: "Beta", list: id })).toEqual({ reset: true, choices: [] });
  });

  test("a list that says it isn't complete: a value that isn't on it is taken too, one that can't be chosen now still isn't; the list and every reader of it say so", async () => {
    const w = world({ open: true });
    const id = "plugin:moss/voice.listener";
    const list = await w.list.choiceList({ computer: "Studio", list: id });
    expect([list.more, list.choices.map((c) => c.value)]).toEqual([true, ["a#mac", "b#cloud", "c#later"]]);
    expect(await w.list.peerChoices({ list: id })).toMatchObject({ more: true });
    // Who reads the choices alone gets them as before.
    expect(await w.list.choices({ computer: "Studio", list: id })).toHaveLength(3);
    const set = (value: string) => w.list.set(app, { computer: "Studio", id, value });
    expect(await set("a voice of my own")).toMatchObject({ applied: true });
    expect((await refusal(set("c#later"))).message).toBe("Later: add your Later key in Settings first");
    expect((await refusal(set("  "))).code).toBe("invalid");
    expect((await world().list.choiceList({ computer: "Studio", list: id })).more).toBeUndefined();
  });

  test("another environment's list says it isn't complete, when its MOSS can say so", async () => {
    for (const more of [true, undefined]) {
      const w = world({ peerList: { choices: [{ value: "a", title: "A" }], ...(more ? { more } : {}) } });
      expect(await w.list.choiceList({ computer: "Beta", list: "plugin:moss/voice.listener" })).toEqual({ choices: [{ value: "a", title: "A" }], ...(more ? { more } : {}) });
    }
  });

  test("a bot's own field names its bot, and the plugin is asked for that bot", async () => {
    const asked: unknown[] = [];
    const list = new SettingsList({ sources: { pluginChoices: async (...a: unknown[]) => { asked.push(a); return [{ value: "flash", title: "Flash" }]; } } } as never);
    expect(await list.choicesHere("plugin:moss/voice.model@alpha")).toEqual([{ value: "flash", title: "Flash" }]);
    await list.choicesHere("plugin:moss/voice.listener");
    expect(asked).toEqual([["moss/voice", "model", "alpha"], ["moss/voice", "listener", undefined]]);
  });

  test("an environment that is off is refused at once", async () => {
    const w = world({ betaOnline: false });
    expect((await refusal(w.list.choices({ computer: "Beta", list: "models" }))).message).toBe("Beta is offline");
    expect(w.requests).toEqual([]);
  });
});

describe("the record stream's source", () => {
  test("a record about an environment written by another one is not applied", async () => {
    const w = world();
    const src = w.list.recordSource();
    await expect((async () => src.apply(BETA, JSON.stringify([]), { writer: GAMMA, via: GAMMA }))()).rejects.toThrow("only an environment writes its own settings record");
    expect(w.records[BETA]).toBeUndefined();
    await src.apply(BETA, JSON.stringify([]), { writer: BETA, via: GAMMA });
    expect(w.records[BETA]).toEqual({ text: "[]", at: 1_000 });
    // A look here never makes a version of another environment's record.
    expect([src.offers!(BETA), src.offers!(SELF)]).toEqual([false, true]);
  });

  test("this environment's record is never taken from elsewhere, and isn't read before its first build", async () => {
    const w = world();
    const src = w.list.recordSource();
    expect(() => src.read(SELF)).toThrow();
    await src.apply(SELF, JSON.stringify([]), { writer: SELF, via: BETA });
    await expect((async () => src.apply(SELF, JSON.stringify([]), { writer: GAMMA, via: GAMMA }))()).rejects.toThrow("only an environment writes its own settings record");
    await w.list.refresh();
    expect(recordEntries((await src.read(SELF)) as string).length).toBeGreaterThan(5);
  });

  test("an arriving record is announced as settings_changed for its environment", async () => {
    const w = world();
    await w.list.recordSource().apply(BETA, JSON.stringify([{ id: "ui.appearance", section: "appearance", title: "Light or dark", apps: ["moss"], kind: "choice", value: "dark", belongs: "computer", rule: "open" }]), { writer: BETA, via: BETA });
    expect(w.events.at(-1)).toEqual({ computer: "Beta", ids: ["ui.appearance"] });
  });
});

import { managesSettings, settingsTools } from "../../src/settings-list/bot-tools";
import type { ApprovalRequest } from "../../src/contracts/approval-broker";
import type { TurnOrigin } from "@waifucave/moss-protocol";

function conversation(permission: "ask" | "allow" = "ask", origin: () => TurnOrigin = () => "user") {
  const w = world();
  const cards: ApprovalRequest[] = [];
  let approved = false;
  const defs = settingsTools({
    home: mkdtempSync(join(tmpdir(), "settings-chat-")), bot: "alpha", session: "s_alpha", origin,
    granted: () => true, list: w.list, routines: () => undefined,
    request: async req => { cards.push(req); return approved; },
    dispatch: async (method, params) => {
      w.calls.push({ method, params });
      if (method === "tool.permissions") return { plugins: [{ server: "example", tools: [{ name: "Lookup", permission }] }] };
      return { ok: true };
    },
    step: async () => ({ ok: true }),
  });
  const call = (name: string, input: unknown) => defs.find(d => d.name === name)!.run(input);
  const act = (action: string, params = {}) => call("SettingsAction", { action, params });
  const set = (id: string, value: unknown) => call("SettingsSet", { id, value });
  return { w, cards, call, act, set, approve: () => { approved = true; } };
}

describe("Settings from the conversation", () => {
  test("device reports and the person’s time zone are independent settings", async () => {
    const { w, set } = conversation();
    let pin = "auto", device = "UTC";
    w.sources.zone = { read: () => ({ pin, device }), pin: value => { pin = value; }, report: value => { device = value; } };
    expect((await set("ui.timeZone", "Asia/Tokyo")).isError).toBe(false);
    await w.list.set(phone, { computer: "Studio", id: "ui.deviceTimeZone", value: "Europe/London" });
    expect([pin, device]).toEqual(["Asia/Tokyo", "Europe/London"]);
    expect((await set("ui.timeZone", "auto")).isError).toBe(false);
    expect((await w.list.choicesHere("timeZones")).some(c => c.value === "Asia/Tokyo")).toBe(true);
    expect([pin, device]).toEqual(["auto", "Europe/London"]);
  });
  test("job models and effort are on both Models pages, with the command check on a card", async () => {
    const { w, set, cards, call, approve } = conversation();
    const writes: unknown[] = [];
    w.sources.jobs = {
      get: () => ({ model: null, explicit: false, effort: null, efforts: ["low", "high"], permitted: [{ models: ["anthropic/claude-x"] }] }),
      set: (...args) => { writes.push(args); },
    };
    const rows = (await w.list.list(app, "Studio"))[0]!.entries;
    for (const id of ["model.titles", "model.reviewer", "model.dream", "model.cleaner"]) {
      expect(rows.find(e => e.id === id)).toMatchObject({ section: "models", apps: ["moss", "moss-code"] });
      expect((await call("SettingsGet", { id })).text).toContain("Claude X");
      expect(rows.find(e => e.id === id + ".effort")?.choices?.map(c => c.value)).toEqual(["default", "low", "high"]);
    }
    expect((await set("model.titles", "anthropic/claude-x")).isError).toBe(false);
    expect((await set("model.dream.effort", "low")).isError).toBe(false);
    expect(cards).toHaveLength(0);
    expect((await set("model.reviewer", "anthropic/claude-x")).isError).toBe(true);
    expect((await set("model.reviewer.effort", "high")).isError).toBe(true);
    expect(cards).toHaveLength(2);
    approve();
    const pinned = await set("model.reviewer", "anthropic/claude-x");
    expect(pinned.isError).toBe(false);
    expect(pinned.text).toContain('Undo by setting model.reviewer to "auto"');
    expect((await set("model.reviewer", "auto")).isError).toBe(false);
    expect(cards).toHaveLength(4);
    for (const value of ["", null, " "]) {
      await expect(w.list.set(app, { computer: "Studio", id: "model.reviewer", value })).rejects.toThrow();
    }
    expect(writes).toEqual([["titles.model", "anthropic/claude-x"], ["pins.dream", undefined, "low"], ["reviewer.model", "anthropic/claude-x"], ["reviewer.model", null]]);
  });
  test("how the command check is asked stands beside its model; a bot's change of it waits for the person's yes", async () => {
    const { w, set, cards, approve } = conversation();
    let way: "chat" | "decisions" = "chat";
    w.sources.jobs = { get: () => ({ model: null, explicit: false, effort: null, efforts: null, permitted: [] }), set: () => {} };
    w.sources.reviewWay = () => way;
    w.sources.setReviewWay = async (next) => { way = next; };
    const rows = (await w.list.list(app, "Studio"))[0]!.entries, at = rows.findIndex(e => e.id === "model.reviewer.way");
    expect(rows[at - 1]?.id).toBe("model.reviewer.effort");
    expect(rows[at]).toMatchObject({ section: "models", apps: ["moss", "moss-code"], value: "chat", choices: [{ value: "chat" }, { value: "decisions" }] });
    expect((await set("model.reviewer.way", "decisions")).isError).toBe(true);
    expect([cards.length, way]).toEqual([1, "chat"]);
    approve();
    expect((await set("model.reviewer.way", "decisions")).isError).toBe(false);
    expect(way as string).toBe("decisions");
    await w.list.set(app, { computer: "Studio", id: "model.reviewer.way", value: "chat" });
    expect(way).toBe("chat");
    await expect(w.list.set(app, { computer: "Studio", id: "model.reviewer.way", value: "both" })).rejects.toThrow();
  });
  for (const old of ["read-only", "ask", "accept-edits"] as const) {
    for (const id of ["computer.level", "coding.startLevel"]) test(`${id} judges changes against the saved ${old} level`, async () => {
      const { w, set, cards, approve } = conversation();
      await w.registry.setLevel("Studio", old, { via: "terminal" });
      const raised = old !== "accept-edits";
      const listed = async () => (await w.list.list(app, "Studio"))[0]!.entries;
      expect((await listed()).find(e => e.id === "coding.startLevel")?.choices?.map(c => c.value)).toEqual(["read-only", "ask", "ask-risky", "accept-edits", "automatic"]);
      if (raised) {
        expect((await set(id, "ask-risky")).isError).toBe(true);
        expect(cards).toHaveLength(1);
        expect(w.level).toBe(old);
        expect((await refusal(w.list.setHere(app, { id, value: "ask-risky", byBot: true }))).code).toBe("refused");
        expect((await refusal(w.list.setHere(phone, { id, value: "ask-risky" }))).code).toBe("refused");
      }
      approve();
      expect((await set(id, "ask-risky")).isError).toBe(false);
      expect(cards).toHaveLength(raised ? 2 : 0);
      expect(w.level).toBe(id === "computer.level" ? "ask-risky" : old);
      expect((await listed()).find(e => e.id === "coding.startLevel")?.value).toBe(id === "coding.startLevel" ? "ask-risky" : old);
    });
  }

  test("only the default record or a grant offers settings", () => {
    expect(managesSettings({ madeBy: { kind: "default" } })).toBe(true);
    expect(managesSettings({ madeBy: { kind: "user" } })).toBe(false);
    // A record an earlier version gave the tools to has them no more.
    expect(managesSettings({ madeBy: { kind: "user" }, manageSettings: true } as never)).toBe(false);
  });
  test("Agents at once changes with no card in the person's own turn, and in no other", async () => {
    let origin: TurnOrigin = "user";
    const { w, set, cards } = conversation("ask", () => origin);
    let n = 6;
    w.sources.agentsPerBot = () => n;
    w.sources.setAgentsPerBot = async (v) => { n = v; };
    expect(await set("bots.agentsPerBot", 10)).toMatchObject({ isError: false, text: "Agents at once is now 10. Undo by setting bots.agentsPerBot to 6." });
    for (origin of ["routine", "task-notification", "agent", "bot", "plugin", "peer"] as const) {
      expect(await set("bots.agentsPerBot", 20)).toEqual({ isError: true, text: "No change made. Agents at once changes only when the person asks for it in a message of their own." });
    }
    expect([n, cards.length]).toEqual([10, 0]);
  });
  test("discovery follows plugin entries, plain changes and lowering need no card", async () => {
    const { call, set, cards } = conversation();
    expect((await call("SettingsSearch", { query: "speak replies" })).text).toContain("plugin:moss/voice.speakReplies");
    expect((await call("SettingsGet", { id: "model.default" })).text).toContain("Claude X");
    expect((await set("ui.appearance", "dark")).text).toContain("system");
    expect((await set("computer.level", "ask")).isError).toBe(true);
    expect((await set("computer.level", "ask-risky")).isError).toBe(false);
    expect(cards).toHaveLength(0);
  });
  test("what happens with no internet is MOSS's to change when asked: both settings, each read back, with no card", async () => {
    const { w, set, call, cards } = conversation("ask");
    const chosen = { when: "ask", routines: "skip" } as ReturnType<NonNullable<typeof w.sources.offline>>;
    w.sources.localModel = () => ({ state: "ready", name: "Small", model: "local/small" });
    w.sources.offline = () => chosen;
    w.sources.setOffline = async (p) => { if (p.whenOffline) chosen.when = p.whenOffline; if (p.routines) chosen.routines = p.routines; };
    await w.list.refresh();
    expect((await call("SettingsSearch", { query: "no internet" })).text).toContain("model.offline");
    expect((await set("model.offline", "always")).isError).toBe(false);
    expect((await set("model.routinesOffline", "local")).isError).toBe(false);
    expect(chosen).toEqual({ when: "always", routines: "local" });
    expect(JSON.parse((await call("SettingsGet", { id: "model.offline" })).text).value).toBe("always");
    expect(cards).toHaveLength(0);
  });
  test("account sign-out, archive and restore take effect immediately and say how to undo", async () => {
    const { w, act, cards } = conversation();
    expect((await act("account.signOut")).text).toContain("Sign in again");
    expect((await act("bot.remove", { id: "pip" })).text).toContain("bot.restore");
    expect((await act("bot.restore", { id: "pip" })).text).toContain("bot.remove");
    expect(w.calls).toEqual([
      { method: "account.signOut", params: {} },
      { method: "bot.remove", params: { id: "pip" } },
      { method: "bot.restore", params: { id: "pip" } },
    ]);
    expect(cards).toHaveLength(0);
  });
  test("leaving a tool at always allow is not a raise", async () => {
    const { w, act, cards } = conversation("allow");
    const result = await act("tool.setPermission", { server: "example", tool: "Lookup", permission: "allow" });
    expect(result.text).toContain("Already");
    expect(w.calls.map(c => c.method)).toEqual(["tool.permissions"]);
    expect(cards).toHaveLength(0);
  });
  test("raises and always allow wait for a change card, a bot cannot answer its own card", async () => {
    const { w, cards, set, act, approve } = conversation();
    expect((await set("computer.level", "automatic")).isError).toBe(true);
    expect(w.level).toBe("ask-risky");
    expect((await act("card.answer")).isError).toBe(true);
    expect(w.calls.some(c => c.method === "card.answer")).toBe(false);
    expect((await act("tool.setPermission", { server: "example", permission: "allow" })).isError).toBe(true);
    expect(cards.map(c => c.kind)).toEqual(["change", "change"]);
    approve();
    await set("computer.level", "automatic");
    expect(w.level).toBe("automatic");
  });
  test("deletion and relaxing a read rule wait for the person, owner cards stay with their handlers", async () => {
    const { cards, set, act, w } = conversation();
    expect((await set("key:moss/model-anthropic#0", null)).isError).toBe(true);
    expect((await act("reads.deny", { rule: "Read(~/Private/**)" })).isError).toBe(false);
    expect((await act("reads.remove", { rule: "Read(~/Private/**)" })).isError).toBe(true);
    expect((await act("reads.list")).text).toContain("Private");
    await act("plugin.auth.signOut", { id: "moss/example", index: 0 });
    expect(w.calls.at(-1)?.params).toEqual({ id: "moss/example", index: 0, card: true });
    expect(cards).toHaveLength(2);
  });
});

test("phone and desktop share notification preferences and see the setup state", async () => {
  const w = world();
  const values: Record<string, boolean> = {};
  w.sources.alerts = { ready: () => false, sessions: () => [{ id: "s_one", title: "Draft" }], values: () => ({ ...values }), set: async (key, value) => { values[key] = value; } };
  w.sources.botsHere = async () => [{ id: "pip", name: "Pip", mainSession: "s_pip", instructionsBytes: 0, madeBy: { kind: "user" }, createdAt: 1 }];
  const rows = async (caller: SettingsCaller) => (await w.list.list(caller, "Studio"))[0]!.entries;
  expect((await rows(phone)).find(e => e.id === "push.setup")?.title).toBe("Notifications need a set-up step");
  expect((await rows(app)).find(e => e.id === "push.enabled")?.help).toBe("Notifications need a set-up step");
  for (const id of ["push.enabled", "push.message", "push.attention", "push.approvals", "push.agent-finished", "push.bot.pip", "push.session.s_one"]) {
    await w.list.set(phone, { computer: "Studio", id, value: false });
    expect((await rows(app)).find(e => e.id === id)?.value).toBe(false);
    await w.list.set(app, { computer: "Studio", id, value: true });
    expect((await rows(phone)).find(e => e.id === id)?.value).toBe(true);
  }
  w.list.stop();
});
