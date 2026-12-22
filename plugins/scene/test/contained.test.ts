// The 3D tools are display-only (`contained`): they raise no card at the default level when the plugin's tree holds no
// capability past `CONTAINED_TOOL_CAPABILITIES` and reaches no network (the SDK's `containedToolsHold`, the rule the OK card and the
// call-time check share). The registry's own call-time rows for this manifest are packages/core/test/scene-plugins-contained.test.ts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { containedToolsHold, CONTAINED_TOOL_CAPABILITIES } from "@waifucave/moss-plugin-sdk";
import { SCENE_TOOLS } from "../host/tools";

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "moss.json"), "utf8"));
const server = manifest.contributes.mcpServers.scene;
const tree = (capabilities: readonly string[]) => ({ capabilities, wrappedNetwork: false, fenced: true });

describe("the 3D tools are contained", () => {
  test("every tool the server offers is on its contained list, none is read-only, and the manifest is a top-level one (it has an id)", () => {
    expect([...server.contained].sort()).toEqual(SCENE_TOOLS.map((t) => t.name).sort());
    expect(server.readOnly).toBeUndefined();
    expect(manifest.id).toBe("scene");
  });

  test("the tree's capabilities are all in the contained list, so the list holds", () => {
    for (const c of manifest.capabilities) expect(CONTAINED_TOOL_CAPABILITIES).toContain(c);
    expect(containedToolsHold(server, tree(manifest.capabilities))).toBe(true);
  });

  test("holding a file capability would end it (the reason the files part is another plugin)", () => {
    expect(containedToolsHold(server, tree([...manifest.capabilities, "files"]))).toBe(false);
  });
});
