import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CARRIED_DIR, copyHarness, harnessClosure, HARNESS_ENTRY, KEPT_OLD, missingIn, placed } from "./harness-copy";

const REPO = resolve(import.meta.dir, "..", "..");
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), "harness-copy-"));
  made.push(d);
  return d;
}
function put(root: string, files: Record<string, string>): void {
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
}

// A small checkout: run.ts reaches a step file, a module outside scripts/acceptance (which reaches another), product code,
// and the daemon seam, whose own imports stay the old tree's.
const CHECKOUT = {
  "scripts/acceptance/run.ts": '#!/usr/bin/env bun\nimport { a } from "./step";\nimport { b } from "../try/ship-it";\nimport { d } from "./daemon";\nexport const x = a + b + d;\n',
  "scripts/acceptance/step.ts": 'import { c } from "../../packages/core/src/c";\nimport type { T } from "../types-only";\nexport const a: T = c;\nexport const late = () => import("../later/lazy");\n',
  "scripts/acceptance/daemon.ts": 'import { z } from "../xc/limits";\nexport const d = z;\n',
  "scripts/acceptance/fixtures/data.txt": "fixture\n",
  "scripts/try/ship-it.ts": 'import { e } from "../test-build";\nexport const b = e;\n',
  "scripts/test-build.ts": "export const e = 2;\nexport const added = 3;\n",
  "scripts/later/lazy.ts": "export const lazy = 1;\n",
  "scripts/types-only.ts": "export type T = number;\n",
  "scripts/xc/limits.ts": "export const z = 1;\n",
  "packages/core/src/c.ts": "export const c = 1;\n",
};
// The old tree: its own daemon seam and product code, an older scripts/test-build.ts that its own app build imports, and no
// scripts/try at all.
const OLD = {
  "scripts/acceptance/daemon.ts": "export const d = 0; // the old seam\n",
  "scripts/acceptance/run.ts": "// the old harness\n",
  "scripts/test-build.ts": "export const e = 1;\n",
  "apps/moss/scripts/build.ts": 'import { e } from "../../../scripts/test-build";\nexport const built = e;\n',
  "scripts/xc/limits.ts": "export const z = 1;\n",
  "packages/core/src/c.ts": "export const c = 1;\n",
};

describe("the harness copy carries what run.ts imports", () => {
  test("the closure follows local imports under scripts/, transitively, dynamic ones included, and not the daemon seam's", () => {
    const repo = dir();
    put(repo, CHECKOUT);
    const c = harnessClosure(repo);
    expect(c.carried).toEqual(["scripts/acceptance/run.ts", "scripts/acceptance/step.ts", "scripts/later/lazy.ts", "scripts/test-build.ts", "scripts/try/ship-it.ts"]);
    expect(c.edges.map((e) => e.to)).toContain("packages/core/src/c.ts");
    expect(c.edges.find((e) => e.to === "scripts/later/lazy.ts")?.dynamic).toBe(true);
    expect(c.unresolved).toEqual([]);
  });

  test("copied into an older tree, every file the harness imports is there and loads; the old daemon seam is kept", async () => {
    const repo = dir();
    const tree = dir();
    put(repo, CHECKOUT);
    put(tree, OLD);
    const copy = copyHarness(repo, tree);
    expect(copy.missing).toEqual([]);
    expect(copy.outside).toEqual([`${CARRIED_DIR}/later/lazy.ts`, `${CARRIED_DIR}/test-build.ts`, `${CARRIED_DIR}/try/ship-it.ts`]);
    expect(readFileSync(join(tree, "scripts/acceptance/daemon.ts"), "utf8")).toContain("the old seam");
    expect(readFileSync(join(tree, "scripts/acceptance/run.ts"), "utf8")).toContain(`"../../${CARRIED_DIR}/try/ship-it.ts"`);
    expect(existsSync(join(tree, "scripts/acceptance/fixtures/data.txt"))).toBe(true);
    // The copied harness loads in the old tree: this checkout's test-build (e = 2) through the carried copy, the old seam's d.
    const run = (await import(join(tree, "scripts/acceptance/run.ts"))) as { x: number };
    expect(run.x).toBe(1 + 2 + 0);
  });

  test("a file the old tree's build imports is never replaced before that build: nothing the old tree holds outside scripts/acceptance changes", async () => {
    const repo = dir();
    const tree = dir();
    put(repo, CHECKOUT);
    put(tree, OLD);
    copyHarness(repo, tree);
    for (const [p, body] of Object.entries(OLD)) if (!p.startsWith("scripts/acceptance/")) expect(readFileSync(join(tree, p), "utf8")).toBe(body);
    const build = (await import(join(tree, "apps/moss/scripts/build.ts"))) as { built: number };
    expect(build.built).toBe(1);
    // This checkout's harness likewise: an old tree holding each file it carries keeps its own.
    const real = dir();
    const carried = harnessClosure(REPO).carried.filter((f) => !f.startsWith("scripts/acceptance/"));
    expect(carried.length).toBeGreaterThan(0);
    put(real, Object.fromEntries([[KEPT_OLD, "// the old seam\n"], ...carried.map((f) => [f, "// the old tree's own\n"])]));
    copyHarness(REPO, real);
    for (const f of carried) expect(readFileSync(join(real, f), "utf8")).toBe("// the old tree's own\n");
  });

  test("the scripts/acceptance folder alone leaves an import uncarried, and the check names it", () => {
    const repo = dir();
    const tree = dir();
    put(repo, CHECKOUT);
    put(tree, OLD);
    for (const f of readdirSync(join(repo, "scripts/acceptance"))) if (f !== "daemon.ts") cpSync(join(repo, "scripts/acceptance", f), join(tree, "scripts/acceptance", f), { recursive: true });
    const missing = missingIn(tree, harnessClosure(repo)).map((e) => `${e.from} -> ${e.to}`);
    expect(missing).toContain("scripts/acceptance/run.ts -> scripts/try/ship-it.ts");
    expect(missing).toContain("scripts/acceptance/step.ts -> scripts/later/lazy.ts");
  });

  test("product code the old tree lacks is named, never copied", () => {
    const repo = dir();
    const tree = dir();
    put(repo, CHECKOUT);
    put(tree, OLD);
    rmSync(join(tree, "packages"), { recursive: true, force: true });
    const copy = copyHarness(repo, tree);
    expect(copy.missing.map((e) => e.to)).toEqual(["packages/core/src/c.ts"]);
    expect(existsSync(join(tree, "packages/core/src/c.ts"))).toBe(false);
  });

  test("this checkout's harness: every local import resolves, and a copy into a bare tree carries every file under scripts/ it imports", () => {
    const c = harnessClosure(REPO);
    expect(c.unresolved).toEqual([]);
    expect(c.carried).toContain(HARNESS_ENTRY);
    expect(c.carried).not.toContain(KEPT_OLD);
    const tree = dir();
    put(tree, { [KEPT_OLD]: "// the old seam\n" });
    const copy = copyHarness(REPO, tree);
    expect(copy.missing.filter((e) => e.to.startsWith("scripts/")).map((e) => `${e.from} -> ${e.to}`)).toEqual([]);
    for (const e of c.edges) if (e.to.startsWith("scripts/")) expect(existsSync(join(tree, placed(e.to)))).toBe(true);
  });

  test("the pair's old half brings the harness in through the closure copy", () => {
    const src = readFileSync(join(import.meta.dir, "upgrade.ts"), "utf8");
    expect(src).toContain("copyHarness(REPO, tree)");
    expect(src).not.toMatch(/readdirSync\(HARNESS\)/);
  });
});
