import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assetSources, iconSources, penSources, toolSources } from "./ui-icons";
import { ICON_STROKE } from "../packages/plugin-sdk/src/catalogs/icon-stroke";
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
        ? /\b(?:systemImage|systemName):/
        : ext === "kt" ? /(?:^import androidx\.compose\.material\.icons\.|\bandroid\.R\.drawable\.)/m
        : /\b(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](?:lucide-react|@fortawesome\/|react-icons\/|@heroicons\/|@phosphor-icons\/|@tabler\/icons|@radix-ui\/react-icons|@mui\/icons-material)/;
      if (foreign.test(source)) imports.push(file.slice(root.length + 1));
    }
  }
  for (const dir of ["apps/desktop/src", "apps/moss/src", "packages/plugin-sdk/src/ui", "apps/ios/Packages/MossPhoneKit/Sources", "apps/android/shared/src/main/kotlin", "apps/android/engine/src/main/kotlin"]) visit(join(root, dir));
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
  for (const [file, text] of [...penSources(), ...iconSources(), ...toolSources(), ...assetSources()]) {
    expect(readFileSync(join(import.meta.dir, "..", file), "utf8"), file).toBe(text);
  }
});

test("one pen change reaches both phone renderers, theme weights and the SDK without moving the outlines", () => {
  for (const alternate of [1.5, 1.875]) {
    const sources = new Map([...penSources(alternate), ...iconSources({ ...art, stroke: alternate })]);
    expect(sources.get("packages/plugin-sdk/src/catalogs/icon-stroke.ts")).toContain(`ICON_STROKE = ${alternate};`);
    const theme = JSON.parse(sources.get("plugins/moss/plugins/base-theme/theme.json")!);
    expect(theme.tokens["icon.stroke"]).toBe(alternate);
    expect(theme.tokens["icon.stroke.bar"]).toBe(alternate);
    const swift = sources.get("apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Views/MossIcon.swift")!;
    const kotlin = sources.get("apps/android/shared/src/main/kotlin/com/waifucave/moss/phone/ui/MossIcon.kt")!;
    expect(swift).toContain(`stroke: CGFloat = ${alternate}`);
    expect(kotlin).toContain(`STROKE = ${alternate}f`);
    for (const [file, text] of assetSources(alternate)) {
      expect(text, file).toContain(file.endsWith(".xml") ? `android:strokeWidth="${alternate}"` : `stroke-width="${alternate}"`);
    }
    for (const path of [art.paths.paste, art.paths.sidebar, art.paths.attach, art.paths.terminal]) {
      expect(swift).toContain(path);
      expect(kotlin).toContain(path);
    }
  }
  expect(() => penSources(0)).toThrow("positive icon stroke");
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
  expect(attach.match(/ A3\.4 3\.4 /g)).toHaveLength(8);
  expect(art.paths.search.split(/ (?=M)/)).toHaveLength(2); // An empty lens and its handle.
  expect(art.grid).toBe(24);
  expect(art.stroke).toBe(ICON_STROKE);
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
  expect(toolIcon("Simulator")).toBe("preview");
  expect(toolIcon("PreviewScreenshot")).toBe("preview");
  expect(toolIcon("Skill")).toBe("library");
  expect(toolIcon("EnterWorktree")).toBe("worktree");
});

test("the moving parts have a complete loop and use the exact stationary drawing at rest", () => {
  for (const id of ["terminal", "computer-use"] as const) {
    const { frames, fixed, duration } = motion[id];
    const sections = art.paths[id].split(/ (?=M)/);
    expect(fixed).toBe(1);
    expect(sections.length).toBeGreaterThan(fixed);
    expect(frames[0]).toEqual([0, 0, 0]);
    expect(frames.at(-1)).toEqual([duration, 0, id === "terminal" ? -motion.terminal.advance : 0]);
    let previous = -1;
    for (const row of frames) {
      expect(row).toHaveLength(3);
      expect(row.every(Number.isFinite)).toBe(true);
      expect(row[0]!).toBeGreaterThan(previous);
      previous = row[0]!;
    }
  }
  expect(motion["computer-use"].duration).toBe(1920);
  expect(motion["computer-use"].frames).toContainEqual([900, -3.5, -3.75]);
});

test("a terminal types three lines, takes off whole characters and lands on the original prompt", () => {
  const { rows, advance, inset, frames, duration, left, right, arrowEnd, cursorEnd, returnAt } = motion.terminal;
  expect(duration).toBe(1667);
  expect(art.paths.terminal.split(" M")).toHaveLength(3);
  expect(rows).toHaveLength(3);
  const landing = frames.findIndex(([, , y]) => y === -advance);
  expect(landing).toBeGreaterThan(0);
  expect(frames[landing]![0]!).toBeLessThan(duration);
  expect(frames.slice(landing).every(([, , y]) => y === -advance)).toBe(true);
  let previous = 0;
  for (const [, x, y] of frames) {
    expect(x).toBe(0);
    expect(y!).toBeLessThanOrEqual(previous);
    previous = y!;
  }
  function offset(ms: number) {
    const next = frames.findIndex(row => row[0]! >= ms);
    if (!next) return 0;
    const a = frames[next - 1]!, b = frames[next]!;
    return a[2]! + (b[2]! - a[2]!) * (ms - a[0]!) / (b[0]! - a[0]!);
  }
  const ceiling = inset + art.stroke / 2;
  const floor = art.grid - ceiling;
  expect(left).toBeGreaterThan(ceiling);
  expect(right).toBeLessThan(floor);
  expect(left + right).toBe(art.grid);
  for (const { y, start, full, end } of rows) {
    expect(start).toBeGreaterThan(0);
    expect(full).toBeGreaterThan(start);
    expect(end).toBeGreaterThan(full);
    expect(end).toBeLessThan(frames[landing]![0]!);
    // Each line is already wholly inside the opening when it starts and is
    // removed before it could graze the frame. The first and last poses are empty.
    expect(y + offset(start)).toBeLessThanOrEqual(floor);
    expect(y + offset(end)).toBeGreaterThanOrEqual(ceiling);
  }
  const [, arrow, cursor] = art.paths.terminal.split(" M");
  const top = Number(arrow!.split(" ")[1]), baseline = Number(cursor!.split(" ")[1]);
  expect(top + offset(arrowEnd)).toBeGreaterThanOrEqual(ceiling);
  expect(baseline + offset(cursorEnd)).toBeGreaterThanOrEqual(ceiling);
  expect(baseline + advance + offset(returnAt)).toBeLessThanOrEqual(floor);
  const output = (ms: number) => rows.filter(r => r.start < ms && ms < r.end).map(r => r.y + offset(ms));
  for (const ms of [430, 525]) {
    expect(ms > arrowEnd && ms < cursorEnd).toBe(true);
    expect(output(ms)).toHaveLength(2);
    expect(baseline + offset(ms)).toBeLessThan(output(ms)[0]! - 2 * art.stroke);
  }
  expect(output(627)).toHaveLength(3);
  for (const ms of [680, 815]) {
    expect(ms > cursorEnd && ms < returnAt).toBe(true);
    const visible = output(ms);
    expect(visible).toHaveLength(2);
    expect(visible[1]! - visible[0]!).toBeGreaterThan(2 * art.stroke);
    expect(visible[1]! + visible[0]!).toBe(art.grid);
  }
  expect(output(returnAt)).toHaveLength(1);
  expect(output(900)).toHaveLength(0);
});
