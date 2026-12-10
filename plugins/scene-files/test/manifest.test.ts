import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { validateManifest } from "@waifucave/moss-plugin-sdk";
import * as host from "../host/index";
import { SceneFileButtons } from "../client";
import { pluginToolContained, pluginToolReadOnly } from "../../../packages/core/src/registry/read-only-tools";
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
    expect(manifest.contributes["scene.models"]).toEqual([{ id: "files", read: "read" }]);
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
    const record = { id: "scene-files", dev: false, state: "running", okHash: "h", treeHash: "h", capabilities: [], manifest, provenance: {} };
    const registry = { get: () => record, list: () => [record] } as never;
    for (const t of FILE_TOOLS) {
      expect(pluginToolContained(registry, "scene-files", "scene-files", t.name, { fenced: true })).toBe(false);
      expect(pluginToolReadOnly(registry, "scene-files", "scene-files", t.name, { fenced: true })).toBe(false);
    }
  });
});
