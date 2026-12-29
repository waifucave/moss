import { expect, mock, test } from "bun:test";
import type { DaemonClient } from "../src/main/client";

// Bun shares the first mock's export names across the whole test process.
mock.module("electron", () => ({ app: {}, nativeTheme: {}, dialog: {}, ipcMain: {} }));
const { Editors } = await import("../src/main/editors");

test("a local editor opens in its own document with a shared SDK and bridge", async () => {
  const plugin = {
    pluginId: "maps", name: "Maps", layer: "maps", source: "local", treeHash: "sha256:" + "1".repeat(64),
    assetBase: import.meta.dir, clientEntry: "map.js", capabilities: ["files"], bots: "all", themes: [], locales: [],
    ui: [{ spot: "file.edit", id: "page", title: "Map", component: "Draw", extensions: ["atlas"], makes: "atlas" }],
  };
  const client = { request: async (method: string) => {
    expect(method).toBe("plugin.ui");
    return { plugins: [plugin] };
  } } as unknown as DaemonClient;
  const editors = new Editors({
    client: () => client, token: () => undefined, home: import.meta.dir, assets: import.meta.dir,
    version: "1.0.0", window: () => undefined, pressed: () => false, place: async () => ({}),
  });
  expect(await editors.open({ name: "World.txt" }, "draft", "en")).toBeUndefined();
  const src = await editors.open({ name: "World.atlas" }, "draft", "ja");
  expect(src).toStartWith("moss-editor://");
  const page = await editors.serve(new Request(src!), {}).text();
  const { imports } = JSON.parse(/<script type="importmap">(.+?)<\/script>/.exec(page)![1]!);
  expect(imports["@waifucave/moss-plugin-sdk/ui/bridge"]).toBe("/_moss/sdk-ui.js");
  expect(imports["@waifucave/moss-plugin-sdk/ui"]).toBe(imports["@waifucave/moss-plugin-sdk/ui/bridge"]);
  editors.drop(src!);
  expect(editors.has(src!)).toBe(false);
});
