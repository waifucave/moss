// The desktop apps' licences (desktop-notices.ts): which packages a shipped source brings in, that every one of today's has a licence, and what the
// file and the check of a built app say.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BUN_LICENSE, CHROMIUM_LICENSES_FILE, ELECTRON_LICENSE_FILE, importedPackages, isShippedSource, LGPL_TEXT, licencesProblems, makeNotices, NOTICES_FILE, noticesText, npmParts, sourceOf } from "./desktop-notices";

const ROOT = join(import.meta.dir, "..", "..");
const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const folder = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "moss-notices-"));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); }
  return dir;
};
const pkg = (name: string, rest: object = {}): string => JSON.stringify({ name, version: "1.0.0", ...rest });

describe("what a shipped source brings in", () => {
  test("imports, exports, requires and stylesheets name packages; types, our own files and the runtime's modules don't", () => {
    expect(importedPackages(`
import React, { useState } from "react";
import type { Foo } from "only-types";
import "side-effect/style.css";
export { a } from '@scope/pkg/sub';
import {
  many,
  lines,
} from "several-lines";
const x = await import("lazy");
const y = require("old-way");
import { z } from "./mine"; import fs from "node:fs"; import path from "path"; import { Database } from "bun:sqlite";
@import "a-sheet/base.css";
`)).toEqual(["@scope/pkg", "a-sheet", "lazy", "old-way", "react", "several-lines", "side-effect"]);
  });
  test("tests, scripts and examples are not shipped", () => {
    expect(["packages/core/src/a.ts", "apps/moss/src/window/b.tsx", "plugins/moss/plugins/pill/client/c.tsx"].map(isShippedSource)).toEqual([true, true, true]);
    expect(["packages/core/test/a.ts", "packages/core/src/a.test.ts", "apps/moss/scripts/b.ts", "apps/ios/x.ts", "packages/plugin-sdk/examples/n/index.tsx", "packages/test-harness/src/a.ts"].map(isShippedSource)).toEqual([false, false, false, false, false, false]);
  });
});

describe("the licences of the packages", () => {
  test("what a package needs comes along, a build for one system takes its package's text, and a missing file the licence's standard text", () => {
    const root = folder({
      "src/a.ts": 'import "one";',
      "node_modules/one/package.json": pkg("one", { dependencies: { two: "1" }, optionalDependencies: { "one-linux-x64": "1", "one-win32-x64": "1" }, repository: { url: "git+https://github.com/o/one.git" } }),
      "node_modules/one/LICENSE": "One's own words",
      "node_modules/two/package.json": pkg("two", { license: "MIT", author: "Ada <a@example.com>" }),
      "node_modules/one-linux-x64/package.json": pkg("one-linux-x64", { license: "MPL 2.0" }),
    });
    const { parts, problems } = npmParts(root, ["src/a.ts"]);
    expect(problems).toEqual([]);
    expect(parts.map((p) => [p.name, p.texts[0]!.split("\n")[0]])).toEqual([["one", "One's own words"], ["one-linux-x64", "One's own words"], ["two", "MIT License"]]);
    expect(parts[2]!.texts[0]).toContain("Copyright (c) Ada\n");
    expect(parts[0]!.source).toBe("https://github.com/o/one");
  });
  test("a package that says no known licence, and one that isn't installed, are problems", () => {
    const root = folder({ "src/a.ts": 'import "odd"; import "gone";', "node_modules/odd/package.json": pkg("odd", { license: "SEE THE AUTHOR" }) });
    expect(npmParts(root, ["src/a.ts"]).problems.map((p) => p.split(" ")[0])).toEqual(["gone,", "odd"]);
  });
  test("a source address is one a person can open", () => {
    expect([sourceOf({ repository: "github:a/b" }), sourceOf({ repository: "a/b" }), sourceOf({ repository: { url: "git@github.com:a/b.git" } }), sourceOf({ homepage: "https://a.example" }), sourceOf({})])
      .toEqual(["https://github.com/a/b", "https://github.com/a/b", "https://github.com/a/b", "https://a.example", undefined]);
  });
});

test("today's packages all have one, and the file names React, Electron, Bun and its LGPL", () => {
  const out = join(folder({}), "licenses");
  makeNotices(ROOT, "linux-x64", out, { npmOnly: true });
  const text = readFileSync(join(out, NOTICES_FILE), "utf8");
  for (const name of ["react", "electron", "zod", "electron-updater"]) expect(text).toMatch(new RegExp(`^${name} \\d`, "m"));
  expect(text).toContain(`Bun ${readFileSync(join(ROOT, ".bun-version"), "utf8").trim()} (`);
  expect(text).toContain("GNU LESSER GENERAL PUBLIC LICENSE");
  // No path of the computer that built it.
  expect(text).not.toContain(ROOT);
  // Electron's own two stand in the app's folder on Linux and Windows.
  expect(existsSync(join(out, CHROMIUM_LICENSES_FILE))).toBe(false);
});

test("Bun's licence page is the one of the version MOSS is built with: a new Bun asks for its page", () => {
  // `.bun-version` and this line move together: fetch LICENSE.md at the tag bun-v<version> of oven-sh/bun into packaging/licenses/.
  expect(readFileSync(join(ROOT, ".bun-version"), "utf8").trim()).toBe("1.4.4");
  expect(readFileSync(join(ROOT, BUN_LICENSE), "utf8")).toContain("Bun itself is MIT-licensed.");
  expect(readFileSync(join(ROOT, LGPL_TEXT), "utf8")).toContain("Version 2.1, February 1999");
});

test("a text stands once, with every name it belongs to", () => {
  const text = noticesText([{ title: "Packages", parts: [{ name: "b", version: "2", texts: ["same"] }, { name: "a", version: "1", texts: ["same"] }] }, { title: "Empty", parts: [] }], []);
  expect(text.match(/^same$/gm)).toHaveLength(1);
  expect(text).toContain("For: a 1, b 2");
  expect(text).not.toContain("Empty");
});

test("a built app without them is said, by the place each system keeps them", () => {
  const app = folder({ [`resources/licenses/${NOTICES_FILE}`]: "x", "LICENSE.electron.txt": "x" });
  expect(licencesProblems(join(app, "resources"), "windows-x64")).toEqual(["LICENSES.chromium.html is missing from the app"]);
  expect(licencesProblems(join(app, "resources"), "darwin-arm64")).toEqual([`resources/licenses/${ELECTRON_LICENSE_FILE} is missing from the app`, `resources/licenses/${CHROMIUM_LICENSES_FILE} is missing from the app`]);
});
