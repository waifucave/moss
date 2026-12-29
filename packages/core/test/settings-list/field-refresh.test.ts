import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeComputerRegistry } from "../../src/contracts/fakes/computer-registry";
import { settingsListWiring } from "../../src/settings-list/wiring";

test("one plugin changing rereads only its own fields, for every bot and both windows", async () => {
  const home = mkdtempSync(join(tmpdir(), "field-refresh-"));
  const registry = new FakeComputerRegistry({ clock: new FakeClock(), self: { name: "Studio", device: "a".repeat(32) } });
  const plugins = Array.from({ length: 12 }, (_, i) => ({
    id: `test/p${i}`, enabled: true, name: "Sample", manifest: { settings: { name: { type: "string", scope: "bot" } } },
  }));
  const bots = Array.from({ length: 4 }, (_, i) => ({ id: `bot${i}`, name: `Bot ${i}` }));
  const reads: string[] = [];
  let version = 0;
  const wire = settingsListWiring({
    home, node: () => ({ registry }), plugins: () => plugins as never,
    attach: () => undefined, setAttach: async () => {}, emit() {}, now: Date.now, log() {},
    async dispatch(method, params) {
      if (method === "bot.records") return { bots };
      if (method !== "plugin.settings.get") return {};
      const { id, bot } = params as { id: string; bot?: string };
      reads.push(id);
      return { settings: [{ key: "name", type: "string", scope: "bot", value: `${id === "test/p1" ? version : 0}-${bot}` }] };
    },
  });
  const read = () => wire.list.list({ kind: "app" });
  try {
    await read();
    expect(reads.splice(0)).toHaveLength(60);
    for (const type of ["plugin_settings_changed", "plugin_changed"]) {
      version++;
      wire.heard(type, "test/p1");
      for (const [here] of await Promise.all([read(), read()])) {
        expect(here!.entries.find(e => e.id === "bot:bot3.plugin:test/p1.name")?.value).toBe(`${version}-bot3`);
        expect(here!.entries.find(e => e.id === "bot:bot3.plugin:test/p10.name")?.value).toBe("0-bot3");
      }
      expect(reads.splice(0)).toEqual(Array(5).fill("test/p1"));
    }
    plugins.splice(1, 1);
    wire.heard("plugin_removed", "test/p1");
    expect((await read())[0]!.entries.some(e => e.id.includes("plugin:test/p1."))).toBe(false);
    expect(reads).toHaveLength(0);
    wire.heard("plugin_changed");
    await read();
    expect(reads).toHaveLength(55);
  } finally {
    wire.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
