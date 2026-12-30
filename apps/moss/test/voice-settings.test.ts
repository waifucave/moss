import { expect, test } from "bun:test";
import { voiceSettings } from "../src/shared/voice-settings";

test("Voice shows the active mode's own settings and keeps the declarer's switch reachable when off", () => {
  const plugins = [{ id: "reader" }, { id: "speaker" }, { id: "other" }];
  const mode = { point: "moss.voice.modes", declaredBy: "reader", active: { pluginId: "speaker" } };
  expect(voiceSettings(plugins, [mode])?.id).toBe("speaker");
  expect(voiceSettings(plugins, [{ ...mode, active: undefined }])?.id).toBe("reader");
  expect(voiceSettings(plugins, [{ ...mode, point: "other" }])).toBeUndefined();
});
