// The Office plugin's manifest: valid, its three panels and the previews that reach them, its pinned downloads (the
// same as the editors' table), its read-only tools (the same as the server's), its files present, and no ArtCraft
// name or mark where its brand terms keep it out (its name, titles, icons, description).
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateManifest } from "@waifucave/moss-plugin-sdk";
import { APPS, appForFile } from "../shared/apps";
import { READ_ONLY_TOOLS, TOOLS } from "../host/tools";
import * as client from "../client/index";
import * as host from "../host/index";

const ROOT = join(import.meta.dir, "..");
const raw = readFileSync(join(ROOT, "moss.json"), "utf8");
const m = JSON.parse(raw) as {
  id: string; name: string; description: string; capabilities: string[]; host: { entry: string; process?: string };
  downloads: Record<string, { url: string; sha256: string; size: number; unpack: string; root: string; title: string }>;
  contributes: { ui: { spot: string; id: string; key: string; title?: string; icon?: string; component: string }[]; mcpServers: Record<string, { type: string; readOnly: string[]; instructions: string }> };
};

describe("the Office manifest", () => {
  test("is valid, as a top-level plugin named for its folder", () => {
    const r = validateManifest(raw, { folderName: "office" });
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.ok).toBe(true);
    expect(m.id).toBe("office");
  });

  test("three panels on every tab, each drawn by a component the client exports", () => {
    const panels = m.contributes.ui.filter((u) => u.spot === "panel");
    expect(panels.map((p) => [p.key, p.title])).toEqual([["documents", "Documents"], ["sheets", "Sheets"], ["slides", "Slides"]]);
    for (const p of panels) {
      expect((p as { when?: unknown }).when).toBeUndefined();
      expect(typeof (client as Record<string, unknown>)[p.component]).toBe("function");
      expect(existsSync(join(ROOT, p.icon!))).toBe(true);
    }
    expect(APPS.map((a) => a.panel)).toEqual(panels.map((p) => p.key) as never);
  });

  test("the Files panel's preview of each office type reaches its editor's panel", () => {
    const previews = m.contributes.ui.filter((u) => u.spot === "file.preview");
    for (const app of APPS) for (const t of app.mediaTypes) expect(previews.some((p) => p.key === t && p.component === "OfficePreview")).toBe(true);
    expect(previews.length).toBe(APPS.flatMap((a) => a.mediaTypes).length);
  });

  test("each editor's formats are offered through file.open, under its panel's title, and reach the same component", () => {
    const opens = m.contributes.ui.filter((u) => u.spot === "file.open");
    const panels = m.contributes.ui.filter((u) => u.spot === "panel");
    expect(opens.map((o) => o.title)).toEqual(panels.map((p) => p.title));
    for (const [i, app] of APPS.entries()) {
      const o = opens[i] as unknown as { title: string; extensions: string[]; component: string };
      expect(o.title).toBe(app.title);
      expect(o.component).toBe("OfficePreview");
      for (const ext of [...app.writes, ...app.importOnly.filter((e) => e !== "csv" && e !== "tsv")]) expect(o.extensions).toContain(ext);
      for (const ext of o.extensions) expect(appForFile(`a.${ext}`)?.id).toBe(app.id);
    }
  });

  test("the downloads are the pinned web builds of the editors MOSS doesn't build (Sheets' comes with MOSS), each unpacked from its root folder, and each app's command-line program for each platform", () => {
    expect(Object.keys(m.downloads).filter((n) => !n.includes("-cli-")).sort()).toEqual(APPS.filter((a) => a.bundled === undefined).map((a) => a.id).sort());
    expect(APPS.filter((a) => a.bundled !== undefined).map((a) => [a.id, a.bundled])).toEqual([["gridcraft", "editors/gridcraft-web"]]);
    for (const app of APPS.filter((a) => a.bundled === undefined)) {
      const d = m.downloads[app.id]!;
      expect(d.size).toBe(app.size);
      expect(d.unpack).toBe("zip");
      expect(d.url).toBe(`https://github.com/storytold/${app.id}/releases/download/v${app.version}/${app.id}-web-${app.version}.zip`);
      expect(d.root).toBe(`${app.id}-web-${app.version}`);
      expect(d.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(m.downloads.gridcraft).toBeUndefined();
    expect(m.downloads.deckcraft!.sha256).toBe("43df09982a8472b7abf3519b9018c049f3b5024e77f7983ed7fd9644860e0551");
    expect(m.downloads.wordcraft!.sha256).toBe("56bb1f196094694004d5439115df44375d40f852d810f1506e2b443fa4451b3f");
  });

  test("the command-line programs: one per app and platform, the release's own asset pinned by its size and sha256, a root folder, the platform named", () => {
    const platforms = { "darwin-arm64": ["zip", (e: string, v: string) => `${e}-cli-${v}-macos-universal.zip`, (e: string, v: string) => `${e}-cli-${v}-macos-universal`], "linux-x64": ["tar.gz", (e: string, v: string) => `${e}-${v}-linux-x86_64.tar.gz`, (e: string, v: string) => `${e}-${v}-linux-x86_64`], "linux-arm64": ["tar.gz", (e: string, v: string) => `${e}-${v}-linux-aarch64.tar.gz`, (e: string, v: string) => `${e}-${v}-linux-aarch64`], "windows-x64": ["zip", (e: string, v: string) => `${e}-${v}-windows-x64-portable.zip`, (e: string, v: string) => `${e}-${v}-windows-x64-portable`] } as const;
    const all = m.downloads as Record<string, { url: string; sha256: string; size: number; unpack: string; root: string; platform?: string }>;
    for (const app of APPS) {
      for (const [plat, [unpack, asset, root]] of Object.entries(platforms)) {
        const d = all[`${app.id}-cli-${plat}`]!;
        expect(d, `${app.id}-cli-${plat}`).toBeDefined();
        expect(d.url).toBe(`https://github.com/storytold/${app.id}/releases/download/v${app.version}/${asset(app.id, app.version)}`);
        expect([d.unpack, d.root, d.platform]).toEqual([unpack, root(app.id, app.version), plat]);
        expect(d.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(d.size).toBeLessThanOrEqual(256 * 1024 * 1024);
      }
    }
    // The Linux x64 archives are the ones the headless probe measured.
    expect(all["wordcraft-cli-linux-x64"]!.sha256).toBe("c2528a92a18eed37bd19439323cf86fb67d05088b5c9ef925a5105c2e9b5dde7");
    expect(all["photocraft-cli-linux-x64"]).toBeUndefined();
  });

  test("its host runs in a process of its own that may run programs (the command-line programs) with the person's picks out of its fence (they reach it through files.*, so a Save as never replaces the process)", () => {
    const host = (m as unknown as { host: Record<string, unknown> }).host;
    expect([host.process, host.programs]).toEqual(["own", { picks: "files" }]);
  });

  test("its tools: one host server, the read-only ones listed as the server marks them, its instructions present", () => {
    const s = m.contributes.mcpServers.office!;
    expect(s.type).toBe("host");
    expect([...s.readOnly].sort()).toEqual([...READ_ONLY_TOOLS].sort());
    for (const name of s.readOnly) expect(TOOLS.some((t) => t.name === name)).toBe(true);
    expect(TOOLS.map((t) => t.name)).toEqual(["OfficeStatus", "OfficeOpen", "OfficeCommands", "OfficeInspect", "OfficeExecute", "OfficeRequest", "OfficeScreenshot", "OfficeSave"]);
    expect(readFileSync(join(ROOT, s.instructions)).length).toBeLessThanOrEqual(4096);
    expect(typeof host.mcp.office).toBe("function");
    expect(typeof host.ui.open).toBe("function");
  });

  test("Sheets' command bar: a device setting, MOSS's toolbar by default, or GridCraft's ribbon in MOSS's look", () => {
    const s = (m as unknown as { settings: Record<string, { type: string; default: string; scope: string; options: { value: string }[] }> }).settings.sheetsLook!;
    expect([s.type, s.default, s.scope, s.options.map((o) => o.value)]).toEqual(["enum", "toolbar", "device", ["toolbar", "themed"]]);
  });

  test("it asks for files and the window's panels only: no network (the engine downloads)", () => {
    expect([...m.capabilities].sort()).toEqual(["files", "shell.control"]);
    expect(m.capabilities.some((c) => c.startsWith("network"))).toBe(false);
  });

  test("no ArtCraft name in its name, titles, icons or description; the licences and notices are kept", () => {
    const shown = [m.name, m.description, ...m.contributes.ui.map((u) => u.title ?? ""), ...["documents", "sheets", "slides"].map((i) => readFileSync(join(ROOT, "assets", `${i}.svg`), "utf8"))].join("\n");
    expect(shown).not.toMatch(/artcraft/i);
    for (const app of APPS) for (const f of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE"]) expect(readFileSync(join(ROOT, "LICENSES", app.id, f), "utf8").length).toBeGreaterThan(500);
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    expect(readme).toContain("Documents and Slides run WordCraft and DeckCraft by the ArtCraft team (MIT or Apache-2.0), downloaded unmodified from their GitHub releases.");
    expect(readme).toContain("Sheets runs MOSS's own build of GridCraft by the ArtCraft team (MIT or Apache-2.0)");
  });
});
