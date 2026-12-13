import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { validateManifest } from "@waifucave/moss-plugin-sdk";
import * as host from "../host/index";
import { SceneFileButtons } from "../client";
import { containedToolsHold } from "@waifucave/moss-plugin-sdk";
import { FILE_TOOLS } from "../host/tools";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "moss.json"), "utf8"));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

describe("moss.json", () => {
  test("a top-level plugin with no findings from the core's validator, named as the layout says", () => {
    const report = validateManifest(readFileSync(join(root, "moss.json"), "utf8"), { folderName: basename(root), bundled: true, file: "moss.json" });
    expect(report.issues.map((i) => `${i.severity} ${i.code} ${i.path}: ${i.message}`)).toEqual([]);
    expect(manifest.id).toBe("scene-files");
    expect(pkg.name).toBe("@waifucave/moss-plugin-scene-files");
  });

  test("it holds files, fills the 3D plugin's spot and point, declares the point the 3D plugin fills, and names code that exists", () => {
    expect(manifest.capabilities).toEqual(["files"]);
    expect(manifest.contributes.ui).toEqual([{ spot: "scene.toolbar", id: "buttons", component: "SceneFileButtons" }]);
    expect(manifest.contributes["scene.models"]).toEqual([{ id: "files", read: "read", saveMesh: "saveMesh" }]);
    expect(typeof host.saveMesh).toBe("function");
    expect(Object.keys(manifest.host.declares)).toEqual(["scene-files.scenes"]);
    expect(typeof SceneFileButtons).toBe("function");
    expect(existsSync(join(root, manifest.host.entry))).toBe(true);
    expect(typeof host.read).toBe("function");
    expect(typeof host.ui.save).toBe("function");
    expect(existsSync(join(root, manifest.contributes.mcpServers["scene-files"].instructions))).toBe(true);
  });

  test("its tools are on no card-free list: the file part keeps the normal rule", () => {
    const server = manifest.contributes.mcpServers["scene-files"];
    for (const list of ["readOnly", "contained", "webSearch", "webFetch", "browserTools"]) expect(server[list]).toBeUndefined();
    // It holds `files`, which is not a contained capability: the SDK's rule (the registry's rows are in packages/core/test/scene-plugins-contained.test.ts).
    expect(containedToolsHold(server, { capabilities: manifest.capabilities, wrappedNetwork: false, fenced: true })).toBe(false);
    expect(FILE_TOOLS).toHaveLength(2);
  });
});

describe("the look", () => {
  test("Open model and Save as are drawn like the 3D bar's buttons: the bar's class, from a stylesheet the manifest lists, with theme tokens only", async () => {
    const { TOKEN_NAMES } = await import("@waifucave/moss-plugin-sdk");
    expect(manifest.client.css).toEqual(["client/styles.css"]);
    const source = readFileSync(join(root, "client", "index.tsx"), "utf8");
    expect(source).toMatch(/<button type="button" className="moss-scene-files__control"/);
    expect(source).toMatch(/<select className="moss-scene-files__control"/);
    const css = readFileSync(join(root, "client", "styles.css"), "utf8");
    expect(css).toMatch(/\.moss-scene-files__control \{[^}]*background: var\(--moss-color-raised\)/);
    const known = new Set([...TOKEN_NAMES].map((name) => `--moss-${name.replaceAll(".", "-")}`));
    const named = [...css.matchAll(/var\(\s*(--moss-[a-z0-9-]+)/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(3);
    expect(named.filter((p) => !known.has(p))).toEqual([]);
    expect(named.some((p) => /accent/.test(p))).toBe(false);
  });
});
