import { describe, expect, test } from "bun:test";
import { MOSS_METHODS } from "@waifucave/moss-protocol";
import { SETTINGS_CALLS, settingsParams } from "../src/main/settings-calls";

describe("Settings' own calls", () => {
  test("applying a plugin update or changing its pin needs a press", () => {
    expect(SETTINGS_CALLS["plugin.update"]).toBe("press");
    expect(SETTINGS_CALLS["plugin.pin"]).toBe("press");
    expect(SETTINGS_CALLS["plugin.setPlace"]).toBe("press");
    expect(settingsParams("plugin.update", { id: "maps" })).toEqual({ id: "maps", card: true });
    expect(settingsParams("plugin.update", { list: true, id: "maps" })).toEqual({ list: true });
  });
  test("each is a method the app may call; what only reads is a read, and everything else waits for the person's press", () => {
    for (const [method, kind] of Object.entries(SETTINGS_CALLS)) {
      expect([method, MOSS_METHODS.get(method)?.roles.includes("app")]).toEqual([method, true]);
      expect([method, kind]).toEqual([method, /\.(list|get|choices|icon|mutes|saved|permissions|space|plans|preview|read)$/.test(method) ? "read" : "press"]);
    }
  });

  test("a page never says a level was confirmed, only that the local model here may go before the new one comes; it never sets a key as a plain field, and a removal asks on its card", () => {
    expect(settingsParams("settings.set", { computer: "Studio", id: "computer.level", value: "automatic", confirmed: true })).toEqual({ computer: "Studio", id: "computer.level", value: "automatic" });
    expect(settingsParams("settings.set", { computer: "Studio", id: "model.localFiles", value: "again", confirmed: true })).toEqual({ computer: "Studio", id: "model.localFiles", value: "again", confirmed: true });
    expect(settingsParams("plugin.settings.set", { id: "a", key: "b", value: 1 })).toEqual({ id: "a", key: "b", value: 1, noSecret: true });
    expect(settingsParams("plugin.remove", { id: "a" })).toEqual({ id: "a", card: true });
    expect(settingsParams("plugin.list", null)).toEqual({});
  });
});
