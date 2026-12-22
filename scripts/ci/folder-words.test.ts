// The scripts job covers the shared phone sources as well as the desktop. Match only
// phrases used for working folders so that real project names and labels remain valid.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function readable(line: string): string[] {
  return [...line.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g)]
    .map((m) => (m[1] ?? m[2] ?? m[3] ?? "").replace(/\$\{[^}]*\}/g, " "));
}

test("folder labels stay distinct from named projects", () => {
  const root = join(import.meta.dir, "../..");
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
