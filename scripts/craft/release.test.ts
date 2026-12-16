// A release of MOSS's Craft builds: the file names it packs, its SHA256SUMS, and how a published release's files become
// the plugins' url + sha256 entries. Nothing here fetches, builds or publishes.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assetNames, buildOf, sha256sums, versionOf } from "./package-release";
import { craftEntryOf, parseSums, pinBuildFile, pinnedEntry, type ReleaseAsset } from "./pin-release";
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
});
