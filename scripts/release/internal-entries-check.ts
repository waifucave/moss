// `bun scripts/release/internal-entries-check.ts <path to a compiled moss-core>`: starts every internal entry of that binary (scripts/internal-entries.ts)
// and drives the hook wrapper as Claude Code starts a hook. Used on the INSTALLED binary in the packages and 26.04 jobs. Exits 1 on any problem.
// This script sets HOME to a throwaway folder on EVERY OS (the gate's isolation off macOS is the throwaway home plus no session bus), so it must not
// be reused for a macOS release binary, which refuses a HOME that is not the account's and would exit 78 on every entry (build:daemon's own gate
// keeps the real HOME on macOS under a seatbelt instead). It runs only on GitHub's runners.
import { join } from "node:path";
import { GATE_SKIPPED, gateMayRun, internalEntriesLine } from "../internal-entries";

const binary = process.argv[2];
if (binary === undefined) { console.error("usage: internal-entries-check.ts <moss-core>"); process.exit(2); }
if (!gateMayRun()) { console.log(`internal-entries: ${GATE_SKIPPED}`); process.exit(0); }
const root = join(import.meta.dir, "..", "..");
try {
  console.log(`internal-entries: ok ${internalEntriesLine(binary, root, (home) => ({ ...process.env, MOSS_HOME: home, HOME: home }))}`);
} catch (e) {
  console.log(`internal-entries: FAIL ${(e as Error).message}`);
  process.exit(1);
}
