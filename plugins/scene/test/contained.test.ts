// The 3D tools are display-only (`contained`): they raise no card at the default level, as the registry's own rule judges
// them for this plugin's tree (a top-level plugin the user's OK covers, holding no capability past `shell.control`).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pluginToolContained, pluginToolReadOnly } from "../../../packages/core/src/registry/read-only-tools";
import { SCENE_TOOLS } from "../host/tools";

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "moss.json"), "utf8"));

/** A registry holding this plugin as the build's approved, running top-level plugin. */
function registry(id = "scene", m: Record<string, unknown> = manifest) {
  const record = { id, dev: false, state: "running", okHash: "h", treeHash: "h", capabilities: [], manifest: { ...m, id }, provenance: {} };
  return { get: (x: string) => (x === id ? record : undefined), list: () => [record] } as never;
}

describe("the 3D tools are contained", () => {
  test("every tool the server offers is on its contained list, and none on another", () => {
    const server = manifest.contributes.mcpServers.scene;
    expect([...server.contained].sort()).toEqual(SCENE_TOOLS.map((t) => t.name).sort());
    expect(server.readOnly).toBeUndefined();
  });

  test("each one is contained for the top-level tree, with no card", () => {
    for (const t of SCENE_TOOLS) expect(pluginToolContained(registry(), "scene", "scene", t.name, { fenced: true })).toBe(true);
  });

  test("a tool the server does not list is not, and the same tools as a child's list never count", () => {
    expect(pluginToolContained(registry(), "scene", "scene", "scene_export", { fenced: true })).toBe(false);
    expect(pluginToolContained(registry("moss/scene"), "moss/scene", "scene", "scene_add", { fenced: true })).toBe(false);
    expect(pluginToolReadOnly(registry(), "scene", "scene", "scene_read", { fenced: true })).toBe(false);
  });

  test("holding a file capability would end it (the reason the files part is another plugin)", () => {
    const withFiles = { ...manifest, capabilities: [...manifest.capabilities, "files"] };
    expect(pluginToolContained(registry("scene", withFiles), "scene", "scene", "scene_add", { fenced: true })).toBe(false);
  });
});
