// The order the pickers list models in, and a retired model a bot still runs on (`src/runtime-sdk/model-order.ts`, `models-list.ts`).
import { describe, expect, test } from "bun:test";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import { pickerModels } from "../../src/ipc/picker-models";
import { newestFirst, versionOf } from "../../src/runtime-sdk/model-order";
import { catalogModelListings } from "../../src/runtime-sdk/models-list";
import { canonicalizeModelTag, runtimeModelId } from "../../src/runtime-sdk/model-tag";

const catalog = loadCatalog();
const listed = (provider: string, inUse: string[] = []) => catalogModelListings(catalog, new Set([provider]), new Map(), undefined, new Set(inUse)).filter((m) => m.provider === provider);
const names = (provider: string) => listed(provider).filter((m) => m.variantOf === undefined).map((m) => m.name);

describe("a picker lists the newest models first", () => {
  test("a family's current models in its own order, then the older ones by version", () => {
    expect(names("anthropic").slice(0, 9)).toEqual(["Claude Fable 5.2", "Claude Opus 5.6", "Claude Sonnet 5.6", "Claude Haiku 5.5", "Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Fable 5.1", "Claude Fable 5", "Claude Opus 5"]);
    expect(names("openai").slice(0, 8)).toEqual(["GPT-6.3 Astra", "GPT-6.2 Sol", "GPT-6.1 Terra", "GPT-6 Luna", "GPT-6.2 Astra", "GPT-6.1 Sol", "GPT-6 Astra", "GPT-6 Sol"]);
    expect(names("google").slice(0, 6)).toEqual(["Gemini Helium", "Gemini 4 Hydrogen", "Gemini 4 Carbon", "Gemini 3.8 Flash", "Gemini 3.1 Flash-Lite", "Gemini 4 Neon"]);
    expect(names("zai").slice(0, 4)).toEqual(["GLM-5.4", "GLM-5.3", "GLM-5.3-FLASH", "GLM-5.3-FLASHX"]);
    expect(names("minimax")).toEqual(["MiniMax-M4", "MiniMax-M3", "MiniMax-M3.1-Flash", "MiniMax-M4-Highspeed"]);
    expect(names("meta").slice(0, 4)).toEqual(["Muse Spark 1.3", "Muse Ember 1.1", "Muse Spark 1.2", "Muse Spark 1.1"]);
    expect(names("deepseek")).toEqual(["DeepSeek V4 Pro", "DeepSeek V4.1 Flash"]);
  });
  test("Grok 4.20 is older than 4.3", () => {
    expect(names("xai")).toEqual(["Grok 4.7", "Grok 4.6", "Grok 4.5", "Grok 4.3", "Grok 4.20 Non-Reasoning", "Grok 4.20 Reasoning"]);
  });
  test("a list of many makers keeps its order, each maker's family in one place", () => {
    const row = (upstreamId: string, modelFamily?: string) => ({ upstreamId, canonicalModelId: upstreamId, modelFamily }) as never as { upstreamId: string; canonicalModelId: string; modelFamily: string };
    const out = newestFirst([row("amazon-ergo-1.0", "other"), row("claude-opus-5", "claude"), row("claude-opus-5.6", "claude"), row("glimpse"), row("step-5", "other"), row("step-3", "other")], catalog);
    expect(out.map((r) => r.upstreamId)).toEqual(["amazon-ergo-1.0", "claude-opus-5.6", "claude-opus-5", "glimpse", "step-5", "step-3"]);
  });
  test("each with its levels, and a faster mode after its base model", () => {
    expect(listed("anthropic").find((m) => m.name === "Claude Opus 5.6")!.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    for (const p of ["anthropic", "openai"]) for (const [i, m] of listed(p).entries()) if (m.variantOf !== undefined) expect(listed(p).findIndex((b) => b.id === m.variantOf!.model)).toBeLessThan(i);
  });
  test("the new ones are among what a phone shows first; older ones wait under Other models", () => {
    const first = (p: string) => listed(p).filter((m) => m.usual === true && m.variantOf === undefined).map((m) => m.name);
    expect(first("anthropic")).toEqual(["Claude Fable 5.2", "Claude Opus 5.6", "Claude Sonnet 5.6", "Claude Haiku 5.5", "Claude Opus 5.5"]);
    expect(first("openai").slice(0, 2)).toEqual(["GPT-6.3 Astra", "GPT-6.2 Sol"]);
    expect(first("google")[0]).toBe("Gemini Helium");
    expect(listed("anthropic").find((m) => m.name === "Claude Opus 4.6")!.usual).toBe(false);
  });
  test("every model is still there once, and the session picker has the same order", () => {
    const all = catalogModelListings(catalog, new Set(), new Map()).map((m) => m.id);
    expect(new Set(all).size).toBe(all.length);
    const session = pickerModels({ home: "/nowhere", credentials: { byProvider: { anthropic: "keychain" } } as never }).filter((m) => m.providerId === "anthropic").map((m) => m.id as string);
    expect(session).toEqual(listed("anthropic").map((m) => m.id));
  });
  test("the version in a name", () => {
    const of = { "claude-opus-5.10": [5, 10], "kimi-k3.1-pro": [3, 1], "command-a-03-2025": [2025, 3], "ministral-3-14b": [3, 0], "codestral-2508": [-1, 0], "gpt-oss-120b": [-1, 0], "gpt-4o": [4, 0], "deepseek-flash": [-1, 0] };
    for (const [id, version] of Object.entries(of)) expect({ id, version: [...versionOf(id)] }).toEqual({ id, version });
    expect(versionOf("grok-4.20")[1]).toBeLessThan(versionOf("grok-4.3")[1]);
  });
});

describe("a deprecated model", () => {
  const RETIRED = "minimax/MiniMax-M2.7";
  test("is not offered; for a bot that runs on it, it stays listed by its name, last of its provider", () => {
    expect(listed("minimax").some((m) => m.id === RETIRED)).toBe(false);
    expect(listed("minimax", [RETIRED]).at(-1)).toMatchObject({ id: RETIRED, name: "MiniMax-M2.7" });
  });
});

test("a slot's old name, written by hand, still means its model: Muse contributor is ember, MiniMax m2.7 is flash", () => {
  expect([canonicalizeModelTag("meta/contributor"), canonicalizeModelTag("minimax/m2.7")]).toEqual(["meta/muse-ember-1.1", "minimax/MiniMax-M3.1-Flash"] as never);
  expect([runtimeModelId("meta/contributor"), runtimeModelId("minimax/m2.7"), runtimeModelId("minimax/MiniMax-M2.7")]).toEqual(["ember", "flash", "MiniMax-M2.7"]);
});
