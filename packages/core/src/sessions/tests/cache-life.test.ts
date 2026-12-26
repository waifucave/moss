// How long a bot's chat stays cached, by its model's maker, and on which models it asks for longer.
import { afterEach, describe, expect, test } from "bun:test";
import { setAccountProvidersSource } from "../../runtime-sdk/account-use";
import { botChatCache, botChatCacheLife } from "../cache-life";
import { compactionPolicyFor, HOUR_COMPACTION_POLICY } from "../compaction";

const MINUTE = 60_000;
afterEach(() => setAccountProvidersSource(undefined));

describe("a bot's chat", () => {
  test("asks for an hour on Claude, wherever Claude is reached, and on no other maker's model", () => {
    for (const model of ["anthropic/claude-opus-5-6", "anthropic/claude-haiku-5-5", "openrouter/anthropic/claude-sonnet-5.6", "bedrock/global.anthropic.claude-opus-5-6"]) expect([model, botChatCacheLife(model)]).toEqual([model, { upToSeconds: 3600 }]);
    for (const model of ["openai/gpt-6.2-sol", "codex-oauth/gpt-6.3-astra", "moonshot/kimi-k3.1-pro", "qwen-cloud/qwen4-max", "alibaba-anthropic/qwen4-max", "google/gemini-4-carbon", "winter-test/echo", undefined])
      expect([model, botChatCacheLife(model)]).toEqual([model, undefined]);
  });

  test("is shortened just before its own model's cache ends, and on no clock where the maker states no life", () => {
    expect(compactionPolicyFor("anthropic/claude-opus-5-6")).toEqual({ cacheTtlMs: 60 * MINUTE, thresholdTokens: 100_000, leadMs: MINUTE, timed: true });
    expect(compactionPolicyFor("bedrock/global.anthropic.claude-opus-5-6").cacheTtlMs).toBe(60 * MINUTE);
    expect(compactionPolicyFor("openai/gpt-6.2-sol")).toEqual({ cacheTtlMs: 30 * MINUTE, thresholdTokens: 100_000, leadMs: MINUTE, timed: true });
    expect(compactionPolicyFor("moonshot/kimi-k3.1-pro")).toEqual({ cacheTtlMs: 5 * MINUTE, thresholdTokens: 100_000, leadMs: MINUTE / 2, timed: true });
    for (const model of ["xai/grok-4.7", "zai/glm-5.4", "deepseek/deepseek-flash", "winter-test/echo", undefined]) expect([model, compactionPolicyFor(model)]).toMatchObject([model, { cacheTtlMs: 5 * MINUTE, timed: false }]);
  });

  test("on a ChatGPT plan thirty minutes are reckoned with, but nothing is shortened by a time its maker didn't state", () => {
    expect(botChatCache("codex-oauth/gpt-6.3-astra")).toEqual({ lifeSeconds: 1800, stated: false });
    expect(compactionPolicyFor("codex-oauth/gpt-6.3-astra")).toMatchObject({ cacheTtlMs: 30 * MINUTE, timed: false });
  });

  test("on Gemini 4 goes by the clock from 12 January 2027, when Google states a life", () => {
    expect(compactionPolicyFor("google/gemini-4-carbon", new Date("2027-01-11T12:00:00Z")).timed).toBe(false);
    expect(compactionPolicyFor("google/gemini-4-carbon", new Date("2027-01-12T00:00:00Z"))).toMatchObject({ cacheTtlMs: 5 * MINUTE, timed: true });
  });

  test("reached with the person's MOSS account keeps its own numbers", () => {
    setAccountProvidersSource(() => new Set(["moss-cloud"]));
    expect(compactionPolicyFor("moss-cloud/claude-haiku-5-5")).toEqual(HOUR_COMPACTION_POLICY);
  });
});
