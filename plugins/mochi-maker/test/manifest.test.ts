// The manifest validates as a top-level bundled plugin, and what it names exists: the panel's component, the host's server and
// tools, the capability it asks for, and the editor pin.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES, validateManifest } from "@waifucave/moss-plugin-sdk";
import { READ_ONLY_TOOLS, TOOLS } from "../host/tools";
import * as host from "../host/index";
import { TOOL_NAMES } from "../shared/protocol";

const root = join(import.meta.dir, "..");
const raw = readFileSync(join(root, "moss.json"), "utf8");
const manifest = JSON.parse(raw) as {
  id: string; client: { entry: string }; host: { entry: string; process?: string; outside?: unknown; programs?: unknown }; capabilities: string[];
  contributes: { ui: { spot: string; key: string; title: string; component: string; when?: { session?: string }; icon?: string }[]; mcpServers: Record<string, { type: string; readOnly: string[] }> };
};

describe("moss.json", () => {
  test("the manifest validates", () => {
    const report = validateManifest(raw, { folderName: "mochi-maker", bundled: true, file: "moss.json" });
    expect(report.issues.filter((i) => i.severity === "error").map((i) => `${i.code} ${i.path}: ${i.message}`)).toEqual([]);
  });

  test("it is a top-level plugin named by its folder, with a panel of its own", () => {
    expect(manifest.id).toBe("mochi-maker");
    const panel = manifest.contributes.ui.find((u) => u.spot === "panel");
    expect(panel?.key).toBe("mochi-maker");
    expect(panel?.title).toBe("Mochi Maker");
    expect(panel?.when?.session).toBe("coding");
    expect(existsSync(join(root, panel?.icon ?? "none"))).toBe(true);
    expect(existsSync(join(root, "assets", "icon.svg"))).toBe(true);
  });

  test("the panel's component and the host's entry exist", () => {
    expect(readFileSync(join(root, manifest.client.entry), "utf8")).toMatch(/export function MochiPanel\b/);
    expect(existsSync(join(root, manifest.host.entry))).toBe(true);
    expect(typeof host.start).toBe("function");
    expect(typeof host.mcp.editor).toBe("function");
  });

  test("the host half runs no programs and reaches nothing outside; it asks for files only", () => {
    expect(manifest.host.outside).toBeUndefined();
    expect(manifest.host.programs).toBeUndefined();
    expect(manifest.capabilities).toEqual(["files"]);
    expect(CAPABILITIES.some((c) => c.name === "files")).toBe(true);
  });

  test("the server is a host server whose tools are the mochi_* set; the read-only ones are real tools", () => {
    const server = manifest.contributes.mcpServers.editor;
    expect(server?.type).toBe("host");
    expect(Object.keys(manifest.contributes.mcpServers)).toEqual(["editor"]);
    expect(TOOLS.map((t) => t.name)).toEqual([...TOOL_NAMES]);
    expect(server?.readOnly).toEqual([...READ_ONLY_TOOLS]);
    for (const t of server?.readOnly ?? []) expect(TOOL_NAMES as readonly string[]).toContain(t);
    // Nothing that changes the model or the person's files is on the no-card list. A look may set the pose: it puts it back.
    for (const t of ["mochi_run", "mochi_undo", "mochi_redo", "mochi_export", "mochi_export_movie"]) expect(server?.readOnly).not.toContain(t);
  });

  test("the editor is pinned to a release tag, a commit, an address, a SHA-256 and a size; the build file's pin is the lock's, and the manifest has no downloads", () => {
    const lock = JSON.parse(readFileSync(join(root, "editor-lock.json"), "utf8")) as Record<string, unknown>;
    expect(lock.repo).toBe("waifucave/Mochi-Maker");
    expect(lock.tag).toBe("v0.1.1");
    expect(String(lock.commit)).toMatch(/^[0-9a-f]{40}$/);
    expect(String(lock.url)).toMatch(/^https:\/\/github\.com\/waifucave\/Mochi-Maker\/releases\/download\/v0\.1\.1\//);
    expect(String(lock.sha256)).toMatch(/^[0-9a-f]{64}$/);
    expect(lock.size).toBe(561341);
    expect((manifest as { downloads?: unknown }).downloads).toBeUndefined();
    const build = JSON.parse(readFileSync(join(root, "moss.build.json"), "utf8")) as { fetch: { all: { url: string; sha256: string; into: string; format: string; strip: number }[] } };
    expect(build.fetch.all).toEqual([{ url: lock.url as string, sha256: lock.sha256 as string, into: "editors/editor-web", format: "zip", strip: 0 }]);
  });

  test("the editor's license travels with the plugin", () => {
    expect(readFileSync(join(root, "LICENSES", "mochi-maker-LICENSE.txt"), "utf8")).toMatch(/^MIT License/);
  });
});
