// WS-21 (spec §5.2): `moss plugin` = `claude plugin`, over Contract B. Covers the CLI-LAYER
// concerns unique to this file — scope parsing, the door-vs-adapter branch (a fake door stands in
// for the daemon), and the "install from a folder" convenience's daemon-path two-step
// (marketplace.add then install, resolved off the CLI's OWN filesystem read of the folder). The
// underlying Contract B write discipline (installed_plugins.json, enabledPlugins, …) is already
// covered in packages/core's test/plugins/ws21-plugins.test.ts and test/ipc/plugin-rpc.test.ts;
// this file does not re-prove it.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync as realpathJs, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installPlugin } from "@waifucave/moss-core";
import {
  ensurePluginScope,
  pluginManagerOptionsFor,
  pluginTokenIdsFor,
  revokePluginTokenBestEffort,
  runPluginInstallRoute,
  runPluginListRoute,
  runPluginMarketplaceAddRoute,
  runPluginMarketplaceListRoute,
  runPluginMarketplaceRemoveRoute,
  runPluginMarketplaceUpdateRoute,
  runPluginSetEnabledRoute,
  runPluginUninstallRoute,
  renderPluginInstallOutcome,
  renderPluginListOutcome,
  type PluginDoor,
  type PluginRouteDeps,
} from "../src/plugin-cli";

// The native form: a Windows runner's temp folder is spelled with an 8.3 short name (RUNNER~1) that git and the product report in full.
const realpathSync = realpathJs.native;

function writeMarketplace(dir: string, plugins: Array<{ name: string; source: string; version?: string }>): void {
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "m", owner: { name: "t" }, plugins }));
}

describe("ensurePluginScope", () => {
  test("no flag defaults to user", () => { expect(ensurePluginScope(undefined)).toEqual({ kind: "ok", scope: "user" }); });
  test("user/project/local are all accepted", () => {
    expect(ensurePluginScope("user")).toEqual({ kind: "ok", scope: "user" });
    expect(ensurePluginScope("project")).toEqual({ kind: "ok", scope: "project" });
    expect(ensurePluginScope("local")).toEqual({ kind: "ok", scope: "local" });
  });
  test("an unrecognized scope is refused typed", () => {
    expect(ensurePluginScope("nope").kind).toBe("invalid");
  });
});

// R.3 I-2: the no-daemon path writes the LOCAL scope where the run home reads it (`localScopeKeyFor`, a linked
// worktree's own top) — never `repoRootFor`'s main checkout. The project scope is unchanged.
describe("pluginManagerOptionsFor — the local scope's file", () => {
  test("from a linked worktree, local is the worktree's .moss/settings.local.json", () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-i2-repo-")));
    const git = (args: string[], cwd: string) => expect(Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0);
    git(["init", "-q"], repo);
    git(["-c", "user.email=t@t.test", "-c", "user.name=t", "commit", "--allow-empty", "-q", "-m", "i"], repo);
    const wt = join(realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-i2-wt-"))), "wt");
    git(["worktree", "add", "-q", "-b", `i2-${Math.random().toString(16).slice(2)}`, wt], repo);
    const opts = pluginManagerOptionsFor(mkdtempSync(join(tmpdir(), "moss-cli-i2-home-")), wt);
    expect(opts.settingsPathFor("local")).toBe(join(wt, ".moss", "settings.local.json"));
  });

  // R.3 residual (controller ruling): the PROJECT scope is the worktree's own top too (claude's `--scope
  // project` writes at the cwd's git top-level; the run home reads the project tier there). From the main
  // checkout both scopes stay where they were.
  test("R.3 residual: from a linked worktree, project is the worktree's .moss/settings.json; from main, main's", () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-r3p-repo-")));
    const git = (args: string[], cwd: string) => expect(Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0);
    git(["init", "-q"], repo);
    git(["-c", "user.email=t@t.test", "-c", "user.name=t", "commit", "--allow-empty", "-q", "-m", "i"], repo);
    const wt = join(realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-r3p-wt-"))), "wt");
    git(["worktree", "add", "-q", "-b", `r3p-${Math.random().toString(16).slice(2)}`, wt], repo);
    const home = mkdtempSync(join(tmpdir(), "moss-cli-r3p-home-"));
    expect(pluginManagerOptionsFor(home, wt).settingsPathFor("project")).toBe(join(wt, ".moss", "settings.json"));
    expect(pluginManagerOptionsFor(home, repo).settingsPathFor("project")).toBe(join(repo, ".moss", "settings.json"));
    expect(pluginManagerOptionsFor(home, repo).settingsPathFor("local")).toBe(join(repo, ".moss", "settings.local.json"));
  });
});

describe("no-daemon path (the adapter directly)", () => {
  function deps(mossHome: string): PluginRouteDeps {
    return { cwd: process.cwd(), mossHome, door: undefined };
  }

  test("a marketplace install waits for an engine that can show the OK card", async () => {
    const mossHome = mkdtempSync(join(tmpdir(), "moss-plugin-cli-"));
    const mktDir = mkdtempSync(join(tmpdir(), "moss-plugin-cli-mkt-"));
    writeMarketplace(mktDir, [{ name: "p", source: ".", version: "1.0.0" }]);

    const mktOutcome = await runPluginMarketplaceAddRoute(deps(mossHome), mktDir);
    expect(mktOutcome.ok).toBe(true);

    const installOutcome = await runPluginInstallRoute(deps(mossHome), "p@m", "user");
    expect(installOutcome.ok).toBe(false);
    expect(renderPluginInstallOutcome(installOutcome)).toContain("MOSS");

    const listOutcome = await runPluginListRoute(deps(mossHome));
    expect(listOutcome.ok).toBe(true);
    if (listOutcome.ok) {
      expect(listOutcome.plugins).toEqual([]);
    }
  });

  test("a folder install also needs an engine to show its OK card", async () => {
    const mossHome = mkdtempSync(join(tmpdir(), "moss-plugin-cli-"));
    const dir = mkdtempSync(join(tmpdir(), "moss-plugin-cli-folder-"));
    writeMarketplace(dir, [{ name: "solo", source: "." }]);

    const outcome = await runPluginInstallRoute(deps(mossHome), dir, undefined);
    expect(outcome.ok).toBe(false);

    const listOutcome = await runPluginListRoute(deps(mossHome));
    expect(listOutcome.ok && listOutcome.plugins).toEqual([]);
  });

  test("install from a multi-plugin folder is refused, naming the marketplace add fallback", async () => {
    const mossHome = mkdtempSync(join(tmpdir(), "moss-plugin-cli-"));
    const dir = mkdtempSync(join(tmpdir(), "moss-plugin-cli-multi-"));
    writeMarketplace(dir, [{ name: "a", source: "." }, { name: "b", source: "." }]);

    const outcome = await runPluginInstallRoute(deps(mossHome), dir, undefined);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.message).toContain("2 plugin(s)");
  });

  test("enable/disable round trip; uninstall clears the record", async () => {
    const mossHome = mkdtempSync(join(tmpdir(), "moss-plugin-cli-"));
    const mktDir = mkdtempSync(join(tmpdir(), "moss-plugin-cli-mkt2-"));
    writeMarketplace(mktDir, [{ name: "p", source: "." }]);
    await runPluginMarketplaceAddRoute(deps(mossHome), mktDir);
    await installPlugin(pluginManagerOptionsFor(mossHome, undefined), "p@m", "user");
    expect(renderPluginListOutcome(await runPluginListRoute(deps(mossHome)))).toContain("p@m");

    const disableOutcome = await runPluginSetEnabledRoute(deps(mossHome), "p@m", "user", false);
    expect(disableOutcome).toEqual({ ok: true, spec: "p@m", scope: "user", enabled: false });

    const enableOutcome = await runPluginSetEnabledRoute(deps(mossHome), "p@m", "user", true);
    expect(enableOutcome).toEqual({ ok: true, spec: "p@m", scope: "user", enabled: true });

    const uninstallOutcome = await runPluginUninstallRoute(deps(mossHome), "p@m", "user");
    expect(uninstallOutcome).toEqual({ ok: true, spec: "p@m", scope: "user" });
    const listOutcome = await runPluginListRoute(deps(mossHome));
    expect(listOutcome.ok && listOutcome.plugins).toEqual([]);
  });

  test("marketplace remove/list round trip", async () => {
    const mossHome = mkdtempSync(join(tmpdir(), "moss-plugin-cli-"));
    const mktDir = mkdtempSync(join(tmpdir(), "moss-plugin-cli-mkt3-"));
    writeMarketplace(mktDir, [{ name: "p", source: "." }]);
    await runPluginMarketplaceAddRoute(deps(mossHome), mktDir);
    expect((await runPluginMarketplaceListRoute(deps(mossHome))).ok).toBe(true);
    expect(await runPluginMarketplaceUpdateRoute(deps(mossHome))).toEqual({ ok: true });
    const removeOutcome = await runPluginMarketplaceRemoveRoute(deps(mossHome), "m");
    expect(removeOutcome).toEqual({ ok: true, name: "m" });
  });
});

test("remove and update with no marketplace added say so, with and without an engine", async () => {
  const mossHome = mkdtempSync(join(tmpdir(), "moss-plugin-cli-none-"));
  const raw = async () => { throw new Error("ENOENT: no such file or directory, mkdir '/x/plugins/known_marketplaces.json.lock' (code -32603)"); };
  const door = { pluginMarketplaceRemove: raw, pluginMarketplaceUpdate: raw, pluginMarketplaceList: async () => ({ ok: true, marketplaces: [] }) } as unknown as PluginDoor;
  const current = { ...door, pluginMarketplaceUpdate: async () => ({ ok: true as const }) };
  for (const d of [{ cwd: mossHome, mossHome }, { cwd: mossHome, mossHome, door }, { cwd: mossHome, mossHome, door: current }]) {
    expect(await runPluginMarketplaceRemoveRoute(d, "m")).toEqual({ ok: false, message: 'no marketplace is named "m": none is added yet (moss plugin claude marketplace add <source>)' });
    expect(await runPluginMarketplaceUpdateRoute(d)).toEqual({ ok: false, message: "no marketplace is added yet (moss plugin claude marketplace add <source>)" });
  }
});

describe("daemon path (a fake door)", () => {
  function fakeDoor(): PluginDoor & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      async pluginList() { calls.push("list"); return { ok: true, plugins: [] }; },
      async pluginInstall(spec, scope) { calls.push(`install:${spec}:${scope}`); return { ok: true, plugin: { id: spec.split("@")[0]!, installPath: "/tmp/x", scope } }; },
      async pluginUninstall(spec, scope) { calls.push(`uninstall:${spec}:${scope}`); return { ok: true, spec, scope }; },
      async pluginSetEnabled(spec, scope, enabled) { calls.push(`setEnabled:${spec}:${scope}:${enabled}`); return { ok: true, spec, scope, enabled }; },
      async pluginUpdate(spec) { calls.push(`update:${spec}`); return { ok: true, plugin: { id: spec.split("@")[0]!, installPath: "/tmp/x", scope: "user" } }; },
      async pluginMarketplaceAdd(source) { calls.push(`marketplaceAdd:${source}`); return { ok: true, marketplace: { name: "m", source, kind: "directory", path: source } }; },
      async pluginMarketplaceRemove(name) { calls.push(`marketplaceRemove:${name}`); return { ok: true, name }; },
      async pluginMarketplaceList() { calls.push("marketplaceList"); return { ok: true, marketplaces: [{ name: "another", source: "/sample", kind: "directory", path: "/sample" }] }; },
      async pluginMarketplaceUpdate(name) { calls.push(`marketplaceUpdate:${name ?? ""}`); return { ok: true }; },
    };
  }

  test("install <name>@<marketplace> goes straight through the door, no local marketplace read", async () => {
    const door = fakeDoor();
    const outcome = await runPluginInstallRoute({ cwd: process.cwd(), mossHome: "/tmp/unused", door }, "p@m", "user");
    expect(outcome.ok).toBe(true);
    expect(door.calls).toEqual(["install:p@m:user"]);
  });

  test("install from a bare folder resolves the plugin name LOCALLY, then calls marketplaceAdd + install on the door", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-plugin-cli-door-folder-"));
    writeMarketplace(dir, [{ name: "solo", source: "." }]);
    const door = fakeDoor();
    const outcome = await runPluginInstallRoute({ cwd: process.cwd(), mossHome: "/tmp/unused", door }, dir, "project", "/some/project");
    expect(outcome.ok).toBe(true);
    expect(door.calls).toEqual([`marketplaceAdd:${dir}`, "install:solo@m:project"]);
  });

  test("enable/disable/uninstall/update/marketplace.* all route through the door", async () => {
    const door = fakeDoor();
    const deps = { cwd: process.cwd(), mossHome: "/tmp/unused", door };
    await runPluginSetEnabledRoute(deps, "p@m", "user", true);
    await runPluginSetEnabledRoute(deps, "p@m", "user", false);
    await runPluginUninstallRoute(deps, "p@m", "user");
    await runPluginMarketplaceRemoveRoute(deps, "m");
    await runPluginMarketplaceListRoute(deps);
    await runPluginMarketplaceUpdateRoute(deps);
    expect(door.calls).toEqual([
      "setEnabled:p@m:user:true",
      "setEnabled:p@m:user:false",
      "uninstall:p@m:user",
      "marketplaceRemove:m",
      "marketplaceList",
      "marketplaceList",
      "marketplaceUpdate:",
    ]);
  });
});

// Phase 4b Task 2 (kept, unchanged): disable/remove's best-effort daemon-side token revoke.
describe("revokePluginTokenBestEffort", () => {
  test("a successful revoke resolves ok:true with no note", async () => {
    const calls: string[] = [];
    const result = await revokePluginTokenBestEffort(async (pluginId) => { calls.push(pluginId); }, "demo");
    expect(result).toEqual({ ok: true });
    expect(calls).toEqual(["demo"]);
  });

  test("a rejected revoke (daemon down, timeout, etc.) is tolerated: ok:false with a note, never throws", async () => {
    const result = await revokePluginTokenBestEffort(async () => { throw new Error("connect ECONNREFUSED"); }, "demo");
    expect(result.ok).toBe(false);
    expect(result.note).toContain("connect ECONNREFUSED");
  });
  // WS-24: a Tier-2 plugin's token is minted under its spec now; a pre-WS-24 daemon minted it under the
  // bare name — disable/uninstall revoke both.
  test("pluginTokenIdsFor: the spec, then the bare name an older daemon keyed it by", () => {
    expect(pluginTokenIdsFor("demo@moss-examples")).toEqual(["demo@moss-examples", "demo"]);
    expect(pluginTokenIdsFor("demo")).toEqual(["demo"]);
  });
});
