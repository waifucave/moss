// A release of MOSS's Craft builds: the file names it packs, its SHA256SUMS, and how a published release's files become
// the plugins' url + sha256 entries. Nothing here fetches, builds or publishes.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assetNames, buildOf, sha256sums, TARGETS, versionOf } from "./package-release";
import { craftEntryOf, parseSums, pinBuildFile, pinnedEntry, provenanceProblem, type ReleaseAsset } from "./pin-release";
import { parseBuildFile, stagePluginArtifacts } from "../release/plugin-staging";
import { readPins, ROOT } from "./prepare";
import { programEditors } from "./stage-cli";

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

  test("a program pinned to a run of craft-build becomes the release's file; `programs` leaves the web builds where they are", () => {
    const web = { url: url("gridcraft-0.20.0-web.zip"), sha256: H("f"), format: "zip", strip: 0, into: "editors/gridcraft-web" };
    const program = { source: "ci-artifact", workflow: "craft-build.yml", run: 7, artifact: "craft-gridcraft-linux-x64", files: { "gridcraft-cli": H("a") }, into: "editors/gridcraft-cli", executables: { "gridcraft-cli": { entitlements: [] } } };
    const build = { build: 1, fetch: { all: [{ ...web }], "linux-x64": [program] as Record<string, unknown>[] } };
    expect(pinBuildFile(build, { editors, assets, sums, programs: true })).toHaveLength(1);
    expect(build.fetch.all).toEqual([web]);
    expect(build.fetch["linux-x64"]).toEqual([{ url: url("gridcraft-0.20.0-linux-x64.zip"), sha256: H("3"), format: "zip", strip: 0, into: "editors/gridcraft-cli", executables: { "gridcraft-cli": { entitlements: [] } } }]);
    expect(() => parseBuildFile(JSON.stringify(build), "office")).not.toThrow();
  });

  const crafted = ["office", "creative", "media"].map((plugin) => ({ plugin, dir: join(ROOT, "plugins", plugin), build: parseBuildFile(readFileSync(join(ROOT, "plugins", plugin, "moss.build.json"), "utf8"), plugin) }));

  test("every web build is pinned from a moss-craft release, and every program for each system MOSS ships on: from a release, or from a run of craft-build until that release is out", () => {
    const web: string[] = [], programs: string[] = [];
    for (const { plugin, build } of crafted) {
      expect(build.ci.all ?? [], plugin).toEqual([]);
      for (const d of (build.fetch.all ?? []).filter((x) => x.into.startsWith("editors/"))) {
        expect(d.url).toStartWith("https://github.com/waifucave/moss-craft/releases/download/");
        web.push(d.into.slice("editors/".length));
      }
      for (const target of TARGETS.filter((t) => t !== "web")) {
        for (const d of (build.fetch[target] ?? []).filter((x) => x.into.startsWith("editors/"))) {
          expect(d.url).toStartWith("https://github.com/waifucave/moss-craft/releases/download/");
          programs.push(`${d.into.slice("editors/".length)} ${target}`);
        }
        for (const d of build.ci[target] ?? []) {
          expect([d.workflow, `editors/${d.artifact}`]).toEqual(["craft-build.yml", `editors/craft-${d.into.slice("editors/".length).replace(/-cli$/, "")}-${target}`]);
          programs.push(`${d.into.slice("editors/".length)} ${target}`);
        }
      }
    }
    expect(web.sort()).toEqual(Object.keys(readPins().editors).map((e) => `${e}-web`).sort());
    expect(programs.sort()).toEqual(programEditors().flatMap((e) => TARGETS.filter((t) => t !== "web").map((t) => `${e}-cli ${t}`)).sort());
  });

  // The one row about what is still to fill in: it holds on every branch, and says what a release of MOSS does meanwhile.
  test("while a program is pinned to a run, a release of MOSS refuses the plugin before it fetches anything; once every one is pinned to a moss-craft release, nothing is left to refuse", async () => {
    for (const { plugin, dir, build } of crafted) for (const target of TARGETS.filter((t) => t !== "web")) {
      if ((build.ci[target] ?? []).length === 0) continue;
      const fetched = (async () => { throw new Error("something was fetched"); }) as unknown as typeof fetch;
      await expect(stagePluginArtifacts(dir, target, { get: fetched }), `${plugin} ${target}`).rejects.toThrow("a release ships nothing from a CI artifact");
    }
  });
});
