// The Media plugin's manifest: valid, its two panels (Video and Motion) with plain names, the Files panel's "Open in Video" for the
// project and for the media types the Files panel shows no preview of and "Open in Motion" for .ecproj, its pinned downloads, its
// read-only tools, its files present, and no ArtCraft, FilmCraft or EffectCraft name where its brand terms keep it out (the credit
// line and the notices only).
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
  id: string; name: string; description: string; capabilities: string[];
  downloads: Record<string, { url: string; sha256: string; size: number; unpack: string; root?: string; title: string }>;
  contributes: { ui: { spot: string; id: string; key?: string; title?: string; icon?: string; component: string; extensions?: string[] }[]; mcpServers: Record<string, { type: string; readOnly: string[]; instructions: string }> };
};

describe("the Media manifest", () => {
  test("is valid, as a top-level plugin named for its folder, with a short id (24+ characters are written as [x] in the app log)", () => {
    const r = validateManifest(raw, { folderName: "media" });
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.ok).toBe(true);
    expect(m.id).toBe("media");
    expect(m.name).toBe("Media");
    expect(m.id.length).toBeLessThan(24);
  });

  test("two panels, Video and Motion, each drawn by a component the client exports", () => {
    const panels = m.contributes.ui.filter((u) => u.spot === "panel");
    expect(panels.map((p) => [p.key, p.title])).toEqual([["video", "Video"], ["motion", "Motion"]]);
    for (const p of panels) {
      expect(typeof (client as Record<string, unknown>)[p.component]).toBe("function");
      expect(existsSync(join(ROOT, p.icon!))).toBe(true);
    }
    expect(APPS.map((a) => a.panel)).toEqual(panels.map((p) => p.key) as never);
  });

  test("Files: \"Open in Video\" through file.open for the project and the media types with no stock preview, \"Open in Motion\" for .ecproj; no file.preview of its own", () => {
    expect(m.contributes.ui.filter((u) => u.spot === "file.preview")).toEqual([]);
    const opens = m.contributes.ui.filter((u) => u.spot === "file.open");
    expect(opens.map((o) => o.title)).toEqual(["Video", "Motion"]);
    expect(opens[1]!.extensions).toEqual(["ecproj"]);
    expect(appForFile("Cut.ecproj")?.id).toBe("effectcraft");
    expect(appForFile("Cut.fcproj")?.id).toBe("filmcraft");
    expect(opens[1]!.component).toBe("MediaOpen");
    const exts = opens[0]!.extensions!;
    expect(exts).toContain("fcproj");
    // Extensions are lower case with no dot, as the Files panel compares them.
    for (const e of exts) expect(e).toMatch(/^[a-z0-9]+$/);
    // Never a type the Files panel already previews (a stock preview stays; this spot only adds a way in).
    for (const stock of ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg", "ico", "pdf", "docx", "xlsx", "pptx"]) expect(exts).not.toContain(stock);
    for (const e of exts) expect(appForFile(`a.${e}`)?.id).toBe("filmcraft");
    expect(opens[0]!.component).toBe("MediaOpen");
    expect(typeof client.MediaOpen).toBe("function");
  });

  test("the download is MOSS's own build, a zip with no folder around its files", () => {
    expect(Object.keys(m.downloads)).toEqual(APPS.map((a) => a.id));
    for (const app of APPS) {
      const d = m.downloads[app.id]!;
      expect(d.size).toBe(app.size);
      expect(d.unpack).toBe("zip");
      expect(d.url).toBe(`https://github.com/waifucave/moss-craft/releases/download/v1.5.0/${app.id}-${app.version}-web.zip`);
      expect(d.root).toBeUndefined();
      expect(d.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(m.downloads.filmcraft!.sha256).toBe("1fbfc4e7bd14407eaaef0016794ce7a6d741a561075fe5567f4cb09ad3f928cb");
    expect(m.downloads.filmcraft!.title).toBe("FilmCraft 0.21.1 (video editor)");
    // Motion's pin: the release's own file, its size and hash as GitHub and SHA256SUMS give them (28,405,686 bytes).
    expect(m.downloads.effectcraft).toEqual({
      url: "https://github.com/waifucave/moss-craft/releases/download/v1.5.0/effectcraft-0.26.0-web.zip",
      sha256: "bf4602bf6fffa4ea269429b2f11aceb1d6912c4b3b35d48f4cf1f0ab2dde8cfb",
      size: 28405686,
      unpack: "zip",
      title: "EffectCraft 0.26.0 (motion graphics editor)",
    });
  });

  test("its tools: one host server, the read-only ones as the server marks them, its instructions present and small", () => {
    const s = m.contributes.mcpServers.media!;
    expect(s.type).toBe("host");
    expect([...s.readOnly].sort()).toEqual([...READ_ONLY_TOOLS].sort());
    expect(READ_ONLY_TOOLS.sort()).toEqual(["MediaCommands", "MediaInspect", "MediaScreenshot", "MediaStatus"]);
    expect(TOOLS.map((t) => t.name)).toEqual(["MediaStatus", "MediaOpen", "MediaCommands", "MediaInspect", "MediaExecute", "MediaSave", "MediaScreenshot", "MediaExport"]);
    expect(readFileSync(join(ROOT, s.instructions)).length).toBeLessThanOrEqual(4096);
    expect(typeof host.mcp.media).toBe("function");
    expect(typeof host.ui.open).toBe("function");
  });

  test("the panel's frame is cross-origin isolated (client.isolated), which the editor's threads need", () => {
    expect((JSON.parse(raw) as { client: { isolated?: boolean } }).client.isolated).toBe(true);
  });

  test("it asks for files and the window's panels only: no network (the engine downloads)", () => {
    expect([...m.capabilities].sort()).toEqual(["files", "shell.control"]);
  });

  test("the instructions say the rules in plain words: no H.264 in either panel, media read-only, media beside the project, Motion's renders", () => {
    const text = readFileSync(join(ROOT, "host/instructions.md"), "utf8");
    expect(text).toMatch(/MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are/);
    expect(text).toMatch(/MP4 export isn't available in the panel yet; GIF and WebM are/);
    expect(text).toMatch(/PNG sequence is many files/);
    expect(text).toMatch(/never writes (?:a|the) media file|media files are read-only/i);
    expect(text).toMatch(/project's own folder/);
  });

  test("no ArtCraft, FilmCraft or EffectCraft name in its name, titles, icons or description; the licences and notices are kept", () => {
    const shown = [m.name, m.description, ...m.contributes.ui.map((u) => u.title ?? ""), readFileSync(join(ROOT, "assets", "video.svg"), "utf8"), readFileSync(join(ROOT, "assets", "motion.svg"), "utf8")].join("\n");
    expect(shown).not.toMatch(/artcraft|filmcraft|effectcraft/i);
    for (const app of APPS) for (const f of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE"]) expect(readFileSync(join(ROOT, "LICENSES", app.id, f), "utf8").length).toBeGreaterThan(500);
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    expect(readme).toContain("Video runs MOSS's own build of FilmCraft by the ArtCraft team (MIT or Apache-2.0), from its pinned source with MOSS's changes, downloaded from the moss-craft releases.");
    expect(readme).toContain("Motion runs MOSS's own build of EffectCraft by the ArtCraft team (MIT or Apache-2.0)");
    // The readme says what each panel offers, not the stale one-format line.
    expect(readme).not.toContain("(GIF). H.264");
    expect(readme).toContain("sixteen formats");
  });
});
