// The browser row's third-party plugin with a tab and a line for the island, which nothing shows any more: a valid manifest under its own id,
// with a TSX client and no react shipped, and validation says in a warning that the two are shown nowhere.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateManifest } from "../../packages/plugin-sdk/src/manifest/validate";

const dir = join(import.meta.dir, "fixtures", "acceptance-tab");

test("acceptance-tab is a valid manifest whose one entry is a tab for the island, with a TSX client and no react", () => {
  const manifest = JSON.parse(readFileSync(join(dir, "moss.json"), "utf8")) as { id: string; contributes: { ui: { spot: string }[] } };
  expect(manifest.contributes.ui.map((e) => e.spot)).toEqual(["island.tab"]);
  expect(existsSync(join(dir, "client", "index.tsx"))).toBe(true);
  expect(existsSync(join(dir, "node_modules"))).toBe(false);
  const report = validateManifest(manifest);
  expect([report.ok, report.id]).toEqual([true, "acceptance-tab"]);
  expect(report.issues.filter((i) => i.severity === "warning").map((i) => i.code)).toContain("point_unshown");
});
