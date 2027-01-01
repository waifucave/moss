// A setting's own list (`choices`, asked of the plugin's handler) may say that it isn't all there is, with an entry `{ more: true }`: a value that isn't on it can
// be typed then. A MOSS from before that entry reads each entry as a choice, leaves this one out and shows the list alone, so a plugin may always send it.
import { expect, test } from "bun:test";
import { SettingChoice, settingChoiceList } from "@waifucave/moss-protocol";
import type { SettingChoiceAnswer } from "../src";

const CLARA = { value: "clara", title: "Clara", detail: "warm" };

test("a list says it isn't complete; one that doesn't is complete, as it always was", () => {
  const open: SettingChoiceAnswer = [CLARA, { more: true }];
  expect(settingChoiceList(open)).toEqual({ choices: [CLARA], more: true });
  expect(settingChoiceList([CLARA])).toEqual({ choices: [CLARA] });
  expect(settingChoiceList([{ more: true }])).toEqual({ choices: [], more: true });
  // A choice may carry what this MOSS doesn't know, and is a choice.
  expect(settingChoiceList([{ ...CLARA, more: true }])).toEqual({ choices: [CLARA] });
  for (const none of [undefined, null, "clara", {}]) expect(settingChoiceList(none)).toEqual({ choices: [] });
});

test("a choice that is a model says its family, its maker, its own id and who serves it; one that doesn't is the choice it always was", () => {
  const of = { family: { id: "gpt-transcribe", name: "GPT Transcribe" }, maker: "OpenAI", model: "gpt-transcribe", providerName: "OpenRouter" };
  const said: SettingChoiceAnswer = [{ ...CLARA, ...of }, CLARA];
  expect(settingChoiceList(said)).toEqual({ choices: [{ ...CLARA, ...of }, CLARA] });
});

test("an older MOSS leaves the entry out: it is no choice by itself", () => {
  expect(SettingChoice.safeParse({ more: true }).success).toBe(false);
});

test("a long list keeps its first 256, and still says that there are more", () => {
  const many = Array.from({ length: 256 }, (_, i) => ({ value: `v${i}`, title: `Voice ${i}` }));
  expect(settingChoiceList([...many, { more: true }])).toMatchObject({ more: true, choices: { length: 256 } });
});

test("a named reset stays separate from values, including a real voice named default", () => {
  const reset = { reset: true } as const;
  const named = { value: "default", title: "Default recording" };
  const entries: SettingChoiceAnswer = [reset, named, { more: true }];
  expect(settingChoiceList(entries)).toEqual({ choices: [named], reset: true, more: true });
  expect(SettingChoice.safeParse(reset).success).toBe(false);
  expect(settingChoiceList([named])).toEqual({ choices: [named] });
  expect(settingChoiceList([{ value: "", title: "Empty" }, { reset: "true" }])).toEqual({ choices: [] });
  expect(settingChoiceList([{ ...named, reset: true }])).toEqual({ choices: [named] });
  const many = Array.from({ length: 256 }, (_, i) => ({ value: String(i), title: "Voice" }));
  expect(settingChoiceList([...many, reset, { more: true }])).toEqual({ choices: many, reset: true, more: true });
});
