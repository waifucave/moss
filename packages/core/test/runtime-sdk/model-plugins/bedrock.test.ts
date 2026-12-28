import { expect, test } from "bun:test";
import { join } from "node:path";
import { loadCatalog, validateCatalog } from "@waifucave/clover-provider-catalog";
import { bedrockChoice, bedrockFields, bedrockRoute, bedrockPrice, bedrockSettings, locationRefusal, withBedrockChoice } from "../../../src/runtime-sdk/model-plugins/bedrock";
import { oncePerModel } from "../../../src/runtime-sdk/model-plugins/generate";
import { lightModelOn } from "../../../src/runtime-sdk/model-plugins/light-model";

const sdk = loadCatalog();
const catalog = { ...sdk, models: [...sdk.models.filter((m) => m.providerId !== "bedrock"), ...oncePerModel(sdk.models.filter((m) => m.providerId === "bedrock"))] };
const sonnet = "global.anthropic.claude-sonnet-5-5";
const opus = "global.anthropic.claude-opus-5-6";
const at = (region: string, place?: string) => bedrockChoice(region, place)!;

test("the shared Settings table covers every Bedrock label the engine sends, including regional choices", async () => {
  const { strings } = await Bun.file(join(import.meta.dir, "../../../../../plugins/moss/plugins/settings/locales/en.json")).json();
  const labels = Object.entries(strings).filter(([key]) => key.startsWith("moss.settings.bedrock.")).map(([, text]) => text);
  for (const field of Object.values(bedrockSettings)) {
    expect(labels).toContain(field.title);
    expect(labels).toContain(field.description);
  }
  for (const { title } of bedrockSettings.claudeLocation.options) expect(labels).toContain(title);
  const view = { type: "enum", required: false, set: false, scope: "account", title: "Where" } as const;
  for (const { value } of bedrockSettings.awsRegion.options) {
    const [, place] = bedrockFields([{ ...view, key: "awsRegion", value }, { ...view, key: "claudeLocation" }]);
    expect(labels).toContain(place!.description);
    for (const option of place!.options!) expect(labels).toContain(typeof option === "string" ? option : option.title);
  }
});

test("existing connections keep their keys and new connections start in the source geography", () => {
  expect(withBedrockChoice(catalog, bedrockChoice(undefined, undefined))).toBe(catalog);
  for (const [region, place] of [["us-east-1", "us"], ["eu-west-1", "eu"], ["ap-south-1", "in"], ["ap-northeast-1", "jp"], ["ap-southeast-2", "au"], ["ca-central-1", "ca"], ["sa-east-1", "global"]] as const) {
    expect(at(region)).toEqual({ region, place });
  }
  expect(bedrockRoute(sonnet, at("eu-west-2", "local"))).toMatchObject({ model: "anthropic.claude-sonnet-5-5" });
  expect(bedrockRoute("anthropic.claude-haiku-4-5", at("ap-south-1"))).toMatchObject({ model: "in.anthropic.claude-haiku-4-5-20251001-v1:0" });
  expect(bedrockRoute("amazon.nova-lite-v1:0", at("eu-west-1"))).toEqual({ model: "amazon.nova-lite-v1:0" });
});

test("Settings preselects the same place and displays the global saving on the provider page", () => {
  const view = { type: "enum", required: false, set: false, scope: "account", title: "Where" } as const;
  const fields = bedrockFields([{ ...view, key: "awsRegion", value: "eu-west-2" }, { ...view, key: "claudeLocation" }]);
  expect(fields[1]).toMatchObject({ value: "eu", options: [{ value: "eu", title: "Only in Europe" }, { value: "global", title: "Anywhere (about 9% less)" }, { value: "local", title: "Only in London" }] });
  expect(fields[1]?.description).toContain("9%");
});

test("a model appears once, with its own price, and an unavailable model explains the choice before a turn", () => {
  const eu = withBedrockChoice(catalog, at("eu-central-1"));
  const global = withBedrockChoice(catalog, at("eu-central-1", "global"));
  const find = (c: typeof eu, id: string) => c.models.find((m) => m.key === "bedrock/" + id)!;
  expect(eu.models.filter((m) => m.providerId === "bedrock" && m.canonicalModelId === "claude-sonnet-5.5")).toHaveLength(1);
  expect(bedrockPrice(find(eu, sonnet))).toContain("$2.20 in · $11 out");
  expect(bedrockPrice(find(global, sonnet))).toContain("$2 in · $10 out");
  expect(locationRefusal(find(eu, opus))).toContain("Claude Opus 5.6 isn't available");
  expect(find(eu, opus).status).toBe("blocked");
  expect(find(global, opus).status).toBe("candidate");
  expect(lightModelOn(eu, "bedrock", "claude")?.tag).toBe("bedrock/global.anthropic.claude-haiku-5-5");
  expect(bedrockRoute(sonnet, at("us-east-1", "eu"))).toHaveProperty("refused");
  expect(bedrockRoute(opus, at("eu-central-1"))).toHaveProperty("refused");
  for (const choice of [at("eu-west-1"), at("eu-west-2", "local"), at("us-gov-west-1"), at("ca-west-1")]) {
    const checked = validateCatalog(withBedrockChoice(catalog, choice));
    expect(checked.ok ? [] : checked.errors).toEqual([]);
  }
});
