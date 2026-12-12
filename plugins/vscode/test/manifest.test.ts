// The manifest validates as a top-level bundled plugin, its pins are the published lock block's, its servers are the ones the
// host half picks from, and its OK card, read for each system, names the server it runs as you and the download it fetches.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API_CALLS, describeOk, OUTSIDE_SERVER_RESTARTED_EVENT, validateManifest } from "@waifucave/moss-plugin-sdk";
import { validatePluginFolder } from "../../../packages/core/src/registry/validate";
import { SERVER_ENTRIES } from "../shared/plan";
import { RESTARTED_EVENT } from "../shared/protocol";

const root = join(import.meta.dir, "..");
const raw = readFileSync(join(root, "moss.json"), "utf8");
interface Download { url: string; sha256: string; size: number; unpack: string; root: string; title: string; platform: string }
const manifest = JSON.parse(raw) as {
  id: string; name: string; client: { entry: string }; host: { entry: string; process: string; outside: { servers: { name: string; program: string }[]; programs?: unknown } }; capabilities: string[];
  contributes: { ui: { spot: string; key: string; title: string; component: string; when?: { session?: string }; icon?: string }[] };
  downloads: Record<string, Download>;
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
    expect(lock.tag).toBe("v1.150.0-moss.1");
    expect(lock.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(lock.license).toBe("MIT");
    // The lock block's own figures (park/L8/moss-editor-lock-block.md, run 48852037872).
    const published = {
      "darwin-arm64": { sha256: "99ae8de7f46757e86bd507dcec926fe123044e76f620cb8b26bee726814288f3", size: 88209892, asset: "moss-editor-server-darwin-arm64-web.tar.gz", unpack: "tar.gz" },
      "linux-x64": { sha256: "0773d727a2f7a8a18c5e1077b9276cc33b869bc8bc9955d5e78f50a8f51297da", size: 94140930, asset: "moss-editor-server-linux-x64-web.tar.gz", unpack: "tar.gz" },
      "linux-arm64": { sha256: "f5faa775c7dbea9962d3e66911fcef76d72d823df7164b941f1f60f8b332c009", size: 91903651, asset: "moss-editor-server-linux-arm64-web.tar.gz", unpack: "tar.gz" },
      "windows-x64": { sha256: "94d20a2ed465f90c4f77100b138bbf666dcdb3492971ccd14b6b2419a31eb089", size: 86885293, asset: "moss-editor-server-win32-x64-web.zip", unpack: "zip" },
    } as const;
    expect(Object.keys(lock.platforms).sort()).toEqual(Object.keys(published).sort());
    const base = `https://github.com/${lock.repo}/releases/download/${lock.tag}/`;
    for (const [platform, want] of Object.entries(published)) {
      const got = lock.platforms[platform]!;
      expect([platform, got.url, got.sha256, got.size, got.unpack]).toEqual([platform, `${base}${want.asset}`, want.sha256, want.size, want.unpack]);
      expect([platform, got.root]).toEqual([platform, want.asset.replace(/\.(tar\.gz|zip)$/, "")]);
    }
  });

  test("the manifest's downloads are the lock's, one for each system, each for its own platform; macOS on Intel has none", () => {
    expect(Object.keys(manifest.downloads).sort()).toEqual(["editor-darwin-arm64", "editor-linux-arm64", "editor-linux-x64", "editor-windows-x64"]);
    for (const [name, d] of Object.entries(manifest.downloads)) {
      const platform = name.slice("editor-".length);
      const pin = lock.platforms[platform]!;
      expect([name, d]).toEqual([name, { url: pin.url, sha256: pin.sha256, size: pin.size, unpack: pin.unpack, root: pin.root, title: "MOSS Editor server", platform }]);
      expect(d.size).toBeLessThan(256 * 1024 * 1024);
    }
    expect(JSON.stringify(manifest)).not.toContain("darwin-x64");
  });

  test("the servers are the entries the host half picks from: one for each system, a file of its own download", () => {
    expect(manifest.host.outside.servers).toEqual(SERVER_ENTRIES.map((e) => ({ name: e.name, program: e.program })));
    for (const s of manifest.host.outside.servers) {
      const download = /^download:([a-z0-9-]+)\/(.+)$/.exec(s.program);
      expect(download?.[1]).toBe(s.name);
      expect(manifest.downloads[s.name]).toBeDefined();
    }
    expect(manifest.host.outside.servers.map((s) => s.program.split("/").pop())).toEqual(["node", "node", "node", "node.exe"]);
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
  // The plugin's own files as installed: a folder named for it, without the workspace's links (`node_modules`) or its tests.
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "vscode-plugin-")));
  afterAll(() => rmSync(temp, { recursive: true, force: true }));
  const installed = join(temp, "vscode");
  cpSync(root, installed, { recursive: true, filter: (from) => !/(^|[\\/])(node_modules|test)([\\/]|$)/.test(from.slice(root.length)) });
  // The platforms of each OS the card is written for, named here: a row never reads the runner's own arch.
  const PLATFORMS = { macos: ["darwin-arm64"], windows: ["windows-x64"], linux: ["linux-x64", "linux-arm64"] } as const;
  const report = validateManifest(raw, { folderName: "vscode", bundled: true, file: "moss.json" });
  const card = async (os: "macos" | "windows" | "linux") => describeOk(report, { os, platform: PLATFORMS[os] }).join("\n");

  test("the folder as installed validates with no error on each OS", async () => {
    for (const os of ["macos", "windows", "linux"] as const) {
      const v = await validatePluginFolder(installed, { os, bundled: true });
      expect(v.issues.filter((i) => i.severity === "error").map((i) => `${os} ${i.code}: ${i.message}`)).toEqual([]);
      expect(v.okText.join("\n")).toContain("Careful: it runs a program as you");
    }
  });

  test("it says it runs a program as you outside MOSS's sandbox, kept running as a server on this computer, and that its panel shows pages its servers serve", async () => {
    for (const os of ["macos", "linux", "windows"] as const) {
      const text = await card(os);
      expect(text).toContain("Careful: it runs a program as you, outside MOSS's sandbox, and keeps it running as a server on this computer");
      expect(text).toContain("Its panel shows pages its own servers serve on this computer.");
      expect(text).toContain("from its download editor-");
    }
  });

  test("it names only this system's server: one line on macOS and on Windows, two on Linux (x64 and arm64), and one on linux-x64", async () => {
    const servers = (text: string) => text.split("\n").filter((l) => l.startsWith("Careful: it runs a program as you"));
    expect(servers(await card("macos"))).toHaveLength(1);
    expect(servers(await card("windows"))).toHaveLength(1);
    expect(servers(await card("linux"))).toHaveLength(2);
    const x64 = describeOk(report, { os: "linux", platform: "linux-x64" });
    expect(servers(x64.join("\n"))).toHaveLength(1);
    expect(x64.join("\n")).toContain('its server "editor-linux-x64"');
    expect(x64.join("\n")).not.toContain("editor-linux-arm64");
    expect(x64.join("\n")).not.toContain("editor-darwin");
    expect(x64.join("\n")).toContain("Its panel shows pages its own servers serve on this computer.");
  });

  test("it names the one download this system fetches, with its size", async () => {
    const line = (text: string) => text.split("\n").filter((l) => l.startsWith('It downloads "MOSS Editor server"'));
    const mac = await card("macos");
    expect(line(mac)).toEqual(['It downloads "MOSS Editor server" (about 88 MB) from github.com when it first needs it, checked against the hash in its manifest.']);
    expect(mac).toContain("from its download editor-darwin-arm64");
    const windows = await card("windows");
    expect(line(windows)).toEqual(['It downloads "MOSS Editor server" (about 87 MB) from github.com when it first needs it, checked against the hash in its manifest.']);
    expect(windows).toContain("node.exe from its download editor-windows-x64");
    const linux = await card("linux");
    expect(line(linux)).toHaveLength(2);
    expect(linux).toContain("from its download editor-linux-x64");
    expect(linux).toContain("from its download editor-linux-arm64");
  });
});
