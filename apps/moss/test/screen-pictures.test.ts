// The picture of MOSS's Screen card (scripts/render.ts with MOSS_RENDER_SCENES=settings-screen): one scene, on the Settings page, run in light and
// dark at the usual and the narrow size like the others, named for what it shows, and left out of the README's.
import { describe, expect, mock, test } from "bun:test";

mock.module("electron", () => ({ app: {}, nativeTheme: {} }));
const { SCENES, sceneFile, scenesFor } = await import("../src/main/test-runs");
const { LONG_MODEL_TITLE, LONG_MODELS, MODELS } = await import("./fake-engine/fixtures");

describe("the Screen card's scene", () => {
  test("the settings-screen prefix draws exactly it, on the Settings page, and the README's world leaves it out", () => {
    const scenes = scenesFor("settings-screen");
    expect(scenes.map((s) => s.name)).toEqual(["settings-screen"]);
    expect(scenes[0]!.go).toMatchObject({ page: "settings" });
    expect(scenes[0]!.run).toContain("[data-settings=screen]");
    expect(scenesFor("readme-").some((s) => s.name === "settings-screen")).toBe(false);
    expect(SCENES.filter((s) => s.name === "settings-screen")).toHaveLength(1);
  });

  test("its pictures are named for it, one per theme and size", () => {
    expect(sceneFile("settings-screen", "light", "usual")).toBe("moss-settings-screen-light-usual.png");
    expect(sceneFile("settings-screen", "dark", "usual")).toBe("moss-settings-screen-dark-usual.png");
  });
});

describe("the Relay card's scene", () => {
  test("the settings-relay prefix draws exactly it, on the Settings page, and the README's world leaves it out", () => {
    const scenes = scenesFor("settings-relay");
    expect(scenes.map((s) => s.name)).toEqual(["settings-relay"]);
    expect(scenes[0]!.go).toMatchObject({ page: "settings" });
    expect(scenes[0]!.run).toContain("[data-settings=relay]");
    expect(scenesFor("readme-").some((s) => s.name === "settings-relay")).toBe(false);
    expect(SCENES.filter((s) => s.name === "settings-relay")).toHaveLength(1);
  });

  test("its pictures are named for it, one per theme and size", () => {
    expect(sceneFile("settings-relay", "light", "usual")).toBe("moss-settings-relay-light-usual.png");
    expect(sceneFile("settings-relay", "dark", "usual")).toBe("moss-settings-relay-dark-usual.png");
  });
});

describe("a bot panel with a very long model name (its scene)", () => {
  test("drawn in every run and with settings-tab-: Juniper's panel on the long model list, its check naming the three menus, the Save button and the label", () => {
    const scene = SCENES.find((s) => s.name === "settings-tab-bot-panel-long-model")!;
    expect(scene.models).toBe("long");
    expect(scene.go).toMatchObject({ bot: "juniper", botPanel: "juniper" });
    for (const what of ["[data-model-picker]", "[data-speed-picker]", "[data-effort-picker]", "[data-settings=name] button", ".ma2-row__label", "720"]) expect([what, scene.run!.includes(what)]).toEqual([what, true]);
    expect(scenesFor("").some((s) => s.name === scene.name)).toBe(true);
    expect(scenesFor("settings-tab-").some((s) => s.name === scene.name)).toBe(true);
    expect(sceneFile(scene.name, "dark", "usual")).toBe("moss-settings-tab-bot-panel-long-model-dark-usual.png");
  });

  test("the long list: Juniper's model (Claude Sonnet) under a title of about 140 characters, with a fast mode, and the usual list untouched", () => {
    expect(LONG_MODEL_TITLE.length).toBeGreaterThanOrEqual(130);
    expect(LONG_MODEL_TITLE.length).toBeLessThanOrEqual(150);
    expect(LONG_MODELS.find((m) => m.id === "anthropic/claude-sonnet")?.name).toBe(LONG_MODEL_TITLE);
    expect(LONG_MODELS.find((m) => "variantOf" in m)).toMatchObject({ variantOf: { model: "anthropic/claude-sonnet", label: "fast" } });
    expect(MODELS.find((m) => m.id === "anthropic/claude-sonnet")?.name).toBe("Claude Sonnet");
  });
});
