import { expect, test } from "bun:test";
import { LEVEL_WORDS, modelName } from "../src/ui/choice-menu/names";

test("a model is written by its name, never by its provider's id", () => {
  expect(["openai/gpt-6", "openai/gpt-6-mini", "anthropic/claude-opus-5-5", "anthropic/claude-haiku-5-20260901", "openrouter/qwen/qwen3-coder", "o5-pro"].map(modelName)).toEqual(["GPT-6", "GPT-6 Mini", "Claude Opus 5.5", "Claude Haiku 5", "Qwen3 Coder", "o5 Pro"]);
});

test("each level's short word is no longer than its name", () => {
  for (const [id, w] of Object.entries(LEVEL_WORDS)) expect([id, w.short.length <= Math.min(w.label.length, 13)]).toEqual([id, true]);
});
