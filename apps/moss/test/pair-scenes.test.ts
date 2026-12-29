// The pairing scenes (scripts/render.ts with MOSS_RENDER_SCENES=pair-): a world of their own, left out of a run with no prefix.
import { describe, expect, mock, test } from "bun:test";

// Bun shares the first mock's export names across the whole test process.
mock.module("electron", () => ({ app: {}, nativeTheme: {}, dialog: {}, ipcMain: {} }));
const { scenesFor, sceneFile } = await import("../src/main/test-runs");

describe("the pairing scenes", () => {
  test("the pair- prefix draws the Settings and conversation scenes, and an unprefixed run leaves them out", () => {
    const names = scenesFor("pair-").map((s) => s.name);
    expect(names).toEqual(["pair-card-short", "pair-card-long", "pair-settings-line", "pair-chat-start", "pair-chat-words", "pair-paired", "pair-removed"]);
    for (const s of scenesFor("pair-")) expect(s.go).toMatchObject(s.name.startsWith("pair-chat-") ? { bot: "fern" } : { page: "settings" });
    expect(scenesFor(undefined).some((s) => s.name.startsWith("pair-"))).toBe(false);
    expect(scenesFor("readme-").some((s) => s.name.startsWith("pair-"))).toBe(false);
  });
  test("their pictures are named for them", () => {
    expect(sceneFile("pair-card-short", "dark", "usual")).toBe("moss-pair-card-short-dark-usual.png");
  });
});
