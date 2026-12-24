// A release of MOSS's Craft builds: the file names it packs, its SHA256SUMS, and how a published release's files become
// the plugins' url + sha256 entries. Nothing here fetches, builds or publishes.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assetNames, buildOf, sha256sums, versionOf } from "./package-release";
import { craftEntryOf, parseSums, pinBuildFile, pinDownload, pinnedEntry, programIn, provenanceProblem, type ReleaseAsset } from "./pin-release";
import { parseBuildFile } from "../release/plugin-staging";
import { ROOT } from "./prepare";

const H = (c: string) => c.repeat(64);

describe("the release's files", () => {
  test("a build folder is an editor and a target; anything else is left out", () => {
    expect(buildOf("craft-gridcraft-web", ["gridcraft"])).toEqual({ editor: "gridcraft", target: "web" });
    expect(buildOf("craft-gridcraft-darwin-arm64", ["gridcraft"])).toEqual({ editor: "gridcraft", target: "darwin-arm64" });
    expect(buildOf("craft-gridcraft-solaris", ["gridcraft"])).toBeUndefined();
    expect(buildOf("release-files", ["gridcraft"])).toBeUndefined();
  });

  test("each build is a zip named by editor, upstream version and target, with its notices beside it", () => {
    expect(assetNames("gridcraft", versionOf("v0.20.0"), "linux-arm64")).toEqual({ zip: "gridcraft-0.20.0-linux-arm64.zip", notices: "gridcraft-0.20.0-linux-arm64-NOTICE-THIRD-PARTY.txt" });
  });

  test("SHA256SUMS is sorted, two spaces, and reads back as written", () => {
    const text = sha256sums({ "b.zip": H("b"), "a.zip": H("a") });
    expect(text).toBe(`${H("a")}  a.zip\n${H("b")}  b.zip\n`);
    expect([...parseSums(text)]).toEqual([["a.zip", H("a")], ["b.zip", H("b")]]);
    expect(() => parseSums("not a line\n")).toThrow("not a");
    expect(() => parseSums(`${H("a")}  a.zip\n${H("b")}  a.zip\n`)).toThrow("twice");
  });
});

describe("pinning a published release into the build files", () => {
  const editors = { gridcraft: { tag: "v0.20.0" } };
  const url = (n: string) => `https://github.com/waifucave/moss-craft/releases/download/v1.0.0/${n}`;
  const names = ["web", "darwin-arm64", "windows-x64", "linux-x64", "linux-arm64"].map((t) => `gridcraft-0.20.0-${t}.zip`);
  const assets: ReleaseAsset[] = names.map((n, i) => ({ name: n, size: 1000 + i, url: url(n) }));
  const sums = new Map(names.map((n, i) => [n, H(String(i))]));

  test("a CI artifact entry and a release url entry are both known as the editor's target", () => {
    expect(craftEntryOf({ artifact: "craft-gridcraft-windows-x64" }, ["gridcraft"])).toEqual({ editor: "gridcraft", target: "windows-x64" });
    expect(craftEntryOf({ url: url("gridcraft-0.20.0-web.zip") }, ["gridcraft"])).toEqual({ editor: "gridcraft", target: "web" });
    expect(craftEntryOf({ url: "https://example.com/other.tar.gz" }, ["gridcraft"])).toBeUndefined();
  });

  test("the office plugin's build file: every Craft entry becomes the release file's url and sha256, its folder and programs kept, and it still parses", () => {
    const build = JSON.parse(readFileSync(join(ROOT, "plugins", "office", "moss.build.json"), "utf8"));
    const changes = pinBuildFile(build, { editors, assets, sums });
    expect(changes).toHaveLength(5);
    expect(build.fetch.all[0]).toEqual({ url: url("gridcraft-0.20.0-web.zip"), sha256: H("0"), format: "zip", strip: 0, into: "editors/gridcraft-web" });
    expect(build.fetch["windows-x64"][0].executables).toEqual({ "gridcraft-cli.exe": { entitlements: [] } });
    expect(() => parseBuildFile(JSON.stringify(build), "office")).not.toThrow();
    // Pinned again from the same release, nothing changes.
    expect(pinBuildFile(build, { editors, assets, sums })).toEqual([]);
  });

  test("a release missing a file, an empty file or a file the sums don't name is refused, naming it", () => {
    const build = () => JSON.parse(readFileSync(join(ROOT, "plugins", "office", "moss.build.json"), "utf8"));
    expect(() => pinBuildFile(build(), { editors, assets: assets.slice(1), sums })).toThrow("the release has no gridcraft-0.20.0-web.zip");
    expect(() => pinBuildFile(build(), { editors, assets: assets.map((a) => ({ ...a, size: 0 })), sums })).toThrow("is empty");
    expect(() => pinBuildFile(build(), { editors, assets, sums: new Map() })).toThrow("SHA256SUMS does not name");
    expect(pinnedEntry({ into: "x" }, "https://u", H("c"))).toEqual({ url: "https://u", sha256: H("c"), format: "zip", strip: 0, into: "x" });
  });

  test("a file's provenance: an SLSA statement naming its SHA-256 and the release workflow at the tag; anything else is refused, saying why", () => {
    const st = (o: { type?: string; sha?: string; repo?: string; path?: string; ref?: string } = {}) => ({
      predicateType: o.type ?? "https://slsa.dev/provenance/v1",
      subject: [{ name: "x.zip", digest: { sha256: o.sha ?? H("a") } }],
      predicate: { buildDefinition: { externalParameters: { workflow: { repository: o.repo ?? "https://github.com/waifucave/moss-craft", path: o.path ?? ".github/workflows/release.yml", ref: o.ref ?? "refs/tags/v1.0.0" } } } },
    });
    expect(provenanceProblem(st(), H("a"), "waifucave/moss-craft", "v1.0.0")).toBeUndefined();
    expect(provenanceProblem(st({ type: "https://spdx.dev/Document" }), H("a"), "waifucave/moss-craft", "v1.0.0")).toContain("not an SLSA provenance");
    expect(provenanceProblem(st({ sha: H("b") }), H("a"), "waifucave/moss-craft", "v1.0.0")).toContain("do not include");
    expect(provenanceProblem(st({ ref: "refs/heads/main" }), H("a"), "waifucave/moss-craft", "v1.0.0")).toContain("at refs/heads/main");
    expect(provenanceProblem(st({ repo: "https://github.com/someone/fork" }), H("a"), "waifucave/moss-craft", "v1.0.0")).toContain("someone/fork");
    expect(provenanceProblem(st({ path: ".github/workflows/other.yml" }), H("a"), "waifucave/moss-craft", "v1.0.0")).toContain("other.yml");
    expect(provenanceProblem(null, H("a"), "waifucave/moss-craft", "v1.0.0")).toContain("not an SLSA");
  });

  test("the office plugin's build file pins every Craft build from a moss-craft release: no CI artifact is left", () => {
    const build = parseBuildFile(readFileSync(join(ROOT, "plugins", "office", "moss.build.json"), "utf8"), "office");
    expect(Object.values(build.ci).flat()).toEqual([]);
    const craft = Object.values(build.fetch).flat().filter((d) => d.into.startsWith("editors/gridcraft"));
    expect(craft.length).toBe(5);
    for (const d of craft) expect(d.url).toStartWith("https://github.com/waifucave/moss-craft/releases/download/");
  });
});

describe("pinning an editor a person downloads", () => {
  const plugin = join(import.meta.dir, "../../plugins/media");
  const names = ["moss.json", "shared/apps.ts", "test/manifest.test.ts"];
  const texts = Object.fromEntries(names.map((n) => [n, readFileSync(join(plugin, n), "utf8")]));
  const was = (JSON.parse(texts["moss.json"]!) as { downloads: Record<string, { url: string; sha256: string; size: number }> }).downloads.effectcraft!;
  const now = { url: "https://github.com/waifucave/moss-craft/releases/download/v9.9.9/effectcraft-0.26.0-web.zip", sha256: "ab".repeat(32), size: 12345678, program: "effectcraft-web-0123abcd" };

  test("its address, hash, size and program names are the new ones in the manifest, the list of apps and the test; the plugin's other editor stays", () => {
    const next = pinDownload(texts, "effectcraft", was, now);
    const downloads = JSON.parse(next["moss.json"]!).downloads;
    expect(downloads.effectcraft).toMatchObject({ url: now.url, sha256: now.sha256, size: now.size });
    expect(downloads.filmcraft).toEqual(JSON.parse(texts["moss.json"]!).downloads.filmcraft);
    expect(next["shared/apps.ts"]).toContain("size: 12345678");
    expect(next["shared/apps.ts"]).toContain('glue: "effectcraft-web-0123abcd.js", wasm: "effectcraft-web-0123abcd_bg.wasm"');
    expect(next["shared/apps.ts"]).toContain('glue: "filmcraft_web.js"');
    expect(next["test/manifest.test.ts"]).toContain(now.sha256);
    expect(next["test/manifest.test.ts"]).toContain("(12,345,678 bytes)");
    for (const text of Object.values(next)) expect(text.includes(was.sha256) || text.includes(was.url)).toBe(false);
  });

  test("a build's program file is found by its name, and a build without one is refused", () => {
    expect(programIn("wordcraft", ["index.html", "wordcraft-web-b69d8.js", "wordcraft-web-b69d8_bg.wasm", "moss-boot.js"])).toBe("wordcraft-web-b69d8");
    expect(programIn("filmcraft", ["filmcraft_web.js", "filmcraft_web_bg.wasm"])).toBe("filmcraft_web");
    expect(() => programIn("filmcraft", ["index.html"])).toThrow("no program file");
  });
});
