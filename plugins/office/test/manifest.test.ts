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
  contributes: { ui: { spot: string; id: string; key: string; title?: string; icon?: string; component: string }[]; mcpServers: Record<string, { type: string; readOnly: string[]; instructions: string }> };
};

describe("the Office manifest", () => {
  test("is valid, as a top-level plugin named for its folder", () => {
    const r = validateManifest(raw, { folderName: "office", bundled: true });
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

  test("MOSS ships the editors: no downloads in the manifest, the three web builds and each app's program pinned in the build file, by the release's own asset", () => {
    expect((m as unknown as { downloads?: unknown }).downloads).toBeUndefined();
    const build = JSON.parse(readFileSync(join(ROOT, "moss.build.json"), "utf8")) as { fetch: Record<string, { url: string; sha256: string; into: string; format: string; strip?: number; exclude?: string[]; executables?: Record<string, { sign?: string; team?: string }> }[]> };
    const web = build.fetch.all!;
    expect(web.map((e) => e.into)).toEqual(APPS.map((a) => `editors/${a.id}-web`));
    for (const [i, app] of APPS.entries()) {
      const e = web[i]!;
      expect(e.format).toBe("zip");
      expect(e.url).toBe(`https://github.com/storytold/${app.id}/releases/download/v${app.version}/${app.id}-web-${app.version}.zip`);
      expect(e.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(web[0]!.sha256).toBe("56bb1f196094694004d5439115df44375d40f852d810f1506e2b443fa4451b3f");
    expect(web[1]!.sha256).toBe("0ae1cc078775c692fcdb1f034367024d56f41cd143d9e47086f1b63796f07e4e");
    expect(web[2]!.sha256).toBe("43df09982a8472b7abf3519b9018c049f3b5024e77f7983ed7fd9644860e0551");
    // The pins are the ones the panels' file names were read from.
    for (const app of APPS) expect(existsSync(join(ROOT, "editors", `${app.id}-boot.js`))).toBe(true);
    for (const app of APPS) expect(readFileSync(join(ROOT, "editors", `${app.id}-boot.js`), "utf8")).toContain(`./${app.id}-web/${app.glue}`);
  });

  test("the command-line programs: one per app and platform, the release's own asset pinned by sha256, in bin/<app>-cli/, the macOS ones keeping their publisher's signature, the GUI program left out", () => {
    const platforms = { "darwin-arm64": ["zip", (e: string, v: string) => `${e}-cli-${v}-macos-universal.zip`], "linux-x64": ["tar.gz", (e: string, v: string) => `${e}-${v}-linux-x86_64.tar.gz`], "linux-arm64": ["tar.gz", (e: string, v: string) => `${e}-${v}-linux-aarch64.tar.gz`], "windows-x64": ["zip", (e: string, v: string) => `${e}-${v}-windows-x64-portable.zip`] } as const;
    const build = JSON.parse(readFileSync(join(ROOT, "moss.build.json"), "utf8")) as { fetch: Record<string, { url: string; sha256: string; into: string; format: string; exclude?: string[]; executables?: Record<string, { sign?: string; team?: string }> }[]> };
    for (const [plat, [format, asset]] of Object.entries(platforms)) {
      const entries = build.fetch[plat]!;
      expect(entries.map((e) => e.into), plat).toEqual(APPS.map((a) => `bin/${a.id}-cli`));
      for (const [i, app] of APPS.entries()) {
        const e = entries[i]!;
        expect(e.url).toBe(`https://github.com/storytold/${app.id}/releases/download/v${app.version}/${asset(app.id, app.version)}`);
        expect(e.format).toBe(format);
        expect(e.sha256).toMatch(/^[0-9a-f]{64}$/);
        if (plat === "darwin-arm64") expect(e.executables).toEqual({ [`${app.id}-cli`]: { sign: "publisher", team: "DJ6XS33FX8" } });
        if (plat.startsWith("linux")) expect([e.exclude, Object.keys(e.executables ?? {})]).toEqual([[`bin/${app.id}`], [`bin/${app.id}-cli`]]);
        if (plat === "windows-x64") expect(e.exclude).toEqual([`${app.id}.exe`]);
      }
    }
    expect(build.fetch["linux-x64"]![0]!.sha256).toBe("c2528a92a18eed37bd19439323cf86fb67d05088b5c9ef925a5105c2e9b5dde7");
    // The manifest names exactly the programs the build stages, for each platform, as `staged:` files.
    const programs = (m as unknown as { host: { outside: { programs: string[] } } }).host.outside.programs;
    expect(programs.sort()).toEqual(APPS.flatMap((a) => [`staged:bin/${a.id}-cli/${a.id}-cli`, `staged:bin/${a.id}-cli/bin/${a.id}-cli`, `staged:bin/${a.id}-cli/${a.id}-cli.exe`]).sort());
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

  test("it asks for files and the window's panels only: no network (nothing is downloaded)", () => {
    expect([...m.capabilities].sort()).toEqual(["files", "shell.control"]);
    expect(m.capabilities.some((c) => c.startsWith("network"))).toBe(false);
  });

  test("no ArtCraft name in its name, titles, icons or description; the licences and notices are kept", () => {
    const shown = [m.name, m.description, ...m.contributes.ui.map((u) => u.title ?? ""), ...["documents", "sheets", "slides"].map((i) => readFileSync(join(ROOT, "assets", `${i}.svg`), "utf8"))].join("\n");
    expect(shown).not.toMatch(/artcraft/i);
    for (const app of APPS) for (const f of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE"]) expect(readFileSync(join(ROOT, "LICENSES", app.id, f), "utf8").length).toBeGreaterThan(500);
    expect(readFileSync(join(ROOT, "README.md"), "utf8")).toContain("Documents, Sheets and Slides run WordCraft, GridCraft and DeckCraft by the ArtCraft team (MIT or Apache-2.0), shipped unmodified from their GitHub releases (they come with MOSS).");
  });
});
