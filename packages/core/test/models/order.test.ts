// The order the pickers list models in, and a retired model a bot still runs on (`src/runtime-sdk/model-order.ts`, `models-list.ts`).
import { describe, expect, test } from "bun:test";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import { pickerModels } from "../../src/ipc/picker-models";
import { versionOf } from "../../src/runtime-sdk/model-order";
import { catalogModelListings } from "../../src/runtime-sdk/models-list";

const catalog = loadCatalog();
const listed = (provider: string, inUse: string[] = []) => catalogModelListings(catalog, new Set([provider]), new Map(), undefined, new Set(inUse)).filter((m) => m.provider === provider);
const names = (provider: string) => listed(provider).filter((m) => m.variantOf === undefined).map((m) => m.name);

describe("a picker lists the newest models first", () => {
  test("Claude, GPT, Gemini, GLM, MiniMax and Muse", () => {
    expect(names("anthropic").slice(0, 5)).toEqual(["Claude Opus 5.6", "Claude Sonnet 5.6", "Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Haiku 5.5"].sort((a, b) => names("anthropic").indexOf(a) - names("anthropic").indexOf(b)));
    expect(names("anthropic").slice(0, 2)).toEqual(["Claude Opus 5.6", "Claude Sonnet 5.6"]);
    expect(names("openai").slice(0, 3)).toEqual(["GPT-6.3 Astra", "GPT-6.2 Astra", "GPT-6.2 Sol"].sort((a, b) => names("openai").indexOf(a) - names("openai").indexOf(b)));
    expect(names("openai")[0]).toBe("GPT-6.3 Astra");
    expect(names("google")[0]).toBe("Gemini Helium");
    expect(names("zai")[0]).toBe("GLM-5.4");
    expect(names("minimax")[0]).toBe("MiniMax-M4");
    expect(names("meta").indexOf("Muse Ember 1.1")).toBeLessThan(names("meta").indexOf("Muse Ember 1.0"));
  });
  test("each with its levels, and a faster mode after its base model", () => {
    expect(listed("anthropic")[0]!.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    for (const p of ["anthropic", "openai"]) for (const [i, m] of listed(p).entries()) if (m.variantOf !== undefined) expect(listed(p).findIndex((b) => b.id === m.variantOf!.model)).toBeLessThan(i);
  });
  test("the new ones are among what a phone shows first; older ones wait under Other models", () => {
    const first = (p: string) => listed(p).filter((m) => m.usual === true && m.variantOf === undefined).map((m) => m.name);
    expect(first("anthropic")).toEqual(["Claude Opus 5.6", "Claude Sonnet 5.6", "Claude Haiku 5.5", "Claude Opus 5.5", "Claude Fable 5.2"]);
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
    expect([versionOf("claude-opus-5.10"), versionOf("kimi-k3.1-pro"), versionOf("command-a-03-2025"), versionOf("mistral-small-latest"), versionOf("deepseek-flash")]).toEqual([[5, 10], [3, 1], [2025, 3], [Infinity, 0], [-1, 0]]);
  });
});

describe("a deprecated model", () => {
  const RETIRED = "minimax/MiniMax-M2.7";
  test("is not offered; for a bot that runs on it, it stays listed by its name, last of its provider", () => {
    expect(listed("minimax").some((m) => m.id === RETIRED)).toBe(false);
    expect(listed("minimax", [RETIRED]).at(-1)).toMatchObject({ id: RETIRED, name: "MiniMax-M2.7" });
  });
});
