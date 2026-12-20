// Environments, not computers (the owner's word, 2026-12-18): what a person reads in MOSS Code's own pages —
// the core strings, the welcome/key pages and the notices — never says "computer" for one of their own machines.
// The feature name "computer use" (and wire names like `computer.list`, which have no space) may keep the word.
// Comments and code identifiers are not read, so they are not scanned. Plugin translations are checked by value below.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const daybreak = join(import.meta.dir, "../../../packages/plugin-sdk/src/ui/daybreak");
const FILES = [
  ...readdirSync(daybreak).filter(n => /\.tsx?$/.test(n)).map(n => join(daybreak, n)),
  ...readdirSync(join(import.meta.dir, "..", "src", "core")).filter((n) => /\.tsx?$/.test(n)).map((n) => join(import.meta.dir, "..", "src", "core", n)),
  join(import.meta.dir, "..", "src", "main", "ui", "core-strings.ts"),
];

/** The readable text of one source line: its string literals (interpolations removed). */
function readable(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g)) {
    const s = (m[1] ?? m[2] ?? m[3] ?? "").replace(/\$\{[^}]*\}/g, " ");
    if (s.includes(" ") || /^Computers?$/.test(s)) out.push(s);
  }
  return out;
}

const offences: string[] = [];
for (const file of FILES.filter((f) => statSync(f).isFile())) {
  readFileSync(file, "utf8").split("\n").forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return;
    for (const s of readable(line)) {
      if (/\bcomputers?\b/i.test(s) && !/computer[-\s]use/i.test(s) && s.trim() !== "Using the computer" && !s.includes("restart the computer")) offences.push(`${file.replace(join(import.meta.dir, ".."), "")}:${i + 1}: ${s.trim().slice(0, 80)}`);
    }
  });
}

describe("MOSS Code says environment, not computer", () => {
  test("no readable text in its core pages says computer (computer use aside)", () => {
    expect(offences).toEqual([]);
  });
});

test("every built-in plugin's English labels and sentences say environment", () => {
  const root = join(import.meta.dir, "../../../plugins/moss/plugins");
  const found: string[] = [];
  for (const file of new Bun.Glob("*/locales/en.json").scanSync({ cwd: root })) {
    const { strings } = JSON.parse(readFileSync(join(root, file), "utf8"));
    for (const [key, value] of Object.entries(strings)) {
      if (typeof value !== "string") continue;
      const words = value.replace(/\{[\w.]+\}/g, "").replace(/\bcomputer[- ]use\b/gi, "");
      if (/\bcomputers?\b/i.test(words)) found.push(file + " " + key);
    }
  }
  expect(found).toEqual([]);
});

test("folder labels stay distinct from named projects", () => {
  const root = join(import.meta.dir, "../../..");
  const sources = [
    "apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit/{Views,Client,Model}/*.swift",
    "apps/android/shared/src/{main,fake}/kotlin/com/waifucave/moss/phone/{ui,client,vm}/*.kt",
    "apps/desktop/src/core/*.ts", "plugins/moss/plugins/{sidebar,shell,settings,archive}/client/*.{ts,tsx}",
    "packages/plugin-sdk/src/catalogs/capabilities.ts",
  ];
  const found: string[] = [];
  for (const pattern of sources) {
    const paths = [...new Bun.Glob(pattern).scanSync({ cwd: root })];
    expect(paths.length).toBeGreaterThan(0);
    for (const file of paths) {
      readFileSync(join(root, file), "utf8").split("\n").forEach((line, i) => {
        if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) return;
        for (const value of readable(line)) {
          const folderOrder = value === "By project" && (file.endsWith("/CodeSessionOrder.swift") || file.endsWith("/Lists.kt"));
          const emptyFolder = value === "No project" && /isEmpty|ifEmpty|ifBlank/.test(line);
          if (folderOrder || emptyFolder || /\b(?:choose a project folder|in the project folder|your project folders|folder from the project)\b/i.test(value)) found.push(file + "#" + (i + 1));
        }
      });
    }
  }
  expect(found).toEqual([]);
});
