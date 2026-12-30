// The Office plugin's manifest: valid, its three panels and the previews that reach them, its pinned builds (the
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

  test("the three editors come with MOSS, each a pinned file of a moss-craft release in a folder MOSS uses in place", () => {
    expect(APPS.map((a) => [a.id, a.bundled])).toEqual([["wordcraft", "editors/wordcraft-web"], ["gridcraft", "editors/gridcraft-web"], ["deckcraft", "editors/deckcraft-web"]]);
    const build = JSON.parse(readFileSync(join(ROOT, "moss.build.json"), "utf8")) as { fetch: { all: { url: string; sha256: string; into: string }[] } };
    const placed = (JSON.parse(readFileSync(join(ROOT, "moss.placed.json"), "utf8")) as { placed: string[] }).placed;
    expect(build.fetch.all.map((e) => e.into).sort()).toEqual(APPS.map((a) => a.bundled!).sort());
    expect(placed.filter((f) => f.endsWith("-web")).sort()).toEqual(APPS.map((a) => a.bundled!).sort());
    for (const app of APPS) {
      const e = build.fetch.all.find((x) => x.into === app.bundled)!;
      expect(e.url).toMatch(/^https:\/\/github\.com\/waifucave\/moss-craft\/releases\/download\/v\d+\.\d+\.\d+\//);
      expect(e.url).toEndWith(`/${app.id}-${app.version}-web.zip`);
      expect(e.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test("the three command-line programs: one each for every system MOSS ships on, in a folder used in place, from MOSS's own build of it; nothing is downloaded later", () => {
    expect("downloads" in m).toBe(false);
    const build = JSON.parse(readFileSync(join(ROOT, "moss.build.json"), "utf8")) as { fetch: Record<string, { url?: string; source?: string; workflow?: string; artifact?: string; into: string; executables?: Record<string, unknown> }[]> };
    const placed = (JSON.parse(readFileSync(join(ROOT, "moss.placed.json"), "utf8")) as { placed: string[] }).placed;
    for (const app of APPS) {
      const into = `editors/${app.id}-cli`;
      expect(placed).toContain(into);
      for (const target of ["darwin-arm64", "linux-arm64", "linux-x64", "windows-x64"]) {
        const e = build.fetch[target]!.filter((x) => x.into === into);
        expect(e, `${app.id} ${target}`).toHaveLength(1);
        expect(e[0]!.executables).toEqual({ [`${app.id}-cli${target === "windows-x64" ? ".exe" : ""}`]: { entitlements: [] } });
        // From a moss-craft release; until that release is out, from a run of craft-build (which a release of MOSS refuses).
        if (e[0]!.source === "ci-artifact") expect([e[0]!.workflow, e[0]!.artifact]).toEqual(["craft-build.yml", `craft-${app.id}-${target}`]);
        else expect(e[0]!.url).toMatch(new RegExp(`^https://github\\.com/waifucave/moss-craft/releases/download/v\\d+\\.\\d+\\.\\d+/${app.id}-${app.version.replaceAll(".", "\\.")}-${target}\\.zip$`));
      }
    }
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

  test("it asks for files and the window's panels only: no network", () => {
    expect([...m.capabilities].sort()).toEqual(["files", "shell.control"]);
    expect(m.capabilities.some((c) => c.startsWith("network"))).toBe(false);
  });

  test("no ArtCraft name in its name, titles, icons or description; the licences and notices are kept", () => {
    const shown = [m.name, m.description, ...m.contributes.ui.map((u) => u.title ?? ""), ...["documents", "sheets", "slides"].map((i) => readFileSync(join(ROOT, "assets", `${i}.svg`), "utf8"))].join("\n");
    expect(shown).not.toMatch(/artcraft/i);
    for (const app of APPS) for (const f of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE"]) expect(readFileSync(join(ROOT, "LICENSES", app.id, f), "utf8").length).toBeGreaterThan(500);
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    expect(readme).toContain("Documents and Slides run MOSS's own builds of WordCraft and DeckCraft by the ArtCraft team (MIT or Apache-2.0), from their pinned source with MOSS's changes.");
    expect(readme).toContain("Sheets runs MOSS's own build of GridCraft by the ArtCraft team (MIT or Apache-2.0)");
  });
});
