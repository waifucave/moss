// A connector the person sets up by hand (GitHub, Google), from a paired phone alone: its steps come with the plugin list, its key goes through the
// settings list into the key store, and it can be switched on. The keys are made up.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
import { setUpList } from "../../src/registry/connector-list";
import { OneDoor } from "../../src/links/one-door";
import { actHere } from "../../src/sessions/kept-there";
import { settingsListMethods } from "../../src/settings-list/rpc";
import { settingsListWiring } from "../../src/settings-list/wiring";

/** Every connector set up by hand, as the list itself has them. */
const BY_HAND = readdirSync(join(import.meta.dir, "../../../../plugins/moss/plugins")).filter((d) => setUpList([{ id: `moss/${d}`, state: "off", enabled: false }]).length > 0);

const PHONE = { kind: "phone", device: "p".repeat(32) } as const;
const AS_PHONE = { caller: { kind: "user", client: "ios", device: PHONE.device }, role: "remote" } as never;
const dirs: string[] = [];
const temp = (name: string) => { const d = mkdtempSync(join(tmpdir(), name)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** One environment with MOSS's own connectors, all off, and what a phone calls there. */
async function environment(name: string) {
  const home = temp("moss-phone-set-up-"), bundled = temp("moss-phone-set-up-tree-"), secrets = new MemorySecretStore();
  mkdirSync(join(bundled, "moss"));
  writeFileSync(join(bundled, "moss", "moss.json"), JSON.stringify({ manifest: 1, id: "moss", name: "MOSS", version: "1.0.0", engines: { moss: "^1.0.0" } }));
  for (const id of ["mac-calendar", ...BY_HAND]) cpSync(join(import.meta.dir, "../../../../plugins/moss/plugins", id), join(bundled, "moss", "plugins", id), { recursive: true, filter: (src) => !src.includes("node_modules") });
  const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, bundledDirs: [bundled] });
  const methods = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home, secrets, self: () => name });
  const fields = new PluginSettings({ registry: opened.registry, backend: filePluginSettings(home), secrets });
  const wire = settingsListWiring({
    home, node: () => ({ registry: new FakeComputerRegistry({ clock: new FakeClock(), self: { name, device: "a".repeat(32) } }) }), now: Date.now, log() {}, emit() {},
    plugins: () => opened.registry.list(), toolRows: () => [], appearance: () => [], attach: () => undefined, setAttach: async () => {},
    dispatch: async (method: string, params: unknown) => {
      if (method === "ui.settings") return { picks: [], lists: [], appearance: "system" };
      const p = params as { id: string; key: string; value: unknown; bot?: string };
      if (method === "plugin.settings.get") return { settings: await fields.views(p.id, p.bot) };
      if (method === "plugin.settings.set") return fields.setByUser(p.id, p.key, p.value, p.bot);
      return methods[method] === undefined ? {} : methods[method]!(params, AS_PHONE);
    },
  } as unknown as Parameters<typeof settingsListWiring>[0]);
  await opened.folders.scan();
  return { opened, methods, wire, secrets };
}

test("a connector set up by hand is filled in on the phone while it is off, its key never read back, and then goes on", async () => {
  const { opened, methods, wire } = await environment("Studio");
  try {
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
    // Every other one the same way: what it declares as required is there while it is off, plain fields too, and with that filled in it goes on.
    expect(BY_HAND).toEqual(expect.arrayContaining(["canva", "github", "google", "google-cloud", "meta", "render", "slack"]));
    for (const id of BY_HAND.filter((d) => d !== "github").map((d) => `moss/${d}`)) {
      const record = opened.registry.get(id)!, declared = Object.entries((record.manifest?.settings ?? {}) as Record<string, { type: string; required?: boolean }>);
      const signsIn = Object.values((record.manifest?.contributes as { mcpServers: Record<string, { oauth?: unknown }> }).mcpServers).some((x) => x.oauth !== undefined);
      expect([id, (await row(id))?.setUp?.signIn]).toEqual([id, signsIn ? true : undefined]);
      const listed = (await wire.list.list(PHONE))[0]!.entries.filter((e) => e.section === `plugin:${id}`);
      expect(listed.map((e) => [e.id, e.kind, e.change])).toEqual(declared.map(([k, f]) => [`plugin:${id}.${k}`, f.type === "secret" ? "secret" : "text", "yes"]));
      for (const [k, f] of declared.filter(([, f]) => f.required === true)) {
        const made = `made-up-${k}`, secret = f.type === "secret";
        const { entry } = await wire.list.set(PHONE, { computer: "Studio", id: `plugin:${id}.${k}`, value: made, ...(secret ? { secretOnly: true } : {}) });
        // A plain field shows what is kept, a key never.
        expect([entry.value, entry.set]).toEqual(secret ? [undefined, true] : [made, undefined]);
      }
      await methods["plugin.setEnabled"]!({ id, enabled: true }, AS_PHONE);
      expect([id, opened.registry.get(id)?.enabled]).toEqual([id, true]);
    }

    // A key goes into a key's field and nowhere else.
    await expect(wire.list.set(PHONE, { computer: "Studio", id: "plugin:moss/google.appId", value: key, secretOnly: true })).rejects.toThrow("Choose a secret field");
  } finally {
    wire.stop();
    opened.close();
  }
}, 60_000);

test("a connector of another environment is set up there from a phone linked to this one", async () => {
  const studio = await environment("Studio"), laptop = await environment("Laptop");
  try {
    const there = { ...laptop.methods, ...settingsListMethods(() => laptop.wire.list, { path: join(temp("moss-phone-set-up-path-"), "settings.json") }) };
    let level = "ask";
    const door = new OneDoor({ there: () => ({ others: () => ["Laptop"], linked: () => true, acts: () => undefined, settled: async () => {},
      act: (_computer: string, act: unknown) => actHere({ host: { get: () => undefined, keptHere: () => false }, method: (name) => there[name], self: () => ({ name: "Laptop", level }), record: () => ({ kind: "phone" }) as never }, act, "s".repeat(32)),
    }) as never });
    const press = <T>(method: string, params: Record<string, unknown>) => door.through(method, params, { kind: "user", client: "ios", device: PHONE.device } as never, () => studio.methods[method]!(params, AS_PHONE)) as Promise<T>;
    type List = { computer?: string; plugins: PluginSummary[] };
    const github = (l: List) => l.plugins.find((p) => p.id === "moss/github")!;

    // It says whose list it is where one was asked for by name.
    const listed = await press<List>("plugin.list", { computer: "Laptop" });
    expect([listed.computer, github(listed).setUp?.connector]).toEqual(["Laptop", "github"]);
    expect([(await press<List>("plugin.list", {})).computer, (await press<List>("plugin.list", { computer: "Studio" })).computer]).toEqual([undefined, "Studio"]);
    await expect(press("plugin.list", { computer: "Attic" })).rejects.toThrow("There's no environment called Attic among yours.");

    const turnOn = () => press("plugin.setEnabled", { id: "moss/github", enabled: true, computer: "Laptop" });
    await expect(turnOn()).rejects.toThrow("Fill in Token first");
    const key = `made-up-${crypto.randomUUID()}`;
    const saved = await press<{ entry: { set?: boolean } }>("settings.set", { computer: "Laptop", id: "plugin:moss/github.token", value: key, secretOnly: true });
    expect([saved.entry.set, JSON.stringify(saved).includes(key)]).toEqual([true, false]);
    level = "read-only";
    await expect(turnOn()).rejects.toThrow("Laptop is set to read only");
    level = "ask";
    await turnOn();
    // The key and the switch are the Laptop's: here nothing was entered.
    const kept = async (e: typeof studio) => (await e.secrets.list({ kind: "plugin", pluginId: "moss/github" })).length;
    expect([laptop.opened.registry.get("moss/github")?.enabled, await kept(laptop), studio.opened.registry.get("moss/github")?.enabled, await kept(studio)]).toEqual([true, 1, false, 0]);
  } finally {
    for (const e of [studio, laptop]) { e.wire.stop(); e.opened.close(); }
  }
}, 60_000);
