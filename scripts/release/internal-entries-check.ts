// `bun scripts/release/internal-entries-check.ts <path to a compiled moss-core>`: starts every internal entry of that binary (scripts/internal-entries.ts)
// and drives the hook wrapper as Claude Code starts a hook. Used on the INSTALLED binary in the packages and 26.04 jobs. Exits 1 on any problem.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { internalEntriesLine } from "../internal-entries";

const binary = process.argv[2];
if (binary === undefined) { console.error("usage: internal-entries-check.ts <moss-core>"); process.exit(2); }
const root = join(import.meta.dir, "..", "..");
try {
  console.log(`internal-entries: ok ${internalEntriesLine(binary, root, (home) => ({ ...process.env, MOSS_HOME: home, HOME: process.env.HOME ?? mkdtempSync(join(tmpdir(), "h-")) }))}`);
} catch (e) {
  console.log(`internal-entries: FAIL ${(e as Error).message}`);
  process.exit(1);
}
