import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assetSources, iconSources, toolSources } from "./ui-icons";
import { MOSS_ADVERTISED_TOOLS_0_0_4, RUNTIME_HOST_TOOL_PAIRS } from "../packages/core/src/runtime-sdk/tool-names";
import { toolIcon, toolIconNames } from "../packages/plugin-sdk/src/ui/icons/tool";
import groups from "../packages/plugin-sdk/src/ui/icons/tool-icons.json" with { type: "json" };
import motion from "../packages/plugin-sdk/src/ui/icons/tool-motion.json" with { type: "json" };
import art from "../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import sessions from "../packages/plugin-sdk/src/ui/session-icons/session-icons.json" with { type: "json" };

test("app controls and built-in plugin clients do not import a second icon set", () => {
  const root = join(import.meta.dir, "..");
  const seen = new Set<string>();
  const imports: string[] = [];
  function visit(path: string) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) {
        if (!["node_modules", "vendor", "test", "gallery", "dist", "build"].includes(entry.name)) visit(file);
        continue;
      }
      if (!entry.isFile() || !/\.(?:[jt]sx?|swift|kt)$/.test(file) || /\.test\./.test(file)) continue;
      const source = readFileSync(file, "utf8");
      const ext = entry.name.split(".").at(-1)!;
      seen.add(ext);
      const foreign = ext === "swift"
        ? /\b(?:systemImage|systemName):\s*"/
        : ext === "kt" ? /^import androidx\.compose\.material\.icons\./m
        : /\b(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](?:lucide-react|@fortawesome\/|react-icons\/|@heroicons\/|@phosphor-icons\/|@tabler\/icons|@radix-ui\/react-icons|@mui\/icons-material)/;
      if (foreign.test(source)) imports.push(file.slice(root.length + 1));
    }
  }
  for (const dir of ["apps/desktop/src", "apps/moss/src", "packages/plugin-sdk/src/ui", "apps/ios/Packages/MossPhoneKit/Sources", "apps/android/shared/src/main/kotlin"]) visit(join(root, dir));
  for (const home of ["plugins", "plugins/moss/plugins"]) {
    for (const plugin of readdirSync(join(root, home), { withFileTypes: true })) {
      if (!plugin.isDirectory()) continue;
      for (const sub of ["client", "src/ui"]) {
        const path = join(root, home, plugin.name, sub);
        if (existsSync(path)) visit(path);
      }
    }
  }
  for (const ext of ["tsx", "kt", "swift"]) expect(seen.has(ext), ext).toBe(true);
  expect(imports).toEqual([]);
});

test("the native and plugin icon names, ink and paths match the UI kit byte for byte", () => {
  for (const [file, text] of [...iconSources(), ...toolSources(), ...assetSources()]) {
    expect(readFileSync(join(import.meta.dir, "..", file), "utf8"), file).toBe(text);
  }
});

test("the session picker keeps its default order and shares every drawing with the kit", () => {
  expect(sessions.icons.map(icon => icon.id)).toEqual([
    "terminal", "code", "bug", "flask", "rocket", "bolt", "leaf", "flame", "star", "heart", "book", "globe",
    "cube", "gear", "wrench", "chart", "database", "cloud", "music", "camera", "pencil", "folder", "spark", "moon",
  ]);
  const paths: Readonly<Record<string, string>> = art.paths;
  for (const icon of sessions.icons) {
    const drawing = paths[icon.id];
    expect(drawing, icon.id).toBeDefined();
    expect(icon).toEqual({ id: icon.id, paths: [drawing!] });
  }
});

test("the drawer, two-row list, browser and environment attachment keep their distinct drawings", () => {
  const { sidebar, list, browser, attach } = art.paths;
  expect(new Set([sidebar, list, browser, attach]).size).toBe(4);
  expect(list.match(/ A/g)).toHaveLength(4); // two semicircles per open ring
  expect(attach.match(/ A/g)).toHaveLength(8);
  expect(art.grid).toBe(24);
  expect(art.stroke).toBe(1.875);
});

test("the tool names on the host, coding bridge and phone select one drawing per family", () => {
  for (const id of toolIconNames) expect(art.paths[id], id).toBeDefined();
  for (const table of [groups.servers, groups.calls]) {
    const aliases = Object.values(table).flat();
    expect(new Set(aliases).size).toBe(aliases.length);
    for (const alias of aliases) expect(alias).toMatch(/^[a-z0-9]+$/);
  }
  for (const name of ["list_environments", "attach_environment", "transfer_files", "mcp__moss__attach_environment"])
    expect(toolIcon(name), name).toBe("attach");
  for (const name of ["Read", "Write", "mcp__Edit", "git status", "Read notes.md", "exec", "Grep", "PowerShell"])
    expect(toolIcon(name), name).toBe("terminal");
  for (const name of ["Browser", "ComputerV2", "mcp__moss__Browser", "mcp__opensky__click", "mcp__moss__computer_v2__script", "mcp__moss_browser__Open"])
    expect(toolIcon(name), name).toBe("computer-use");
  expect(toolIcon("mcp__notes__Read")).toBe("plugin");
  expect(toolIcon("mcp__moss__WebSearch")).toBe("web-search");
  expect(toolIcon("mcp__moss__office__slides")).toBe("slides");
  expect(toolIcon("mcp__creative__CreativeExecute")).toBe("design");
  expect(toolIcon("mcp__creative__LibraryAdd")).toBe("photos");
  expect(toolIcon("mcp__office__OfficeOpen")).toBe("book");
  expect(toolIcon("mcp__scene__scene_look")).toBe("cube");
  expect(toolIcon("mcp__media__MediaExport")).toBe("video");
  expect(toolIcon("mcp__editor__mochi_status")).toBe("mochi");
  // The host qualifies the server in a separately installed copy of the same editor.
  expect(toolIcon("mcp__office-office__OfficeOpen")).toBe("book");
  expect(toolIcon("mcp__creative-creative__LibraryAdd")).toBe("photos");
  expect(toolIcon("mcp__media-media__MediaOpen")).toBe("video");
  expect(toolIcon("mcp__scene-scene__scene_read")).toBe("cube");
  expect(toolIcon("mcp__mochi-maker-editor__mochi_status")).toBe("mochi");
  expect(toolIcon("unrecognized")).toBe("tools");
});

test("the runtime's advertised tools, aliases and unqualified editor commands have a specific family", () => {
  for (const id of new Set([...MOSS_ADVERTISED_TOOLS_0_0_4, ...RUNTIME_HOST_TOOL_PAIRS.flat()])) {
    expect(toolIcon(id), id).not.toBe("tools");
    expect(toolIcon("mcp__moss_core__" + id), id).toBe(toolIcon(id));
  }
  expect(toolIcon("mcp__search__search")).toBe("web-search");
  expect(toolIcon("AppScreenshot")).toBe("computer-use");
  expect(toolIcon("mcp__moss__browser__browser")).toBe("computer-use");
  expect(toolIcon("mcp__moss_core__transfer_files")).toBe("attach");
  expect(toolIcon("mochi_export_movie")).toBe("mochi");
  expect(toolIcon("PreviewScreenshot")).toBe("preview");
  expect(toolIcon("Skill")).toBe("library");
  expect(toolIcon("EnterWorktree")).toBe("worktree");
});

test("the moving parts have a complete loop and use the exact stationary drawing at rest", () => {
  for (const id of ["terminal", "computer-use"] as const) {
    const { frames, fixed } = motion[id];
    const sections = art.paths[id].split(/ (?=M)/);
    expect(fixed).toBeGreaterThan(0);
    expect(sections.length).toBeGreaterThan(fixed);
    expect(frames[0]).toEqual([0, 0, 0, 1, 1]);
    expect(frames.at(-1)).toEqual([motion.duration, 0, 0, 1, 1]);
    let previous = -1;
    for (const row of frames) {
      expect(row).toHaveLength(5);
      expect(row[0]!).toBeGreaterThan(previous);
      previous = row[0]!;
      for (const value of row.slice(3)) {
        expect(value).toBeGreaterThan(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  }
});
