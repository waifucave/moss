import { expect, test } from "bun:test";
import { memoryPluginSettings, PluginSettings } from "../../src/plugin-host/api/settings";

test("a plugin's fields share one manifest walk per view, including every bot's own view", async () => {
  let walks = 0;
  const fields = Object.fromEntries(Array.from({ length: 10 }, (_, i) =>
    [`field${i}`, { type: "string", scope: i < 5 ? "bot" : "account", default: "plain" }]));
  // Reading this nested text counts whole-manifest walks, independent of how fast the machine is.
  let fed = "field2";
  const manifest = { settings: fields, description: { get en() { walks++; return "${setting:" + fed + "}"; } } };
  const settings = new PluginSettings({
    registry: { get: () => ({ manifest }) } as never,
    backend: memoryPluginSettings(),
  });
  const bots = Array.from({ length: 12 }, (_, i) => `bot-${i}`);
  settings.set("sample", "field0", "mine", bots[2]);
  for (const bot of [undefined, ...bots]) {
    const views = await settings.views("sample", bot);
    expect(views).toHaveLength(10);
    expect(views.filter(v => v.asks).map(v => v.key)).toEqual([fed]);
    expect(views[0]!.value).toBe(bot === bots[2] ? "mine" : "plain");
    fed = "field7";
  }
  expect(walks).toBe(13);
});
