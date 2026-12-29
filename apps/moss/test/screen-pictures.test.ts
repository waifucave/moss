// The picture of MOSS's Screen card (scripts/render.ts with MOSS_RENDER_SCENES=settings-screen): one scene, on the Settings page, run in light and
// dark at the usual and the narrow size like the others, named for what it shows, and left out of the README's.
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Bun shares the first mock's export names across the whole test process.
mock.module("electron", () => ({ app: {}, nativeTheme: {}, dialog: {}, ipcMain: {} }));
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
    expect(scenes[0]!.run).toContain('[data-item="links.relay"]');
    expect(scenesFor("readme-").some((s) => s.name === "settings-relay")).toBe(false);
    expect(SCENES.filter((s) => s.name === "settings-relay")).toHaveLength(1);
  });

  test("its pictures are named for it, one per theme and size", () => {
    expect(sceneFile("settings-relay", "light", "usual")).toBe("moss-settings-relay-light-usual.png");
    expect(sceneFile("settings-relay", "dark", "usual")).toBe("moss-settings-relay-dark-usual.png");
  });
});

describe("a bot's panel by tabs (its scenes)", () => {
  test("a plain open is the Model tab's picture, the look has a page of its own; a plugin's tab has its own; each drawn with settings-tab-, light and dark, usual and narrow", () => {
    const panel = SCENES.find((s) => s.name === "settings-tab-bot-panel")!;
    expect(panel.go).toMatchObject({ bot: "juniper", botPanel: "juniper" });
    expect((panel.go as { botTab?: string }).botTab).toBeUndefined();
    for (const what of ["\"model\"", "[data-model-picker]", "[data-section=face]", "cl-settings__back"]) expect([what, panel.run!.includes(what)]).toEqual([what, true]);
    const look = SCENES.find((s) => s.name === "settings-tab-bot-look")!;
    expect(look.go).toMatchObject({ bot: "juniper", botPanel: false });
    for (const what of [".conversation__capsule", "[data-bot-look]", "canvas[data-face]", ".bot-look__name", "From the name", "[aria-checked=true]"]) expect([what, look.run!.includes(what)]).toEqual([what, true]);
    const plugin = SCENES.find((s) => s.name === "settings-tab-bot-panel-plugin")!;
    expect(plugin.go).toMatchObject({ bot: "juniper", botPanel: "juniper", botTab: "plugin:moss/voice" });
    for (const what of ["data-group-end", "\"archive\"", ".ma2-switch", ".ma2-row__label"]) expect([what, plugin.run!.includes(what)]).toEqual([what, true]);
    const names = scenesFor("settings-tab-bot-").map((s) => s.name);
    expect(names).toEqual(["settings-tab-bot-panel", "settings-tab-bot-look", "settings-tab-bot-panel-plugin", "settings-tab-bot-panel-long-model", "settings-tab-bot-panel-own", "settings-tab-bot-panel-own-open", "settings-tab-bot-menu"]);
    for (const theme of ["light", "dark"] as const) for (const size of ["usual", "narrow"]) expect(sceneFile("settings-tab-bot-panel-plugin", theme, size)).toBe(`moss-settings-tab-bot-panel-plugin-${theme}-${size}.png`);
  });

  test("the render holds its own theme: a page that reads the person's look doesn't set the dark pass back to light", async () => {
    const { renderTheme } = await import("../src/main/test-runs");
    expect(renderTheme.held).toBeUndefined();
    const main = readFileSync(join(import.meta.dir, "..", "src", "main", "index.ts"), "utf8");
    expect(main).toContain('if (appearanceSeamOn() || (typeof __MOSS_TEST_BUILD__ === "string" && renderTheme.held !== undefined)) return;');
    const runs = readFileSync(join(import.meta.dir, "..", "src", "main", "test-runs.ts"), "utf8");
    expect(runs).toMatch(/renderTheme\.held = theme;\s*nativeTheme\.themeSource = theme;/);
  });
});

test("every picture after a load waits until a frame shows MOSS without its opening page, before the scene's own wait", () => {
  const runs = readFileSync(join(import.meta.dir, "..", "src", "main", "test-runs.ts"), "utf8");
  const go = runs.indexOf("window.__mossTest.go(${JSON.stringify({ calm: true, ...scene.go })})"), left = runs.indexOf("if (!(await opened()))"), taken = runs.indexOf("capturePage()", go);
  expect([go > 0, left > go, taken > left]).toEqual([true, true, true]);
  // Each load of the window says so.
  expect(runs.match(/webContents\.reload\(\);\s*loaded = true;/g)).toHaveLength(runs.match(/webContents\.reload\(\);/g)!.length);
});

describe("a bot panel with a very long model name (its scene)", () => {
  test("drawn in every run and with settings-tab-: Juniper's panel on its Model tab with the long model list, its check naming the three menus, the label and Settings' size", () => {
    const scene = SCENES.find((s) => s.name === "settings-tab-bot-panel-long-model")!;
    expect(scene.models).toBe("long");
    expect(scene.go).toMatchObject({ bot: "juniper", botPanel: "juniper", botTab: "model" });
    for (const what of ["[data-model-picker]", "[data-speed-picker]", "[data-effort-picker]", ".ma2-row__label", "cl-settings__back", "\"model\""]) expect([what, scene.run!.includes(what)]).toEqual([what, true]);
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

test("a run takes several beginnings, parted by commas", () => {
  expect(scenesFor("question-open, long-strip").map((s) => s.name)).toEqual(["long-strip", "long-strip-open", "question-open-later"]);
});
