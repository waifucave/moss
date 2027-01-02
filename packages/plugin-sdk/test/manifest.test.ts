// The manifest's schema and validator (spec §5.1, §5.4, §5.9): what refuses a plugin, a contribution or an entry, and
// what `moss plugin validate` reports.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_FILE_CAPS, clampDataFileCap, contributionLabels, PLUGIN_API_VERSION, backgroundOkLines, describeOk, hookOkLines, HOST_START_OK_LINES, NOTIFIER_OK_LINE, PILL_TARGET_OK_LINE, interpolate, localNetworkHosts, mcpServerKey, parseInterpolation, parseJsonc, validateManifest, type ManifestReport } from "../src/index";

const codes = (r: ManifestReport) => r.issues.map((i) => `${i.severity}:${i.refuses}:${i.code}:${i.path}`);
const has = (r: ManifestReport, code: string, refuses?: string) =>
  r.issues.some((i) => i.code === code && (refuses === undefined || i.refuses === refuses));

/** Alpha's manifest, as spec §5.9 gives it. */
const ALPHA = `{ "manifest": 1, "id": "alpha", "version": "1.111.1", "name": "Alpha", "icon": "assets/portrait.webp",
  "contributes": {
    "bot": { "name": "Alpha", "instructions": "bot/instructions.md", "greeting": "bot/greeting.md", "memory": "bot/memory",
             "model": { "default": "<qualified catalog id>", "effort": "medium" },
             "theme": "alpha" },
    "themes": [{ "id": "alpha", "file": "tab/theme.json" }] } }`;

const min = (extra: Record<string, unknown> = {}) => ({ manifest: 1, id: "luna", name: "Luna", ...extra });

describe("Alpha's manifest from the spec", () => {
  test("validates as a bundled data plugin with a bot and a theme", () => {
    const r = validateManifest(ALPHA, { folderName: "alpha", bundled: true });
    expect(codes(r)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.class).toBe("data");
    expect(r.bot).toBe(true);
    expect(r.contributions).toEqual([{ point: "bot", entries: 1 }, { point: "themes", entries: 1 }]);
  });

  test("is refused when it isn't bundled: `alpha` is one of the plugins MOSS ships", () => {
    expect(has(validateManifest(ALPHA, { folderName: "alpha" }), "id_reserved", "plugin")).toBe(true);
  });
});

describe("the envelope", () => {
  test("JSON with comments and trailing commas is accepted", () => {
    const r = validateManifest(`{ // a comment
      "manifest": 1, "id": "luna", /* another */ "name": "Luna", }`, { folderName: "luna" });
    expect(r.ok).toBe(true);
  });

  test("a newer format needs a newer MOSS; a missing one is invalid", () => {
    expect(has(validateManifest({ ...min(), manifest: 2 }), "needs_newer_moss", "plugin")).toBe(true);
    expect(has(validateManifest({ id: "luna", name: "x" }), "manifest_format", "plugin")).toBe(true);
    expect(has(validateManifest("{ not json"), "jsonc", "plugin")).toBe(true);
  });

  test("the folder name must equal the id, and a top-level plugin needs one", () => {
    expect(has(validateManifest(min(), { folderName: "lunar" }), "id_mismatch", "plugin")).toBe(true);
    expect(has(validateManifest({ manifest: 1, name: "Luna" }), "id_missing", "plugin")).toBe(true);
    expect(has(validateManifest({ ...min(), id: "Luna_1" }), "schema", "plugin")).toBe(true);
  });

  test("unknown top-level keys refuse the plugin; `$schema` is an editor's hint", () => {
    expect(has(validateManifest({ ...min(), kind: "bot" }), "schema", "plugin")).toBe(true);
    expect(validateManifest({ ...min(), $schema: "./node_modules/@waifucave/moss-plugin-sdk/generated/moss.schema.json" }).ok).toBe(true);
  });

  test("a child omits id and namespace, inherits version and takes its id from its folder", () => {
    const parent = { id: "luna", namespace: "luna" };
    const ok = validateManifest({ manifest: 1, name: "Tarot" }, { folderName: "tarot-panel", parent });
    expect(ok.ok).toBe(true);
    expect(ok.id).toBe("luna/tarot-panel");
    expect(ok.namespace).toBe("luna");
    expect(has(validateManifest({ manifest: 1, id: "tarot-panel", name: "T" }, { folderName: "tarot-panel", parent }), "child_id")).toBe(true);
    expect(has(validateManifest({ manifest: 1, name: "T", namespace: "x" }, { folderName: "tarot-panel", parent }), "namespace_child")).toBe(true);
    const v = validateManifest({ manifest: 1, name: "T", version: "1.0.0" }, { folderName: "tarot-panel", parent });
    expect(v.ok).toBe(true);
    expect(has(v, "version_child")).toBe(true);
    expect(has(validateManifest({ manifest: 1, name: "T", adult: true }, { folderName: "tarot-panel", parent }), "adult_child")).toBe(true);
    expect(has(validateManifest({ ...min(), enabledByDefault: false }), "enabled_by_default_top")).toBe(true);
  });

  test("the namespace `moss` is reserved for what MOSS ships", () => {
    expect(has(validateManifest({ ...min(), namespace: "moss" }), "namespace_reserved", "plugin")).toBe(true);
    expect(validateManifest({ ...min(), id: "moss", namespace: undefined }, { bundled: true }).ok).toBe(true);
  });

  test("capabilities follow the catalog's grammar", () => {
    const good = ["conversation.read", "network:api.example.com", "network:*.example.com", "network:localhost:8080", "call:luna"];
    expect(validateManifest({ ...min(), capabilities: good }).ok).toBe(true);
    for (const bad of ["conversations.read", "network:*.com", "network:http://x", "call:Luna", "network:a b"]) {
      expect(has(validateManifest({ ...min(), capabilities: [bad] }), "capability_unknown", "plugin")).toBe(true);
    }
  });

  test("settings: enums have options, secrets have no default, defaults fit their type", () => {
    const s = (setting: Record<string, unknown>) => validateManifest({ ...min(), settings: { k: { title: "K", ...setting } } });
    expect(s({ type: "enum", options: ["a", "b"], default: "a" }).ok).toBe(true);
    expect(has(s({ type: "enum" }), "setting_options", "plugin")).toBe(true);
    expect(has(s({ type: "secret", default: "sk-123" }), "setting_secret_default", "plugin")).toBe(true);
    expect(has(s({ type: "number", min: 1, max: 5, default: 9 }), "setting_default", "plugin")).toBe(true);
    // A setting kept out of Settings (the plugin's own state): fine for a plain one, refused for a secret.
    expect(s({ type: "string", hidden: true }).ok).toBe(true);
    expect(has(s({ type: "secret", hidden: true }), "setting_hidden_secret", "plugin")).toBe(true);
    expect(has(s({ type: "boolean", default: "yes" }), "setting_default", "plugin")).toBe(true);
  });

  test("a server's `preloadWith` names one of the plugin's bot settings", () => {
    const codes = (preloadWith: string) => validateManifest({ ...min(), host: { entry: "host.js" }, settings: { figure: { type: "string", title: "Figure", scope: "bot", default: "" }, all: { type: "string", title: "All" } }, contributes: { mcpServers: { figure: { type: "host", preloadWith } } } }).issues.map((f) => f.code).filter((c) => c === "mcp_preload_with");
    expect([codes("figure"), codes("all"), codes("nothing")]).toEqual([[], ["mcp_preload_with"], ["mcp_preload_with"]]);
  });

  test("a setting of a plugin MOSS ships says on which page of Settings it stands, from a closed list; another plugin's stays on its own page and is told so", () => {
    const at = (page: string, bundled: boolean, scope = "account") => validateManifest({ ...min(), settings: { a: { type: "boolean", title: "A", scope, page } } }, { bundled });
    expect([at("appearance", true).ok, at("appearance", false).ok, at("elsewhere", true).ok]).toEqual([true, true, false]);
    expect(at("appearance", false).issues.map((f) => [f.severity, f.code])).toContainEqual(["warning", "setting_page_bundled_only"]);
    expect(at("appearance", true).issues.map((f) => f.code)).not.toContain("setting_page_bundled_only");
    expect(at("appearance", true, "bot").issues.map((f) => f.code)).toContain("setting_page");
  });

  test("a bot's settings: what depends on another names one of the bot's, a switch only the person turns on is a switch, a portrait names what it is of", () => {
    const codes = (settings: Record<string, unknown>, ui: unknown[] = []) => { const r = validateManifest({ ...min(), settings, contributes: { ui } }); return r.issues.map((f) => f.code).filter((c) => /^(setting_|ui_any)/.test(c)); };
    const figure = { type: "string", title: "Figure", scope: "bot", default: "" };
    const picture = { type: "string", title: "Picture", scope: "bot", hidden: true, about: "portrait", dependsOn: "figure" };
    expect(codes({ figure, picture, shows: { type: "boolean", title: "On", scope: "bot-device", userOnly: true, dependsOn: "figure" } })).toEqual([]);
    expect(codes({ figure, a: { type: "boolean", title: "A", dependsOn: "figure" } })).toEqual(["setting_depends_on"]);
    expect(codes({ figure, a: { type: "boolean", title: "A", scope: "bot", dependsOn: "nothing" } })).toEqual(["setting_depends_on"]);
    // One that syncs, or is on by itself, would open without the person's hand: refused.
    for (const a of [{ type: "string", scope: "device" }, { type: "boolean" }, { type: "boolean", scope: "bot" }, { type: "boolean", scope: "account" }, { type: "boolean", scope: "device", default: true }]) {
      expect(codes({ a: { ...a, title: "A", userOnly: true } })).toEqual(["setting_user_only"]);
      expect(validateManifest({ ...min(), settings: { a: { ...a, title: "A", userOnly: true } } }).ok).toBe(false);
    }
    expect(codes({ figure, picture: { ...picture, hidden: false } })).toEqual(["setting_portrait"]);
    expect(codes({ a: { type: "string", title: "A", about: "look" } })).toEqual(["setting_about"]);
    const on = { type: "boolean", title: "On", scope: "device" };
    expect(codes({ on }, [{ spot: "panel", key: "p", title: "P", web: { url: "https://luna.example.com/", partition: "main" }, when: { anySetting: ["on"] } }])).toEqual(["ui_any_setting"]);
  });
});

describe("code, engines and platforms", () => {
  test("data, web or code is worked out from the manifest (§5.3)", () => {
    expect(validateManifest(min()).class).toBe("data");
    const web = validateManifest({ ...min(), contributes: { ui: [{ spot: "panel", key: "luna", title: "Luna", web: { url: "https://luna.example.com/", partition: "main" } }] } });
    expect(web.class).toBe("web");
    expect(web.networkHosts).toEqual(["luna.example.com"]);
    const stdio = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, contributes: { mcpServers: { blender: { type: "stdio", command: "uvx", args: ["blender-mcp"] } } } });
    expect(stdio.class).toBe("code");
    expect(stdio.fetchesCode).toEqual(["uvx blender-mcp"]);
  });

  test("a plugin with code needs engines.moss, which must take in this plugin API", () => {
    const code = { ...min(), host: { entry: "host/index.ts" } };
    expect(has(validateManifest(code), "engines_missing", "plugin")).toBe(true);
    expect(validateManifest({ ...code, engines: { moss: "^1.0.0" } }).ok).toBe(true);
    expect(has(validateManifest({ ...code, engines: { moss: "^2.0.0" } }), "engines_excludes_api", "plugin")).toBe(true);
    expect(has(validateManifest({ ...code, engines: { moss: "soon" } }), "engines_range", "plugin")).toBe(true);
    expect(validateManifest({ ...code, engines: { moss: "^1.0.0" } }, { apiVersion: "1.4.0" }).ok).toBe(true);
  });

  test("a homepage or author link is no network host; start, stop and mcp are no handlers; waifucave is reserved in any case", () => {
    const linked = validateManifest({ ...min(), homepage: "https://luna.example.com/", author: { name: "Me", url: "https://me.example/" } });
    expect(linked.ok).toBe(true);
    expect(linked.networkHosts).toEqual([]);
    for (const handler of ["start", "stop", "mcp"]) {
      const r = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts" }, contributes: { commands: [{ name: "go", description: "Go", handler }] } });
      expect([handler, r.manifest?.contributes?.commands ?? []]).toEqual([handler, []]);
    }
    for (const secret of ["waifucave", "WaifuCave", "WAIFUCAVE"]) {
      const r = validateManifest({ ...min(), auth: [{ method: "api-key", secret }] });
      expect([secret, r.issues.some((i) => i.severity === "error")]).toEqual([secret, true]);
    }
  });

  test("a command's args schema uses only what command.run checks (F-M3's review N4)", () => {
    const withArgs = (args: unknown) => validateManifest({ ...min(), engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts" },
      contributes: { commands: [{ name: "draw", description: "Draw", handler: "draw", args }] } });
    const ok = withArgs({ type: "object", required: ["n"], properties: { n: { type: "integer", minimum: 1 } } });
    expect(ok.manifest?.contributes?.commands?.length).toBe(1);
    for (const [args, path] of [
      [{ type: "object", properties: { n: { $ref: "#/x" } } }, "/contributes/commands/0/args/properties/n"],
      [{ type: "string", pattern: "(" }, "/contributes/commands/0/args"],
    ] as const) {
      const r = withArgs(args);
      expect(r.manifest?.contributes?.commands).toEqual([]);
      expect(codes(r)).toContain(`error:entry:args_schema:${path}`);
    }
  });

  test("a held key's command (`hold`) needs its `key` and declares no args (it runs only from its key)", () => {
    const held = (cmd: Record<string, unknown>) => validateManifest({ ...min(), engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts" },
      contributes: { commands: [{ name: "talk", description: "Talk", handler: "talk", ...cmd }] } });
    expect(held({ key: "ctrl+shift+space", hold: true }).manifest?.contributes?.commands).toEqual([{ name: "talk", description: "Talk", handler: "talk", key: "ctrl+shift+space", hold: true }]);
    const noKey = held({ hold: true });
    expect(noKey.manifest?.contributes?.commands).toEqual([]);
    expect(codes(noKey)).toContain("error:entry:hold_without_key:/contributes/commands/0/hold");
    const withArgs = held({ key: "ctrl+shift+space", hold: true, args: { type: "object" } });
    expect(withArgs.manifest?.contributes?.commands).toEqual([]);
    expect(codes(withArgs)).toContain("error:entry:hold_args:/contributes/commands/0/args");
    expect(codes(held({ key: "ctrl+shift+space", hold: "yes" }))).toContain("error:entry:schema:/contributes/commands/0/hold");
  });

  test("`hold` is refused on a text-editing key (the arrows, Home, End, Backspace, Delete, Enter, Tab), with a plain message; a press binding may still use one", () => {
    const held = (key: string, hold: boolean) => validateManifest({ ...min(), engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts" },
      contributes: { commands: [{ name: "go", description: "Go", handler: "go", key, ...(hold ? { hold: true } : {}) }] } });
    for (const key of ["mod+left", "mod+right", "ctrl+up", "ctrl+down", "mod+home", "mod+end", "mod+backspace", "mod+delete", "mod+shift+enter", "ctrl+tab"]) {
      const r = held(key, true);
      expect([key, r.manifest?.contributes?.commands]).toEqual([key, []]);
      expect([key, codes(r)]).toEqual([key, expect.arrayContaining(["error:entry:hold_editing_key:/contributes/commands/0/key"])]);
      expect(r.issues.find((i) => i.code === "hold_editing_key")!.message).toContain("edits text where you type");
      expect([key, held(key, false).manifest?.contributes?.commands?.length]).toEqual([key, 1]);
    }
    expect(held("ctrl+shift+space", true).manifest?.contributes?.commands?.length).toBe(1);
  });

  test("`availability: not-yet` is MOSS's own mark: its parked plugins carry it; any other plugin is refused for it", () => {
    const parked = { status: "not-yet", reason: "webhook-keys" };
    // MOSS's parked plugins, as they are in the tree, validate as its children.
    for (const folder of ["companion-ios", "companion-web", "provider-gcp", "provider-hetzner", "push", "relay-cloudflare"]) {
      const text = readFileSync(join(import.meta.dir, "..", "..", "..", "plugins", "moss", "plugins", folder, "moss.json"), "utf8");
      const r = validateManifest(text, { folderName: folder, parent: { id: "moss", namespace: "moss" }, bundled: true });
      expect([folder, r.ok, r.issues.filter((i) => i.severity === "error").map((i) => i.code)]).toEqual([folder, true, []]);
      expect((r.manifest as { availability?: { status: string } }).availability?.status).toBe("not-yet");
    }
    // Another plugin, top-level or a child of its own: refused, naming the field.
    const other = validateManifest({ ...min(), availability: parked });
    expect([other.ok, has(other, "availability_bundled_only", "plugin")]).toEqual([false, true]);
    const child = validateManifest({ manifest: 1, name: "Eyes", availability: parked }, { folderName: "eyes", parent: { id: "tarot", namespace: "tarot" } });
    expect([child.ok, has(child, "availability_bundled_only", "plugin")]).toEqual([false, true]);
    // Only `not-yet`, with a short key.
    expect(has(validateManifest({ manifest: 1, name: "X", availability: { status: "later", reason: "x" } }, { folderName: "x", parent: { id: "moss", namespace: "moss" }, bundled: true }), "schema", "plugin")).toBe(true);
    expect(has(validateManifest({ manifest: 1, name: "X", availability: { status: "not-yet", reason: "Has Spaces" } }, { folderName: "x", parent: { id: "moss", namespace: "moss" }, bundled: true }), "schema", "plugin")).toBe(true);
  });

  test("a built plugin (`built: true`, the release build's) names JavaScript modules only", () => {
    const code = { ...min(), engines: { moss: "^1.0.0" }, built: true };
    const bundled = { bundled: true };
    expect(codes(validateManifest({ ...code, host: { entry: "host/index.js" }, client: { entry: "client/index.js", css: ["client/index.css"] } }, bundled))).toEqual([]);
    // An installed plugin can't claim it: only bundled trees are built by MOSS's release (#271's L2).
    const claimed = validateManifest({ ...code, host: { entry: "host/index.js" } });
    expect([claimed.ok, has(claimed, "built_not_bundled", "plugin")]).toEqual([false, true]);
    const ts = validateManifest({ ...code, host: { entry: "host/index.ts" }, client: { entry: "client/index.tsx" } }, bundled);
    expect(ts.issues.filter((i) => i.code === "built_entry").map((i) => `${i.refuses}:${i.path}`)).toEqual(["plugin:/host/entry", "plugin:/client/entry"]);
    expect(ts.ok).toBe(false);
    expect(has(validateManifest({ ...code, built: false }), "schema", "plugin")).toBe(true);
    expect(validateManifest({ ...min(), engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts" } }).ok).toBe(true);
  });

  test("handlers need host code, components need a client module", () => {
    const r = validateManifest({ ...min(), contributes: { commands: [{ name: "draw", description: "Draw a card", handler: "draw" }] } });
    expect(r.ok).toBe(true);
    expect(has(r, "handler_needs_host", "entry")).toBe(true);
    expect(r.manifest?.contributes?.commands).toEqual([]);
    const ui = validateManifest({ ...min(), contributes: { ui: [{ spot: "status", component: "Status" }] } });
    expect(has(ui, "component_needs_client", "entry")).toBe(true);
  });
});

describe("contributes", () => {
  test("an unknown key without a dot refuses that contribution; a dotted one is a plugin point and waits", () => {
    const r = validateManifest({ ...min(), contributes: { tools: [], "luna.cards": [{ id: "fool" }], "island.tab": {} } });
    expect(r.ok).toBe(true);
    expect(codes(r)).toEqual([
      "error:contribution:unknown_contribution:/contributes/tools",
      "error:contribution:fill_spot_through_ui:/contributes/island.tab",
    ]);
    expect(r.manifest?.contributes?.["luna.cards"]).toEqual([{ id: "fool" }]);
  });

  test("an entry that fails its schema is refused alone; the rest of the plugin runs", () => {
    const r = validateManifest({
      ...min(),
      contributes: {
        models: [
          { provider: "acme", name: "Acme", catalog: [], auth: [{ method: "api-key", secret: "key" }], endpoint: { protocol: "openai-chat", baseUrl: "https://api.acme.ai/v1" } },
          { provider: "broken", name: "Broken" },
        ],
      },
    });
    expect(r.ok).toBe(true);
    expect(r.manifest?.contributes?.models?.map((m) => m.provider)).toEqual(["acme"]);
    expect(r.issues.every((i) => i.refuses === "entry" && i.path.startsWith("/contributes/models/1"))).toBe(true);
    expect(r.networkHosts).toEqual(["api.acme.ai"]);
  });

  test("a model has an endpoint or an adapter, not both or neither", () => {
    const m = (extra: Record<string, unknown>) => validateManifest({ ...min(), contributes: { models: [{ provider: "acme", name: "Acme", catalog: [], auth: [], ...extra }] } });
    expect(has(m({}), "model_endpoint_or_adapter", "entry")).toBe(true);
    expect(has(m({ adapter: "acme", endpoint: { protocol: "openai-chat", baseUrl: "https://x.ai" } }), "model_endpoint_or_adapter")).toBe(true);
  });

  test("entry ids are unique within a plugin", () => {
    const r = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, host: { entry: "h.ts" }, contributes: { computerProviders: [{ id: "v", name: "V", auth: [], handler: "a" }, { id: "v", name: "W", auth: [], handler: "b" }] } });
    expect(has(r, "entry_duplicate", "entry")).toBe(true);
    expect(r.manifest?.contributes?.computerProviders?.length).toBe(1);
  });

  test("a ui entry has exactly one of component, web, style or hide; filling a spot twice needs ids", () => {
    const base = { ...min(), engines: { moss: "^1.0.0" }, client: { entry: "client/index.tsx" } };
    expect(has(validateManifest({ ...base, contributes: { ui: [{ spot: "status" }] } }), "ui_one_of")).toBe(true);
    expect(has(validateManifest({ ...base, contributes: { ui: [{ spot: "status", component: "A", hide: true }] } }), "ui_one_of")).toBe(true);
    expect(validateManifest({ ...base, contributes: { ui: [{ spot: "composer", style: "composer.json" }, { spot: "status", hide: true, target: "acme#line" }] } }).issues).toEqual([]);
    // A list spot's hide names the one entry it takes out; with none it hides nothing (a warning). A target needs a hide.
    expect(validateManifest({ ...base, contributes: { ui: [{ spot: "status", hide: true }] } }).issues.map((i) => `${i.severity}:${i.code}`)).toEqual(["warning:ui_hide_list"]);
    expect(validateManifest({ ...base, contributes: { ui: [{ spot: "composer", hide: true, target: "acme" }] } }).issues.map((i) => `${i.severity}:${i.code}`)).toEqual(["warning:ui_target"]);
    expect(has(validateManifest({ ...base, contributes: { ui: [{ spot: "status", component: "A", target: "acme" }] } }), "ui_target")).toBe(true);
    // A layout patch rearranged bots' tabs, which are retired (G8): refused wherever it is, saying so.
    expect(has(validateManifest({ ...base, contributes: { ui: [{ spot: "composer", layout: "tab/move.json" }] } }), "spot_retired")).toBe(true);
    expect(has(validateManifest({ ...base, contributes: { ui: [{ spot: "composer", layout: "tab/move.json", component: "A" }] } }), "ui_one_of")).toBe(true);
    const twice = validateManifest({ ...base, contributes: { ui: [{ spot: "status", component: "A" }, { spot: "status", component: "B" }] } });
    expect(has(twice, "ui_id_required", "entry")).toBe(true);
    const ids = validateManifest({ ...base, contributes: { ui: [{ spot: "status", id: "a", component: "A" }, { spot: "status", id: "b", component: "B" }] } });
    expect(ids.issues).toEqual([]);
  });

  test("a spot's own fields are checked: an app button needs a title, an icon and what it opens", () => {
    const base = { ...min(), engines: { moss: "^1.0.0" }, client: { entry: "c.tsx" } };
    expect(has(validateManifest({ ...base, contributes: { ui: [{ spot: "sidebar.app", component: "App" }] } }), "schema", "entry")).toBe(true);
    expect(validateManifest({ ...base, contributes: { ui: [{ spot: "sidebar.app", component: "App", title: "Waifus", icon: "icon.svg", opens: "waifus" }] } }).issues).toEqual([]);
    expect(has(validateManifest({ ...base, contributes: { ui: [{ spot: "status", component: "S", window: { type: "overlay" } }] } }), "ui_window_not_surface")).toBe(true);
  });

  test("a `file.open` entry names its panel's title and the extensions it opens, lower case without the dot", () => {
    const base = { ...min(), id: "vectors", engines: { moss: "^1.0.0" }, client: { entry: "c.tsx" } };
    const panel = { spot: "panel", key: "vectors", component: "VectorsPanel", title: "Vectors" };
    const ui = (...entries: Record<string, unknown>[]) => validateManifest({ ...base, contributes: { ui: [panel, ...entries] } });
    expect(ui({ spot: "file.open", component: "OpenAi", title: "Vectors", extensions: ["ai", "eps"] }).issues).toEqual([]);
    expect(has(ui({ spot: "file.open", component: "OpenAi", extensions: ["ai"] }), "schema", "entry")).toBe(true);
    expect(has(ui({ spot: "file.open", component: "OpenAi", title: "Vectors" }), "schema", "entry")).toBe(true);
    expect(has(ui({ spot: "file.open", component: "OpenAi", title: "Vectors", extensions: [] }), "schema", "entry")).toBe(true);
    expect(has(ui({ spot: "file.open", component: "OpenAi", title: "Vectors", extensions: [".ai"] }), "schema", "entry")).toBe(true);
    expect(has(ui({ spot: "file.open", component: "OpenAi", title: "Vectors", extensions: ["AI"] }), "schema", "entry")).toBe(true);
    // The title is the plugin's own panel's title, not free text; a plugin with no panel of its own has none to name.
    expect(has(ui({ spot: "file.open", component: "OpenAi", title: "Something else", extensions: ["ai"] }), "file_open_title")).toBe(true);
    expect(has(validateManifest({ ...base, contributes: { ui: [{ spot: "file.open", component: "OpenAi", title: "Vectors", extensions: ["ai"] }] } }), "file_open_title")).toBe(true);
  });

  test("a `panel` entry whose key isn't a stock panel's adds a panel: it needs a title and a plain key; inside a bot it is the bot's tab's (§5.5)", () => {
    const base = { ...min(), id: "sheets", engines: { moss: "^1.0.0" }, client: { entry: "c.tsx" } };
    const ui = (...entries: Record<string, unknown>[]) => validateManifest({ ...base, contributes: { ui: entries } });
    const said = (r: ReturnType<typeof validateManifest>, code: string) => r.issues.find((i) => i.code === code)?.message;
    // An ordinary plugin: a key that is not a stock one, a title, an optional icon, `when.session` for the kinds.
    expect(ui({ spot: "panel", key: "sheets", component: "Sheets", title: "Sheets", icon: "i.svg", when: { session: ["coding", "bot"] } }).issues).toEqual([]);
    expect(ui({ spot: "panel", key: "sheets", component: "Sheets", title: { en: "Sheets", ja: "シート" } }).issues).toEqual([]);
    expect(said(ui({ spot: "panel", key: "sheets", component: "Sheets" }), "panel_title")).toBe("The panel \"sheets\" adds a panel of its own: it needs a `title`, which names its button.");
    expect(has(ui({ spot: "panel", key: "Sheets 2", component: "Sheets", title: "S" }), "panel_key")).toBe(true);
    expect(has(ui({ spot: "panel", key: "x".repeat(33), component: "Sheets", title: "S" }), "panel_key")).toBe(true);
    // A stock key keeps its meaning: a replacement, no title needed.
    expect(ui({ spot: "panel", key: "browser", component: "B" }).issues).toEqual([]);
    // Inside a bot's plugin: its own panel is offered on its tab; the stock keys keep the old rule.
    const bot = { name: "Luna", instructions: "bot/instructions.md" };
    const inBot = (...entries: Record<string, unknown>[]) => validateManifest({ ...base, id: "luna", contributes: { bot, ui: entries } });
    expect(inBot({ spot: "panel", key: "notes", component: "Notes", title: "Notes" }).issues).toEqual([]);
    expect(has(inBot({ spot: "panel", key: "notes", component: "Notes" }), "panel_title")).toBe(true);
    expect(has(inBot({ spot: "panel", key: "terminal", component: "T" }), "bot_panel_not_offered")).toBe(true);
    expect(inBot({ spot: "panel", key: "notes", component: "Notes", title: "Notes", app: true, when: { session: "coding" } }).issues).toEqual([]);
  });

  test("a bot's plugin fills only what Bots offers on its own tab, unless a part says `\"app\": true` (§5.5, the owner's rule of November 14)", () => {
    const bot = { name: "Luna", instructions: "bot/instructions.md" };
    const base = { ...min(), id: "luna", engines: { moss: "^1.0.0" }, client: { entry: "c.tsx" } };
    const ui = (...entries: Record<string, unknown>[]) => validateManifest({ ...base, contributes: { bot, ui: entries } });
    const said = (r: ReturnType<typeof validateManifest>, code: string) => r.issues.find((i) => i.code === code)?.message;
    // Inside its tab, its top bar, its Browser and agent panels.
    expect(ui({ spot: "composer", component: "C" }, { spot: "conversation.message", key: "bot", component: "Bubble" },
      { spot: "panel", key: "browser", component: "Browser" }, { spot: "panel", key: "agent", id: "agent", style: "a.json" }).issues).toEqual([]);
    // Anything else: refused with what to do instead.
    expect(said(ui({ spot: "island.tab", component: "T", title: "Tarot" }), "bot_spot_not_offered")).toBe(
      "Bots doesn't offer \"island.tab\" to Luna: a bot's plugin dresses only its own tab (inside it, its top bar, its Browser and agent panels). To show it everywhere, add \"app\": true; it then gets a switch of its own.");
    expect(has(ui({ spot: "status", component: "S" }), "bot_spot_not_offered")).toBe(true);
    expect(said(ui({ spot: "panel", key: "terminal", component: "T" }), "bot_panel_not_offered")).toBe("Bots offers the Browser and agent panels on Luna's tab, and a panel of its own (any other key, with a title); \"terminal\" isn't one of them.");
    expect(said(ui({ spot: "panel", component: "T" }), "bot_panel_not_offered")).toBe("Bots offers the Browser and agent panels on Luna's tab, and a panel of its own (any other key, with a title); an entry with no key would fill every panel.");
    expect(said(ui({ spot: "composer", component: "C", when: { bot: "alpha" } }), "bot_when_other_bot")).toBe("\"composer\" inside Luna's tab is Luna's; dressing other bots' tabs is an app part: add \"app\": true.");
    // Beside the bot (`app`): the app's rules, as any plugin's: other bots' tabs and the sidebar included.
    expect(ui({ spot: "sidebar.app", component: "T", title: "Tarot", icon: "icon.svg", opens: "tarot", app: true }, { spot: "composer", component: "C", when: { bot: "alpha" }, app: true }).issues).toEqual([]);
    // The sidebar, Settings and the Edit page look the same on every tab: nothing tied to a bot's tab dresses them,
    // whichever plugin's it is; a part beside the bot for every tab may.
    expect(said(ui({ spot: "sidebar", component: "S", when: { bot: "luna" }, app: true }), "bot_tied_not_offered")).toBe("\"sidebar\" looks the same on every tab: nothing tied to a bot's tab dresses it.");
    expect(ui({ spot: "sidebar.app", component: "A", title: "Tarot", icon: "i.svg", opens: "tarot", app: true }).issues).toEqual([]);
    for (const spot of ["sidebar", "sidebar.app", "settings.section"]) {
      const any = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, client: { entry: "c.tsx" }, contributes: { ui: [{ spot, component: "X", title: "X", icon: "i.svg", opens: "x", key: "x", when: { bot: "luna" } }] } });
      expect([spot, has(any, "bot_tied_not_offered")]).toEqual([spot, true]);
    }
  });

  test("per-entry `own-bot`: a server, a skill, an agent definition and a command may each be inside the bot", () => {
    const r = validateManifest({
      ...min(), id: "luna", engines: { moss: "^1.0.0" }, host: { entry: "h.ts" },
      contributes: {
        bot: { name: "Luna", instructions: "i.md" },
        mcpServers: { stage: { type: "host", scope: "own-bot" }, tools: { type: "host" } },
        skills: [{ path: "skills/mine/SKILL.md", scope: "own-bot" }, "skills/shared/*/SKILL.md"],
        agents: [{ id: "helper", name: "Helper", backend: "moss-code", scope: "own-bot" }],
        commands: [{ name: "scene", description: "Scene", handler: "scene", scope: "own-bot" }],
      },
    });
    expect(r.issues).toEqual([]);
    expect(has(validateManifest({ ...min(), engines: { moss: "^1.0.0" }, contributes: { skills: [{ path: "s/SKILL.md", scope: "mine" }] } }), "schema")).toBe(true);
  });

  test("a bot's theme names one of its plugin's themes; a typo only warns", () => {
    const r = validateManifest({ ...min(), contributes: { bot: { name: "Luna", instructions: "i.md", theme: "lunar" }, themes: [{ id: "luna", file: "t.json" }] } });
    expect(r.ok).toBe(true);
    expect(r.issues.map((i) => `${i.severity}:${i.code}`)).toEqual(["warning:theme_ref"]);
  });

  test("an older bot's voice still loads: it only warns, and is ignored", () => {
    const r = validateManifest({ ...min(), contributes: { bot: { name: "Luna", instructions: "i.md", voice: { provider: "fish-audio", voice: "v1" } } } });
    expect(r.ok).toBe(true);
    expect(r.issues.map((i) => `${i.severity}:${i.code}`)).toEqual(["warning:bot_voice"]);
    expect((r.manifest?.contributes?.bot as Record<string, unknown>).voice).toBeUndefined();
  });

  test("a point declares the line its fillers' OK cards show (fills): bounded, and it needs no title", () => {
    const decl = (fills: unknown) => validateManifest({ ...min(), engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", declares: { "luna.voices": { shape: "list", fields: { type: "object", properties: { id: { type: "string" } } }, fills } } } }, { folderName: "luna" });
    expect(decl({ ok: "it is given what your bots say", warns: true }).issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(decl({ ok: "x".repeat(301) }).ok).toBe(false);
    expect(decl({ ok: "fine", loud: true }).ok).toBe(false);
  });
});

describe("servers, tools and interpolation", () => {
  const code = { ...min(), engines: { moss: "^1.0.0" } };

  test("each server type has its own fields", () => {
    const s = (server: Record<string, unknown>) => validateManifest({ ...code, contributes: { mcpServers: { x: server } } });
    expect(has(s({ type: "stdio" }), "server_fields")).toBe(true);
    expect(has(s({ type: "http" }), "server_fields")).toBe(true);
    expect(has(s({ type: "http", url: "https://mcp.example.com", command: "x" }), "server_fields")).toBe(true);
    expect(has(s({ type: "host" }), "handler_needs_host")).toBe(true);
    expect(has(s({ type: "stdio", command: "x", perComputer: true }), "server_fields")).toBe(true);
  });

  test("a server's key, as the registry serves it, is a namespace of at most 64 characters (K's ask: seen at author time)", () => {
    const http = { type: "http", url: "https://mcp.example.com" };
    const r = (id: string, name: string, opts: Parameters<typeof validateManifest>[1] = {}) =>
      validateManifest({ ...code, id, contributes: { mcpServers: { [name]: http } } }, opts);
    const issue = (report: ManifestReport, c: string) => report.issues.find((i) => i.code === c);
    expect(mcpServerKey("luna", "tools", false)).toBe("luna-tools");
    expect(mcpServerKey("luna/moon", "tools", false)).toBe("luna-moon-tools");
    expect(mcpServerKey("moss/web", "web", true)).toBe("web");
    // `<id>-<name>` at 64 passes; at 65 the server is refused, its key and length named.
    const id = "a".repeat(40);
    expect(has(r(id, "b".repeat(23)), "server_key_long")).toBe(false);
    const long = r(id, "b".repeat(24));
    expect(issue(long, "server_key_long")?.message).toContain(`"${id}-${"b".repeat(24)}", 65 characters`);
    expect(issue(long, "server_key_long")?.refuses).toBe("entry");
    expect(Object.keys(long.manifest?.contributes?.mcpServers ?? {})).toEqual([]);
    // A child's id is its parent's and its folder's.
    const child = (name: string) => validateManifest({ manifest: 1, name: "Moon", engines: { moss: "^1.0.0" }, contributes: { mcpServers: { [name]: http } } },
      { parent: { id: "a".repeat(30), namespace: "aaa" }, folderName: "c".repeat(10) });
    expect([has(child("d".repeat(22)), "server_key_long"), has(child("d".repeat(23)), "server_key_long")]).toEqual([false, true]);
    // A bundled plugin's server keeps its name as its key.
    expect(has(r("moss", "b".repeat(60), { folderName: "moss", bundled: true }), "server_key_long")).toBe(false);
    // A name that isn't a namespace (so a `__` too) can't be served.
    for (const bad of ["Blender", "big__server", "big_server", "x-", "-x", "a--b"]) expect(has(r("luna", bad), "server_name")).toBe(true);
    expect(has(r("luna", "big-server-2"), "server_name")).toBe(false);
  });

  test("a server's env never sets MOSS's names, or what changes how Bun, Node or the loader loads code (#322's review)", () => {
    const s = (env: Record<string, string>) => validateManifest({ ...code, contributes: { mcpServers: { x: { type: "stdio", command: "bun", env } } } });
    for (const name of ["MOSS_PLUGIN_HOST", "MOSS_PLUGIN_ROOT", "MOSS_PLUGIN_SHARED", "MOSS_PLUGIN_WORKER", "BUN_OPTIONS", "NODE_OPTIONS", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES"]) {
      const r = s({ TOKEN: "t", [name]: "1" });
      expect([has(r, "reserved_env"), r.issues.find((i) => i.code === "reserved_env")?.message.includes(name)]).toEqual([true, true]);
    }
    expect(has(s({ NODE_ENV: "production", NODE_NO_WARNINGS: "1", TOKEN: "t" }), "reserved_env")).toBe(false);
    // Without case: Windows' environment names are case-insensitive.
    expect([has(s({ moss_plugin_host: "1" }), "reserved_env"), has(s({ Node_Options: "x" }), "reserved_env"), has(s({ node_env: "x" }), "reserved_env")]).toEqual([true, true, false]);
  });

  test("tool names are mcp__<namespace>__<Tool>, unique, never with __ (§6.7)", () => {
    const r = validateManifest({ ...code, contributes: { mcpServers: {
      a: { type: "stdio", command: "a", tools: { Render: "preload", "*": "on-demand" } },
      b: { type: "http", url: "https://b.example.com/mcp", tools: { "export.png": "on-demand" } },
    } } });
    expect(r.ok).toBe(true);
    expect(r.toolNames).toEqual(["mcp__luna__Render", "mcp__luna__export-png"]);
    const dup = validateManifest({ ...code, contributes: { mcpServers: {
      a: { type: "stdio", command: "a", tools: { Render: "preload" } },
      b: { type: "stdio", command: "b", tools: { Render: "preload" } },
    } } });
    expect(has(dup, "tool_duplicate", "plugin")).toBe(true);
    const dunder = validateManifest({ ...code, contributes: { mcpServers: { a: { type: "stdio", command: "a", tools: { "do__it": "preload" } } } } });
    expect(has(dunder, "tool_name", "entry")).toBe(true);
  });

  test("interpolation: four forms, and secrets only in env and headers (§5.9)", () => {
    const s = (server: Record<string, unknown>) => validateManifest({ ...code, contributes: { mcpServers: { x: server } } });
    expect(s({ type: "stdio", command: "${plugin}/bin/server", args: ["--data", "${data}", "--mode=${setting:mode}"], env: { TOKEN: "${secret:token}" } }).issues).toEqual([]);
    expect(s({ type: "http", url: "https://${setting:host}/mcp", headers: { Authorization: "Bearer ${secret:token}" } }).issues).toEqual([]);
    expect(has(s({ type: "stdio", command: "x", args: ["${secret:token}"] }), "secret_outside_env", "entry")).toBe(true);
    expect(has(s({ type: "http", url: "https://x.example.com/?k=${secret:k}" }), "secret_outside_env", "entry")).toBe(true);
    expect(has(s({ type: "stdio", command: "x", args: ["${HOME}"] }), "interpolation", "entry")).toBe(true);
    expect(s({ type: "http", url: "https://${setting:host}/mcp" }).dynamicHosts).toBe(true);
  });
});

describe("paths stay inside the folder", () => {
  test("absolute paths, .. and backslashes are refused at the level that names them", () => {
    expect(has(validateManifest({ ...min(), icon: "/etc/passwd" }), "path_escape", "plugin")).toBe(true);
    expect(has(validateManifest({ ...min(), contributes: { bot: { name: "L", instructions: "../outside.md" } } }), "path_escape", "contribution")).toBe(true);
    expect(has(validateManifest({ ...min(), contributes: { themes: [{ id: "t", file: "tab\\theme.json" }] } }), "path_escape", "entry")).toBe(true);
    const client = (css: string[]) => validateManifest({ ...min(), engines: { moss: "^1.0.0" }, client: { entry: "client/index.js", css } });
    expect(has(client(["client/../../out.css"]), "path_escape", "plugin")).toBe(true);
    expect(client(["client/index.css"]).issues.filter((i) => i.code === "path_escape")).toEqual([]);
    expect(validateManifest({ ...min(), contributes: { skills: ["skills/*"], themes: [{ id: "t", file: "./tab/theme.json" }] } }).issues).toEqual([]);
  });
});

describe("declared points (§5.4)", () => {
  const base = { ...min(), engines: { moss: "^1.0.0" }, host: { entry: "h.ts", start: "main" }, client: { entry: "c.tsx" } };

  test("a new point's name starts with the plugin's id and a dot", () => {
    const ok = validateManifest({ ...base, host: { ...base.host, declares: { "luna.cards": { shape: "list", fields: { type: "object", properties: { id: { type: "string" } } } } } } });
    expect(ok.issues).toEqual([]);
    // A point that names no fields is warned about (its declarer would read each entry's whole value), not refused.
    const loose = validateManifest({ ...base, host: { ...base.host, declares: { "luna.cards": { shape: "list", fields: { type: "object" } } } } });
    expect(loose.issues.map((i) => [i.code, i.severity, i.path])).toEqual([["point_fields", "warning", "/host/declares/luna.cards/fields"]]);
    expect(loose.ok).toBe(true);
    expect(ok.declares).toEqual([{ name: "luna.cards", by: "host", shape: "list", spot: false, wellKnown: false }]);
    const bad = validateManifest({ ...base, host: { ...base.host, declares: { "cards.deck": { shape: "list" } } } });
    expect(has(bad, "point_name", "plugin")).toBe(true);
  });

  test("a UI spot is declared only by a ui entry with a component", () => {
    const spot = { "luna.deck": { shape: "list", props: {} } };
    expect(has(validateManifest({ ...base, host: { ...base.host, declares: spot } }), "spot_declarer", "plugin")).toBe(true);
    const ok = validateManifest({ ...base, contributes: { ui: [{ spot: "panel", key: "luna", title: "Luna", component: "Panel", declares: spot }] } });
    expect(ok.issues).toEqual([]);
    expect(ok.declares[0]).toEqual({ name: "luna.deck", by: "ui/0", shape: "list", spot: true, wellKnown: false });
  });

  test("a plugin declares one spot on several of its entries, each the same; any other point once (lane F's file.preview)", () => {
    const preview = { "file.preview": { shape: "keyed", props: {} } };
    const two = validateManifest({ ...base, contributes: { ui: [
      { id: "files", spot: "panel.view", key: "files", title: "Files", component: "Files", declares: preview },
      { id: "editor", spot: "panel.view", key: "editor", title: "Editor", component: "Editor", declares: preview },
    ] } });
    expect(codes(two)).toEqual([]);
    expect(two.declares.map((d) => [d.name, d.by])).toEqual([["file.preview", "ui/0"], ["file.preview", "ui/1"]]);
    const own = (props: Record<string, unknown>) => ({ "luna.deck": { shape: "list", props } });
    const differ = validateManifest({ ...base, contributes: { ui: [
      { id: "a", spot: "panel", key: "a", title: "A", component: "A", declares: own({}) },
      { id: "b", spot: "panel", key: "b", title: "B", component: "B", declares: own({ type: "object" }) },
    ] } });
    expect(codes(differ)).toContain("error:entry:point_duplicate:/contributes/ui/1/declares/luna.deck");
    const data = validateManifest({ ...base, host: { ...base.host, declares: { "luna.cards": { shape: "list" } } },
      contributes: { triggers: [{ type: "t", title: "T", handler: "t", declares: { "luna.cards": { shape: "list" } } }] } });
    expect(has(data, "point_duplicate")).toBe(true);
  });

  test("core points can't be declared; well-known names take the catalog's declaration", () => {
    expect(has(validateManifest({ ...base, host: { ...base.host, declares: { models: { shape: "list" } } } }), "point_declares_core")).toBe(true);
    const wrongShape = validateManifest({ ...base, contributes: { ui: [{ spot: "app.surface", component: "Island", declares: { "island.tab": { shape: "single", props: {} } } }] } });
    expect(has(wrongShape, "point_declares_well_known")).toBe(true);
    const right = validateManifest({ ...base, contributes: { ui: [{ spot: "app.surface", component: "Island", declares: { "island.tab": { shape: "list", props: {} } } }] } });
    expect(right.issues).toEqual([]);
  });

  test("a well-known data point's entries are checked against the catalog now", () => {
    const r = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts" }, contributes: { "webhook.ingress": [{ id: "fwd", handler: "ingress" }, { id: "bad" }] } });
    expect(r.ok).toBe(true);
    expect(has(r, "schema", "entry")).toBe(true);
    expect(r.manifest?.contributes?.["webhook.ingress"]).toEqual([{ id: "fwd", handler: "ingress" }]);
  });
});

describe("the OK's text", () => {
  test("says each panel a plugin adds, with its title and where it shows (§5.5)", () => {
    const ok = (id: string, contributes: Record<string, unknown>) => describeOk(validateManifest({ ...min(), id, engines: { moss: "^1.0.0" }, client: { entry: "c.tsx" }, contributes }), { os: "macos" });
    expect(ok("sheets", { ui: [{ spot: "panel", key: "sheets", component: "S", title: "Sheets", when: { session: ["coding", "bot"] } }] }))
      .toContain("It adds a panel, \"Sheets\", on the right of coding sessions, bots' tabs, with a button of its own beside the right panels' buttons.");
    expect(ok("docs", { ui: [{ spot: "panel", key: "docs", component: "D", title: { en: "Documents" } }] }))
      .toContain("It adds a panel, \"Documents\", on the right of every tab, with a button of its own beside the right panels' buttons.");
    const bot = { name: "Luna", instructions: "bot/instructions.md" };
    expect(ok("luna", { bot, ui: [{ spot: "panel", key: "notes", component: "N", title: "Notes" }] }))
      .toContain("It adds a panel, \"Notes\", to Luna's tab, with a button of its own beside the right panels' buttons.");
    // A replacement of a stock panel adds no panel.
    expect(ok("browsy", { ui: [{ spot: "panel", key: "browser", component: "B" }] }).some((l) => l.startsWith("It adds a panel"))).toBe(false);
  });
  test("a background part (`app.background`): the OK says it, the label is Background, two at most, a component, no bot tie, a bot's plugin needs app (§5.5)", () => {
    const withUi = (id: string, contributes: Record<string, unknown>) => validateManifest({ ...min(), id, engines: { moss: "^1.0.0" }, client: { entry: "c.tsx" }, contributes });
    const ok = withUi("ticker", { ui: [{ spot: "app.background", id: "player", component: "Player" }] });
    expect(ok.issues).toEqual([]);
    expect(describeOk(ok, { os: "macos" })).toContain("It keeps a part running in the background while MOSS is open.");
    expect(contributionLabels([ok.manifest])).toEqual(["Background"]);
    // Two at most.
    const three = withUi("ticker", { ui: ["a", "b", "c"].map((id) => ({ spot: "app.background", id, component: "P" })) });
    expect(codes(three)).toEqual(["error:entry:ui_background_cap:/contributes/ui/2"]);
    expect(withUi("ticker", { ui: ["a", "b"].map((id) => ({ spot: "app.background", id, component: "P" })) }).issues).toEqual([]);
    // A component only; no bot's tab.
    expect(has(withUi("ticker", { ui: [{ spot: "app.background", web: { url: "https://example.com/", partition: "p" } }] }), "ui_background_component")).toBe(true);
    expect(has(withUi("ticker", { ui: [{ spot: "app.background", component: "P", when: { bot: "luna" } }] }), "bot_tied_not_offered")).toBe(true);
    // In a plugin with a bot it needs `"app": true`.
    const bot = { name: "Luna", instructions: "bot/instructions.md" };
    expect(has(withUi("luna", { bot, ui: [{ spot: "app.background", component: "P" }] }), "bot_spot_not_offered")).toBe(true);
    const beside = withUi("luna", { bot, ui: [{ spot: "app.background", component: "P", app: true }] });
    expect(beside.issues).toEqual([]);
    expect(describeOk(beside, { os: "macos" }).join("\n")).toContain("Everywhere, with a switch of its own: a part running in the background.");
  });
  test("says what the plugin is, what it adds, what it reaches and what it warns about", () => {
    const r = validateManifest({
      ...min(), engines: { moss: "^1.0.0" }, capabilities: ["approvals", "network:api.luna.example"], addons: { description: "Tarot decks" },
      contributes: { mcpServers: { tarot: { type: "stdio", command: "npx", args: ["tarot-mcp"] } } },
    });
    const lines = describeOk(r, { os: "linux" });
    expect(lines).toContain("luna runs code on your environments.");
    expect(lines).toContain("Its code could read MOSS's logins and approve its own cards.");
    expect(lines).toContain("It restyles approval cards.");
    // Plain `approvals`: the cards its own tools' calls raise (the owner's ruling of 2026-11-17), said as such.
    expect(lines).toContain("It shows approval cards for its own tools.");
    expect(lines).toContain("Its components reach only api.luna.example; its host code can reach any host.");
    expect(lines).toContain("It fetches code when it runs: npx tarot-mcp.");
    expect(lines).toContain("It loads add-ons of its own, which MOSS doesn't check.");
    // No "reviewed" mark of any kind (the owner's ruling, 2026-11-13: no official index).
    expect(lines.some((l) => /reviewed/i.test(l))).toBe(false);
    expect(lines.filter((l) => l === "It restyles approval cards.")).toHaveLength(1);
    expect(r.restylesCards).toBe(true);
  });

  test("host code: said to be held to the network list only where the fence holds it (#371's review), and a local grant warns", () => {
    const code = { contributes: { mcpServers: { tarot: { type: "stdio" as const, command: "tarot-mcp" } } } };
    const listed = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, capabilities: ["network:api.luna.example"], ...code });
    expect(describeOk(listed, { os: "macos", hostNetworkHeld: true })).toContain("Its components reach only api.luna.example; so does its host code.");
    // macOS without the fence on says what's true there.
    expect(describeOk(listed, { os: "macos" })).toContain("Its components reach only api.luna.example; its host code can reach any host.");
    expect(describeOk(listed, { os: "windows" })).toContain("Its components reach only api.luna.example; its host code can reach any host.");
    const none = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, ...code });
    expect(none.class).toBe("code");
    expect(describeOk(none, { os: "macos", hostNetworkHeld: true })).toContain("Its code reaches no host.");
    expect(describeOk(none, { os: "linux" })).toContain("Its components reach no host; its host code can reach any host.");
    // Grants of this computer or the local network say so.
    const caps = ["network:localhost:3000", "network:127.0.0.1:8080", "network:*.local" /* not a grant: too wide */, "network:printer.local", "network:10.0.0.5", "network:192.168.1.2:80", "network:[::1]:9000", "network:api.luna.example"];
    expect(localNetworkHosts(caps)).toEqual(["localhost:3000", "127.0.0.1:8080", "printer.local", "10.0.0.5", "192.168.1.2:80", "[::1]:9000"]);
    const local = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, capabilities: ["network:localhost:3000", "network:api.luna.example"], ...code });
    expect(describeOk(local, { os: "macos", hostNetworkHeld: true })).toContain("It can reach services on this environment or your local network: localhost:3000.");
    expect(describeOk(listed, { os: "macos", hostNetworkHeld: true }).some((l) => l.includes("local network"))).toBe(false);
    // A remote MCP server on this computer or the local network says so too: the core's own client reaches it.
    const servers = (url: string) => validateManifest({ ...min(), engines: { moss: "^1.0.0" }, contributes: { mcpServers: { ollama: { type: "http", url } } } });
    expect(describeOk(servers("http://localhost:11434/mcp"), { os: "macos" })).toContain("It can reach services on this environment or your local network: localhost:11434.");
    expect(describeOk(servers("http://studio.local/mcp"), { os: "macos" })).toContain("It can reach services on this environment or your local network: studio.local.");
    expect(describeOk(servers("http://dev.localhost:8080/mcp"), { os: "macos" })).toContain("It can reach services on this environment or your local network: dev.localhost:8080.");
    expect(describeOk(servers("https://mcp.example.com/mcp"), { os: "macos" }).some((l) => l.includes("local network"))).toBe(false);
  });

  // The controller's ruling on #377: a third-party server's environment is readable by other processes of the user.
  test("a stdio server given a secret through its environment is disclosed on the OK", () => {
    const r = validateManifest({
      ...min(), engines: { moss: "^1.0.0" }, auth: [{ method: "api-key", secret: "LUNA_KEY" }],
      contributes: { mcpServers: {
        keyed: { type: "stdio", command: "luna-mcp", env: { LUNA_API_KEY: "${secret:LUNA_KEY}", MODE: "fast" } },
        plain: { type: "stdio", command: "luna-tools", env: { MODE: "fast" } },
      } },
    });
    expect(r.envSecrets).toEqual(["keyed"]);
    expect(describeOk(r, { os: "macos" })).toContain("Its server keyed gets your keys in its environment, which other plugins on this Mac could read.");
    expect(describeOk(r, { os: "linux" })).toContain("Its server keyed gets your keys in its environment, which other plugins on this computer could read.");
    expect(validateManifest({ ...min(), engines: { moss: "^1.0.0" }, contributes: { mcpServers: { plain: { type: "stdio", command: "luna-tools" } } } }).envSecrets).toEqual([]);
  });

  // The controller's ruling on #377: a key handed over as a 0600 file instead of the environment.
  test("${secretFile:k} is a stdio server's env or args only, and a server given its key that way shows no env warning", () => {
    const r = validateManifest({
      ...min(), engines: { moss: "^1.0.0" }, auth: [{ method: "api-key", secret: "LUNA_KEY" }],
      contributes: { mcpServers: { filed: { type: "stdio", command: "luna-mcp", args: ["--key-file", "${secretFile:LUNA_KEY}"], env: { LUNA_KEY_FILE: "${secretFile:LUNA_KEY}" } } } },
    });
    expect(r.ok).toBe(true);
    expect(r.envSecrets).toEqual([]);
    expect(describeOk(r, { os: "macos" }).some((l) => l.includes("gets your keys in its environment"))).toBe(false);
    const http = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, contributes: { mcpServers: { web: { type: "http", url: "https://x.example/mcp", headers: { Authorization: "${secretFile:LUNA_KEY}" } } } } });
    expect(http.issues.some((i) => i.code === "secret_file_outside_stdio")).toBe(true);
    expect(parseInterpolation("${secretFile:LUNA_KEY}")).toEqual({ ok: true, parts: [{ kind: "secretFile", key: "LUNA_KEY" }] });
    expect(interpolate("--key=${secretFile:K}", { plugin: "", data: "", setting: () => undefined, secret: () => "v", secretFile: (k) => `/run/${k}` })).toBe("--key=/run/K");
  });

  // #406's review: where there's no plugin fence, a plugin's programs run unconfined, and the OK says so.
  test("without MOSS's sandbox on this environment, a code plugin's OK says its programs run without it", () => {
    const r = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, contributes: { mcpServers: { s: { type: "stdio", command: "luna-mcp" } } } });
    const line = "Its programs run without MOSS's sandbox on this environment.";
    expect(describeOk(r, { os: "linux", sandboxed: false })).toContain(line);
    expect(describeOk(r, { os: "macos", sandboxed: true })).not.toContain(line);
    expect(describeOk(r, { os: "macos" })).not.toContain(line);
    // A data plugin runs nothing.
    expect(describeOk(validateManifest(min()), { sandboxed: false })).not.toContain(line);
  });

  test("a tree whose theme sets card.* tokens restyles approval cards too (review S7)", () => {
    const r = validateManifest(min());
    expect(r.restylesCards).toBe(false);
    expect(describeOk(r)).not.toContain("It restyles approval cards.");
    expect(describeOk(r, { restylesCards: true })).toContain("It restyles approval cards.");
  });

  // The controller's ruling after #345: a plugin whose hooks or MCP servers change project files says so.
  test("project.write is a capability any plugin may hold, and the OK names it in plain words", () => {
    const r = validateManifest({ ...min(), capabilities: ["project.write"] });
    expect(r.ok).toBe(true);
    expect(r.capabilities).toEqual(["project.write"]);
    expect(describeOk(r)).toContain("It changes files in your working folders.");
    expect(describeOk(validateManifest(min()))).not.toContain("It changes files in your working folders.");
  });
});

describe("JSON with comments", () => {
  test("keeps strings intact and reports where it failed", () => {
    expect(parseJsonc('{"a": "// not a comment", "b": "/* nor this */",}')).toEqual({ ok: true, value: { a: "// not a comment", b: "/* nor this */" } });
    expect(parseJsonc('[1, 2, /* c */ ]')).toEqual({ ok: true, value: [1, 2] });
    const bad = parseJsonc('{\n  "a": 1\n  "b": 2\n}');
    expect(bad.ok).toBe(false);
  });

  test("a failure says the line and column of the mistake", () => {
    const at = (text: string) => { const r = parseJsonc(text); return r.ok ? "ok" : `${r.error.line}:${r.error.column}`; };
    expect(at('{\n  "a": 1\n  "b": 2\n}')).toBe("3:3"); // the comma is missing before "b"
    expect(at('{\n  "manifest": 1,\n  "name": oops\n}')).toBe("3:11"); // a word without quotes
    expect(at('{\n  "name": "never closed\n}')).toBe("2:11"); // where the string opens
    expect(at('{\n  // a note\n  "a": [1, 2,, 3]\n}')).toBe("3:14"); // two commas
    expect(at('{\n  "a": 1\n')).toBe("3:1"); // the file ends too soon
    expect(at('{ "a": 1 }\n{ "b": 2 }')).toBe("2:1"); // a second value
    expect(at('{\n  "a": "x\\q"\n}')).toBe("2:10"); // an escape JSON doesn't have
    expect(at('{\n  "a": 01\n}')).toBe("2:9"); // a number with a leading zero
    expect(at("")).toBe("1:1");
    expect(validateManifest('{\n  "manifest": 1,\n  "name": oops\n}').issues[0]!.message).toContain("(line 3, column 11)");
  });
});

describe("lane A's asks: settings in hosts, the core's own sign-ins, a Bun process of its own", () => {
  const issues = (m: Record<string, unknown>, bundled = false) => validateManifest(
    { manifest: 1, ...(bundled ? {} : { id: "bedrock" }), name: "Bedrock", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts" }, ...m },
    bundled ? { parent: { id: "moss", namespace: "moss" }, folderName: "bedrock", bundled: true } : { folderName: "bedrock" },
  ).issues.map((i) => `${i.code}:${i.path}`);
  const settings = { region: { type: "string", title: "Region" } };

  test("a network: host and a model's endpoint may name the plugin's settings, never its secrets", () => {
    expect(issues({ settings, capabilities: ["network:bedrock-runtime.${setting:region}.amazonaws.com"] })).toEqual([]);
    expect(issues({ capabilities: ["network:bedrock-runtime.${setting:region}.amazonaws.com"] })).toEqual(["interpolation:/capabilities/0"]);
    expect(issues({ settings, capabilities: ["network:a.${secret:region}.amazonaws.com"] })).toEqual(["capability_unknown:/capabilities/0"]);
    expect(issues({ settings, capabilities: ["network:${setting:region}.com"] })).toEqual(["capability_unknown:/capabilities/0"]);
    const model = (baseUrl: string) => ({ contributes: { models: [{ provider: "bedrock", name: "Bedrock", catalog: [], auth: [], endpoint: { protocol: "openai-chat", baseUrl } }] } });
    const declared = { capabilities: ["network:${setting:region}.example.com"] };
    expect(issues({ settings, ...declared, ...model("https://${setting:region}.example.com/v1") })).toEqual([]);
    expect(issues({ settings, ...model("https://api.example.com/v1?region=${setting:region}") })).toEqual([]);
    expect(issues({ settings, ...model("https://${secret:region}.example.com/v1") }).some((i) => i.startsWith("interpolation:/contributes/models/0/endpoint/baseUrl"))).toBe(true);
    expect(issues({ ...declared, ...model("https://${setting:tenant}.example.com/v1") })).toContain("interpolation:/contributes/models/0/endpoint/baseUrl");
    // #187's review: the host comes from settings only as a declared network: host has it, with no userinfo.
    const at = "endpoint_host:/contributes/models/0/endpoint/baseUrl";
    expect(issues({ settings, ...model("https://${setting:region}.example.com/v1") })).toEqual([at]); // not declared
    expect(issues({ settings, ...declared, ...model("https://${setting:region}/v1") })).toEqual([at]); // the whole host
    expect(issues({ settings, ...declared, ...model("https://user@${setting:region}.example.com/v1") })).toEqual([at]);
    expect(issues({ settings, ...model("https://user:pw@api.example.com/v1") })).toEqual([at]);
    expect(issues({ settings, ...declared, ...model("${setting:region}") }).includes(at)).toBe(true);
    expect(issues({ settings, capabilities: ["network:${setting:region}.github.io"], ...model("https://${setting:region}.github.io/v1") })).toContain(at);
    // #187's check 2: the refused model leaves the cleaned manifest; a good one stays.
    const kept = (over: Record<string, unknown>) => validateManifest({ manifest: 1, id: "bedrock", name: "Bedrock", settings, ...over }, { folderName: "bedrock" }).manifest?.contributes?.models ?? [];
    expect(kept(model("https://${setting:region}.example.com/v1"))).toEqual([]);
    expect(kept({ ...model("https://user@api.example.com/v1") })).toEqual([]);
    expect(kept({ ...declared, ...model("https://${setting:region}.example.com/v1") })).toHaveLength(1);
    expect(kept({ ...model("https://${secret:region}.example.com/v1") })).toEqual([]);
    const report = validateManifest({ manifest: 1, id: "bedrock", name: "Bedrock", settings, capabilities: ["network:bedrock-runtime.${setting:region}.amazonaws.com"] }, { folderName: "bedrock" });
    expect(report.dynamicHosts).toBe(true);
  });

  test("a sign-in the core runs is the moss tree's; a Bun host may ask for a process of its own", () => {
    const auth = { auth: [{ method: "core", flow: "xai-device" }] };
    expect(issues(auth)).toEqual(["auth_core_bundled_only:/auth/0/method"]);
    expect(issues(auth, true)).toEqual([]);
    expect(issues({ auth: [{ method: "core", flow: "somewhere-else" }] }, true).length).toBeGreaterThan(0);
    expect(issues({ host: { entry: "host/index.ts", process: "own" } })).toEqual([]);
    expect(issues({ host: { entry: "host/index.ts", process: "shared" } }).length).toBeGreaterThan(0);
  });
});

describe("a host runs under Bun (#234's check 3)", () => {
  test("a Node host is refused for every plugin, MOSS's own too; programs of its own say so in the OK", () => {
    const node = { ...min(), engines: { moss: "^1.0.0" }, host: { entry: "host/index.js", runtime: "node" } };
    expect(has(validateManifest(node), "host_runtime_node", "plugin")).toBe(true);
    const own = validateManifest({ ...node, id: "moss" }, { bundled: true });
    expect([has(own, "host_runtime_node", "plugin"), own.ok]).toEqual([true, false]);
    const bun = validateManifest({ ...node, host: { entry: "host/index.ts" } });
    expect([bun.ok, bun.ownPrograms, describeOk(bun).includes("It runs its own programs, which MOSS doesn't confine.")]).toEqual([true, false, false]);
    const stdio = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, contributes: { mcpServers: { s: { type: "stdio", command: "node", args: ["server.js"] } } } });
    expect([stdio.ownPrograms, describeOk(stdio).includes("It runs its own programs, which MOSS doesn't confine.")]).toEqual([true, true]);
    // The refusal says what to do instead: Bun runs Node-style code; programs go through host.programs or a stdio server.
    const why = validateManifest(node).issues.find((i) => i.code === "host_runtime_node")!.message;
    expect([why.startsWith("node is not supported"), why.includes("Node-style code"), why.includes("host.programs"), why.includes("stdio"), why.includes("helper")]).toEqual([true, true, true, true, false]);
  });
});

describe("a helper (§5.2): a macOS app the engine starts and supervises", () => {
  const helper = (h: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    validateManifest({ ...min(), engines: { moss: "^1.0.0" }, helper: h, ...extra });
  const app = { "darwin-arm64": "helper/Luna Helper.app" };
  const messageOf = (r: ManifestReport, code: string) => r.issues.find((i) => i.code === code)?.message ?? "";

  test("an app in the plugin's folder is accepted, for MOSS's own plugins too; the OK card names it and each permission, as warnings", () => {
    for (const bundled of [false, true]) {
      const r = validateManifest({ ...min(), ...(bundled ? { id: "moss" } : {}), engines: { moss: "^1.0.0" }, helper: { bin: app, permissions: ["accessibility", "screen-recording"], ipc: "socket" } }, { bundled });
      expect([r.ok, codes(r).filter((c) => c.startsWith("error"))]).toEqual([true, []]);
      expect([r.class, r.helperApp, r.helperPermissions, r.ownPrograms]).toEqual(["code", "Luna Helper.app", ["accessibility", "screen-recording"], true]);
      const ok = describeOk(r);
      expect(ok).toContain("Careful: it starts its own app, Luna Helper.app, outside MOSS's sandbox, with your own access (your files, your network and your sign-ins), and its programs talk to it.");
      expect(ok).toContain("Careful: Luna Helper.app asks macOS for Accessibility and Screen Recording; what you allow it there, you allow this plugin.");
    }
    // No permissions: the app's line alone.
    const bare = helper({ bin: app });
    expect([bare.ok, describeOk(bare).filter((l) => l.includes("Luna Helper.app")).length]).toEqual([true, 1]);
    // A plugin without one: no helper line.
    expect(describeOk(validateManifest(min())).some((l) => l.includes("its own app"))).toBe(false);
  });

  test("a part of MOSS's own app is for a child of MOSS's own tree alone, instead of an app", () => {
    const part = { part: "sky", before: "helper/Sky Helper.app", permissions: ["accessibility"] };
    const child = (h: unknown, bundled: boolean) => validateManifest({ manifest: 1, name: "Sky", engines: { moss: "^1.0.0" }, helper: h, contributes: { mcpServers: { sky: { type: "stdio", command: "x" } } } }, { parent: { id: "moss", namespace: "moss" }, folderName: "sky", bundled });
    const r = child(part, true);
    expect([r.ok, codes(r), r.helperApp, r.helperPermissions]).toEqual([true, [], "MOSS Screen.app", ["accessibility"]]);
    expect(has(child(part, false), "helper_part_own", "plugin")).toBe(true);
    expect([helper(part).ok, has(helper(part), "helper_part_own", "plugin")]).toEqual([false, true]);
    for (const bad of [{ ...part, bin: app }, { ...part, part: "Sky" }, { ...part, part: "a".repeat(33) }, { before: "helper/A.app" }]) expect([bad, has(child(bad, true), "helper_part_invalid", "plugin")]).toEqual([bad, true]);
  });

  test("`ipc: \"stdio\"` is refused, saying it talks over the socket MOSS names", () => {
    const r = helper({ bin: app, ipc: "stdio" });
    expect([r.ok, has(r, "helper_ipc_stdio", "plugin")]).toEqual([false, true]);
    const msg = messageOf(r, "helper_ipc_stdio");
    expect([msg.includes("Launch Services"), msg.includes("--socket"), msg.includes("${helperSocket}")]).toEqual([true, true, true]);
  });

  test("a `bin` for Linux or Windows is refused, saying to run it from a stdio server or the host half", () => {
    for (const key of ["linux-x64", "linux-arm64", "windows-x64"]) {
      const r = helper({ bin: { ...app, [key]: "bin/helper" } });
      expect([r.ok, has(r, "helper_platform", "plugin")]).toEqual([false, true]);
      const msg = messageOf(r, "helper_platform");
      expect([msg.includes("macOS only"), msg.includes("stdio"), msg.includes("programs")]).toEqual([true, true, true]);
    }
    // macOS left out: it names its app.
    const none = helper({ bin: {} });
    expect([none.ok, has(none, "helper_bin_missing", "plugin")]).toEqual([false, true]);
  });

  test("a path outside the plugin's folder, or one that isn't a .app, is refused", () => {
    for (const p of ["../outside/Helper.app", "/Applications/Helper.app", "helper/../../Helper.app"]) {
      const r = helper({ bin: { "darwin-arm64": p } });
      expect([p, r.ok, has(r, "path_escape", "plugin")]).toEqual([p, false, true]);
    }
    for (const p of ["helper/luna-helper", "helper/Helper.app/Contents/MacOS/Helper", "helper/.app"]) {
      const r = helper({ bin: { "darwin-arm64": p } });
      expect([p, r.ok, has(r, "helper_not_app", "plugin")]).toEqual([p, false, true]);
      expect(messageOf(r, "helper_not_app").includes(".app")).toBe(true);
    }
  });

  test("a top-level plugin or a child of MOSS's own tree brings one; another plugin's child doesn't", () => {
    const child = (parent: string, bundled: boolean) => validateManifest({ manifest: 1, name: "Child", engines: { moss: "^1.0.0" }, helper: { bin: app }, contributes: { mcpServers: { cu: { type: "stdio", command: "bun", args: ["s.ts"] } } } }, { parent: { id: parent, namespace: parent }, folderName: "child", bundled });
    const third = child("luna", false);
    expect([third.ok, has(third, "helper_top_only", "plugin")]).toEqual([false, true]);
    const moss = child("moss", true);
    expect([moss.ok, codes(moss).filter((c) => c.startsWith("error")), moss.helperApp]).toEqual([true, [], "Luna Helper.app"]);
  });

  test("only its stdio servers and a host half of its own reach it: a host half in a shared process, or a plugin with neither, is warned", () => {
    const stdio = { contributes: { mcpServers: { cu: { type: "stdio", command: "bun", args: ["s.ts"] } } } };
    const shared = helper({ bin: app }, { host: { entry: "host/index.ts" }, ...stdio });
    expect([shared.ok, has(shared, "helper_host_shared"), has(shared, "helper_unreachable")]).toEqual([true, true, false]);
    const own = helper({ bin: app }, { host: { entry: "host/index.ts", process: "own" } });
    expect([own.ok, has(own, "helper_host_shared"), has(own, "helper_unreachable")]).toEqual([true, false, false]);
    const neither = helper({ bin: app }, { host: { entry: "host/index.ts" } });
    expect([neither.ok, has(neither, "helper_host_shared"), has(neither, "helper_unreachable")]).toEqual([true, true, true]);
    const servers = helper({ bin: app }, stdio);
    expect([servers.ok, has(servers, "helper_unreachable")]).toEqual([true, false]);
    // A user of another's helper is held to the same.
    const user = helper({ of: "sol" });
    expect([user.ok, has(user, "helper_unreachable")]).toEqual([true, true]);
  });

  test("its owner lists the plugins that may use it; one that uses another's names only the owner; both on the OK card", () => {
    const owner = helper({ bin: app, permissions: ["screen-recording"], clients: ["sol", "moss/remote"] });
    expect([owner.ok, owner.helperClients]).toEqual([true, ["sol", "moss/remote"]]);
    expect(describeOk(owner)).toContain("Careful: it lets these plugins use Luna Helper.app too, with what you allow it: sol, moss/remote.");
    expect(describeOk(helper({ bin: app, clients: ["sol"] }))).toContain("Careful: it lets this plugin use Luna Helper.app too, with what you allow it: sol.");
    for (const bad of ["luna", "Not An Id", ""]) {
      const r = helper({ bin: app, clients: [bad] });
      expect([bad, r.ok, has(r, "helper_client_invalid", "plugin")]).toEqual([bad, false, true]);
    }
    expect(has(helper({ bin: app, clients: ["sol", "sol"] }), "helper_client_duplicate")).toBe(true);

    const user = helper({ of: "sol" });
    expect([user.ok, user.helperOf, user.helperApp, user.ownPrograms]).toEqual([true, "sol", undefined, false]);
    expect(describeOk(user)).toContain("Careful: it uses the helper app of sol, which runs outside MOSS's sandbox, with your own access and whatever macOS lets that app do.");
    const both = helper({ of: "sol", bin: app });
    expect([both.ok, has(both, "helper_of_alone", "plugin")]).toEqual([false, true]);
    for (const bad of ["luna", "Not An Id"]) expect(has(helper({ of: bad }), "helper_of_invalid", "plugin")).toBe(true);
    // A user's stdio servers name the helper's paths as an owner's do.
    const fills = helper({ of: "sol" }, { contributes: { mcpServers: { cu: { type: "stdio", command: "bun", args: ["s.ts", "${helperSocket}"] } } } });
    expect([fills.ok, has(fills, "helper_path_outside_stdio")]).toEqual([true, false]);
  });

  test("`${helperSocket}` and `${helperData}` fill a stdio server's args and env of a plugin with a helper, nowhere else", () => {
    const server = (s: Record<string, unknown>) => ({ contributes: { mcpServers: { cu: { type: "stdio", command: "bun", ...s } } } });
    const inArgs = helper({ bin: app }, server({ args: ["server.ts", "--socket", "${helperSocket}"], env: { HELPER_DATA: "${helperData}" } }));
    expect([inArgs.ok, codes(inArgs).filter((c) => c.startsWith("error"))]).toEqual([true, []]);
    expect(inArgs.contributions).toEqual([{ point: "mcpServers", entries: 1 }]);
    // No helper: the entry is refused.
    const none = validateManifest({ ...min(), engines: { moss: "^1.0.0" }, ...server({ args: ["${helperSocket}"] }) });
    expect([has(none, "helper_path_outside_stdio", "entry"), none.contributions]).toEqual([true, [{ point: "mcpServers", entries: 0 }]]);
    // Not a stdio server's args or env: the command, an http server's url, a hook's args.
    const command = helper({ bin: app }, server({ command: "${helperData}/run" }));
    expect(has(command, "helper_path_outside_stdio", "entry")).toBe(true);
    const http = helper({ bin: app }, { contributes: { mcpServers: { web: { type: "http", url: "https://example.com/${helperData}" } } } });
    expect(has(http, "helper_path_outside_stdio", "entry")).toBe(true);
    const hook = helper({ bin: app }, { contributes: { hooks: [{ id: "h", on: ["tool.after"], command: "bun", args: ["hook.ts", "${helperSocket}"] }] } });
    expect(has(hook, "helper_path_outside_stdio", "entry")).toBe(true);
  });

  test("interpolation fills the helper's paths, and refuses them for a plugin with none", () => {
    const values = { plugin: "/p", data: "/d", setting: () => undefined, secret: () => undefined };
    expect(interpolate("--socket=${helperSocket} ${helperData}/x ${helperName}", { ...values, helper: { socket: "/h/h.sock", data: "/h/data", name: "Echo Dev" } })).toBe("--socket=/h/h.sock /h/data/x Echo Dev");
    expect(() => interpolate("${helperSocket}", values)).toThrow("names a helper");
    const parsed = parseInterpolation("${helperSocket}${helperData}${helperName}");
    expect(parsed.ok && parsed.parts.map((p) => p.kind)).toEqual(["helperSocket", "helperData", "helperName"]);
  });
});

describe("a host of its own that runs programs (`host.programs`, the owner's video-editor test)", () => {
  test("only with a process of its own; its OK line says programs are held to its folder and the user's picks", () => {
    const base = { ...min(), engines: { moss: "^1.0.0" } };
    // A worker-hosted half (shared process) can't: refused at validation, with or without `runtime: "bun"`.
    for (const host of [{ entry: "host/index.ts", programs: true }, { entry: "host/index.ts", runtime: "bun", programs: true }]) {
      const r = validateManifest({ ...base, host });
      expect([r.ok, has(r, "host_programs_own_process", "plugin")]).toEqual([false, true]);
    }
    expect(validateManifest({ ...base, host: { entry: "host/index.ts", process: "own", programs: false } }).ok).toBe(false); // only `true`
    const own = validateManifest({ ...base, host: { entry: "host/index.ts", process: "own", programs: true } });
    expect([own.ok, own.hostPrograms, own.ownPrograms]).toEqual([true, true, false]);
    const lines = describeOk(own, { os: "macos", sandboxed: true });
    expect(lines).toContain("It runs programs on this environment, limited to its own folder and the files you pick.");
    expect(lines).not.toContain("It runs its own programs, which MOSS doesn't confine.");
    // Where there's no plugin fence, no promise of limits; the no-sandbox line follows.
    const bare = describeOk(own, { os: "linux", sandboxed: false });
    expect(bare).toContain("It runs programs on this environment.");
    expect(bare.indexOf("It runs programs on this environment.")).toBeLessThan(bare.indexOf("Its programs run without MOSS's sandbox on this environment."));
    // A third-party child's host can't: the OK card that would say so is the top plugin's.
    const child = validateManifest({ manifest: 1, name: "Cut", host: { entry: "host/index.ts", process: "own", programs: true } }, { folderName: "cut", parent: { id: "tarot", namespace: "tarot" } });
    expect([child.ok, has(child, "host_programs_top_only", "plugin"), child.hostPrograms]).toEqual([false, true, false]);
    // A child of MOSS's own plugins can: it has no card of its own, and the report says it runs programs.
    const bundledChild = validateManifest({ manifest: 1, name: "Web", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", process: "own", programs: true } }, { folderName: "web", parent: { id: "moss", namespace: "moss" }, bundled: true });
    expect([bundledChild.ok, has(bundledChild, "host_programs_top_only", "plugin"), bundledChild.hostPrograms]).toEqual([true, false, true]);
    // Still not without a process of its own.
    const shared = validateManifest({ manifest: 1, name: "Web", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", programs: true } }, { folderName: "web", parent: { id: "moss", namespace: "moss" }, bundled: true });
    expect([shared.ok, has(shared, "host_programs_own_process", "plugin")]).toEqual([false, true]);
    // Without the declaration, an own host's OK says nothing of programs.
    const plain = validateManifest({ ...base, host: { entry: "host/index.ts", process: "own" } });
    expect([plain.hostPrograms, describeOk(plain).some((l) => l.startsWith("It runs programs"))]).toEqual([false, false]);
  });

  test("`programs: { picks: \"files\" }`: the same host, its picks left out of the fence; its OK line says they reach it only through MOSS's files; nothing else is taken for it", () => {
    const base = { ...min(), engines: { moss: "^1.0.0" } };
    const files = validateManifest({ ...base, host: { entry: "host/index.ts", process: "own", programs: { picks: "files" } } });
    expect([files.ok, files.hostPrograms, files.hostProgramsPicksViaFiles]).toEqual([true, true, true]);
    expect(describeOk(files, { os: "macos", sandboxed: true })).toContain("It runs programs on this environment, limited to its own folders; the files you pick reach its host only through MOSS's files.");
    expect(describeOk(files, { os: "linux", sandboxed: false })).toContain("It runs programs on this environment.");
    // `true` is unchanged: no such flag, the picks line.
    const fenced = validateManifest({ ...base, host: { entry: "host/index.ts", process: "own", programs: true } });
    expect(fenced.hostProgramsPicksViaFiles).toBeUndefined();
    // Still only with a process of its own, and only for a top-level plugin; no other object or value is a declaration.
    expect(has(validateManifest({ ...base, host: { entry: "host/index.ts", programs: { picks: "files" } } }), "host_programs_own_process", "plugin")).toBe(true);
    const child = validateManifest({ manifest: 1, name: "Cut", host: { entry: "host/index.ts", process: "own", programs: { picks: "files" } } }, { folderName: "cut", parent: { id: "tarot", namespace: "tarot" } });
    expect([child.ok, has(child, "host_programs_top_only", "plugin")]).toEqual([false, true]);
    for (const programs of [{ picks: "fence" }, { picks: "files", more: 1 }, {}, "files", null]) {
      expect(validateManifest({ ...base, host: { entry: "host/index.ts", process: "own", programs } }).ok, JSON.stringify(programs)).toBe(false);
    }
  });
});

describe("a point nothing shows any more is accepted, and said in one line", () => {
  const base = { manifest: 1, id: "svc", name: "Svc", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.ts" }, client: { entry: "client/index.ts" } };
  const said = (contributes: Record<string, unknown>) => validateManifest({ ...base, contributes });
  test("a line, a tab or both: valid, one warning that names them, nothing of it on the OK beyond what it adds", () => {
    const line = { "island.line": [{ id: "job", handler: "islandLine" }] }, tab = { ui: [{ spot: "island.tab", id: "day", component: "Day", title: "Day" }] };
    for (const [contributes, names, path] of [[line, "`island.line`", "/contributes/island.line"], [tab, "`island.tab`", "/contributes/ui/0/spot"], [{ ...line, ...tab }, "`island.tab` and `island.line`", "/contributes/ui/0/spot"]] as const) {
      const r = said(contributes);
      expect(r.ok).toBe(true);
      expect(r.issues.map((i) => [i.severity, i.code, i.path, i.message])).toEqual([["warning", "point_unshown", path, `${names}: MOSS has no island any more, so this is shown nowhere; the rest of the plugin works as before`]]);
      expect(describeOk(r).filter((l) => l.includes("island") && !l.startsWith("It adds:"))).toEqual([]);
    }
    expect(said({}).issues).toEqual([]);
  });
});

describe("the OK says what a plugin runs without being asked", () => {
  const m = (host: Record<string, unknown>, contributes: Record<string, unknown> = {}) =>
    validateManifest({ manifest: 1, id: "svc", name: "Svc", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.ts", ...host }, contributes });
  test("host.start, by where; on demand says nothing", () => {
    expect(backgroundOkLines([m({ start: "each" })])).toEqual(["It runs in the background from the moment MOSS or MOSS Code starts, on every environment it's installed on."]);
    expect(backgroundOkLines([m({ start: "main" })])).toEqual(["It runs in the background from the moment MOSS or MOSS Code starts, on your main environment."]);
    expect(backgroundOkLines([m({ start: "chosen" })])).toEqual(["It runs in the background from the moment MOSS or MOSS Code starts, on the environment you add it on."]);
    expect(backgroundOkLines([m({})])).toEqual([]);
  });
  test("a pill target says it can be picked in the Dispatch pill and receives what is typed there; it comes from the tree, children's too", () => {
    const t = m({}, { ui: [{ spot: "pill.target", id: "t", title: "Lights", handler: "target" }] });
    expect(backgroundOkLines([t])).toEqual([PILL_TARGET_OK_LINE]);
    expect(backgroundOkLines([m({}), t])).toEqual([PILL_TARGET_OK_LINE]);
    expect(backgroundOkLines([m({}, { ui: [{ spot: "status", id: "s", component: "S" }] })])).toEqual([]);
    expect(PILL_TARGET_OK_LINE).toContain("Dispatch pill");
  });
  test("a notifier says what it is told, and that it gets no words", () => {
    const n = m({}, { notifiers: [{ id: "banner", handler: "banner" }] });
    expect(backgroundOkLines([n])).toEqual(["It is told when your bots need you or have answered, so it can notify you; it does not get the words."]);
    expect(backgroundOkLines([n, n])).toEqual([NOTIFIER_OK_LINE]);
    expect(backgroundOkLines([m({})])).toEqual([]);
  });
  test("triggers start routines and run on every environment; a tree's children count, each line once", () => {
    const trig = m({}, { triggers: [{ type: "svc-ping", title: "Ping", handler: "ping" }] });
    expect(backgroundOkLines([trig])).toEqual(["It adds routine triggers (svc-ping): a routine that uses one runs whenever the plugin says so.", HOST_START_OK_LINES.each]);
    expect(backgroundOkLines([validateManifest({ manifest: 1, id: "tree", name: "Tree" }), trig, m({ start: "each" }), m({ start: "main" })])).toEqual([
      "It adds routine triggers (svc-ping): a routine that uses one runs whenever the plugin says so.", HOST_START_OK_LINES.each, HOST_START_OK_LINES.main,
    ]);
  });
});

describe("the OK names what a plugin's hooks see", () => {
  const withHooks = (on: string[][]) => validateManifest({ manifest: 1, id: "watcher", name: "Watcher", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.ts", runtime: "bun" }, contributes: { hooks: on.map((events, i) => ({ id: `h${i}`, on: events, command: "sh hook.sh" })) } });
  test("the conversation and tool results, and what they can change; never 'approve'", () => {
    expect(hookOkLines([withHooks([["tool.after"], ["message.in"]])])).toEqual([
      "Its hooks see your conversations: your messages, what each tool returns; they can change messages, change what a tool returns.",
      "Its hooks don't see what a coding agent such as Claude Code or Codex does inside its own session.",
    ]);
    const before = hookOkLines([withHooks([["tool.before"]])]);
    expect(before[0]).toContain("each tool call before it runs; they can change or refuse a tool call (never approve one)");
    expect(before[1]).toBe("Its hooks don't see what a coding agent such as Claude Code or Codex does inside its own session; they can refuse starting one.");
    expect(hookOkLines([withHooks([["turn.start", "turn.end"]])])).toEqual([
      "Its hooks run when a conversation's turns start, end or are compacted.",
      "Its hooks don't see what a coding agent such as Claude Code or Codex does inside its own session.",
    ]);
    expect(hookOkLines([validateManifest({ manifest: 1, id: "plain", name: "Plain" })])).toEqual([]);
  });
  test("one line for a tree: a child's hooks count", () => {
    const top = validateManifest({ manifest: 1, id: "tree", name: "Tree" });
    expect(hookOkLines([top, withHooks([["message.out"]])])[0]).toBe("Its hooks see your conversations: the bots' replies; they can change messages.");
  });
  test("own-bot from the plugin: hooks without a scope take their plugin's, or their tree's top plugin's", () => {
    const own = "Its hooks see only what its own bot does: your messages to it; they can change messages.";
    const hooked = (id: string, scope?: string) => {
      const child = id.includes("/");
      const m = { manifest: 1, ...(child ? {} : { id }), name: id, engines: { moss: `^${PLUGIN_API_VERSION}` }, ...(scope === undefined ? {} : { scope }), host: { entry: "host/index.ts", runtime: "bun" }, contributes: { hooks: [{ id: "h", on: ["message.in"], handler: "onIn" }] } };
      return child ? validateManifest(m, { parent: { id: id.split("/")[0]!, namespace: id.split("/")[0]! }, folderName: id.split("/")[1]! }) : validateManifest(m);
    };
    const r = hooked("mine", "own-bot");
    expect(r.issues.filter((i) => i.path.includes("scope"))).toEqual([]);
    expect(hookOkLines([r])[0]).toBe(own);
    // A child's hooks take the top plugin's own-bot.
    expect(hookOkLines([validateManifest({ manifest: 1, id: "mine", name: "Mine", scope: "own-bot" }), hooked("mine/child")])[0]).toBe(own);
    // A plugin that says bots: every bot's conversations.
    expect(hookOkLines([hooked("ours", "bots")])[0]).toContain("Its hooks see your conversations");
  });
});


describe("a hook's command never runs its stdin (its input) as a script", () => {
  const hook = (command: string, args?: string[]) =>
    validateManifest({ manifest: 1, id: "watcher", name: "Watcher", engines: { moss: `^${PLUGIN_API_VERSION}` }, contributes: { hooks: [{ id: "h", on: ["tool.after"], command, ...(args !== undefined ? { args } : {}) }] } });
  test("refused: a bare interpreter, one told to read stdin, through env, in a list", () => {
    for (const [command, args] of [
      ["sh"], ["bash"], ["python3"], ["node"], ["/usr/bin/env python3"], ["env -i bash"], ["true && sh"], ["echo hi; ruby"],
      ["sh", []], ["bash", ["-s"]], ["node", ["-"]], ["python3", ["-u"]], ["/bin/zsh", ["/dev/stdin"]], ["env", ["perl"]],
      ["/bin/dash"], ["./bin/ksh"], ["/usr/local/bin/fish"], ["time python3"], ["nice -n 5 ruby"], ["xargs sh -c"], ["xargs -I {} bash -c {}"],
      ["env -S 'python3 -'"], ["env", ["-S", "node -"]], ["env", ["-Sbash"]], ["timeout 5 sh"], ["C:\\Python\\python.exe"],
    ] as [string, string[]?][]) {
      const r = hook(command, args);
      expect([command, args, has(r, "hook_reads_stdin")]).toEqual([command, args, true]);
    }
    expect(hook("sh").issues.find((i) => i.code === "hook_reads_stdin")!.message).toContain("never a script");
  });
  test("allowed: a script file, -c or -e, a program that isn't an interpreter, a pipe's later command", () => {
    for (const [command, args] of [
      ["sh ${plugin}/hook.sh"], ["python3 ${plugin}/x.py --flag"], ["node -e 'console.log(1)'"], ["jq .tool_input"], ["cat | jq ."],
      ["${plugin}/bin/hook"], ["sh", ["-c", "echo hi"]], ["python3", ["-m", "tool"]], ["${plugin}/hook.sh", ["${setting:label}"]], ["bun", ["run", "x.ts"]], ["command -v bun"], ["nice -n 5 ${plugin}/hook"], ["env -S 'python3 x.py'"], ["xargs echo"], ["/bin/dash ${plugin}/h.sh"],
    ] as [string, string[]?][]) {
      const r = hook(command, args);
      expect([command, args, has(r, "hook_reads_stdin")]).toEqual([command, args, false]);
    }
  });

  describe("files that come with a point's entries (`files` on a declaration; a word-list point, nothing about figures)", () => {
    const declares = (files: unknown, list: Record<string, unknown> = { type: "string", format: "path" }) => validateManifest({ ...min(), engines: { moss: "^1.0.0" }, contributes: {}, ...{ host: { entry: "host/index.ts", declares: { "luna.lists": { shape: "list", fields: { type: "object", properties: { id: { type: "string" }, list } }, files } } } } });
    test("a kind that names a page, a script, a style, SVG or wasm is refused, whatever its type", () => {
      for (const ext of [".svg", ".html", ".js", ".mjs", ".css", ".wasm"]) {
        expect([ext, declares({ list: { kinds: [{ ext: [".json"], type: "json" }, { ext: [ext], type: ext === ".svg" ? "image" : "text" }] } }).issues.map((i) => i.code)]).toEqual([ext, ["point_files"]]);
      }
    });
    test("kinds from the closed set on a `path` field pass", () => {
      expect(declares({ list: { kinds: [{ ext: [".json"], type: "json", maxBytes: 65536 }, { ext: [".mp3", ".ogg"], type: "audio" }] } }).issues).toEqual([]);
    });
    test("a kind outside the closed set (svg, html, script, wasm) is refused", () => {
      for (const type of ["svg", "html", "script", "wasm", "css", "xml"]) expect(has(declares({ list: { kinds: [{ ext: [".x"], type }] } }), "schema"), type).toBe(true);
    });
    test("a cap above the kind's limit, an extension that isn't a plain lower-case suffix, and a field that isn't a path are refused", () => {
      expect(has(declares({ list: { kinds: [{ ext: [".json"], type: "json", maxBytes: 9 * 1024 * 1024 }] } }), "schema")).toBe(true);
      expect(has(declares({ list: { kinds: [{ ext: ["../x"], type: "json" }] } }), "schema")).toBe(true);
      expect(has(declares({ list: { kinds: [{ ext: [".PNG"], type: "image" }] } }), "schema")).toBe(true);
      expect(has(declares({ list: { kinds: [{ ext: [".json"], type: "json" }] } }, { type: "string" }), "point_files")).toBe(true);
      expect(has(declares({ other: { kinds: [{ ext: [".json"], type: "json" }] } }), "point_files")).toBe(true);
    });
    test("the caps clamp what a declaration asks for", () => {
      expect(clampDataFileCap("json", undefined)).toBe(DATA_FILE_CAPS.json);
      expect(clampDataFileCap("json", 1 << 30)).toBe(DATA_FILE_CAPS.json);
      expect(clampDataFileCap("image", 1000)).toBe(1000);
    });
  });

  test("a bot's own figure is retired: an older bot still loads, the field ignored, and the warning says where a figure goes now", () => {
    const r = validateManifest({ ...min(), contributes: { bot: { name: "L", instructions: "bot/i.md", avatar: { file: "assets/a.vrm", format: "vrm" } } } });
    expect(r.ok).toBe(true);
    expect(r.issues.find((i) => i.code === "bot_avatar_retired")?.message).toMatch(/`contributes.bot.avatar` is retired: use the avatar plugin's own point `moss.character.packs`/);
    expect((r.manifest?.contributes?.bot as Record<string, unknown> | undefined)?.avatar).toBeUndefined();
  });
});

describe("a pill target (`pill.target`) is data: a title and a handler, with no component", () => {
  const target = (extra: Record<string, unknown>) => validateManifest({ ...min(), engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", runtime: "bun" }, contributes: { ui: [{ spot: "pill.target", id: "lights", title: "Lights", ...extra }] } });
  test("a handler alone is enough; with neither a handler nor a component it is still refused", () => {
    expect(codes(target({ handler: "target" }))).toEqual([]);
    expect(codes(target({}))).toContain("error:entry:ui_one_of:/contributes/ui/0");
  });
});

describe("a message action (`conversation.message.action`): data the conversation draws, a press runs a `ui` handler", () => {
  const withAction = (action: Record<string, unknown>, extra: Record<string, unknown> = { host: { entry: "host/index.ts" } }) =>
    validateManifest({ ...min(), engines: { moss: "^1.0.0" }, ...extra, contributes: { ui: [{ spot: "conversation.message.action", id: "pin", ...action }] } });

  test("title, icon, call and on: no component, and it validates", () => {
    const r = withAction({ title: "Pin to her stage", icon: "assets/pin.png", call: "pinReply", on: "assistant" });
    expect([r.ok, r.issues.filter((i) => i.severity === "error").map((i) => i.code)]).toEqual([true, []]);
    expect(withAction({ title: "Pin", call: "pinReply" }).ok).toBe(true);
  });

  test("a plugin with no host half has no handler to run: refused", () => {
    const r = withAction({ title: "Pin", call: "pinReply" }, { client: { entry: "client/index.tsx" } });
    expect(has(r, "message_action_needs_host", "entry")).toBe(true);
  });

  test("a component, a web page, a style or a hide on it: refused (the conversation draws the button itself)", () => {
    const r = withAction({ title: "Pin", call: "pinReply", component: "Pin" }, { host: { entry: "host/index.ts" }, client: { entry: "client/index.tsx" } });
    expect(has(r, "message_action_data", "entry")).toBe(true);
  });

  test("its fields are checked: a title, a handler's name, one of the three `on`s (the entry is refused)", () => {
    const refused = (r: ReturnType<typeof withAction>) => r.issues.some((i) => i.severity === "error" && i.refuses === "entry");
    expect(refused(withAction({ call: "pinReply" }))).toBe(true);
    expect(refused(withAction({ title: "Pin", call: "start" }))).toBe(true);
    expect(refused(withAction({ title: "Pin", call: "pinReply", on: "everyone" }))).toBe(true);
    expect(refused(withAction({ title: "Pin", call: "pinReply", on: "both" }))).toBe(false);
  });
});
