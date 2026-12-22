// The parts built into MOSS Screen (scripts/screen-parts.ts): found by the plugins' build files, their source fetched and checked, once.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { declaredFor, parseBuildFile, readManifest, stagePluginArtifacts } from "./release/plugin-staging";
import { screenParts } from "./screen-parts";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

/** A repository whose one plugin tree has a child with a part, its source a committed file or a fetched one. */
function repo(part: unknown, helper: unknown, fetched?: { bytes: Uint8Array }) {
  const root = mkdtempSync(join(tmpdir(), "screen-parts-"));
  temps.push(root);
  const top = join(root, "plugins", "moss"), child = join(top, "plugins", "sky");
  mkdirSync(join(child, "mac"), { recursive: true });
  writeFileSync(join(top, "moss.json"), JSON.stringify({ manifest: 1, id: "moss", name: "MOSS" }));
  writeFileSync(join(child, "moss.json"), JSON.stringify({ manifest: 1, name: "Sky", helper }));
  writeFileSync(join(child, "mac", "Sky.swift"), "print(1)\n");
  const fetch = fetched === undefined ? {} : { fetch: { "darwin-arm64": [{ url: "https://example.com/Sky.swift", sha256: createHash("sha256").update(fetched.bytes).digest("hex"), into: "runtime", format: "file", name: "Sky.swift" }] } };
  writeFileSync(join(child, "moss.build.json"), JSON.stringify({ build: 1, ...fetch, part: { "darwin-arm64": part } }));
  return { root, top, child };
}

describe("the parts of MOSS Screen", () => {
  test("a committed file is taken where it is; a fetched one is downloaded once, into a folder of its own, checked", async () => {
    const plain = repo({ name: "sky", source: "mac/Sky.swift" }, { part: "sky" });
    expect(await screenParts(plain.root)).toEqual([{ name: "sky", source: join(plain.child, "mac", "Sky.swift") }]);
    const bytes = new TextEncoder().encode("print(2)\n");
    const far = repo({ name: "sky", source: "runtime/Sky.swift" }, { part: "sky" }, { bytes });
    let gets = 0;
    const get = (async () => { gets++; return new Response(bytes); }) as unknown as typeof fetch;
    const first = await screenParts(far.root, { get });
    expect(readFileSync(first[0]!.source, "utf8")).toBe("print(2)\n");
    expect(first[0]!.source.startsWith(join(far.root, "dist", "screen-parts"))).toBe(true);
    expect([await screenParts(far.root, { get }), gets]).toEqual([first, 1]);
  });

  test("a build file's part is a name and one Swift file, for macOS; the manifest names the same part", async () => {
    for (const part of [{ name: "Sky", source: "a.swift" }, { name: "sky", source: "../a.swift" }, { name: "sky", source: "a.c" }, { name: "sky" }, "sky"]) expect(() => parseBuildFile(JSON.stringify({ build: 1, part: { "darwin-arm64": part } }), "b")).toThrow("part.darwin-arm64");
    expect(() => parseBuildFile(JSON.stringify({ build: 1, part: { "linux-x64": { name: "sky", source: "a.swift" } } }), "b")).toThrow("part.linux-x64");
    const same = repo({ name: "sky", source: "mac/Sky.swift" }, { part: "sky" });
    expect((await stagePluginArtifacts(same.top, "darwin-arm64")).staged).toEqual([]);
    const other = repo({ name: "sky", source: "mac/Sky.swift" }, { part: "moon" });
    await expect(stagePluginArtifacts(other.top, "darwin-arm64")).rejects.toThrow("moss.json's helper.part names moon");
    const gone = repo({ name: "sky", source: "mac/Gone.swift" }, { part: "sky" });
    await expect(stagePluginArtifacts(gone.top, "darwin-arm64")).rejects.toThrow("isn't there");
    await expect(screenParts(gone.root)).rejects.toThrow("isn't there");
  });

  test("this repository's own: OpenSky's Mac half, from its pinned source", () => {
    const top = resolve(import.meta.dir, "..", "plugins", "moss");
    const parts = declaredFor(top, "darwin-arm64").filter((u) => u.part !== undefined);
    expect(parts.map((u) => [u.base, u.part])).toEqual([["plugins/opensky/", { name: "opensky", source: "runtime/drivers/macos/SkyDriver.swift" }]]);
    expect((readManifest(join(top, "plugins", "opensky", "moss.json")).helper as { part?: string }).part).toBe("opensky");
    expect(parts[0]!.fetches.some((f) => f.into === "runtime" && f.include?.includes("drivers/macos/SkyDriver.swift"))).toBe(true);
  });
});
