// What the app's view says of a plugin's page: a module it can load, one MOSS builds first (named once it is built), or one that is neither.
import { expect, test } from "bun:test";
import type { PluginRecord } from "../../contracts/plugin-registry";
import { uiViewOf } from "../ui";

test("a page MOSS builds isn't named until it is built; one that is ready, and one nobody can load, are", () => {
  const view = (entry: string, built = false) => {
    const r = { id: "p", name: "P", folder: "/p", source: "local", enabled: true, state: "running", treeHash: "sha256:1", granted: [], manifest: { client: { entry } } } as unknown as PluginRecord;
    const v = uiViewOf({ entries: () => [] } as never, r, { get: () => (built ? { base: "/b", file: "index.js", sha256: "0".repeat(64) } : undefined) })!;
    return [v.clientEntry, v.clientBuild?.file];
  };
  expect(view("client/index.js")).toEqual(["client/index.js", undefined]);
  expect(view("client/index.tsx")).toEqual([undefined, undefined]);
  expect(view("client/index.tsx", true)).toEqual([undefined, "index.js"]);
  expect(view("client/index.cjs")).toEqual(["client/index.cjs", undefined]);
});
