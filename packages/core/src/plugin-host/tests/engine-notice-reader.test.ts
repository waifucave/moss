import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalogPointDecl } from "@waifucave/moss-plugin-sdk";
import { FakePluginRegistry } from "../../contracts/fakes/plugin-registry";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { noticeLineEntry } from "../../engine-notices/island";
import { EngineNoticeStore } from "../../engine-notices/store";
import { startPluginHost } from "../daemon-host";

test("new engine notices reach the current island line declarer after a change of provider", async () => {
  const home = mkdtempSync(join(tmpdir(), "moss-notice-reader-"));
  const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] });
  const notices = new EngineNoticeStore({ home, minIntervalMs: 0 });
  let active = "first";
  registry.points = () => ["first", "second"].map(pluginId => ({
    name: "island.line", shape: "list" as const, declaredBy: { pluginId, ref: "ui/0" }, spot: false, active: active === pluginId,
  }));
  const heard: unknown[] = [];
  const host = await startPluginHost({
    home, computer: "Studio", registry, secrets: new MemorySecretStore(),
    coreEntries: [noticeLineEntry({ list: () => notices.list().notices, watch: fn => notices.watch(fn) })],
    emit: e => { if (e.type === "plugin_point_changed" && e.point === "island.line") heard.push(e.pluginId); },
  });
  try {
    notices.add({ kind: "two-relays", text: "Two relays are on." });
    expect(heard).toEqual(["first"]);
    active = "second";
    notices.add({ kind: "bots-stay", text: "Bots stay here." });
    expect(heard).toEqual(["first", "second"]);
  } finally {
    await host.close();
    notices.close();
    rmSync(home, { recursive: true, force: true });
  }
});
