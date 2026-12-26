// The Creative plugin's manifest: valid, its two panels with plain names, the preview for .pdf only (never .svg), its pinned
// downloads, its read-only tools, its files present, and no ArtCraft name where its brand terms keep it out.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateManifest } from "@waifucave/moss-plugin-sdk";
import { TOKENS, cssVar } from "../../../packages/plugin-sdk/src/catalogs/tokens";
import { APPS, PHOTO, PHOTO_SIZES } from "../shared/apps";
import { LIBRARY, LIBRARY_OPENS } from "../shared/library";
import { READ_ONLY_TOOLS, TOOLS } from "../host/tools";
import * as client from "../client/index";
import * as host from "../host/index";
import { programPath } from "../host/photo";

const ROOT = join(import.meta.dir, "..");
const raw = readFileSync(join(ROOT, "moss.json"), "utf8");
const m = JSON.parse(raw) as {
  id: string; name: string; description: string; capabilities: string[]; host: { entry: string; process?: string; programs?: unknown };
  downloads: Record<string, { url: string; sha256: string; size: number; unpack: string; root: string; title: string }>;
  contributes: { ui: { spot: string; id: string; key: string; title?: string; icon?: string; component: string }[]; mcpServers: Record<string, { type: string; readOnly: string[]; instructions: string }> };
};

describe("the Creative manifest", () => {
  test("is valid, as a top-level plugin named for its folder, with a short id (24+ characters are written as [x] in the app log)", () => {
    const r = validateManifest(raw, { folderName: "creative" });
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.ok).toBe(true);
    expect(m.id).toBe("creative");
    expect(m.id.length).toBeLessThan(24);
  });

  test("five panels with plain names, each drawn by a component the client exports", () => {
    const panels = m.contributes.ui.filter((u) => u.spot === "panel");
    expect(panels.map((p) => [p.key, p.title])).toEqual([["vector", "Vector"], ["pdf", "PDF"], ["design", "Design"], ["photo", "Photo"], ["photos", "Photo library"]]);
    expect(panels[4]!.key).toBe(LIBRARY.panel);
    expect(panels[4]!.title).toBe(LIBRARY.title);
    for (const p of panels) {
      expect(typeof (client as Record<string, unknown>)[p.component]).toBe("function");
      expect(existsSync(join(ROOT, p.icon!))).toBe(true);
    }
    expect(APPS.map((a) => a.panel)).toEqual(panels.slice(0, 4).map((p) => p.key) as never);
  });

  test("the Files panel's preview: .pdf reaches the PDF panel, never .svg (it keeps the stock preview); every preview is the plugin's own component", () => {
    const previews = m.contributes.ui.filter((u) => u.spot === "file.preview");
    expect(previews.some((p) => p.key === "application/pdf")).toBe(true);
    expect(previews.some((p) => /svg/.test(p.key))).toBe(false);
    // Exactly one preview, the PDF's: Vector registers none (an .ai, .eps or .vectorcraft is opened from the panel's Open… or a bot's CreativeOpen).
    expect(previews.map((p) => [p.key, p.component])).toEqual([["application/pdf", "CreativePreview"]]);
    // No preview for an image: the Files panel keeps its stock image preview ("Open in Photo library" is a way in only).
    expect(previews.some((p) => /image/.test(p.key))).toBe(false);
    expect(APPS.find((a) => a.id === "vectorcraft")!.mediaTypes).toEqual([]);
    expect(typeof client.CreativePreview).toBe("function");
  });

  test("Files offers a way in for each type: \"Open in Vector\" for .ai, .eps, .vectorcraft and .svg, \"Open in PDF\" for .pdf, \"Open in Design\" for .figcraft and .fig, each titled as its panel", () => {
    const opens = m.contributes.ui.filter((u) => u.spot === "file.open") as unknown as { title: string; extensions: string[]; component: string }[];
    const vector = APPS.find((a) => a.id === "vectorcraft")!;
    const pdf = APPS.find((a) => a.id === "pdfcraft")!;
    const panelTitle = (key: string) => (m.contributes.ui.find((u) => u.spot === "panel" && u.key === key) as unknown as { title: string }).title;
    const design = APPS.find((a) => a.id === "figcraft")!;
    const photo = APPS.find((a) => a.id === "photocraft")!;
    expect(opens.map((o) => [o.title, o.extensions, o.component])).toEqual([["Vector", ["ai", "eps", "vectorcraft", "svg"], "VectorOpen"], ["PDF", ["pdf"], "PdfOpen"], ["Design", ["figcraft", "fig"], "DesignOpen"], ["Photo", ["psd", "png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp", "gif"], "PhotoOpen"], ["Photo library", [...LIBRARY_OPENS], "LibraryOpen"]]);
    expect(opens.map((o) => o.title)).toEqual([panelTitle(vector.panel), panelTitle(pdf.panel), panelTitle(design.panel), panelTitle(photo.panel), panelTitle(LIBRARY.panel)]);
    for (const o of opens) expect(typeof (client as Record<string, unknown>)[o.component]).toBe("function");
    // Every extension an entry names is one its editor opens.
    for (const e of opens[0]!.extensions) expect(vector.opens).toContain(e);
    expect(pdf.opens).toContain("pdf");
    for (const e of opens[2]!.extensions) expect(design.opens).toContain(e);
    expect([...opens[3]!.extensions].sort()).toEqual([...photo.opens].sort());
    // A .json opens in Design too, but only by a bot or Open…: Files doesn't offer every .json to a design editor.
    expect(opens[2]!.extensions).not.toContain("json");
  });

  test("the five editors are bundled with MOSS (MOSS's own builds), not downloaded: the manifest's only downloads are PhotoCraft's program", () => {
    expect(Object.keys(m.downloads).filter((n) => !n.includes("-cli-"))).toEqual([]);
    expect(APPS.map((a) => [a.id, a.bundled])).toEqual([["vectorcraft", "editors/vectorcraft-web"], ["pdfcraft", "editors/pdfcraft-web"], ["figcraft", "editors/figcraft-web"], ["photocraft", "editors/photocraft-web"]]);
    expect(LIBRARY.bundled).toBe("editors/lightcraft-web");
    expect(LIBRARY.version).toBe("0.22.0");
    expect(JSON.parse(readFileSync(join(ROOT, "moss.placed.json"), "utf8")).placed).toEqual(["editors/figcraft-web", "editors/vectorcraft-web", "editors/pdfcraft-web", "editors/lightcraft-web", "editors/photocraft-web"]);
    const build = JSON.parse(readFileSync(join(ROOT, "moss.build.json"), "utf8")) as { fetch: { all: { into: string }[] } };
    expect(build.fetch.all.map((e) => e.into).sort()).toEqual(["editors/figcraft-web", "editors/lightcraft-web", "editors/pdfcraft-web", "editors/photocraft-web", "editors/vectorcraft-web"]);
  });

  test("PhotoCraft's command-line program: one download per platform, the release's own asset pinned by size and sha256, a root folder, the platform named, under the cap; the card's sizes are the manifest's", () => {
    const all = m.downloads as Record<string, { url: string; sha256: string; size: number; unpack: string; root: string; platform?: string }>;
    const v = PHOTO.version;
    const want: Record<string, [string, string, string, string]> = {
      "darwin-arm64": ["zip", `photocraft-cli-${v}-macos-universal.zip`, `photocraft-cli-${v}-macos-universal`, "5550efeeae6c8998746de67816a5ad5d350a0ac9db20456f6da773810fbf530a"],
      "linux-x64": ["tar.gz", `photocraft-${v}-linux-x86_64.tar.gz`, `photocraft-${v}-linux-x86_64`, "b4fe2594df1481a3c24348ecfaab2611e8594f757373b70975f5802635a27859"],
      "linux-arm64": ["tar.gz", `photocraft-${v}-linux-aarch64.tar.gz`, `photocraft-${v}-linux-aarch64`, "329099cdee20a8bb7938d80e80cf1d19c0b70be1ba359d653aaeb598bad44e7f"],
      "windows-x64": ["zip", `photocraft-${v}-windows-x64-portable.zip`, "", "1ea07afe59fc0e750f3d6bc529fce1834fe36f7985e214e160e84cbe6300b5eb"],
    };
    for (const [plat, [unpack, asset, root, sha]] of Object.entries(want)) {
      const d = all[`photocraft-cli-${plat}`]!;
      expect(d, plat).toBeDefined();
      expect(d.url).toBe(`https://github.com/storytold/photocraft/releases/download/v${v}/${asset}`);
      // The Windows portable zip holds its files at the archive's root (packaging/windows/package.ps1: Compress-Archive -Path <folder>\\*): no `root`.
      expect([d.unpack, d.root ?? "", d.platform, d.sha256]).toEqual([unpack, root, plat, sha]);
      expect(d.size).toBeLessThanOrEqual(256 * 1024 * 1024);
      expect(PHOTO_SIZES[`photocraft-cli-${plat}`]).toBe(d.size);
    }
    expect(Object.keys(all).filter((n) => n.includes("-cli-")).sort()).toEqual(Object.keys(PHOTO_SIZES).sort());
    expect(all["photocraft-cli-windows-x64"]!.size).toBe(216408913);
    // The Windows layout: photocraft-cli.exe at the zip's own root (no top folder), which is where the program path says it is.
    expect(Object.hasOwn(all["photocraft-cli-windows-x64"]!, "root")).toBe(false);
    expect(programPath("win32")).toBe("photocraft-cli.exe");
  });

  test("its host runs in a process of its own that may run programs with the person's picks left to files.* (a Save as pick never replaces the process)", () => {
    expect(m.host).toMatchObject({ process: "own", programs: { picks: "files" } });
    expect(validateManifest(raw, { folderName: "creative" }).ok).toBe(true);
  });

  test("its tools: one host server, the read-only ones as the server marks them, its instructions present and small", () => {
    const s = m.contributes.mcpServers.creative!;
    expect(s.type).toBe("host");
    expect([...s.readOnly].sort()).toEqual([...READ_ONLY_TOOLS].sort());
    expect(TOOLS.map((t) => t.name)).toEqual(["CreativeStatus", "CreativeOpen", "CreativeCommands", "CreativeInspect", "CreativeExecute", "CreativeRequest", "CreativeScreenshot", "CreativeSave", "PhotoStatus", "PhotoOpen", "PhotoCommands", "PhotoInspect", "PhotoExecute", "PhotoSave", "LibraryStatus", "LibraryAdd", "LibraryList", "LibraryInspect", "LibraryCommands", "LibraryExecute", "LibraryExport", "LibraryBackup", "LibraryRestore"]);
    expect([...s.readOnly].sort()).toEqual(["CreativeCommands", "CreativeInspect", "CreativeScreenshot", "CreativeStatus", "LibraryCommands", "LibraryInspect", "LibraryList", "LibraryStatus", "PhotoCommands", "PhotoInspect", "PhotoStatus"]);
    expect(readFileSync(join(ROOT, s.instructions)).length).toBeLessThanOrEqual(6144);
    expect(typeof host.mcp.creative).toBe("function");
    expect(typeof host.ui.open).toBe("function");
  });

  test("it asks for files and the window's panels only: no network (the engine downloads)", () => {
    expect([...m.capabilities].sort()).toEqual(["files", "shell.control"]);
  });

  test("no ArtCraft, VectorCraft, PdfCraft or FigCraft name in its name, titles, icons or description; the licences and notices are kept", () => {
    const shown = [m.name, m.description, ...m.contributes.ui.map((u) => u.title ?? ""), ...["vector", "pdf", "design", "photo", "photos"].map((i) => readFileSync(join(ROOT, "assets", `${i}.svg`), "utf8"))].join("\n");
    expect(shown.replace(/\.(vectorcraft|figcraft)/g, "")).not.toMatch(/artcraft|vectorcraft|pdfcraft|figcraft/i);
    for (const app of [...APPS, { id: LIBRARY.id }]) for (const f of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE"]) expect(readFileSync(join(ROOT, "LICENSES", app.id, f), "utf8").length).toBeGreaterThan(500);
    expect(readFileSync(join(ROOT, "README.md"), "utf8")).toContain("Vector, PDF, Design and Photo run VectorCraft, PdfCraft, FigCraft and PhotoCraft by the ArtCraft team (MIT or Apache-2.0), in MOSS’s own patched builds of them");
  });

  test("every colour its panels' styles name is one MOSS gives (an unknown name falls back to the light look's, also in dark)", () => {
    const given = new Set(TOKENS.map((t) => cssVar(t.name)));
    const named = [...readFileSync(join(ROOT, "client/styles.css"), "utf8").matchAll(/var\((--moss-color-[a-z0-9-]+)/g)].map((x) => `var(${x[1]})`);
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((n) => !given.has(n))).toEqual([]);
  });
});
