// What a plugin's manifest declares is there once the registry has read it, for every plugin MOSS ships; and what the manifest's check leaves out of any plugin
// is a line in the engine's log.
import { afterAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { measureBundledTree } from "../../bundled-plugins-dir";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { stageBundledPlugins, stagedBundledDir } from "../bundled-stage";
import { leftOutLine, readPluginFolder } from "../folders";
import { openPluginRegistry } from "../open";

const PLUGINS = resolve(import.meta.dir, "../../../../../plugins"), temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = (name: string): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), name))); temps.push(d); return d; };

/** The names each kind of thing in a manifest's `contributes` goes by. */
const declared = (m: { contributes?: Record<string, unknown> }): string[] => Object.entries(m.contributes ?? {}).flatMap(([kind, v]) => (Array.isArray(v) ? [`${kind} ×${v.length}`] : typeof v === "object" && v !== null ? Object.keys(v).map((k) => `${kind} ${k}`) : []));

test("every plugin MOSS ships keeps all that its manifest declares, each server by name", async () => {
  const lost: string[] = [];
  let servers = 0, plugins = 0;
  for (const top of ["moss", "alpha"]) {
    // (As it ships: without installed packages, whose links no plugin may have.)
    const tree = join(temp("moss-shipped-"), top);
    cpSync(join(PLUGINS, top), tree, { recursive: true, filter: (from) => !/[\\/](node_modules|helper)$/.test(from) });
    const read = await readPluginFolder(tree, { source: "bundled", bundled: true });
    for (const i of read.inputs) {
      plugins++;
      if (i.invalid !== undefined) lost.push(`${i.id}: ${i.invalid}`);
      const own = JSON.parse(readFileSync(join(i.folder!, "moss.json"), "utf8")) as { contributes?: Record<string, unknown> }, left = new Set(declared(i.manifest as never));
      const wanted = declared(own);
      servers += wanted.filter((d) => d.startsWith("mcpServers ")).length;
      const why = (i.issues ?? []).flatMap((f) => leftOutLine(i.id, f) ?? []);
      lost.push(...why, ...wanted.filter((d) => !left.has(d)).map((d) => `${i.id}: ${d}`));
    }
  }
  expect(lost).toEqual([]);
  // (All of them were read: the folders say how many there are.)
  const folders = readdirSync(join(PLUGINS, "moss/plugins")).filter((d) => existsSync(join(PLUGINS, "moss/plugins", d, "moss.json"))).length;
  expect(plugins).toBeGreaterThanOrEqual(folders + 2);
  expect(servers).toBeGreaterThan(8);
}, 120_000);

/** A home with MOSS's own tree of one part that has a server, whose environment names `name`. */
function shipped(src: string, name: string): void {
  const part = join(src, "moss", "plugins", "calendar"), write = (dir: string, m: Record<string, unknown>) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "moss.json"), JSON.stringify({ manifest: 1, version: "1.0.0", engines: { moss: "^1.0.0" }, ...m })); };
  write(join(src, "moss"), { id: "moss", name: "MOSS" });
  write(part, { name: "Calendar", enabledByDefault: false, contributes: { mcpServers: { calendar: { type: "stdio", command: "bun", args: ["${plugin}/server.ts"], env: { [name]: "a-value" } } } } });
  writeFileSync(join(part, "server.ts"), "");
}
async function open(home: string, src: string, secrets: MemorySecretStore, log: string[]) {
  const staged = stageBundledPlugins({ root: src, manifest: measureBundledTree(src), out: stagedBundledDir(home) });
  return openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, bundledDirs: [staged.dir!], settleMs: 50, log: (l) => log.push(l) });
}
const active = (o: Awaited<ReturnType<typeof open>>): string[] => o.registry.entries("mcpServers").filter((e) => e.state === "active").map((e) => e.pluginId);

test("a part that is left out is one line in the log, without a value; one that was connected has its server by itself after the update that mends it", async () => {
  const home = temp("moss-left-out-"), before = temp("moss-left-out-a-"), after = temp("moss-left-out-b-"), secrets = new MemorySecretStore(), log: string[] = [];
  shipped(before, "MOSS_CONNECT_SOCKET");
  shipped(after, "CONNECT_SOCKET");
  const first = await open(home, before, secrets, log);
  await first.registry.setEnabled("moss/calendar", true);
  expect(active(first)).toEqual([]);
  first.close();
  expect(log.filter((l) => l.includes("left out"))).toEqual(["plugins: moss/calendar's mcpServers calendar is left out, its manifest doesn't check: reserved_env at contributes/mcpServers/calendar/env/MOSS_CONNECT_SOCKET"]);
  expect(log.join("\n")).not.toContain("a-value");
  log.length = 0;
  const second = await open(home, after, secrets, log);
  expect([second.registry.get("moss/calendar")?.enabled, active(second)]).toEqual([true, ["moss/calendar"]]);
  expect(log.filter((l) => l.includes("left out"))).toEqual([]);
  second.close();
});

test("a plugin of the person's own is said the same way", async () => {
  const home = temp("moss-left-out-own-"), src = temp("moss-left-out-src-"), log: string[] = [];
  shipped(src, "CONNECT_SOCKET");
  const own = join(home, "plugins", "luna");
  cpSync(join(src, "moss/plugins/calendar"), own, { recursive: true });
  writeFileSync(join(own, "moss.json"), JSON.stringify({ manifest: 1, id: "luna", name: "Luna", version: "1.0.0", engines: { moss: "^1.0.0" }, contributes: { mcpServers: { files: { type: "stdio", command: "bun", args: ["server.ts"], env: { BUN_OPTIONS: "a-value" } } } } }));
  const o = await open(home, src, new MemorySecretStore(), log);
  o.close();
  expect(log.filter((l) => l.includes("left out"))).toEqual(["plugins: luna's mcpServers files is left out, its manifest doesn't check: reserved_env at contributes/mcpServers/files/env/BUN_OPTIONS"]);
  expect(log.join("\n")).not.toContain("a-value");
});
