// A-M2: every provider a plugin. The bundled `moss` tree holds one model plugin per provider of the SDK's catalog,
// generated and committed; this is the check that they match (CI fails while they don't), and that each one is a
// valid child of `moss` that the plugin SDK classifies as it should: data for an endpoint, code for an adapter.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GENERIC_ADAPTER_IDS, loadCatalog } from "@waifucave/clover-provider-catalog";
import { pluginFromFolder } from "../../../src/bots/tests/fixtures";
import { BUNDLED_CHILDREN_DIR, CODE_PLUGINS, modelPluginFolder } from "../../../src/runtime-sdk/model-plugins/bundled";
import { checkModelPlugins, familyFiles, generateModelPlugins, oncePerModel, TELEMETRY_MODELS_FILE, telemetryModels } from "../../../src/runtime-sdk/model-plugins/generate";

const whole = loadCatalog();
// The model MOSS runs itself (`local-model/`, in the catalog of a runtime that has the engine) is the core's own, no plugin.
const sdk = { ...whole, providers: whole.providers.filter((p) => p.id !== "local") };

describe("the bundled model plugins", () => {
  test("the committed folders match what the SDK's catalog generates (run generate.ts --write if not)", () => {
    expect(checkModelPlugins()).toEqual([]);
  });

  test("the models a report may name are the catalog's, and none of a server on the person's own computer", () => {
    expect(readFileSync(TELEMETRY_MODELS_FILE, "utf8") === telemetryModels()).toBe(true);
    const list = telemetryModels();
    for (const id of ['"anthropic"', '"openai"', '"moss-cloud"']) expect(list).toContain(id);
    for (const p of whole.providers) if (p.authKinds.includes("local-none")) expect(list).not.toContain(`  ${JSON.stringify(p.id)}:`);
  });

  test("the families of the models for pictures, voices, listening and talking are the catalog's, and hold every such model a bundled plugin offers", async () => {
    expect(familyFiles().map((f) => f.folder).sort()).toEqual(["pictures", "voice"]);
    for (const f of familyFiles()) expect({ folder: f.folder, same: readFileSync(f.path, "utf8") === f.content }).toEqual({ folder: f.folder, same: true });
    const { modelFamilies } = await import("../../../../plugin-sdk/src/model-families");
    const rows = JSON.parse(readFileSync(join(BUNDLED_CHILDREN_DIR, "voice", "family-models.json"), "utf8"));
    const voices = modelFamilies(rows.voice), listeners = modelFamilies(rows.speech), talkers = modelFamilies(rows.conversation);
    const without: string[] = [];
    let seen = 0;
    for (const folder of readdirSync(BUNDLED_CHILDREN_DIR)) {
      const path = join(BUNDLED_CHILDREN_DIR, folder, "moss.json");
      if (!existsSync(path)) continue;
      const points = (JSON.parse(readFileSync(path, "utf8")) as { contributes?: Record<string, { id: string; listen?: string; fallback?: boolean; models?: { id: string }[] }[]> }).contributes ?? {};
      for (const [point, kind] of [["moss.voice.providers", voices], ["moss.voice.conversations", talkers]] as const) for (const e of points[point] ?? []) {
        for (const m of e.models ?? []) { seen++; if (kind.of(`${e.id}/${m.id}`) === undefined) without.push(`${folder}: ${m.id}`); }
        // This environment's own recogniser is no catalog model.
        if (e.listen !== undefined && e.fallback !== true) { seen++; if (listeners.only(e.id) === undefined) without.push(`${folder}: its listener`); }
      }
    }
    expect(without).toEqual([]);
    expect(seen).toBeGreaterThan(30);
    expect(talkers.of("azure-openai/gpt-realtime-2.1")).toEqual(talkers.of("openai/gpt-realtime-2.1"));
    expect(talkers.of("openai/gpt-realtime-2.1")?.maker).toBe("OpenAI");
    expect(talkers.order(["google/gemini-live-1", "theirs/one", "azure-openai/gpt-realtime-2.1", "openai/gpt-realtime-2.1-mini", "theirs/two", "openai/gpt-realtime-2.1"], (x) => x))
      .toEqual(["openai/gpt-realtime-2.1", "azure-openai/gpt-realtime-2.1", "openai/gpt-realtime-2.1-mini", "google/gemini-live-1", "theirs/one", "theirs/two"]);
  });

  test("Claude on Bedrock stands once for each model, whatever places it can run in", () => {
    const row = (key: string, displayName: string): { key: string; displayName: string; successor?: { value: string } } => ({ key, displayName });
    const rows = [row("bedrock/anthropic.claude-a", "Claude A (Bedrock · Automatic)"), row("bedrock/eu.anthropic.claude-a", "Claude A (Bedrock · EU)"), row("bedrock/global.anthropic.claude-a", "Claude A (Bedrock · Global)"),
      row("bedrock/eu.anthropic.claude-b", "Claude B (Bedrock · EU)"), row("bedrock/global.anthropic.claude-b", "Claude B (Bedrock · Global)"), row("bedrock/us.anthropic.claude-c", "Claude C (Bedrock · US)"), row("bedrock/amazon.nova", "Amazon Nova")];
    expect(oncePerModel(rows)).toEqual([row("bedrock/anthropic.claude-a", "Claude A (Bedrock)"), row("bedrock/global.anthropic.claude-b", "Claude B (Bedrock)"), row("bedrock/us.anthropic.claude-c", "Claude C (Bedrock)"), row("bedrock/amazon.nova", "Amazon Nova")]);
    // An older model's successor is a row that is still there.
    expect(oncePerModel([{ ...row("bedrock/us.anthropic.claude-c", "Claude C (Bedrock · US)"), successor: { value: "eu.anthropic.claude-b" } }, ...rows.slice(3, 5)])[0]!.successor).toEqual({ value: "global.anthropic.claude-b" });
    const { rows: real } = JSON.parse(generateModelPlugins().get("model-bedrock")!["catalog.json"]) as { rows: { key: string; displayName: string; successor?: { value: string } }[] };
    expect(new Set(real.map((r) => r.displayName)).size).toBe(real.length);
    const keys = new Set(real.map((r) => r.key));
    expect(real.flatMap((r) => (r.successor === undefined || keys.has(`bedrock/${r.successor.value}`) ? [] : [r.key]))).toEqual([]);
  });

  test("one plugin per provider: 227 of them, 7 with code, the rest data on a generic adapter", () => {
    expect(generateModelPlugins().size).toBe(sdk.providers.length);
    expect(sdk.providers.length).toBe(227);
    const code = sdk.providers.filter((p) => !GENERIC_ADAPTER_IDS.has(p.adapterId)).map((p) => p.id).sort();
    expect(code).toEqual(Object.keys(CODE_PLUGINS).sort());
    for (const id of code) {
      expect(existsSync(join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id), "host", "index.ts"))).toBe(true);
      expect(existsSync(join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id), "package.json"))).toBe(true);
    }
  });

  test("each is a valid child of `moss`: data with its endpoint and key placement, or code with its adapter", async () => {
    const { report } = await pluginFromFolder(join(BUNDLED_CHILDREN_DIR, ".."), { bundled: true });
    const models = report.children.filter((c) => c.folder.startsWith("model-"));
    // MOSS Cloud beside them, which the SDK's catalog doesn't know (its own tests are in its folder).
    expect(models.length).toBe(228);
    const bad = models.filter((c) => !c.ok || c.report.manifest === undefined).map((c) => c.folder);
    expect(bad).toEqual([]);
    for (const c of models.filter((m) => m.folder !== "model-moss-cloud")) {
      const id = sdk.providers.find(p => modelPluginFolder(p.id) === c.folder)!.id;
      const provider = sdk.providers.find((p) => p.id === id)!;
      const entry = c.report.manifest!.contributes!.models![0]!;
      expect(entry.provider).toBe(id);
      if (CODE_PLUGINS[id] !== undefined) {
        expect(c.report.class).toBe("code");
        expect(entry.adapter).toBe("adapter");
        continue;
      }
      // One that adds a host half of its own (a listener or a talk of MOSS Voice's) has it for that alone: its models stay on the core's generic adapter.
      expect(c.report.class).toBe(["alibaba", "openai", "openrouter", "stepfun-intl", "xai", "zhipu"].includes(id) ? "code" : "data");
      expect(entry.endpoint).toBeDefined();
      if (provider.defaultEndpoints["api"] !== undefined) expect(entry.endpoint!.baseUrl).toBe(provider.defaultEndpoints["api"]);
      else expect(entry.endpoint!.baseUrl).toContain("${setting:");
      // The key goes where its protocol's generic adapter sends it: Bearer for the OpenAI shapes, x-api-key for Messages, except on the three hosts that document Bearer.
      for (const a of entry.auth) {
        if (a.method !== "api-key") continue;
        expect(a.placement).toEqual(entry.endpoint!.protocol === "anthropic-messages" && !["meta-anthropic", "zai-anthropic", "zai-coding-anthropic", "moonshot-anthropic", "moonshot-cn-anthropic", "xiaomi-anthropic", "xiaomi-token-plan-anthropic", "xiaomi-token-plan-cn-anthropic", "xiaomi-token-plan-eu-anthropic"].includes(entry.provider) ? { header: "x-api-key" } : undefined);
      }
      expect(entry.auth.length > 0).toBe(provider.authKinds.includes("api-key"));
    }
  });
});
