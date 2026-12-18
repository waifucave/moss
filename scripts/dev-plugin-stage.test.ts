// scripts/dev-plugin-stage.ts: a run from source stages each plugin's pinned fetches as a release does, from a cache of checked
// downloads, and hands the folders to the build as `staged`. Nothing here touches the network: the download is a stand-in.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

  test("the build is handed the staged folders (`staged`), on the checkout's own core", () => {
    const src = devBundledBuildSource({ root: "/r", mossHome: "/h", staged: { withbuild: [{ folder: "bin/tool", kind: "fetch" }] } });
    expect(src).toContain(JSON.stringify("/r/packages/core/src/registry/bundled-stage.ts"));
    expect(src).toContain(`staged: ${JSON.stringify({ withbuild: [{ folder: "bin/tool", kind: "fetch" }] })}`);
    expect(src).toContain(`mossHome: ${JSON.stringify("/h")}`);
  });
});
