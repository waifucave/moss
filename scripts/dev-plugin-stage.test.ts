// scripts/dev-plugin-stage.ts: a run from source stages each plugin's pinned fetches as a release does, from a cache of checked
// downloads, and hands the folders to the build as `staged`. Nothing here touches the network: the download is a stand-in.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devBundledBuildSource, fetchInPlace, stageDevPluginFetches } from "./dev-plugin-stage";

const root = mkdtempSync(join(tmpdir(), "moss-dev-stage-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BYTES = Buffer.from("a pinned program\n");
const SHA = createHash("sha256").update(BYTES).digest("hex");
const URL_ = "https://example.invalid/tool";

function sources(): string {
  const s = join(root, `plugins-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(s, "withbuild"), { recursive: true });
  writeFileSync(join(s, "withbuild", "moss.json"), "{}");
  writeFileSync(join(s, "withbuild", "moss.build.json"), JSON.stringify({ build: 1, fetch: { all: [{ url: URL_, sha256: SHA, into: "bin/tool", format: "file", name: "tool" }] } }));
  mkdirSync(join(s, "plain"), { recursive: true });
  writeFileSync(join(s, "plain", "moss.json"), "{}");
  return s;
}

function counting(): { get: typeof fetch; calls: () => number } {
  let n = 0;
  const get = (async () => {
    n++;
    return new Response(BYTES);
  }) as unknown as typeof fetch;
  return { get, calls: () => n };
}

describe("the dev stage of the plugins' pinned fetches", () => {
  test("stages a plugin's fetch where a release puts it and names it as staged; a plugin without a build file has none", async () => {
    const s = sources();
    const cache = join(root, "cache-1");
    const g = counting();
    const r = await stageDevPluginFetches({ sources: s, target: "darwin-arm64", cacheDir: cache, get: g.get });
    expect(r.staged).toEqual({ withbuild: [{ folder: "bin/tool", kind: "fetch" }] });
    expect(readFileSync(join(s, "withbuild", "bin", "tool", "tool"))).toEqual(BYTES);
    expect(fetchInPlace(join(s, "withbuild", "bin", "tool"), { url: URL_, sha256: SHA })).toBe(true);
    expect(r.downloaded).toEqual([{ url: URL_, bytes: BYTES.length }]);
    expect(existsSync(join(cache, SHA))).toBe(true);
    expect(g.calls()).toBe(1);
  });

  test("a folder already holding the fetch is left as it is; a missing one comes from the cache, not the network", async () => {
    const s = sources();
    const cache = join(root, "cache-2");
    const g = counting();
    await stageDevPluginFetches({ sources: s, target: "darwin-arm64", cacheDir: cache, get: g.get });
    const again = await stageDevPluginFetches({ sources: s, target: "darwin-arm64", cacheDir: cache, get: g.get });
    expect(again).toMatchObject({ inPlace: 1, fromCache: 0, downloaded: [] });
    rmSync(join(s, "withbuild", "bin"), { recursive: true });
    const fromCache = await stageDevPluginFetches({ sources: s, target: "darwin-arm64", cacheDir: cache, get: g.get });
    expect(fromCache).toMatchObject({ inPlace: 0, fromCache: 1, downloaded: [] });
    expect(g.calls()).toBe(1);
  });

  test("bytes that don't match the pinned SHA-256 are refused, and nothing is staged", async () => {
    const s = sources();
    const bad = (async () => new Response("something else")) as unknown as typeof fetch;
    await expect(stageDevPluginFetches({ sources: s, target: "darwin-arm64", cacheDir: join(root, "cache-3"), get: bad, sleep: async () => {} })).rejects.toThrow("SHA-256");
    expect(existsSync(join(s, "withbuild", "bin", "tool"))).toBe(false);
  });

  test("a download that doesn't arrive (offline) leaves that folder out, says so, and the run goes on", async () => {
    const s = sources();
    const offline = (async () => { throw new Error("connect ECONNREFUSED"); }) as unknown as typeof fetch;
    const r = await stageDevPluginFetches({ sources: s, target: "darwin-arm64", cacheDir: join(root, "cache-4"), get: offline, sleep: async () => {} });
    expect(r.staged).toEqual({});
    expect(r.notMade).toHaveLength(1);
    expect(r.notMade[0]).toStartWith("withbuild: bin/tool (couldn't download it: ");
    expect(r.notMade[0]).toEndWith("the plugin runs without it");
  });

  // A helper app a child plugin declares (OpenSky's shape: `plugins/<child>/` under the top plugin), built by its declared
  // command in its folder and signed by the caller under its manifest's identifier, staged as a `build` folder.
  const HELPER_ID = "com.example.tool.helper";
  const HELPER_APP = "helper/Tool Helper.app";
  function helperSources(bin: string = HELPER_APP, identifier: string | null = HELPER_ID): { s: string; app: string } {
    const s = join(root, `plugins-helper-${Math.random().toString(36).slice(2)}`);
    const child = join(s, "moss", "plugins", "child");
    mkdirSync(child, { recursive: true });
    writeFileSync(join(s, "moss", "moss.json"), "{}");
    writeFileSync(join(child, "moss.json"), JSON.stringify({ helper: { bin: { "darwin-arm64": bin }, ...(identifier !== null ? { identifier: { "darwin-arm64": identifier } } : {}) } }));
    writeFileSync(join(child, "moss.build.json"), JSON.stringify({ build: 1, helper: { "darwin-arm64": { command: ["bun", "scripts/build-helper.ts"], app: HELPER_APP } } }));
    return { s, app: join(child, ...HELPER_APP.split("/")) };
  }
  const makeApp = (cwd: string): void => {
    const app = join(cwd, ...HELPER_APP.split("/"));
    mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(app, "Contents", "Info.plist"), "<plist/>\n");
    writeFileSync(join(app, "Contents", "MacOS", "tool"), "the helper\n");
  };

  test("a plugin's helper is built by its declared command, signed under its identifier, and named as a staged build folder", async () => {
    const { s, app } = helperSources();
    const commands: string[][] = [];
    const signed: [string, string][] = [];
    const r = await stageDevPluginFetches({
      sources: s, target: "darwin-arm64", cacheDir: join(root, "cache-helper-1"),
      run: (command, cwd) => { commands.push([...command]); makeApp(cwd); },
      signHelper: (a, identifier) => { signed.push([a, identifier]); },
    });
    expect(commands).toEqual([["bun", "scripts/build-helper.ts"]]);
    expect(signed).toEqual([[app, HELPER_ID]]);
    expect(r.staged).toEqual({ moss: [{ folder: `plugins/child/${HELPER_APP}`, kind: "build" }] });
    expect(r.notMade).toEqual([]);
    expect(existsSync(join(app, "Contents", "Info.plist"))).toBe(true);
  });

  test("a helper that can't be built leaves the folder out (nothing partial left), says so, and no signing is attempted", async () => {
    const { s, app } = helperSources();
    let signs = 0;
    const r = await stageDevPluginFetches({
      sources: s, target: "darwin-arm64", cacheDir: join(root, "cache-helper-2"),
      run: (_command, cwd) => { makeApp(cwd); throw new Error("swiftc failed (1)"); },
      signHelper: () => { signs++; },
    });
    expect(r.staged).toEqual({});
    expect(signs).toBe(0);
    expect(existsSync(app)).toBe(false);
    expect(r.notMade).toEqual([`moss: plugins/child/${HELPER_APP} (couldn't build it: swiftc failed (1)); the plugin runs without it`]);
  });

  test("a helper build that makes no app is left out the same way", async () => {
    const { s } = helperSources();
    const r = await stageDevPluginFetches({
      sources: s, target: "darwin-arm64", cacheDir: join(root, "cache-helper-3"),
      run: () => {},
    });
    expect(r.staged).toEqual({});
    expect(r.notMade).toHaveLength(1);
    expect(r.notMade[0]).toContain("the helper build made no app");
    expect(r.notMade[0]).toEndWith("the plugin runs without it");
  });

  test("a helper for another target isn't built here, and a manifest that disagrees with the build file (or names no identifier) is refused", async () => {
    const { s } = helperSources();
    let runs = 0;
    const other = await stageDevPluginFetches({ sources: s, target: "linux-x64", cacheDir: join(root, "cache-helper-4"), run: () => { runs++; } });
    expect(other.staged).toEqual({});
    expect(other.notMade).toEqual([]);
    expect(runs).toBe(0);
    const wrongBin = helperSources("helper/Other.app");
    await expect(stageDevPluginFetches({ sources: wrongBin.s, target: "darwin-arm64", cacheDir: join(root, "cache-helper-5"), run: (_c, cwd) => makeApp(cwd) })).rejects.toThrow("helper.bin names helper/Other.app");
    const noId = helperSources(HELPER_APP, null);
    await expect(stageDevPluginFetches({ sources: noId.s, target: "darwin-arm64", cacheDir: join(root, "cache-helper-6"), run: (_c, cwd) => makeApp(cwd) })).rejects.toThrow("names its bundle identifier");
  });

  // A program of the plugin's own (the Mac's voice): one Swift file, compiled where its host half looks for it.
  test("a plugin's program is compiled by the release's command where its host half runs it, once per change of its source", async () => {
    const s = join(root, "plugins-program");
    const child = join(s, "moss", "plugins", "voice");
    mkdirSync(join(child, "mac"), { recursive: true });
    writeFileSync(join(s, "moss", "moss.json"), "{}");
    writeFileSync(join(child, "moss.json"), "{}");
    writeFileSync(join(child, "mac", "main.swift"), "one");
    writeFileSync(join(child, "moss.build.json"), JSON.stringify({ build: 1, program: { "darwin-arm64": [{ source: "mac/main.swift", out: "bin/voice" }] } }));
    const built: string[] = [];
    const run = (command: readonly string[], cwd: string): void => {
      expect([command.slice(0, 2), cwd]).toEqual([["xcrun", "swiftc"], child]);
      const text = readFileSync(join(cwd, command.at(-1)!), "utf8");
      built.push(text);
      if (text === "broken") throw new Error("it doesn't compile");
      writeFileSync(command[command.indexOf("-o") + 1]!, `program of ${text}`);
    };
    const stage = () => stageDevPluginFetches({ sources: s, target: "darwin-arm64", cacheDir: join(root, "cache-program"), run });
    const program = join(child, "bin", "voice");
    expect((await stage()).staged).toEqual({ moss: [{ folder: "plugins/voice/bin", kind: "build" }] });
    expect([readFileSync(program, "utf8"), statSync(program).mode & 0o777]).toEqual(["program of one", 0o755]);
    // Again, and in a tree that hasn't got it: from the cache.
    rmSync(join(child, "bin"), { recursive: true });
    expect((await stage()).staged).toEqual({ moss: [{ folder: "plugins/voice/bin", kind: "build" }] });
    expect([readFileSync(program, "utf8"), built]).toEqual(["program of one", ["one"]]);
    writeFileSync(join(child, "mac", "main.swift"), "two");
    await stage();
    expect([readFileSync(program, "utf8"), built]).toEqual(["program of two", ["one", "two"]]);
    // One that can't be built is left out and said; no older one stays.
    writeFileSync(join(child, "mac", "main.swift"), "broken");
    const r = await stage();
    expect([r.staged, r.notMade]).toEqual([{}, ["moss: plugins/voice/bin/voice (couldn't build it: it doesn't compile); the plugin runs without it"]]);
    expect(existsSync(program)).toBe(false);
  });

  test("a program pinned to a CI build is fetched once, as a release's dry run fetches it; one that can't be is left out and says why", async () => {
    const s = sources(), dir = join(root, `artifact-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir);
    writeFileSync(join(dir, "draw-cli"), BYTES);
    expect(Bun.spawnSync(["zip", "-q", join(dir, "a.zip"), "draw-cli"], { cwd: dir }).exitCode).toBe(0);
    const pin = (run: number) => writeFileSync(join(s, "withbuild", "moss.build.json"), JSON.stringify({ build: 1, fetch: { "darwin-arm64": [{ source: "ci-artifact", workflow: "craft-build.yml", run, artifact: "craft-draw", files: { "draw-cli": SHA }, into: "editors/draw-cli", executables: { "draw-cli": { entitlements: [] } } }] } }));
    let asked = 0;
    const stage = (gone = false) => stageDevPluginFetches({ sources: s, target: "darwin-arm64", cacheDir: join(root, "cache-ci"), ci: async () => {
      asked++;
      if (gone) throw new Error("the artifact is gone");
      return { workflowPath: ".github/workflows/craft-build.yml", zip: async () => readFileSync(join(dir, "a.zip")) };
    } });
    pin(1);
    const staged = { withbuild: [{ folder: "editors/draw-cli", kind: "fetch" }] };
    expect((await stage()).staged).toEqual(staged as never);
    expect(statSync(join(s, "withbuild", "editors", "draw-cli", "draw-cli")).mode & 0o777).toBe(0o755);
    expect([(await stage()).inPlace, asked]).toEqual([1, 1]);
    pin(2);
    const r = await stage(true);
    expect([r.staged, r.notMade]).toEqual([{}, ["withbuild: editors/draw-cli (couldn't fetch the CI build it is pinned to: the artifact is gone); the plugin runs without it"]]);
  });

  test("the build is handed the staged folders (`staged`), on the checkout's own core", () => {
    const src = devBundledBuildSource({ root: "/r", mossHome: "/h", staged: { withbuild: [{ folder: "bin/tool", kind: "fetch" }] } });
    expect(src).toContain(JSON.stringify("/r/packages/core/src/registry/bundled-stage.ts"));
    expect(src).toContain(`staged: ${JSON.stringify({ withbuild: [{ folder: "bin/tool", kind: "fetch" }] })}`);
    expect(src).toContain(`mossHome: ${JSON.stringify("/h")}`);
  });
});
