// Which bundled MCP servers the bundled-tools step calls: a plugin the registry doesn't run in the acceptance run offers none,
// and a server whose process starts a helper app at its first call is offered but never called. OpenSky is darwin-arm64 only
// and names a helper app the source folder doesn't hold (a source run builds none): off by its platform on a Linux or
// Windows run, invalid on a macOS source run by its missing app, and run (offered, never called) on a packaged run whose
// bundle holds the built app.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bridgeShortName } from "../../packages/core/src/agents/plugin-reach";
import { bundledServers, serverOf, serverToolNamed } from "./bundled-tools-step";

const REPO_PLUGINS = join(import.meta.dir, "..", "..", "plugins");
const SKY = "moss/opensky/opensky";
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

/** A plugins folder holding the `moss` tree with OpenSky's own manifest, and its runtime when `built`. */
function fixture(built: boolean): string {
  const root = mkdtempSync(join(tmpdir(), "acc-bundled-"));
  temps.push(root);
  mkdirSync(join(root, "moss", "plugins", "opensky"), { recursive: true });
  writeFileSync(join(root, "moss", "moss.json"), JSON.stringify({ manifest: 1, id: "moss", name: "MOSS" }));
  cpSync(join(REPO_PLUGINS, "moss", "plugins", "opensky", "moss.json"), join(root, "moss", "plugins", "opensky", "moss.json"));
  if (built) mkdirSync(join(root, "moss", "plugins", "opensky", "runtime"), { recursive: true });
  return root;
}
const sky = (platform: string, roots: Parameters<typeof bundledServers>[1]) => bundledServers(platform, roots).find((s) => s.key === SKY);

describe("the bundled servers the step calls", () => {
  test("the preview agent bridge uses the top-level plugin prefix, including for shortened names", () => {
    expect(serverOf("moss/opensky/opensky")).toBe("opensky");
    expect(serverOf("preview/preview")).toBe("preview-preview");
    const short = bridgeShortName("preview-preview", "Simulator");
    expect(serverToolNamed("mcp__moss_a1b2__" + short, serverOf("preview/preview"), "Simulator")).toBe(true);
  });

  test("preview tools belong to macOS coding sessions even though the panel has an off-Mac message", () => {
    const preview = (platform: string) => bundledServers(platform).find((s) => s.key === "preview/preview");
    expect(preview("darwin-arm64")).toEqual({ key: "preview/preview" });
    for (const platform of ["linux-x64", "windows-x64"]) expect(preview(platform)?.notOffered).toContain("not for this computer");
  });

  test("a source run whose folder has no runtime: OpenSky is not offered on macOS (it isn't fetched) and off by platform elsewhere", () => {
    const source = fixture(false);
    expect(sky("darwin-arm64", { source })?.notOffered).toMatch(/runtime isn't fetched in this run/);
    for (const platform of ["linux-x64", "linux-arm64", "windows-x64"]) expect(sky(platform, { source })?.notOffered).toMatch(/not for this computer/);
  });

  test("a folder with the runtime: OpenSky is offered on macOS, and its server is the kind whose call starts a helper", () => {
    const source = fixture(true);
    const s = sky("darwin-arm64", { source });
    expect(s?.notOffered).toBeUndefined();
    expect(s?.startsHelper).toBe(true);
    // Off by its platform wherever the app can't run, built or not.
    for (const platform of ["linux-x64", "linux-arm64", "windows-x64"]) expect(sky(platform, { source })?.notOffered).toMatch(/not for this computer/);
  });

  test("a packaged run: the bundle's copy is judged for the plugins it holds, the source folder's for the rest", () => {
    const source = fixture(false);
    const bundle = fixture(true);
    expect(sky("darwin-arm64", { source, bundle })?.notOffered).toBeUndefined();
    expect(sky("darwin-arm64", { source, bundle })?.startsHelper).toBe(true);
    // The bundle without the runtime: not offered, whatever the source holds.
    expect(sky("darwin-arm64", { source: fixture(true), bundle: fixture(false) })?.notOffered).toMatch(/isn't fetched/);
    // A top plugin only the source holds is still read from the source.
    mkdirSync(join(source, "extra"), { recursive: true });
    writeFileSync(join(source, "extra", "moss.json"), JSON.stringify({ manifest: 1, id: "extra", name: "Extra", contributes: { mcpServers: { tools: { type: "stdio", command: "x" } } } }));
    const keys = bundledServers("darwin-arm64", { source, bundle }).map((x) => x.key);
    expect(keys).toContain("extra/tools");
    expect(keys).toContain(SKY);
  });

  /** A plugins folder of `plugins` (id → manifest), each with one stdio server `tools` that names no helper placeholder. */
  const folderOf = (plugins: Record<string, Record<string, unknown>>): string => {
    const root = mkdtempSync(join(tmpdir(), "acc-helper-"));
    temps.push(root);
    for (const [id, manifest] of Object.entries(plugins)) {
      mkdirSync(join(root, id), { recursive: true });
      writeFileSync(join(root, id, "moss.json"), JSON.stringify({ manifest: 1, id, name: id, contributes: { mcpServers: { tools: { type: "stdio", command: "x" } } }, ...manifest }));
    }
    return root;
  };
  const startsOf = (source: string, key: string) => bundledServers("darwin-arm64", { source }).find((s) => s.key === key)?.startsHelper;
  const app = { helper: { bin: { "darwin-arm64": "helper/A.app" } } };

  test("the engine's rule: a stdio server of a plugin that has a helper starts it at its first call, naming no placeholder or not", () => {
    // The owner's own helper app.
    const owner = folderOf({ luna: { ...app, helper: { bin: { "darwin-arm64": "helper/A.app" }, clients: ["star", "comet"] } } });
    mkdirSync(join(owner, "luna", "helper", "A.app"), { recursive: true });
    expect(startsOf(owner, "luna/tools")).toBe(true);
    // A client the owner lists (`helper.of`), one it doesn't, one whose `of` names no owner, and a plugin with no helper.
    const all = folderOf({
      luna: { helper: { bin: { "darwin-arm64": "helper/A.app" }, clients: ["star"] } },
      star: { helper: { of: "luna" } },
      comet: { helper: { of: "luna" } },
      lost: { helper: { of: "nobody" } },
      plain: {},
    });
    mkdirSync(join(all, "luna", "helper", "A.app"), { recursive: true });
    expect(startsOf(all, "luna/tools")).toBe(true);
    expect(startsOf(all, "star/tools")).toBe(true);
    expect(startsOf(all, "comet/tools")).toBeUndefined();
    expect(startsOf(all, "lost/tools")).toBeUndefined();
    expect(startsOf(all, "plain/tools")).toBeUndefined();
  });

  test("a server that names the helper's placeholder starts it too, even with no helper in its manifest", () => {
    const source = folderOf({ naming: { contributes: { mcpServers: { tools: { type: "stdio", command: "x", env: { SOCK: "${helperSocket}" } } } } } });
    expect(startsOf(source, "naming/tools")).toBe(true);
  });

  test("a helper's owner that is a child of a plugin other than MOSS's own owns nothing, as the engine refuses it", () => {
    const source = folderOf({ acme: {} });
    mkdirSync(join(source, "acme", "plugins", "kid", "helper", "A.app"), { recursive: true });
    writeFileSync(join(source, "acme", "plugins", "kid", "moss.json"), JSON.stringify({ manifest: 1, name: "kid", ...app, contributes: { mcpServers: { tools: { type: "stdio", command: "x" } } } }));
    expect(startsOf(source, "acme/kid/tools")).toBeUndefined();
  });

  for (const platform of ["linux-x64", "linux-arm64", "darwin-arm64", "windows-x64"]) {
    test(`the repository's own plugins on ${platform}: OpenSky follows the disk, and the other running bundled servers are called`, () => {
      const all = bundledServers(platform);
      const s = all.find((x) => x.key === SKY);
      const fetched = existsSync(join(REPO_PLUGINS, "moss", "plugins", "opensky", "runtime"));
      if (platform === "darwin-arm64" && fetched) expect(s?.notOffered).toBeUndefined();
      else expect(s?.notOffered).toBeDefined();
      expect(s?.startsHelper).toBe(true);
      // The only other servers that start a helper app are the person's own apps on a Mac (MOSS Connect), and none of them runs before the person
      // connects it; nor does what they set up by hand. The rest not run are the plugins MOSS lists as not available yet.
      const waits = (k: string) => /^moss\/(mac-[a-z-]+|google|github|slack|canva|google-cloud|meta|render)\//.test(k);
      expect(all.filter((x) => x.key !== SKY && x.startsHelper === true && !/^moss\/mac-/.test(x.key))).toEqual([]);
      expect(all.filter((x) => waits(x.key) && x.notOffered === undefined)).toEqual([]);
      expect(all.filter((x) => /^moss\/mac-/.test(x.key)).length).toBe(8);
      expect(all.find((x) => x.key === "preview/preview")?.notOffered !== undefined).toBe(platform !== "darwin-arm64");
      // Linux's and Windows' OpenSky (no helper app) is offered exactly there.
      const skyBrowser = all.find((x) => x.key === "moss/opensky-browser/opensky");
      expect(skyBrowser?.startsHelper).toBeUndefined();
      expect(skyBrowser?.notOffered !== undefined).toBe(!(platform === "linux-x64" || platform === "linux-arm64" || platform === "windows-x64"));
      const others = all.filter((x) => x.key !== SKY && x.key !== "preview/preview" && x.key !== "moss/opensky-browser/opensky" && !waits(x.key) && x.notOffered !== undefined).map((x) => x.key);
      expect(others.every((k) => /companion-ios|companion-web|provider-gcp|provider-hetzner|push|relay-cloudflare/.test(k))).toBe(true);
      expect(all.filter((x) => x.notOffered === undefined).length).toBeGreaterThan(5);
    });
  }

  test("a tool is named by its server: a bot's mcp__<server>__<tool>, an agent bridge's …__<server>__<tool>; another server's tool of the same name is not it", () => {
    expect(serverToolNamed("mcp__opensky__js", "opensky", "js")).toBe(true);
    expect(serverToolNamed("mcp__moss_a1b2__opensky__js", "opensky", "js")).toBe(true);
    expect(serverToolNamed("mcp__other__js", "opensky", "js")).toBe(false);
    expect(serverToolNamed("mcp__moss_a1b2__other__js", "opensky", "js")).toBe(false);
    expect(serverToolNamed("mcp__opensky__js_reset", "opensky", "js")).toBe(false);
    // A name past the bridge's length cap takes its short form (`<server cut>__<tool>_<hex>`): found for that server and tool alone.
    const server = "a-server-with-a-rather-long-name";
    const short = bridgeShortName(server, "js");
    expect(short).not.toBe(`${server}__js`);
    expect(serverToolNamed(`mcp__moss_a1b2__${short}`, server, "js")).toBe(true);
    expect(serverToolNamed(`mcp__moss_a1b2__${short}`, "another-server-with-a-rather-long-name", "js")).toBe(false);
  });
});
