// The manifest validates as a top-level bundled plugin, and what it names exists: the panel's component, the host's entry, the baguette pin,
// the two programs and nothing else outside the sandbox.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateManifest } from "@waifucave/moss-plugin-sdk";
import { BAGUETTE, DOWNLOAD, PLUTIL, SIPS, XCRUN } from "../shared/protocol";
import { AGENT_SPAWNS } from "../host/simulator";
import * as host from "../host/index";
import { SPAWNS_ENTRY } from "../host/stream-source";

const root = join(import.meta.dir, "..");
const raw = readFileSync(join(root, "moss.json"), "utf8");
const manifest = JSON.parse(raw) as {
  id: string; client: { entry: string; css?: string[] };
  host: { entry: string; process?: string; programs?: unknown; outside?: { programs?: string[]; servers?: unknown; spawns?: { name: string; program: string }[] } };
  capabilities?: string[];
  downloads?: Record<string, { url: string; sha256: string; size: number; unpack: string; root?: string; platform?: string }>;
  contributes: { ui: { spot: string; key: string; component: string; when?: { session?: string }; icon?: string }[]; locales?: { lang: string; file: string }[] };
};

describe("moss.json", () => {
  test("the manifest validates", () => {
    const report = validateManifest(raw, { folderName: "preview", bundled: true, file: "moss.json" });
    expect(report.issues.filter((i) => i.severity === "error").map((i) => `${i.code} ${i.path}: ${i.message}`)).toEqual([]);
  });

  test("it is a top-level plugin named by its folder, with a panel for coding sessions", () => {
    expect(manifest.id).toBe("preview");
    const panel = manifest.contributes.ui.find((u) => u.spot === "panel");
    expect(panel?.key).toBe("preview");
    expect(panel?.when?.session).toBe("coding");
    expect(existsSync(join(root, panel?.icon ?? "none"))).toBe(true);
    expect(readFileSync(join(root, manifest.client.entry), "utf8")).toMatch(/export function PreviewPanel\b/);
    for (const css of manifest.client.css ?? []) expect(existsSync(join(root, css))).toBe(true);
    expect(existsSync(join(root, manifest.host.entry))).toBe(true);
    expect(typeof host.start).toBe("function");
  });

  test("baguette 0.5.9 is pinned: its release address, SHA-256, size, platform and the archive's folder", () => {
    const d = manifest.downloads?.[DOWNLOAD];
    expect(Object.keys(manifest.downloads ?? {})).toEqual([DOWNLOAD]);
    expect(d?.url).toBe("https://github.com/tddworks/baguette/releases/download/v0.5.9/baguette_v0.5.9_macOS_arm64.tar.gz");
    expect(d?.sha256).toBe("562541972d65cd5c60f71f1aad8764ef0bb9c497862f1d0c46b48b6d96047776");
    expect(d?.size).toBe(45_994_033);
    expect(d?.unpack).toBe("tar.gz");
    expect(d?.root).toBe("baguette-v0.5.9-macOS-arm64");
    expect(d?.platform).toBe("darwin-arm64");
  });

  test("outside the sandbox it runs xcrun, plutil, sips and the tool from its own download, and no server, no capability, no program of its own", () => {
    expect(manifest.host.process).toBe("own");
    expect(manifest.host.outside?.programs).toEqual([XCRUN, PLUTIL, SIPS, BAGUETTE]);
    expect(BAGUETTE).toBe(`download:${DOWNLOAD}/Baguette`);
    expect(manifest.host.outside?.servers).toBeUndefined();
    expect(manifest.host.programs).toBeUndefined();
    expect(manifest.capabilities ?? []).toEqual([]);
  });

  test("the coding session can use the Mac server without ticking a per-computer server first", () => {
    const server = JSON.parse(raw).contributes.mcpServers.preview;
    expect(server).toMatchObject({ type: "host", scope: "agents", when: { os: ["macos"] } });
    expect(server.perComputer).toBeUndefined();
  });

  test("the stream's program is a spawn the manifest names (host.outside.spawns), the baguette download's file, by the name the host half uses", () => {
    expect(manifest.host.outside?.spawns).toEqual(["stream", "input", ...AGENT_SPAWNS].map((name) => ({ name, program: BAGUETTE })));
    expect(manifest.host.outside?.spawns).toContainEqual(SPAWNS_ENTRY);
  });

  test("its English and Japanese tables have the same keys", () => {
    expect(manifest.contributes.locales).toEqual([{ lang: "en", file: "locales/en.json" }, { lang: "ja", file: "locales/ja.json" }]);
    const en = JSON.parse(readFileSync(join(root, "locales/en.json"), "utf8")) as { strings: Record<string, string> };
    const ja = JSON.parse(readFileSync(join(root, "locales/ja.json"), "utf8")) as { strings: Record<string, string> };
    expect(Object.keys(ja.strings).sort()).toEqual(Object.keys(en.strings).sort());
    expect(Object.keys(en.strings).length).toBeGreaterThan(10);
    for (const k of Object.keys(en.strings)) expect(k.startsWith("preview.")).toBe(true);
  });
});
