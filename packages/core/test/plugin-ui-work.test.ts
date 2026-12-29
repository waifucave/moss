import { expect, test } from "bun:test";
import type { PluginRecord, PluginRegistry } from "../src/contracts/plugin-registry";
import { uiPluginViews, uiViewOf } from "../src/plugin-host/ui";

test("the first picture reads each registry list once, preserving each plugin's entries and their order", () => {
  const records = Array.from({ length: 60 }, (_, i) => ({
    id: `part-${i}`, name: `Part ${i}`, enabled: true, state: i % 2 ? "running" : "waiting",
    treeHash: "sha256:x", source: "local", granted: [], folder: `/p/part-${i}`, manifest: {},
  })) as unknown as PluginRecord[];
  let points = 0, entries = 0, copied = 0;
  const registry = {
    list: () => records,
    points() {
      points++;
      return [{ name: "words", declaredBy: { pluginId: "spell" }, active: true,
        decl: { files: { list: { kinds: [{ ext: [".json"], type: "json" }] } } } }];
    },
    entries(point: string) {
      entries++;
      const all = records.flatMap(({ id }) => ["first", "off", "last"].map(key => ({
        pluginId: id, state: key === "off" ? "off" : "active",
        value: { id: key, name: id, file: `${id}/${key}.json`, lang: key, list: `${id}/${key}/words.json`, point },
      })));
      copied += all.length;
      return all;
    },
  } as unknown as PluginRegistry;
  const expected = records.map(r => {
    const view = uiViewOf(registry, r);
    if (!view) throw new Error(`Missing view for ${r.id}`);
    return view;
  });
  points = entries = copied = 0;
  const views = uiPluginViews(registry);
  expect(views).toEqual(expected);
  expect(views[0]!.dataFiles?.map(f => f.folder)).toEqual(["part-0/first", "part-0/last"]);
  expect({ points, entries, copied }).toEqual({ points: 1, entries: 5, copied: 900 });
  records[0]!.enabled = false;
  expect(uiPluginViews(registry)).toEqual(expected.slice(1));
});
