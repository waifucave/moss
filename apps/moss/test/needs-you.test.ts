import { describe, expect, test } from "bun:test";
import { needsYouShown } from "../src/main/needs-you";

const ON = { needsYou: true, agentDone: true, routineFailed: true, sounds: true };

describe("MOSS's \"<Bot> needs you\" notification follows the notifier's needsYou switch", () => {
  test("needsYou on: the notification shows", async () => {
    expect(await needsYouShown(async () => ON)).toBe(true);
  });
  test("needsYou off: no notification", async () => {
    expect(await needsYouShown(async () => ({ ...ON, needsYou: false }))).toBe(false);
  });
  test("other switches off do not hide it", async () => {
    expect(await needsYouShown(async () => ({ needsYou: true, agentDone: false, routineFailed: false, sounds: false }))).toBe(true);
  });
  test("no answer from the engine (waiting, or a failed read): it shows, so a card is never left unseen", async () => {
    expect(await needsYouShown(async () => ({ waiting: true as const }))).toBe(true);
    expect(await needsYouShown(async () => { throw new Error("gone"); })).toBe(true);
  });
});
