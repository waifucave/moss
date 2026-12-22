import { expect, test } from "bun:test";
import { pluginEndOf, recordPluginEnds } from "./plugin-ends";

test("a removal and a whole-plugin switch-off end a plugin; a part switch-off and a switch-on do not", () => {
  expect(pluginEndOf("plugin.remove", { id: "a" })).toBe("a");
  expect(pluginEndOf("plugin.setEnabled", { id: "a", enabled: false })).toBe("a");
  expect(pluginEndOf("plugin.setEnabled", { id: "a", enabled: false, part: "app" })).toBeUndefined();
  expect(pluginEndOf("plugin.setEnabled", { id: "a", enabled: true })).toBeUndefined();
  expect(pluginEndOf("plugin.get", { id: "a" })).toBeUndefined();
});

test("an end is recorded when the request resolves, with the log length from before it; a refused one is not", async () => {
  let len = 10;
  const proto = { request: async (_m: string, p?: unknown) => { len = 99; if ((p as { id: string }).id === "bad") throw new Error("refused"); return { ok: true }; } } as { request: (this: unknown, method: string, params?: unknown) => unknown };
  const into: { id: string; at: number; log: string }[] = [];
  recordPluginEnds(proto as never, () => ({ log: "l", length: len }), into);
  await proto.request("plugin.remove", { id: "good" });
  await expect(Promise.resolve(proto.request("plugin.remove", { id: "bad" }))).rejects.toThrow("refused");
  await Promise.resolve();
  expect(into).toEqual([{ id: "good", at: 10, log: "l" }]);
});
