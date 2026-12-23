// The core's link tests over the built moss-link, in the parts CI runs side by side (ci.yml's `link` and `macos` jobs):
//
//   bun scripts/ci/link-tests.ts <part> [<part>…]        (MOSS_LINK_BIN and MOSS_LINK_REQUIRE_BINARY as for `bun test src/links`)
//
// Two files take most of the time, each about 11 minutes of waiting on purpose (a computer that sleeps for 3 minutes; leases that run out):
// each has a part of its own, so nothing else runs on the machine while they measure. `rest` is every other test file of src/links, a new one
// included. Windows has no counterpart of what the two files do (they skip there), so it runs `all`.
// scripts/ci/link-tests.test.ts holds the parts to the folder and the jobs to the parts.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { testFiles } from "../platform-tests";

export const LINK_TESTS = "packages/core/src/links";
export const LINK_PARTS = {
  "back-soon": ["packages/core/src/links/tests/back-soon.test.ts"],
  "two-engines": ["packages/core/src/links/tests/daemon-two-engines.test.ts"],
} as const satisfies Record<string, readonly string[]>;
export const PART_NAMES = [...Object.keys(LINK_PARTS), "rest"] as const;

/** The files of a part (repo paths). Throws for a name that is no part, a named file that is gone, and a part with no file. */
export function filesOf(root: string, part: string): string[] {
  const every = testFiles(root, LINK_TESTS);
  const named: readonly string[] = Object.values(LINK_PARTS).flat();
  const files = part === "all" ? every : part === "rest" ? every.filter((f) => !named.includes(f)) : [...((LINK_PARTS as Record<string, readonly string[]>)[part] ?? [])];
  const gone = files.filter((f) => !existsSync(join(root, f)));
  if (files.length === 0 || gone.length > 0) throw new Error(`link-tests: the part ${JSON.stringify(part)} ${gone.length > 0 ? `names ${gone.join(", ")}, which is not there` : `has no test file (the parts: ${PART_NAMES.join(", ")}, all)`}`);
  return files;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..", "..");
  const parts = process.argv.slice(2);
  if (parts.length === 0) { console.error(`usage: bun scripts/ci/link-tests.ts <${PART_NAMES.join("|")}|all>…`); process.exit(2); }
  const files = [...new Set(parts.flatMap((p) => filesOf(root, p)))].map((f) => `./${f.slice("packages/core/".length)}`);
  console.log(`link-tests: ${parts.join(", ")}: ${files.length} test file(s)`);
  const r = Bun.spawnSync([process.execPath, "test", "--timeout", "60000", ...files], { cwd: join(root, "packages", "core"), stdio: ["inherit", "inherit", "inherit"] });
  process.exit(r.exitCode ?? 1);
}
