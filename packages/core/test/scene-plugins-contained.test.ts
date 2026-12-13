// The registry's call-time rule for the 3D plugins' tools: the scene editor's tools are contained for its top-level tree (no card at
// the default level), the files plugin's never are, and a child's list never counts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pluginToolContained, pluginToolReadOnly } from "../src/registry/read-only-tools";

const read = (plugin: string) => JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "..", "plugins", plugin, "moss.json"), "utf8")) as { id: string; capabilities?: string[]; contributes: { mcpServers: Record<string, { contained?: string[] }> } };
const scene = read("scene");
const files = read("scene-files");

/** A registry holding one plugin as the approved, running record the user's OK (or the build's grant) covers. */
function registry(id: string, manifest: object) {
  const record = { id, dev: false, state: "running", okHash: "h", treeHash: "h", capabilities: [], manifest: { ...manifest, id }, provenance: {} };
  return { get: (x: string) => (x === id ? record : undefined), list: () => [record] } as never;
}

describe("the 3D plugins' tools in the registry", () => {
  test("each of the scene editor's tools is contained for the top-level tree, with no card", () => {
    const names = scene.contributes.mcpServers.scene!.contained!;
    expect(names).toHaveLength(15);
    for (const t of ["scene_rig", "scene_pose", "scene_pose_reset"]) expect(names).toContain(t);
    for (const t of names) expect(pluginToolContained(registry("scene", scene), "scene", "scene", t, { fenced: true }), t).toBe(true);
  });

  test("a tool the server does not list, the same list as a child's, and a read-only claim are not", () => {
    expect(pluginToolContained(registry("scene", scene), "scene", "scene", "scene_export", { fenced: true })).toBe(false);
    expect(pluginToolContained(registry("moss/scene", scene), "moss/scene", "scene", "scene_add", { fenced: true })).toBe(false);
    expect(pluginToolReadOnly(registry("scene", scene), "scene", "scene", "scene_read", { fenced: true })).toBe(false);
  });

  test("the files plugin's tools are on no card-free list, so they keep the normal rule", () => {
    const server = files.contributes.mcpServers["scene-files"]!;
    for (const list of ["readOnly", "contained", "webSearch", "webFetch"]) expect((server as Record<string, unknown>)[list]).toBeUndefined();
    for (const t of ["scene_add_model", "scene_export"]) {
      expect(pluginToolContained(registry("scene-files", files), "scene-files", "scene-files", t, { fenced: true }), t).toBe(false);
      expect(pluginToolReadOnly(registry("scene-files", files), "scene-files", "scene-files", t, { fenced: true }), t).toBe(false);
    }
  });

  test("a scene editor holding `files` would lose it", () => {
    const withFiles = { ...scene, capabilities: [...(scene.capabilities ?? []), "files"] };
    expect(pluginToolContained(registry("scene", withFiles), "scene", "scene", "scene_add", { fenced: true })).toBe(false);
  });
});
