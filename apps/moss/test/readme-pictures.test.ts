// The README's pictures (scripts/render.ts with MOSS_RENDER_SCENES=readme-): their scenes, their file names, the fake engine's
// README world, and the leak pattern every picture's words are read against. The test world stays as it was.
import { describe, expect, mock, test } from "bun:test";

// test-runs.ts is main-process code: Electron's own module stands in empty here (nothing of it runs in these rows).
// Bun shares the first mock's export names across the whole test process.
mock.module("electron", () => ({ app: {}, nativeTheme: {}, dialog: {}, ipcMain: {} }));
const { README_LEAK, SCENES, partOf, sceneFile, scenesFor } = await import("../src/main/test-runs");
import { BOTS, cardsAt, MODELS, README_BOTS, README_DEFAULT_MODEL, README_MODELS, README_QUESTION, readmeCardsAt } from "./fake-engine/fixtures";

const README_SCENES = ["readme-chat", "readme-conversation", "readme-bot-settings", "readme-plugins", "readme-approval"];

describe("the README's scenes", () => {
  test("a run with no prefix leaves them out; the readme- prefix draws exactly them", () => {
    expect(scenesFor(undefined).some((s) => s.name.startsWith("readme-"))).toBe(false);
    expect(scenesFor("").length).toBe(SCENES.length - README_SCENES.length - SCENES.filter((s) => /^(pair|site|cloud)-/.test(s.name)).length); // the pairing scenes and the website's have a world of their own too
    expect(scenesFor("readme-").map((s) => s.name)).toEqual(README_SCENES);
    expect(scenesFor("ma2-").every((s) => s.name.startsWith("ma2-"))).toBe(true);
  });

  test("a README picture is named for what it shows; the others keep their names", () => {
    expect(sceneFile("readme-plugins", "light", "usual")).toBe("readme-plugins.png");
    expect(sceneFile("readme-chat", "dark", "usual")).toBe("readme-chat-dark.png");
    expect(sceneFile("conversation", "dark", "narrow")).toBe("moss-conversation-dark-narrow.png");
    expect(sceneFile("ma2-plugins", "light", "usual")).toBe("ma2-plugins-light-usual.png");
  });
});

describe("the README world", () => {
  const card = readmeCardsAt(1_780_000_000_000);
  const words = [
    ...README_BOTS.flatMap((b) => [b.name, b.instructions ?? "", ...b.talk.flatMap(([, text, files]) => [text, ...(files ?? [])])]),
    README_QUESTION.header, README_QUESTION.question, ...README_QUESTION.options,
    ...card.flatMap((c) => [...Object.values(c.fields).map((f) => ("text" in f ? f.text : "")), ...c.options.map((o) => o.label)]),
    ...README_MODELS.flatMap((m) => [m.id, m.name, m.providerName]),
  ].map((w) => (typeof w === "string" ? w : JSON.stringify(w)));

  test("none of its words is a leak", () => {
    for (const w of words) expect([w, README_LEAK.test(w)]).toEqual([w, false]);
  });

  test("its models are the catalog's current ones, and Opus 5.5's fast mode names its base model", () => {
    expect(README_MODELS.map((m) => m.id)).toEqual(["anthropic/claude-opus-5-6", "anthropic/claude-sonnet-5-6", "anthropic/claude-opus-5-5", "anthropic/claude-opus-5-5-fast", "anthropic/claude-haiku-5-5", "openai/gpt-6.2-sol"]);
    expect(README_MODELS.find((m) => "variantOf" in m)?.variantOf).toEqual({ model: "anthropic/claude-opus-5-5", label: "fast" });
    expect(README_MODELS.some((m) => m.id === README_DEFAULT_MODEL)).toBe(true);
    expect(card.map((c) => c.computer)).toEqual(["Studio"]);
  });

  test("the test world is unchanged", () => {
    expect(BOTS.map((b) => b.name)).toEqual(["Juniper", "Kite", "Maple", "Cobalt", "Fern", "Brook", "Ada", "Onyx"]);
    expect(cardsAt(0).map((c) => c.id)).toEqual(["card_juniper_book", "card_kite_delete"]);
    expect(MODELS.map((m) => m.id)).toEqual(["anthropic/claude-sonnet", "anthropic/claude-haiku", "openai/gpt-5.4-mini"]);
  });
});

describe("the leak pattern", () => {
  test("it finds a temp path, a home path, a runner's name, a test phrase and a placeholder address", () => {
    for (const bad of ["/private/var/folders/x", "/Users/runner/work", "the runner", "ACCEPTANCE-REPLY-OK", "Untitled session", "Long message 3", "sam@example.test", "Mac-1234", "studio.local", "clv-ui-abc"]) {
      expect([bad, README_LEAK.test(bad)]).toEqual([bad, true]);
    }
  });

  test("ordinary words pass", () => {
    for (const ok of ["~/work/web-app", "Runners up", "Studio", "Claude Opus 5.5 · Anthropic"]) expect([ok, README_LEAK.test(ok)]).toEqual([ok, false]);
  });
});

test("the parts of a picture run hold every scene once, in order", () => {
  const all = scenesFor("");
  const parts = ["1/3", "2/3", "3/3"].map((part) => partOf(all, part));
  expect(parts.flat()).toEqual([...all]);
  for (const part of parts) expect(part.length).toBeLessThanOrEqual(Math.ceil(all.length / 3));
  expect(partOf(all, undefined)).toEqual(all);
  for (const wrong of ["0/3", "4/3", "x"]) expect(() => partOf(all, wrong)).toThrow("no such part");
});
