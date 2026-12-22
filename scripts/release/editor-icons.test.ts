import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import { editorThemes, stageEditorIcons } from "./editor-icons";
import { editorFont, FIRST } from "./icon-font";

test("the built-in file and product themes use the same MOSS characters and ship no extension code", () => {
  const { names, tree, product, packageInfo } = editorThemes();
  const control = (id: string) => names[product.iconDefinitions[id]!.fontCharacter.codePointAt(0)! - FIRST];
  expect(Object.keys(product.iconDefinitions)).toHaveLength(777);
  for (const [id, glyph] of Object.entries(product.iconDefinitions)) {
    expect(glyph.fontId).toBe(product.fonts[0]!.id);
    expect(Object.hasOwn(art.paths, control(id)!)).toBe(true);
  }
  expect(control("files")).toBe("copy");
  expect(control("source-control")).toBe("branch");
  expect(control("search")).toBe("search");
  expect(control("extensions")).toBe("extensions");
  expect(control("terminal-bash")).toBe("terminal");
  expect(control("debug-step-into")).toBe("debug-into");
  expect(control("gear-compact")).toBe("gear");
  expect(product.iconDefinitions.github).toBeUndefined();
  expect(tree.fileExtensions["glb"]).toBe("file-model");
  expect(tree.fileExtensions["xlsx"]).toBe("sheet");
  expect(tree.fileExtensions["test.tsx"]).toBe("file-test");
  expect(tree.iconDefinitions["file-code"]).toEqual(product.iconDefinitions["file-code"]);
  expect(tree.iconDefinitions[tree.folderExpanded]).toEqual(product.iconDefinitions["folder-opened"]);
  const dir = mkdtempSync(join(tmpdir(), "moss-editor-art-"));
  try {
    stageEditorIcons(dir);
    const path = join(dir, "extensions", "moss-icons");
    expect(readdirSync(path).sort()).toEqual(["controls.woff", "moss-icon-theme.json", "moss-product-icon-theme.json", "package.json"]);
    expect(JSON.parse(readFileSync(join(path, "package.json"), "utf8"))).toEqual(packageInfo);
    expect(packageInfo.contributes.iconThemes[0].id).toBe("moss-files");
    expect(packageInfo.contributes.productIconThemes[0].id).toBe("moss-controls");
    expect(readFileSync(join(path, "controls.woff")).equals(editorFont(names))).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("every WOFF glyph has a nonempty in-bounds outline at the common advance, including the final one", () => {
  const { names } = editorThemes();
  const font = editorFont(names);
  expect(font.toString("ascii", 0, 4)).toBe("wOFF");
  expect(font.readUInt32BE(8)).toBe(font.length);
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < font.readUInt16BE(12); i++) {
    const row = 44 + i * 20;
    const tag = font.toString("ascii", row, row + 4);
    const offset = font.readUInt32BE(row + 4);
    const length = font.readUInt32BE(row + 8);
    const size = font.readUInt32BE(row + 12);
    const bytes = font.subarray(offset, offset + length);
    const table = size === length ? bytes : inflateSync(bytes);
    expect(table.length, tag).toBe(size);
    tables.set(tag, table);
  }
  expect(tables.get("head")!.readInt16BE(50)).toBe(1);
  expect(tables.get("maxp")!.readUInt16BE(4)).toBe(names.length + 1);
  expect(tables.get("cmap")!.readUInt16BE(26)).toBe(FIRST + names.length - 1);
  const em = tables.get("head")!.readUInt16BE(18);
  const loca = tables.get("loca")!, glyf = tables.get("glyf")!;
  expect(loca.length).toBe((names.length + 2) * 4);
  expect(loca.readUInt32BE(loca.length - 4)).toBe(glyf.length);
  for (const [i, id] of names.entries()) {
    const start = loca.readUInt32BE((i + 1) * 4), end = loca.readUInt32BE((i + 2) * 4);
    expect(end, id).toBeGreaterThan(start);
    expect(glyf.readInt16BE(start), id).toBeGreaterThan(0);
    expect(glyf.readInt16BE(start + 2), id).toBeGreaterThanOrEqual(0);
    expect(glyf.readInt16BE(start + 6), id).toBeLessThanOrEqual(em);
    expect(tables.get("hmtx")!.readUInt16BE((i + 1) * 4), id).toBe(em);
  }
});
