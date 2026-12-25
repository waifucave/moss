// A connector the person sets up by hand (GitHub, Google), from a paired phone alone: its steps come with the plugin list, its key goes through the
// settings list into the key store, and it can be switched on. The keys are made up.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginSummary } from "@waifucave/moss-protocol";
import { FakeApprovalBroker } from "../../src/contracts/fakes/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeComputerRegistry } from "../../src/contracts/fakes/computer-registry";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import { filePluginSettings, PluginSettings } from "../../src/plugin-host/api/settings";
import { openPluginRegistry } from "../../src/registry/open";
import { pluginRegistryMethods } from "../../src/plugin-host/registry-methods";
import { settingsListWiring } from "../../src/settings-list/wiring";

const PHONE = { kind: "phone", device: "p".repeat(32) } as const;
const AS_PHONE = { caller: { kind: "user", client: "ios", device: PHONE.device }, role: "remote" } as never;
const dirs: string[] = [];
const temp = (name: string) => { const d = mkdtempSync(join(tmpdir(), name)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test("GitHub's key is entered on the phone while it is off, never read back, and lets it be switched on", async () => {
  const home = temp("moss-phone-set-up-"), bundled = temp("moss-phone-set-up-tree-"), secrets = new MemorySecretStore();
  mkdirSync(join(bundled, "moss"));
  writeFileSync(join(bundled, "moss", "moss.json"), JSON.stringify({ manifest: 1, id: "moss", name: "MOSS", version: "1.0.0", engines: { moss: "^1.0.0" } }));
  for (const id of ["google", "github", "mac-calendar"]) cpSync(join(import.meta.dir, "../../../../plugins/moss/plugins", id), join(bundled, "moss", "plugins", id), { recursive: true });
  const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, bundledDirs: [bundled] });
  const methods = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home, secrets });
  const fields = new PluginSettings({ registry: opened.registry, backend: filePluginSettings(home), secrets });
  const wire = settingsListWiring({
    home, node: () => ({ registry: new FakeComputerRegistry({ clock: new FakeClock(), self: { name: "Studio", device: "a".repeat(32) } }) }), now: Date.now, log() {}, emit() {},
    plugins: () => opened.registry.list(), toolRows: () => [], appearance: () => [], attach: () => undefined, setAttach: async () => {},
    dispatch: async (method: string, params: unknown) => {
      if (method === "ui.settings") return { picks: [], lists: [], appearance: "system" };
      const p = params as { id: string; key: string; value: unknown; bot?: string };
      if (method === "plugin.settings.get") return { settings: await fields.views(p.id, p.bot) };
      if (method === "plugin.settings.set") return fields.setByUser(p.id, p.key, p.value, p.bot);
      return methods[method] === undefined ? {} : methods[method]!(params, AS_PHONE);
    },
  } as unknown as Parameters<typeof settingsListWiring>[0]);
  try {
    await opened.folders.scan();
    const row = async (id: string) => ((await methods["plugin.list"]!({}, AS_PHONE)) as { plugins: PluginSummary[] }).plugins.find((p) => p.id === id);
    const github = (await row("moss/github"))!;
    expect([github.enabled, github.setUp?.connector, github.setUp?.signIn, github.setUp?.steps[0]?.url?.startsWith("https://github.com/")]).toEqual([false, "github", undefined, true]);
    expect((await row("moss/google"))?.setUp).toMatchObject({ connector: "google", signIn: true });
    const calendar = (await row("moss/mac-calendar"))!;
    expect([calendar.setUp, calendar.macAsks]).toEqual([undefined, process.platform === "darwin" ? true : undefined]);

    const token = async () => (await wire.list.list(PHONE))[0]!.entries.find((e) => e.id === "plugin:moss/github.token");
    expect(await token()).toMatchObject({ kind: "secret", title: "Token", set: false, change: "yes" });
    const turnOn = () => methods["plugin.setEnabled"]!({ id: "moss/github", enabled: true }, AS_PHONE);
    await expect((async () => turnOn())()).rejects.toThrow("Fill in Token first");

    const key = `made-up-${crypto.randomUUID()}`;
    const saved = await wire.list.set(PHONE, { computer: "Studio", id: "plugin:moss/github.token", value: key, secretOnly: true });
    expect(saved.entry).toMatchObject({ set: true });
    expect(JSON.stringify([saved, await wire.list.list(PHONE), await methods["plugin.list"]!({}, AS_PHONE)]).includes(key)).toBe(false);
    await turnOn();
    expect(opened.registry.get("moss/github")?.enabled).toBe(true);

    expect((await wire.list.set(PHONE, { computer: "Studio", id: "plugin:moss/github.token", value: null, secretOnly: true })).entry).toMatchObject({ set: false });
    // A key goes into a key's field and nowhere else.
    await expect(wire.list.set(PHONE, { computer: "Studio", id: "plugin:moss/google.appId", value: key, secretOnly: true })).rejects.toThrow("Choose a secret field");
  } finally {
    wire.stop();
    opened.close();
  }
}, 60_000);
