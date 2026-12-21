import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assetSources, iconSources } from "./ui-icons";
import art from "../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import sessions from "../packages/plugin-sdk/src/ui/session-icons/session-icons.json" with { type: "json" };

test("the native and plugin icon names, ink and paths match the UI kit byte for byte", () => {
  for (const [file, text] of [...iconSources(), ...assetSources()]) {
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

test("the drawer, two-row list, browser and general tools keep their distinct drawings", () => {
  const { sidebar, list, browser, tools } = art.paths;
  expect(new Set([sidebar, list, browser, tools]).size).toBe(4);
  expect(list.match(/ A/g)).toHaveLength(4); // two semicircles per open ring
  expect(tools.match(/ A/g)).toHaveLength(8);
  expect(art.grid).toBe(24);
  expect(art.stroke).toBe(1.875);
});
