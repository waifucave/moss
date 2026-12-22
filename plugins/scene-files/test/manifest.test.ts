import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { validateManifest } from "@waifucave/moss-plugin-sdk";
import * as host from "../host/index";
import { SaveAsButtons, SceneFileButtons } from "../client";
import { renderToStaticMarkup } from "react-dom/server";
import { containedToolsHold } from "@waifucave/moss-plugin-sdk";
import { FILE_TOOLS } from "../host/tools";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "moss.json"), "utf8"));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

describe("moss.json", () => {
  test("a top-level plugin with no findings from the core's validator, named as the layout says", () => {
    const report = validateManifest(readFileSync(join(root, "moss.json"), "utf8"), { folderName: basename(root), bundled: true, file: "moss.json" });
    expect(report.issues.map((i) => `${i.severity} ${i.code} ${i.path}: ${i.message}`)).toEqual([]);
    expect(manifest.id).toBe("scene-files");
    expect(pkg.name).toBe("@waifucave/moss-plugin-scene-files");
  });

  test("it holds files, fills the 3D plugin's spot and point, declares the point the 3D plugin fills, and names code that exists", () => {
    expect(manifest.capabilities).toEqual(["files"]);
    expect(manifest.contributes.ui).toEqual([{ spot: "scene.toolbar", id: "buttons", component: "SceneFileButtons" }]);
    expect(manifest.contributes["scene.models"]).toEqual([{ id: "files", read: "read", saveMesh: "saveMesh" }]);
    expect(typeof host.saveMesh).toBe("function");
    expect(Object.keys(manifest.host.declares)).toEqual(["scene-files.scenes"]);
    expect(typeof SceneFileButtons).toBe("function");
    expect(existsSync(join(root, manifest.host.entry))).toBe(true);
    expect(typeof host.read).toBe("function");
    expect(typeof host.ui.save).toBe("function");
    expect(existsSync(join(root, manifest.contributes.mcpServers["scene-files"].instructions))).toBe(true);
  });

  test("its tools are on no card-free list: the file part keeps the normal rule", () => {
    const server = manifest.contributes.mcpServers["scene-files"];
    for (const list of ["readOnly", "contained", "webSearch", "webFetch", "browserTools"]) expect(server[list]).toBeUndefined();
    // It holds `files`, which is not a contained capability: the SDK's rule (the registry's rows are in packages/core/test/scene-plugins-contained.test.ts).
    expect(containedToolsHold(server, { capabilities: manifest.capabilities, wrappedNetwork: false, fenced: true })).toBe(false);
    expect(FILE_TOOLS).toHaveLength(2);
  });
});

describe("the look", () => {
  test("Open model and Save as are drawn like the 3D bar's buttons: the bar's class, from a stylesheet the manifest lists, with theme tokens only", async () => {
    const { TOKEN_NAMES } = await import("@waifucave/moss-plugin-sdk");
    expect(manifest.client.css).toEqual(["client/styles.css"]);
    const source = readFileSync(join(root, "client", "index.tsx"), "utf8");
    expect(source).toMatch(/<button type="button" className="moss-scene-files__control"/);
    // Save as is a button per format in the same class (a native menu is not drawn here: see "Save as" below).
    expect(source).toMatch(/<button key=\{ext\} type="button" className="moss-scene-files__control"/);
    expect(source).not.toMatch(/<select/);
    const css = readFileSync(join(root, "client", "styles.css"), "utf8");
    expect(css).toMatch(/\.moss-scene-files__control \{[^}]*background: var\(--moss-color-raised\)/);
    const known = new Set([...TOKEN_NAMES].map((name) => `--moss-${name.replaceAll(".", "-")}`));
    const named = [...css.matchAll(/var\(\s*(--moss-[a-z0-9-]+)/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(3);
    expect(named.filter((p) => !known.has(p))).toEqual([]);
    expect(named.some((p) => /accent/.test(p))).toBe(false);
  });
});

describe("Save as", () => {
  type El = { type: unknown; props: { children?: unknown; onClick?: () => void } };
  const buttons = (node: unknown): El[] => {
    if (Array.isArray(node)) return node.flatMap(buttons);
    if (typeof node !== "object" || node === null) return [];
    const el = node as El;
    return [...(el.type === "button" ? [el] : []), ...buttons(el.props.children)];
  };

  test("a button per format, each asking for its format at its own press (no select, no menu)", () => {
    const asked: string[] = [];
    const tree = SaveAsButtons({ exports: ["glb", "obj", "stl"], onSave: (f) => asked.push(f) });
    const html = renderToStaticMarkup(tree);
    expect(html).toContain('data-moss-icon="save-as"');
    expect(html).not.toContain("<select");
    expect([...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1])).toEqual(["GLB", "OBJ", "STL"]);
    expect([...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map(m => m[1])).toEqual(["Save as GLB…", "Save as OBJ…", "Save as STL…"]);
    expect([...html.matchAll(/<button[^>]*title="([^"]+)"/g)].map(m => m[1])).toEqual(["Save as GLB…", "Save as OBJ…", "Save as STL…"]);
    const pressed = buttons(tree);
    expect(pressed).toHaveLength(3);
    pressed[1]!.props.onClick!();
    expect(asked).toEqual(["obj"]);
    pressed[0]!.props.onClick!();
    expect(asked).toEqual(["obj", "glb"]);
  });

  test("the picker is asked from that press: saveAs calls files.pickSave with the format's name", () => {
    const source = readFileSync(join(root, "client", "index.tsx"), "utf8");
    expect(source).toMatch(/onSave=\{\(ext\) => void saveAs\(ext\)\}/);
    expect(source).toMatch(/pickSave\(\{ suggestedName: `scene\.\$\{ext\}`/);
  });
});
