// A bundled plugin's placed folders (registry/placed.ts): the list, the staging that leaves them where the build's copy keeps
// them (never opened, read or copied at a start), the digests they keep (the manifest's), the view's mapping, the build's
// rule that a plugin which stages folders ships its list, and that rule over the repository's own plugins. Temp folders only.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { measureBundledTree } from "../../bundled-plugins-dir";
import { realPathSync } from "../../real-path";
import { placedViewOf, stageBundledPlugins, stageBundledPluginsAsync, stagedBundledDir } from "../bundled-stage";
import { inPlaced, parsePlacedList, PLACED_FILE } from "../placed";
import { buildPluginForShipping, placedListProblems } from "../ship";

const REPO_PLUGINS = join(import.meta.dir, "..", "..", "..", "..", "..", "plugins");
const bytes = (v: unknown) => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));

describe("the list", () => {
  test("names plain relative folders, none inside another", () => {
    expect(parsePlacedList(bytes({ placed: ["server", "editors/a-web"] }))).toEqual({ ok: true, folders: ["server", "editors/a-web"] });
    expect(parsePlacedList(bytes({ $comment: "x", placed: [] }))).toEqual({ ok: true, folders: [] });
    for (const bad of [{ placed: ["../x"] }, { placed: ["/abs"] }, { placed: ["a\\b"] }, { placed: ["a", "a/b"] }, { placed: ["a", "a"] }, { placed: [3] }, { placed: "server" }, { other: [] }, { placed: [], more: 1 }, { placed: ["moss.json"] }]) {
      expect(parsePlacedList(bytes(bad)).ok).toBe(false);
    }
    expect(parsePlacedList(bytes("not json")).ok).toBe(false);
    expect(inPlaced(["server"], "server/node")).toBe(true);
    expect(inPlaced(["server"], "server")).toBe(false);
    expect(inPlaced(["server"], "serverx/node")).toBe(false);
  });
});

/** A bundled tree: `ed` with a placed `server/` (two files) and its own code, and `plain` with no list. */
function tree(list: unknown = { placed: ["server"] }) /* null: no list */: { home: string; root: string } {
  const home = mkdtempSync(join(tmpdir(), "moss-placed-"));
  const root = join(home, "bin", "plugins");
  mkdirSync(join(root, "ed", "server", "out"), { recursive: true });
  mkdirSync(join(root, "plain"), { recursive: true });
  writeFileSync(join(root, "ed", "moss.json"), JSON.stringify({ id: "ed" }));
  writeFileSync(join(root, "ed", "host.js"), "export {}");
  if (list !== null) writeFileSync(join(root, "ed", PLACED_FILE), typeof list === "string" ? list : JSON.stringify(list));
  writeFileSync(join(root, "ed", "server", "node"), "a program");
  writeFileSync(join(root, "ed", "server", "out", "main.js"), "the server's code");
  writeFileSync(join(root, "plain", "moss.json"), JSON.stringify({ id: "plain" }));
  return { home, root };
}

describe("staging with placed folders", () => {
  test("a restart writes nothing, a changed build replaces the one private copy", async () => {
    const { home, root } = tree();
    try {
      const out = stagedBundledDir(home);
      const stage = () => stageBundledPluginsAsync({ root, out, manifest: measureBundledTree(root) });
      const first = await stage();
      expect(first.written.files).toBe(4);
      const next = await stage();
      expect(next.written).toEqual({ files: 0, bytes: 0 });
      expect(next.digests).toEqual(first.digests);
      expect(next.inPlace).toEqual(first.inPlace);
      expect(next.placed).toEqual(first.placed);
      writeFileSync(join(root, "ed", "host.js"), "export []");
      rmSync(join(root, "plain"), { recursive: true });
      expect((await stage()).written.files).toBe(3);
      expect(readFileSync(join(out, "ed", "host.js"), "utf8")).toBe("export []");
      expect(readdirSync(out)).toEqual(["ed"]);
      expect(readdirSync(join(home, "run"))).toEqual(["bundled-plugins"]);
      writeFileSync(join(out, "ed", "host.js"), "export {}");
      expect((await stage()).written.files).toBe(3);
      expect(readFileSync(join(out, "ed", "host.js"), "utf8")).toBe("export []");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  for (const [name, stage] of [["sync", stageBundledPlugins], ["async", stageBundledPluginsAsync]] as const) {
    test(`${name}: a placed folder is not copied, its digests are the manifest's under the tree where it is, and the rest is copied as before`, async () => {
      const { home, root } = tree();
      const manifest = measureBundledTree(root);
      const lines: string[] = [];
      const r = await stage({ root, manifest, out: stagedBundledDir(home), log: (l) => lines.push(l) });
      const out = stagedBundledDir(home);
      expect(r.staged).toEqual(["ed", "plain"]);
      expect(existsSync(join(out, "ed", "host.js"))).toBe(true);
      expect(existsSync(join(out, "ed", PLACED_FILE))).toBe(true);
      expect(existsSync(join(out, "ed", "server"))).toBe(false);
      const real = realPathSync(root);
      expect(r.digests.get(join(real, "ed", "server", "node"))).toBe(manifest.files["ed/server/node"]!.sha256);
      expect(r.digests.get(join(real, "ed", "server", "out", "main.js"))).toBe(manifest.files["ed/server/out/main.js"]!.sha256);
      expect(r.inPlace.get("ed")).toEqual({ tree: join(real, "ed"), folders: ["server"] });
      expect(r.placed.files).toBe(2);
      // What was read and written is the copied files only.
      expect(r.written.files).toBe(4);
      expect(lines.some((l) => l.startsWith("in place: ed/server (2 files, not read); no list: 1 plugins"))).toBe(true);
    });
  }

  test("a placed file is never read at a start: one changed or removed after the build doesn't stop the staging", async () => {
    const { home, root } = tree();
    const manifest = measureBundledTree(root);
    writeFileSync(join(root, "ed", "server", "node"), "changed after the build");
    rmSync(join(root, "ed", "server", "out"), { recursive: true });
    writeFileSync(join(root, "ed", "server", "planted"), "x");
    const r = await stageBundledPluginsAsync({ root, manifest, out: stagedBundledDir(home) });
    // The plugin is staged: its first use checks the folder (resolveStagedProgramAsync), with the manifest's digests.
    expect(r.staged).toEqual(["ed", "plain"]);
    expect(r.digests.get(join(realPathSync(root), "ed", "server", "node"))).toBe(manifest.files["ed/server/node"]!.sha256);
  });

  test("a list that isn't one refuses its plugin, with a log line; a plugin with no list is copied whole", async () => {
    const { home, root } = tree({ placed: ["../out"] });
    const lines: string[] = [];
    const r = await stageBundledPluginsAsync({ root, manifest: measureBundledTree(root), out: stagedBundledDir(home), log: (l) => lines.push(l) });
    expect(r.staged).toEqual(["plain"]);
    expect(lines.some((l) => l.startsWith("bundled plugin refused: ed: moss.placed.json"))).toBe(true);
    const none = tree(null);
    const r2 = await stageBundledPluginsAsync({ root: none.root, manifest: measureBundledTree(none.root), out: stagedBundledDir(none.home) });
    expect(r2.staged).toEqual(["ed", "plain"]);
    expect(existsSync(join(stagedBundledDir(none.home), "ed", "server", "node"))).toBe(true);
    expect(r2.inPlace.size).toBe(0);
  });

  test("a list changed after the build: its plugin is refused as any changed file refuses it", async () => {
    const { home, root } = tree();
    const manifest = measureBundledTree(root);
    writeFileSync(join(root, "ed", PLACED_FILE), JSON.stringify({ placed: ["server", "out2"] }));
    const r = await stageBundledPluginsAsync({ root, manifest, out: stagedBundledDir(home) });
    expect(r.staged).toEqual(["plain"]);
  });

  test("the copy a run before made of a placed folder goes with the staging's own replacement of the copy", async () => {
    const { home, root } = tree();
    const out = stagedBundledDir(home);
    mkdirSync(join(out, "ed", "server"), { recursive: true });
    writeFileSync(join(out, "ed", "server", "node"), "an older run's copy");
    await stageBundledPluginsAsync({ root, manifest: measureBundledTree(root), out });
    expect(existsSync(join(out, "ed", "server"))).toBe(false);
  });
});

describe("the view's placed folders", () => {
  test("relative to the plugin's own folder, for a top plugin and for a child of its tree", () => {
    const inPlace = new Map([["ed", { tree: "/h/bin/plugins/ed", folders: ["server", "plugins/kid/web"] }]]);
    const staged = "/h/run/bundled-plugins";
    expect(placedViewOf({ id: "ed", folder: join(staged, "ed"), source: "bundled" }, staged, inPlace)).toEqual([
      { folder: "server", at: join("/h/bin/plugins/ed", "server") },
      { folder: "plugins/kid/web", at: join("/h/bin/plugins/ed", "plugins", "kid", "web") },
    ]);
    expect(placedViewOf({ id: "ed/kid", folder: join(staged, "ed", "plugins", "kid"), source: "bundled" }, staged, inPlace)).toEqual([{ folder: "web", at: join("/h/bin/plugins/ed", "plugins", "kid", "web") }]);
    expect(placedViewOf({ id: "ed", folder: "/h/plugins/ed", source: "installed" }, staged, inPlace)).toEqual([]);
    expect(placedViewOf({ id: "other", folder: join(staged, "other"), source: "bundled" }, staged, inPlace)).toEqual([]);
  });
});

describe("the build's rule", () => {
  test("a build refuses a list that doesn't read; no list, or a folder a checkout left from an earlier staging, is no problem", () => {
    const src = mkdtempSync(join(tmpdir(), "moss-placed-src-"));
    expect(placedListProblems(src)).toEqual([]);
    writeFileSync(join(src, PLACED_FILE), JSON.stringify({ placed: ["server"] }));
    expect(placedListProblems(src)).toEqual([]);
    writeFileSync(join(src, PLACED_FILE), "{");
    expect(placedListProblems(src).length).toBe(1);
  });

  test("a listed folder this build doesn't stage (an earlier staging's leftover in the checkout) isn't copied; one it stages is", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-placed-left-")));
    const src = join(root, "ed");
    mkdirSync(join(src, "server"), { recursive: true });
    writeFileSync(join(src, "moss.json"), JSON.stringify({ manifest: 1, id: "ed", name: "Ed" }));
    writeFileSync(join(src, PLACED_FILE), JSON.stringify({ placed: ["server"] }));
    writeFileSync(join(src, "notes.md"), "mine\n");
    writeFileSync(join(src, "server", "main.js"), "import vscode from \"vscode\";\n");
    const left = await buildPluginForShipping(src, { target: "linux-x64", out: join(root, "out-a") });
    expect(left.files).toEqual(["moss.json", PLACED_FILE, "notes.md"]);
    const staged = await buildPluginForShipping(src, { target: "linux-x64", out: join(root, "out-b"), staged: [{ folder: "server", kind: "fetch" }] });
    expect(staged.files).toEqual(["moss.json", PLACED_FILE, "notes.md", "server/main.js"]);
    rmSync(root, { recursive: true, force: true });
  });

  test("every plugin of this repository that stages folders (moss.build.json) ships its list; it reads, names only folders the build file stages, and none holds a committed file", () => {
    const missing: string[] = [];
    const broken: string[] = [];
    const notStaged: string[] = [];
    const committed: string[] = [];
    for (const id of readdirSync(REPO_PLUGINS)) {
      const buildFile = join(REPO_PLUGINS, id, "moss.build.json");
      if (!existsSync(buildFile)) continue;
      const file = join(REPO_PLUGINS, id, PLACED_FILE);
      if (!existsSync(file)) { missing.push(id); continue; }
      const list = parsePlacedList(new Uint8Array(readFileSync(file)));
      if (!list.ok) { broken.push(id); continue; }
      const build = JSON.parse(readFileSync(buildFile, "utf8")) as { fetch?: Record<string, { into: string }[]>; build?: Record<string, { into: string }[]> };
      const into = new Set([...Object.values(build.fetch ?? {}), ...Object.values(build.build ?? {})].flat().map((e) => e.into));
      for (const f of list.folders) {
        if (!into.has(f)) notStaged.push(`${id}/${f}`);
        const ls = Bun.spawnSync(["git", "ls-files", "--", `plugins/${id}/${f}`], { cwd: join(REPO_PLUGINS, "..") });
        if (ls.stdout.toString().trim() !== "") committed.push(`${id}/${f}`);
      }
    }
    expect({ missing, broken, notStaged, committed }).toEqual({ missing: [], broken: [], notStaged: [], committed: [] });
  });
});
