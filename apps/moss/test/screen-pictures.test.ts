// The picture of MOSS's Screen card (scripts/render.ts with MOSS_RENDER_SCENES=settings-screen): one scene, on the Settings page, run in light and
// dark at the usual and the narrow size like the others, named for what it shows, and left out of the README's.
import { describe, expect, mock, test } from "bun:test";

mock.module("electron", () => ({ app: {}, nativeTheme: {} }));
const { SCENES, sceneFile, scenesFor } = await import("../src/main/test-runs");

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
