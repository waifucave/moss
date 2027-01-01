// Everything MOSS can change by itself has a place in Settings, or a recorded reason for having none, in each desktop app: the
// settings list's entries, the named actions of MOSS's tools, and the saved secrets. The map is the Settings pages' own
// (plugins/moss/plugins/settings/client/places.ts), which they draw by; its rows on the pages are the plugin's own tests.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import type { BotRecordView } from "@waifucave/moss-protocol";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { listedWords, sentence } from "../../../../plugins/moss/plugins/settings/client/listed-words";
import japanese from "../../../../plugins/moss/plugins/settings/locales/ja.json" with { type: "json" };
import { FIRST_RUN_SAY } from "../../src/fence/win-first-run";
import { SETTING_PAGES } from "@waifucave/moss-plugin-sdk";
import { ACTION_PLACES, NAMED_PAGES, PLACES, placeKey, placeOf, type Place } from "../../../../plugins/moss/plugins/settings/client/places";
import { SETTINGS_ACTIONS, settingsTools } from "../../src/settings-list/bot-tools";
import { buildOwnSettings, readSettingsState, type SettingsSources } from "../../src/settings-list/entries";

const ROOT = join(import.meta.dir, "../../../..");
const PLUGINS = join(ROOT, "plugins/moss/plugins");
const manifests = readdirSync(PLUGINS, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => {
  try { return [{ id: `moss/${d.name}`, manifest: JSON.parse(readFileSync(join(PLUGINS, d.name, "moss.json"), "utf8")) as { settings?: Record<string, { type: string; title?: unknown; scope?: string; hidden?: boolean; page?: string; options?: unknown[] }> } }]; } catch { return []; }
}).filter((p) => p.manifest.settings !== undefined);

/** A source that gives every part of the list: a PC with its sandbox, a session, a bot, and every bundled plugin's fields. */
const full: SettingsSources = {
  telemetry: { available: true, values: () => ({}), set() {}, preview: () => "[]" },
  alerts: { ready: () => false, sessions: () => [{ id: "s_1", title: "Changelog" }], values: () => ({}), set: async () => {} },
  keyTaken: () => true,
  toolType: () => "normal", setToolType: async () => {}, helperLimit: () => 60, setHelperLimit: async () => {}, agentsPerBot: () => 6, setAgentsPerBot: async () => {}, smallWindow: () => true, setSmallWindow: async () => {}, attachedPointer: () => true, setAttachedPointer: async () => {}, browserProxy: () => ({ mode: "off", address: "" }), setBrowserProxy: async () => {}, botLan: () => false, talks: () => false, setTalks: async () => {},
  appearance: () => [{ pluginId: "moss/base-theme", name: "Plain", themes: [{ id: "base" }], locales: [{ lang: "de" }] }],
  coding: { instructions: async () => "Be brief.", setInstructions: async () => {}, memory: () => true, setMemory: async () => {}, branchPrefix: () => "moss/", setBranchPrefix: async () => {}, statusLabels: () => false, setStatusLabels: async () => {}, transcript: () => "standard", setTranscript: async () => {}, notices: () => "all", setNotices: async () => {} },
  defaultModel: () => "anthropic/claude-x",
  zone: { read: () => ({ pin: "auto", device: "UTC" }), pin: () => {}, report: () => {} },
  reviewWay: () => "decisions", setReviewWay: async () => {},
  jobs: { get: () => ({ model: null, explicit: false, effort: null, efforts: ["low"], permitted: [] }), set: () => {} },
  localModel: () => ({ state: "ready", name: "Small" }), setLocalModel: async () => {}, localFiles: () => ({ at: "here", total: 1_252_647_520 }), setLocalFiles: async () => {}, offline: () => ({ when: "ask", routines: "skip" }), setOffline: async () => {},
  toolRows: () => [{ pluginId: "moss/web", name: "Web", server: "web", tools: [{ permission: "ask" }] }],
  apps: () => [{ row: "opensky:foreground", name: "Your mouse and keyboard", answer: "ask", at: 0 }, { row: "opensky:com.apple.TextEdit", name: "TextEdit", answer: "always", at: 1 }], setApp: () => {},
  self: () => ({ name: "Studio", device: "a".repeat(32), os: "windows", level: "ask" }),
  mainName: () => "Studio",
  async call(method, params) {
    switch (method) {
      case "device.relay.get": return { mode: "n0" };
      case "screen.permissions": return { available: true, screenRecording: true, accessibility: true };
      case "sandbox.state": return { supported: true, kind: "ready", say: "Set up" };
      case "models.list": return { models: [
        { id: "anthropic/claude-x", signedIn: true, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"] },
        { id: "anthropic/claude-x-fast", signedIn: true, efforts: ["low"], variantOf: { model: "anthropic/claude-x", label: "fast" } },
      ] };
      case "ui.settings": return { picks: [], lists: [] };
      case "plugin.settings.get": {
        const { id } = params as { id: string };
        return { settings: Object.entries(manifests.find((m) => m.id === id)!.manifest.settings!).map(([key, f]) => ({ key, title: key, scope: "account", required: false, set: false, ...f, ...(f.scope === "bot-device" ? { scope: "bot" } : {}) })) };
      }
      default: return {};
    }
  },
  setLevel: async () => {}, setCodingStart: async () => {}, attach: () => undefined, setAttach: async () => {},
  pluginsWithSettings: () => manifests.map((m) => m.id),
  storedKeys: async () => [{ pluginId: "moss/model-anthropic", index: 0, name: "Anthropic" }],
  botsHere: async () => [{ id: "pip", name: "Pip", mainSession: "s_pip", instructionsBytes: 0, madeBy: { kind: "user" }, createdAt: 1 } as BotRecordView],
};
const failed = (): void => { throw new Error("a source failed"); };
const entries = async () => (await buildOwnSettings(full, await readSettingsState(full, failed), failed)).map((o) => o.entry);
const listed = async (): Promise<string[]> => (await entries()).map((e) => e.id);

/** MOSS's own tools over that whole list: what they set, and what they say. */
const other = (e: { id: string; kind: string; value?: unknown; choices?: { value: string | number | boolean }[]; min?: number }): string | number | boolean =>
  e.choices !== undefined ? e.choices.find((c) => c.value !== e.value)?.value ?? e.choices[0]!.value : e.kind === "toggle" ? e.value !== true : e.kind === "number" ? (e.min ?? 0) + 1 : e.id === "browser.proxyAddress" ? "http://proxy.test:1" : e.id === "links.relayAddress" ? "https://relay.test" : "another";

describe("everything the settings list holds can be changed from a chat", () => {
  test("SettingsSet reaches every setting of the list; for one it can't set it says where the person does it, or which tool does", async () => {
    const own = await buildOwnSettings(full, await readSettingsState(full, failed), failed);
    const rows = own.map(({ entry }) => ({ ...entry, change: entry.rule === "no" ? "no" as const : entry.rule === "level" || entry.rule === "open" ? "yes" as const : "here" as const }));
    const set: string[] = [];
    const tools = settingsTools({
      bot: "alpha", session: "s_alpha", home: "/nowhere", origin: () => "user", granted: () => true, routines: () => undefined, step: async () => ({ ok: true }), dispatch: async () => ({}), request: async () => true,
      list: { list: async () => [{ computer: "Studio", device: "a".repeat(32), self: true, online: true, entries: rows }] as never, choiceList: async () => ({ choices: [] }), set: async (_who, p) => { set.push(p.id); return { applied: true, entry: { ...rows.find((r) => r.id === p.id)!, value: p.value } } as never; } },
    });
    const said: Record<string, string> = {};
    for (const { entry } of own) {
      const r = await tools.find((t) => t.name === "SettingsSet")!.run({ id: entry.id, value: entry.kind === "secret" ? null : other(entry) });
      if (r.isError) said[entry.id] = r.text;
    }
    // Each one the tool took is one the engine can really set, and none is left with a bare refusal.
    expect(set.filter((id) => own.find((o) => o.entry.id === id)!.set === undefined)).toEqual([]);
    expect(own.map((o) => o.entry.id).filter((id) => !set.includes(id) && said[id] === undefined)).toEqual([]);
    for (const [id, words] of Object.entries(said)) expect([id, words]).toEqual([id, expect.stringMatching(/by hand|main\.set|plugin\.field|only shows a state|The person changes this/)]);
    for (const id of ["telemetry.tools", "telemetry.failures", "telemetry.startup", "telemetry.speed"]) {
      expect(set).not.toContain(id);
      expect(said[id]).toContain("by hand");
    }
    expect(set.length).toBeGreaterThan(20);
  });
});

describe("a place in Settings for everything MOSS can change", () => {
  test("every setting the list gives is on a page of each app, or left out for a reason", async () => {
    const all = await entries(), ids = all.map((e) => e.id);
    expect(ids).toContain("bot:pip.speed");
    expect(ids).toContain("bot:pip.effort");
    expect(all.filter((e) => placeOf(e.id, "moss", e.section) === undefined || placeOf(e.id, "code", e.section) === undefined).map((e) => e.id)).toEqual([]);
  });

  test("a setting stands on the page its plugin's manifest names, the same on the phones and in both apps; no id is written down for it", async () => {
    expect([...NAMED_PAGES]).toEqual([...SETTING_PAGES]);
    const named = manifests.flatMap((m) => Object.entries(m.manifest.settings!).flatMap(([key, f]) => (f.page === undefined ? [] : [{ id: `plugin:${m.id}.${key}`, page: f.page }])));
    expect(named.length).toBeGreaterThan(0);
    const all = await entries();
    for (const { id, page } of named) {
      const e = all.find((x) => x.id === id)!;
      expect([e.section, placeOf(id, "moss", e.section), placeOf(id, "code", e.section), Object.hasOwn(PLACES, id)]).toEqual([page, { page }, { page }, false]);
    }
  });

  test("the phones are given each setting for the same apps as the desktop's pages", async () => {
    // A phone draws an entry for the apps the entry names (`apps`); the desktops draw by the map.
    const shown = (e: { id: string; section: string }, app: "moss" | "code"): boolean => { const p = placeOf(e.id, app, e.section); return p !== undefined && "page" in p; };
    const apart = (await entries()).filter((e) => e.apps.includes("moss") !== shown(e, "moss") || e.apps.includes("moss-code") !== shown(e, "code"));
    expect(apart.map((e) => e.id)).toEqual([]);
  });

  test("every id the list is written with is among those: a setting shown only at times is no exception", async () => {
    // The ids as the source spells them (`id: "links.relay"`, a template, an alert's key), their variable parts as `*`.
    const source = readFileSync(join(import.meta.dir, "../../src/settings-list/entries.ts"), "utf8");
    const spelled = [
      ...[...source.matchAll(/\bid: "([^"]+)"/g), ...source.matchAll(/\bid: `([^`]+)`/g), ...source.matchAll(/\? "([a-z]+\.[A-Za-z]+)" : `bot:/g)].map((m) => m[1]!),
      ...[...source.matchAll(/alertToggle\("([^"]+)"/g)].map((m) => `push.${m[1]!}${m[1]!.endsWith(".") ? "*" : ""}`),
    ].map((id) => id.replace(/\$\{[^}]*\}/g, "*").replace("key:*#*", "key:*").replace("plugin:*.*", "plugin:*")).filter((id) => id !== "push.");
    expect(spelled.length).toBeGreaterThan(20);
    const known = new Set([...Object.keys(PLACES), ...(await listed()).map(placeKey)]);
    // The switches share a template. Each concrete id must be in the list and both desktop maps.
    const choices = (await listed()).filter(id => id.startsWith("telemetry.") && id !== "telemetry.preview");
    expect(choices.sort()).toEqual(["telemetry.failures", "telemetry.speed", "telemetry.startup", "telemetry.tools"]);
    if (choices.every(id => Object.hasOwn(PLACES, id))) known.add("telemetry.*");
    // A bot's face traits share one template (`bot:*.*`): the list's own answer above names each.
    expect(spelled.filter((id) => id !== "bot:*.*" && !known.has(placeKey(id)))).toEqual([]);
  });

  test("every action of MOSS's tools has a place too", () => {
    const secrets = ["secret.list", "secret.request", "secret.remove"];
    expect(Object.keys(ACTION_PLACES).sort()).toEqual([...Object.keys(SETTINGS_ACTIONS), ...secrets].sort());
  });

  test("a reason is a sentence, and the map names nothing the list no longer has", async () => {
    const places: Place[] = [...Object.values(PLACES), ...Object.values(ACTION_PLACES)].flatMap((p) => [p.moss, p.code]);
    for (const p of places) if ("left" in p) expect(p.left).toMatch(/^[A-Z].{15,}\.$/);
    const used = new Set((await listed()).map(placeKey));
    // The notifier's four and the list's bot fields of a plugin come from their own plugins' manifests.
    expect(Object.keys(PLACES).filter((k) => !used.has(k))).toEqual([]);
  });
});

describe("the settings list in a Japanese window", () => {
  const isJapanese = (t: string): boolean => /[ぁ-んァ-ヶ一-龠]/.test(t);
  const inJapanese = async (work: () => void | Promise<void>): Promise<void> => {
    setWindowStrings({ lang: "ja", strings: japanese.strings });
    try { await work(); } finally { setWindowStrings({ lang: "en", strings: {} }); }
  };

  test("every title, explanation, choice and state the engine and the bundled plugins give is said in Japanese; names stay", () => inJapanese(async () => {
    const left: string[] = [];
    for (const e of await entries()) {
      const said = listedWords(e as never, "Studio") as unknown as typeof e;
      const named = /^(?:key|tools):/.test(e.id) || (e.id.startsWith("opensky:") && e.id === "opensky:com.apple.TextEdit");
      const look = (what: string, text: unknown): void => { if (typeof text === "string" && /[A-Za-z]{3}/.test(text) && !isJapanese(text)) left.push(`${e.id} ${what}: ${text}`); };
      if (!named) look("title", said.title); else expect(said.title).toBe(e.title);
      look("help", said.help); look("here", said.hereLine);
      if (e.kind === "state" && e.id !== "devices.main") look("state", said.value);
      // A language and a region are named by themselves.
      if (e.id !== "ui.language" && e.id !== "plugin:moss/model-bedrock.awsRegion") for (const c of said.choices ?? []) look("choice", c.title);
      expect(said.choices?.map((c) => c.value)).toEqual(e.choices?.map((c) => c.value));
    }
    expect(left).toEqual([]);
  }));

  test("a sentence with a name or a size in it keeps them; another plugin's words and a session's name are left alone", () => inJapanese(() => {
    expect(sentence("Downloading, 40% of 1.2 GB")).toBe("ダウンロード中（1.2 GBの40%）");
    expect(sentence("Do this on Kitchen Mac")).toBe("Kitchen Macで操作してください");
    expect(sentence("Phone alerts for Delete")).toBe("Deleteのスマートフォン通知");
    expect(listedWords({ id: "bot:pip.name", title: "Pip: Settings: name" } as never).title).toBe("Pip: Settings：名前");
    expect(listedWords({ id: "bot:pip.speed", title: "Fast: speed" } as never).title).toBe("Fast：速度");
    expect(listedWords({ id: "bot:pip.effort", title: "Low: effort" } as never).title).toBe("Low：思考の深さ");
    expect(listedWords({ id: "plugin:other.voice", title: "Voice" } as never).title).toBe("Voice");
    expect(listedWords({ id: "opensky:com.example.voice", title: "Voice", choices: [{ value: "ask", title: "Ask" }] } as never)).toMatchObject({ title: "Voice", choices: [{ value: "ask", title: expect.stringMatching(/確認/) }] });
  }));

  test("the steps of a bundled plugin's set-up, the note on its key and what the Bash row says are Japanese too", () => inJapanese(() => {
    const said: string[] = [...Object.values(FIRST_RUN_SAY)];
    for (const dir of [PLUGINS, join(ROOT, "plugins")]) for (const d of readdirSync(dir)) {
      let m: { auth?: { help?: unknown }[]; guide?: { text?: unknown }[] | { steps?: { text?: unknown }[] }; contributes?: { models?: { auth?: { help?: unknown }[] }[] } };
      try { m = JSON.parse(readFileSync(join(dir, d, "moss.json"), "utf8")); } catch { continue; }
      for (const g of Array.isArray(m.guide) ? m.guide : m.guide?.steps ?? []) if (typeof g.text === "string") said.push(g.text);
      for (const a of [...(Array.isArray(m.auth) ? m.auth : []), ...(m.contributes?.models ?? []).flatMap((x) => x.auth ?? [])]) if (typeof a.help === "string") said.push(a.help);
    }
    expect(said.length).toBeGreaterThan(200);
    expect(said.filter((t) => !isJapanese(sentence(t)))).toEqual([]);
  }));
});
