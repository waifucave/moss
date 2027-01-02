// The bundled plugins the registry loads: a private copy of verified bytes (#259's rule), and the dev stage built from
// the repository's plugins/. The last test is the milestone's check on this computer: every bundled plugin with Bun host
// code starts through the plugin host. Temp homes, the fake approval broker, an in-memory secret store; no window.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { NOT_AVAILABLE_YET, PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { measureBundledTree } from "../../bundled-plugins-dir";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { grantsInForce } from "../../contracts/plugin-registry";
import { notYetReason } from "../../contracts/plugin-registry-rules";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { startPluginHost } from "../../plugin-host/daemon-host";
import { uiPluginViews } from "../../plugin-host/ui";
import { realPathSync } from "../../real-path";
import { BundledStageStopped, buildDevBundledPlugins, devBundledSource, stageBundledPlugins, stageBundledPluginsAsync, stagedBundledDir, stageWriteWidth } from "../bundled-stage";
import { openPluginRegistry } from "../open";

const REPO_PLUGINS = join(import.meta.dir, "..", "..", "..", "..", "..", "plugins");

describe("stageBundledPlugins", () => {
  test("copies each plugin whose files all verify; one with a changed or extra file is left out whole", () => {
    const home = mkdtempSync(join(tmpdir(), "moss-b2-stage-"));
    const root = join(home, "resources", "plugins");
    for (const id of ["good", "edited", "extra"]) {
      mkdirSync(join(root, id, "data"), { recursive: true });
      writeFileSync(join(root, id, "moss.json"), JSON.stringify({ id }));
      writeFileSync(join(root, id, "data", "a.txt"), `${id}'s data`);
    }
    const manifest = measureBundledTree(root);
    writeFileSync(join(root, "edited", "data", "a.txt"), "swapped after the build");
    writeFileSync(join(root, "extra", "planted.js"), "x");
    const out = stagedBundledDir(home);
    const r = stageBundledPlugins({ root, manifest, out });
    expect([r.dir, r.staged]).toEqual([out, ["good"]]);
    expect(r.refused.length).toBe(2);
    expect(readFileSync(join(out, "good", "data", "a.txt"), "utf8")).toBe("good's data");
    expect(existsSync(join(out, "edited"))).toBe(false);
    expect(existsSync(join(out, "extra"))).toBe(false);
    // Staged again from a clean tree: the copy is replaced whole.
    expect(stageBundledPlugins({ root, manifest: { files: {} }, out }).dir).toBeUndefined();
    expect(existsSync(out)).toBe(false);
  });
});

describe("staged file modes", () => {
  test.skipIf(process.platform === "win32")("a file executable in the bundled tree is staged 0o700, every other file 0o600, and the staged tree still verifies", () => {
    const home = mkdtempSync(join(tmpdir(), "moss-stage-exec-"));
    const root = join(home, "resources", "plugins");
    const exe = join(root, "voice", "helper", "Echo.app", "Contents", "MacOS");
    mkdirSync(exe, { recursive: true });
    writeFileSync(join(root, "voice", "moss.json"), JSON.stringify({ id: "voice" }));
    writeFileSync(join(exe, "Echo"), "#!/bin/sh\necho hi\n");
    writeFileSync(join(root, "voice", "helper", "Echo.app", "Contents", "Info.plist"), "<plist/>");
    chmodSync(join(exe, "Echo"), 0o755);
    chmodSync(join(root, "voice", "helper", "Echo.app", "Contents", "Info.plist"), 0o644);
    const manifest = measureBundledTree(root);
    const out = stagedBundledDir(home);
    const r = stageBundledPlugins({ root, manifest, out });
    expect(r.staged).toEqual(["voice"]);
    const mode = (rel: string): number => statSync(join(out, ...rel.split("/"))).mode & 0o777;
    expect(mode("voice/helper/Echo.app/Contents/MacOS/Echo")).toBe(0o700);
    expect(mode("voice/helper/Echo.app/Contents/Info.plist")).toBe(0o600);
    expect(mode("voice/moss.json")).toBe(0o600);
    // The same tree measured from the copy is the manifest: the mode is not part of what is verified.
    expect(measureBundledTree(out)).toEqual(manifest);
    expect(stageBundledPlugins({ root: out, manifest, out: join(home, "again") }).staged).toEqual(["voice"]);
  });
});

/** Every file under `dir` as `relative path → [mode, bytes as text]`, sorted. */
function snapshot(dir: string): Record<string, [number, string]> {
  const out: Record<string, [number, string]> = {};
  const walk = (rel: string): void => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const r = rel === "" ? name : `${rel}/${name}`;
      if (statSync(join(dir, r)).isDirectory()) walk(r);
      else out[r] = [statSync(join(dir, r)).mode & 0o777, readFileSync(join(dir, r), "utf8")];
    }
  };
  walk("");
  return out;
}

describe("stageBundledPluginsAsync", () => {
  const fixture = (prefix: string, count = 2) => {
    const home = mkdtempSync(join(tmpdir(), prefix));
    const root = join(home, "resources", "plugins");
    for (const id of ["good", "other"]) {
      mkdirSync(join(root, id, "data"), { recursive: true });
      writeFileSync(join(root, id, "moss.json"), JSON.stringify({ id }));
      for (let i = 0; i < count; i++) writeFileSync(join(root, id, "data", `f${i}.txt`), `${id} ${i}`);
    }
    mkdirSync(join(root, "good", "helper"), { recursive: true });
    writeFileSync(join(root, "good", "helper", "run.sh"), "#!/bin/sh\necho hi\n");
    chmodSync(join(root, "good", "helper", "run.sh"), 0o755);
    return { home, root };
  };

  test("gives the same files, modes, digests and result as the sync stage", async () => {
    const { home, root } = fixture("moss-stage-async-same-");
    const manifest = measureBundledTree(root);
    const a = stageBundledPlugins({ root, manifest, out: join(home, "sync") });
    const b = await stageBundledPluginsAsync({ root, manifest, out: join(home, "async") });
    expect(b.staged).toEqual(a.staged);
    expect(b.refused).toEqual(a.refused);
    expect(snapshot(join(home, "async"))).toEqual(snapshot(join(home, "sync")));
    // The digests are keyed by the real path of each one's own out folder: the same relative files and hashes.
    const rels = (r: typeof a, out: string) => [...r.digests].map(([path, sha]) => [path.slice(realPathSync(out).length + 1).split(sep).join("/"), sha]).sort();
    expect(rels(b, join(home, "async"))).toEqual(rels(a, join(home, "sync")));
    expect(b.digests.size).toBe(Object.keys(manifest.files).length);
    if (process.platform !== "win32") expect(statSync(join(home, "async", "good", "helper", "run.sh")).mode & 0o777).toBe(0o700);
  });

  test("a plugin with a changed byte is refused with the sync stage's text and none of it is copied", async () => {
    const { home, root } = fixture("moss-stage-async-edited-");
    const manifest = measureBundledTree(root);
    writeFileSync(join(root, "other", "data", "f0.txt"), "other X");
    const sync = stageBundledPlugins({ root, manifest, out: join(home, "sync") });
    const out = join(home, "async");
    const lines: string[] = [];
    const r = await stageBundledPluginsAsync({ root, manifest, out, log: (l) => lines.push(l) });
    expect(r.staged).toEqual(["good"]);
    expect(r.refused).toEqual(sync.refused);
    expect(r.refused[0]).toContain("SHA-256 differs");
    expect(lines).toEqual([`bundled plugin refused: ${r.refused[0]}`]);
    expect(existsSync(join(out, "other"))).toBe(false);
    expect(existsSync(join(out, "good", "moss.json"))).toBe(true);
  });

  test("a failure mid-copy leaves no out folder and no tmp folder", async () => {
    const { home, root } = fixture("moss-stage-async-fail-");
    mkdirSync(join(root, "zbad"));
    writeFileSync(join(root, "zbad", "moss.json"), "{}");
    const manifest = measureBundledTree(root);
    writeFileSync(join(root, "zbad", "moss.json"), "[]");
    const out = join(home, "run", "bundled-plugins");
    // "good" and "other" are copied by the time "zbad" is refused; the log line then throws.
    await expect(stageBundledPluginsAsync({ root, manifest, out, log: () => { throw new Error("stop here"); } })).rejects.toThrow("stop here");
    expect(existsSync(out)).toBe(false);
    expect(readdirSync(join(home, "run")).filter((n) => n.includes("tmp"))).toEqual([]);
  });

  test("the engine stopping mid-copy: it ends before its next file, its tmp folder goes, and after it nothing under the home is made or changed", async () => {
    const { home, root } = fixture("moss-stage-async-stop-", 150);
    const manifest = measureBundledTree(root);
    const out = join(home, "run", "bundled-plugins");
    // Stopped at its sixth look (the old copy's removal, its tmp folder, the first file's folder and write, the second
    // file's folder: the copy is under way, on any machine however fast), the second file not written. Where eight files are written
    // at once (Windows), the same place is after the first eight's looks.
    const at = 4 + 2 * stageWriteWidth();
    let looks = 0;
    let wroteBefore = false;
    const tmp = `${out}.tmp-${process.pid}`;
    const staging = stageBundledPluginsAsync({ root, manifest, out, stopping: () => {
      if (++looks === at) wroteBefore = existsSync(tmp) && readdirSync(tmp, { recursive: true }).length > 0;
      return looks >= at;
    } });
    await expect(staging).rejects.toBeInstanceOf(BundledStageStopped);
    expect(wroteBefore).toBe(true);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(tmp)).toBe(false);
    const run = join(home, "run");
    const before = readdirSync(run).sort();
    await Bun.sleep(300);
    expect(readdirSync(run).sort()).toEqual(before);
    // Stopped before it began: nothing is made, not even its folder.
    const fresh = join(home, "fresh", "bundled-plugins");
    await expect(stageBundledPluginsAsync({ root, manifest, out: fresh, stopping: () => true })).rejects.toBeInstanceOf(BundledStageStopped);
    expect(existsSync(join(home, "fresh"))).toBe(false);
  });

  test("the dev stage's build, the engine stopping: before its first build nothing is built and its tmp folder goes; stopped before it began, nothing is made", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-dev-stage-stop-")));
    const sources = join(home, "sources");
    mkdirSync(join(sources, "never-built"), { recursive: true });
    // Its first look passes, so its tmp folder is made; the next, before the first build, stops it.
    let looks = 0;
    await expect(buildDevBundledPlugins({ sources, ids: ["never-built"], mossHome: home, stopping: () => ++looks > 1 })).rejects.toBeInstanceOf(BundledStageStopped);
    expect(looks).toBe(2);
    const run = join(home, "run");
    expect(existsSync(run) ? readdirSync(run) : []).toEqual([]);
    expect(devBundledSource(home)).toBeUndefined();
    // Stopped before it began: not even the run folder is made.
    const fresh = join(home, "fresh");
    mkdirSync(fresh);
    await expect(buildDevBundledPlugins({ sources, ids: ["never-built"], mossHome: fresh, stopping: () => true })).rejects.toBeInstanceOf(BundledStageStopped);
    expect(readdirSync(fresh)).toEqual([]);
  });

  test("the event loop is not held: a setTimeout(0) fires before staging ends", async () => {
    const { home, root } = fixture("moss-stage-async-loop-", 150);
    const manifest = measureBundledTree(root);
    expect(Object.keys(manifest.files).length).toBeGreaterThan(300);
    let fired = false;
    setTimeout(() => { fired = true; }, 0);
    const done = stageBundledPluginsAsync({ root, manifest, out: join(home, "out") });
    // Staging has not finished when the call returns; the timer fires while it is under way.
    const r = await done;
    expect(fired).toBe(true);
    expect(r.staged).toEqual(["good", "other"]);
  });
});

describe("a bundled plugin runs only verified bytes", () => {
  test("every module of its tree is checked at load: a lib rewritten, or a file planted, after staging is refused, and its code never runs (#322's review, S2)", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-b2-verified-"));
    const root = join(home, "resources", "plugins");
    const tree = join(root, "ledger");
    mkdirSync(join(tree, "host"), { recursive: true });
    writeFileSync(join(tree, "moss.json"), JSON.stringify({ manifest: 1, id: "ledger", name: "Ledger", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.js" } }));
    writeFileSync(join(tree, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(tree, "host", "index.js"), `export const total = async () => (await import("./lib.js")).total();\nexport const extra = async () => (await import("./extra.js")).x;\n`);
    writeFileSync(join(tree, "host", "lib.js"), "export const total = () => 42;\n");
    const staged = stageBundledPlugins({ root, manifest: measureBundledTree(root), out: stagedBundledDir(home) });
    expect(staged.staged).toEqual(["ledger"]);
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const secrets = new MemorySecretStore();
    mkdirSync(join(home, "plugins"), { recursive: true });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, bundledDirs: [staged.dir!], settleMs: 50 });
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, bundledDigests: staged.digests });
    const mark = join(home, "tampered-ran");
    const USER = { kind: "user", client: "app" } as const;
    try {
      expect(await ph.host.invoke({ pluginId: "ledger", handler: "total", args: null, caller: USER })).toBe(42);
      // A file planted in the verified copy after staging has no digest: refused.
      writeFileSync(join(stagedBundledDir(home), "ledger", "host", "extra.js"), `require("node:fs").writeFileSync(${JSON.stringify(mark)}, "ran");\nexport const x = 1;\n`);
      const planted = await ph.host.invoke({ pluginId: "ledger", handler: "extra", args: null, caller: USER }).then(() => "ran", (e: Error) => e.message);
      expect(planted).toContain("no verified copy recorded");
      // A lib rewritten after staging: refused at its load, after a restart.
      await ph.host.stop("ledger", "test");
      writeFileSync(join(stagedBundledDir(home), "ledger", "host", "lib.js"), `require("node:fs").writeFileSync(${JSON.stringify(mark)}, "ran");\nexport const total = () => 0;\n`);
      await Promise.race([ph.host.restart("ledger").catch(() => {}), Bun.sleep(10_000)]);
      const rewritten = await ph.host.invoke({ pluginId: "ledger", handler: "total", args: null, caller: USER }).then(() => "ran", (e: Error) => e.message);
      expect(rewritten).toContain("isn't the bundled code MOSS verified");
      expect(existsSync(mark)).toBe(false);
    } finally {
      await ph.close();
      opened.close();
    }
  }, 60_000);
});

describe("the dev stage from the repository's plugins/", () => {
  test("the staged bundled plugins load, the ones for another system and the parked ones stay off, and each one with Bun host code starts through the plugin host", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-b2-devstage-"));
    const built = await buildDevBundledPlugins({ sources: REPO_PLUGINS, ids: ["alpha", "moss"], mossHome: home });
    expect(built.built).toEqual(["alpha", "moss"]);
    const source = devBundledSource(home)!;
    const staged = stageBundledPlugins({ ...source, out: stagedBundledDir(home) });
    expect([staged.staged, staged.refused]).toEqual([["alpha", "moss"], []]);

    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const secrets = new MemorySecretStore();
    mkdirSync(join(home, "plugins"), { recursive: true });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, bundledDirs: [staged.dir!], settleMs: 50 });
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, bundledDigests: staged.digests });
    try {
      const all = opened.registry.list();
      // Bundled plugins need no OK: none is waiting on a card, refused or invalid. One its manifest has off by default
      // (`enabledByDefault: false`, Alpha's extras) is off until the user turns it on.
      // MOSS's plugins this build can't run yet (`availability: not-yet`, the owner's PARKED list) are listed and off.
      const notYet = (p: { manifest?: unknown }) => (p.manifest as { availability?: { status?: string } } | undefined)?.availability?.status === "not-yet";
      expect(all.filter(notYet).map((p) => `${p.id}: ${p.state} (${p.reason ?? ""})`)).toEqual(
        [
          "moss/companion-ios", "moss/companion-web", "moss/model-moss-cloud", "moss/provider-gcp",
          "moss/provider-hetzner", "moss/push", "moss/relay-cloudflare",
        ].map((id) => `${id}: off (${notYetReason(all.find((p) => p.id === id)?.manifest)})`),
      );
      const parked = (e: { pluginId: string }) => all.some((p) => p.id === e.pluginId && notYet(p));
      // None of them offers a server to any session (the bots' tool lists and their instructions come from these), a
      // panel (the browser view's), a trigger type, a companion, a cloud computer provider or a webhook ingress, and
      // none holds a capability in force.
      for (const point of ["mcpServers", "ui", "triggers", "companions", "computerProviders", "webhook.ingress", "relays", "notifiers"]) {
        expect([point, opened.registry.entries(point).filter(parked)]).toEqual([point, []]);
      }
      // The browser is composed now: its panel is offered like any other.
      expect(opened.registry.entries("ui").some((e) => e.pluginId === "moss/browser-view")).toBe(true);
      for (const p of all.filter(notYet)) expect([p.id, grantsInForce(p)]).toEqual([p.id, []]);
      const notLoaded = all.filter((p) => !["running", "waiting"].includes(p.state) && !(p.state === "off" && (p.manifest?.enabledByDefault === false || p.reason?.startsWith("Not for this environment"))) && !notYet(p))
        .map((p) => `${p.id}: ${p.state}${p.reason ? ` (${p.reason})` : ""}`);
      expect(all.find((p) => p.id === "alpha/extras")?.state).toBe("off");
      // OpenSky too, on by default: its Mac half is a part of MOSS Screen, so no app of its own has to be there.
      expect(notLoaded).toEqual([]);
      // Not one of them starts.
      for (const p of all.filter(notYet)) {
        expect([p.id, await ph.host.ensureStarted(p.id).then(() => "started", () => "not started")]).toEqual([p.id, "not started"]);
      }
      const hosted = all.filter((p) => p.manifest?.host !== undefined && (p.manifest.host.runtime ?? "bun") === "bun" && !notYet(p) && !p.reason?.startsWith("Not for this environment"));
      // (Six of MOSS's hosts are parked in this build; the rest start.)
      expect(hosted.length).toBeGreaterThan(5);
      const failed: string[] = [];
      for (const p of hosted) {
        try {
          // One that is off until the person turns it on (a connector with a trigger) starts once it is on.
          if (p.state === "off") await opened.registry.setEnabled(p.id, true);
          await ph.host.ensureStarted(p.id);
        } catch (err) {
          failed.push(`${p.id}: ${(err as Error).message}`);
        }
      }
      // Every other bundled host starts (the web companion, whose host code calls API the plugin API doesn't have yet,
      // is one of the not-yet plugins above).
      expect(failed).toEqual([]);

      // What the app mounts from (plugin.ui): every moss child with UI in the `moss` layer, its files the verified
      // copy's, its module a built .js, its tree hash real.
      const views = uiPluginViews(opened.registry);
      expect(views.length).toBeGreaterThan(10);
      const off = views.filter((v) => !v.assetBase.startsWith(staged.dir!) || (v.clientEntry !== undefined && !v.clientEntry.endsWith(".js"))
        || (v.pluginId.startsWith("moss/") && v.layer !== "moss") || !/^sha256:[0-9a-f]{64}$/.test(v.treeHash)).map((v) => v.pluginId);
      expect(off).toEqual([]);
      expect(views.map((v) => v.pluginId)).toContain("alpha");

      // #322's review, S2: a bundled entry rewritten after staging (run/bundled-plugins/moss/...) is refused at load,
      // and its new code never runs.
      const target = hosted.find((p) => p.id.startsWith("moss/"))!;
      await ph.host.stop(target.id, "test");
      const entry = join(target.folder, target.manifest!.host!.entry);
      const mark = join(home, "tampered-ran");
      writeFileSync(entry, `${readFileSync(entry, "utf8")}\nrequire("node:fs").writeFileSync(${JSON.stringify(mark)}, "ran");\n`);
      const refused = await Promise.race([ph.host.restart(target.id).then(() => "started", (err: unknown) => (err as Error).message), Bun.sleep(20_000).then(() => "timed out")]);
      expect(`${refused} / ${ph.host.status(target.id).reason ?? ""}`).toContain("isn't the bundled code MOSS verified");
      expect(existsSync(mark)).toBe(false);
    } finally {
      await ph.close();
      opened.close();
    }
  }, 180_000);

  test("a bundled plugin with no verified digest recorded doesn't run", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-b2-devstage-"));
    await buildDevBundledPlugins({ sources: REPO_PLUGINS, ids: ["moss"], mossHome: home });
    const staged = stageBundledPlugins({ ...devBundledSource(home)!, out: stagedBundledDir(home) });
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const secrets = new MemorySecretStore();
    mkdirSync(join(home, "plugins"), { recursive: true });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, bundledDirs: [staged.dir!], settleMs: 50 });
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets });
    try {
      // One that runs in this build (not one of MOSS's not-yet plugins, which never start at all).
      const hosted = opened.registry.list().find((p) => p.manifest?.host !== undefined && (p.manifest.host.runtime ?? "bun") === "bun"
        && (p.manifest as { availability?: unknown }).availability === undefined)!;
      const refused = await Promise.race([ph.host.ensureStarted(hosted.id).then(() => "started", (err: unknown) => (err as Error).message), Bun.sleep(20_000).then(() => "timed out")]);
      expect(`${refused} / ${ph.host.status(hosted.id).reason ?? ""}`).toContain("no verified copy recorded");
    } finally {
      await ph.close();
      opened.close();
    }
  }, 180_000);
});
