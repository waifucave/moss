// The manifest validates as a top-level bundled plugin, its pins are the published lock block's, its servers are the ones the
// host half picks from, and its OK card, read for each system, names the server it runs as you, a file MOSS ships.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { API_CALLS, describeOk, OUTSIDE_SERVER_RESTARTED_EVENT, validateManifest } from "@waifucave/moss-plugin-sdk";
import { MANIFEST_SERVERS, SERVER_ENTRIES } from "../shared/plan";
import { RESTARTED_EVENT } from "../shared/protocol";

const root = join(import.meta.dir, "..");
const raw = readFileSync(join(root, "moss.json"), "utf8");
interface Download { url: string; sha256: string; size: number; unpack: string; root: string; title: string; platform: string }
const manifest = JSON.parse(raw) as {
  id: string; name: string; client: { entry: string }; host: { entry: string; process: string; outside: { servers: { name: string; program: string }[]; programs?: unknown } }; capabilities: string[];
  contributes: { ui: { spot: string; key: string; title: string; component: string; when?: { session?: string }; icon?: string }[] };
  downloads?: Record<string, Download>;
};
const lock = JSON.parse(readFileSync(join(root, "editor-lock.json"), "utf8")) as {
  repo: string; tag: string; commit: string; license: string;
  platforms: Record<string, { asset: string; url: string; sha256: string; size: number; unpack: string; root: string }>;
};

describe("moss.json", () => {
  test("the manifest validates", () => {
    const report = validateManifest(raw, { folderName: "vscode", bundled: true, file: "moss.json" });
    expect(report.issues.filter((i) => i.severity === "error").map((i) => `${i.code} ${i.path}: ${i.message}`)).toEqual([]);
  });

  test("it is a top-level plugin named MOSS Editor, with a panel of its own in coding sessions", () => {
    expect(manifest.id).toBe("vscode");
    expect(manifest.name).toBe("MOSS Editor");
    const panel = manifest.contributes.ui.find((u) => u.spot === "panel");
    expect(panel).toMatchObject({ key: "vscode", title: "MOSS Editor", component: "EditorPanel", when: { session: "coding" } });
    expect(existsSync(join(root, panel?.icon ?? "none"))).toBe(true);
    expect(readFileSync(join(root, manifest.client.entry), "utf8")).toMatch(/export function EditorPanel\b/);
    expect(existsSync(join(root, manifest.host.entry))).toBe(true);
    expect(manifest.host.process).toBe("own");
    // Reads sessions (the panel's own session's computer and folder); runs no program but its servers.
    expect(manifest.capabilities).toEqual(["sessions.read"]);
    expect(manifest.host.outside.programs).toBeUndefined();
  });

  test("the pins are the published lock block's: the release, the commit, and each archive's address, SHA-256 and size", () => {
    expect(lock.repo).toBe("waifucave/moss-editor");
    expect(lock.tag).toBe("v1.150.0-moss.2");
    expect(lock.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(lock.license).toBe("MIT");
    // The lock block's own figures (park/L8/moss-editor-lock-block.md, run 48852037872).
    const published = {
      "darwin-arm64": { sha256: "757c4879c6f50fd2e3d0bcc85fb6316c80551f9ba88e145c2637abc2fbb289a6", size: 88215177, asset: "moss-editor-server-darwin-arm64-web.tar.gz", unpack: "tar.gz" },
      "linux-x64": { sha256: "acac3b6aa06d3344268c11ac82baf20555009f7b80d9e3e55b84d389ae5f5e3e", size: 94149795, asset: "moss-editor-server-linux-x64-web.tar.gz", unpack: "tar.gz" },
      "linux-arm64": { sha256: "d86f04c14fb2bfcb6731b005cde9d683942b38d45892b8b35fe23596246ac55b", size: 91906671, asset: "moss-editor-server-linux-arm64-web.tar.gz", unpack: "tar.gz" },
      "windows-x64": { sha256: "6da4b6661e00a2bdbd7d23ccf672facf932314cc7c5a3a97149867d1dacfa19d", size: 86893907, asset: "moss-editor-server-win32-x64-web.zip", unpack: "zip" },
    } as const;
    expect(Object.keys(lock.platforms).sort()).toEqual(Object.keys(published).sort());
    const base = `https://github.com/${lock.repo}/releases/download/${lock.tag}/`;
    for (const [platform, want] of Object.entries(published)) {
      const got = lock.platforms[platform]!;
      expect([platform, got.url, got.sha256, got.size, got.unpack]).toEqual([platform, `${base}${want.asset}`, want.sha256, want.size, want.unpack]);
      expect([platform, got.root]).toEqual([platform, want.asset.replace(/\.(tar\.gz|zip)$/, "")]);
    }
  });

  test("it fetches nothing when opened: no `downloads`; the release stages each system's pinned archive (moss.build.json: the lock's address and SHA-256, one top folder dropped) into server/", () => {
    expect(manifest.downloads).toBeUndefined();
    const build = JSON.parse(readFileSync(join(root, "moss.build.json"), "utf8")) as { build: number; fetch: Record<string, { url: string; sha256: string; into: string; format: string; strip?: number; executables?: Record<string, { entitlements?: string[] }> }[]> };
    expect(build.build).toBe(1);
    expect(Object.keys(build.fetch).sort()).toEqual(["darwin-arm64", "linux-arm64", "linux-x64", "windows-x64"]);
    for (const [platform, entries] of Object.entries(build.fetch)) {
      const pin = lock.platforms[platform]!;
      expect(entries).toHaveLength(1);
      expect([platform, entries[0]!.url, entries[0]!.sha256, entries[0]!.into, entries[0]!.format, entries[0]!.strip]).toEqual([platform, pin.url, pin.sha256, "server", pin.unpack, undefined]);
      // The one file left out of the staged server on every system (the bundled debugger's readme; see moss.build.json).
      expect((entries[0] as { exclude?: string[] }).exclude).toEqual(["extensions/ms-vscode.js-debug/readme.md"]);
    }
    expect(JSON.stringify(build)).not.toContain("darwin-x64");
    // The node binary: on macOS signed again with exactly what V8 needs (it writes machine code and runs it); nowhere else an entitlement.
    expect(build.fetch["darwin-arm64"]![0]!.executables).toEqual({ node: { entitlements: ["com.apple.security.cs.allow-jit", "com.apple.security.cs.allow-unsigned-executable-memory"] } });
    expect(build.fetch["linux-x64"]![0]!.executables).toEqual({ node: {} });
    expect(build.fetch["windows-x64"]![0]!.executables).toBeUndefined();
  });

  test("the servers are the entries the host half picks from, each a file the release staged in server/", () => {
    expect(manifest.host.outside.servers).toEqual([...MANIFEST_SERVERS]);
    expect(SERVER_ENTRIES.map((e) => e.program)).toEqual(["staged:server/node", "staged:server/node", "staged:server/node", "staged:server/node"]);
    for (const s of manifest.host.outside.servers) expect(s.program).toMatch(/^staged:server\/node$/);
  });

  test("the restart event is the engine's, and outside.serve and outside.stop are served calls of a host half's own process", () => {
    expect(RESTARTED_EVENT).toBe(OUTSIDE_SERVER_RESTARTED_EVENT);
    for (const call of ["outside.serve", "outside.stop"] as const) expect(API_CALLS[call]).toEqual({ where: "own" });
  });

  test("the license travels with the plugin", () => {
    expect(readFileSync(join(root, "LICENSES", "moss-editor-LICENSE.txt"), "utf8")).toMatch(/^MIT License/);
  });
});

describe("the OK card, read for each system", () => {
  // The platforms of each OS the card is written for, named here: a row never reads the runner's own arch.
  const PLATFORMS = { macos: ["darwin-arm64"], windows: ["windows-x64"], linux: ["linux-x64", "linux-arm64"] } as const;
  const report = validateManifest(raw, { folderName: "vscode", bundled: true, file: "moss.json" });
  const card = async (os: "macos" | "windows" | "linux") => describeOk(report, { os, platform: PLATFORMS[os] }).join("\n");

  test("it says it runs a program as you outside MOSS's sandbox, kept running as a server on this environment, a file MOSS's build ships, and that its panel shows pages its servers serve", async () => {
    for (const os of ["macos", "linux", "windows"] as const) {
      const text = await card(os);
      expect(text).toContain("Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running as a server on this environment");
      expect(text).toContain("Its panel shows pages its own servers serve on this environment.");
      expect(text).toContain("which MOSS's build ships");
    }
  });

  test("it fetches nothing: the card has no download line on any system", async () => {
    for (const os of ["macos", "linux", "windows"] as const) {
      const text = await card(os);
      expect(text).not.toContain("It downloads");
      expect(text).not.toContain("github.com");
    }
  });
});
