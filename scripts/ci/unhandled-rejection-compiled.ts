// What a COMPILED program does with a promise nothing handles, without and with the engine's guard
// (packages/core/src/unhandled-rejections.ts). Bun's default can differ between `bun run` and a compiled program, and
// the compiled engine is the one the person runs, so CI compiles two small programs the way scripts/build-daemon.ts
// builds the engine (packages/cli's `compile:core` flags: no macros, no autoloaded config; the dist and test-build
// defines; the seal on Bun's doors) and prints, for each, whether it exited and with which code. The bare one's answer is only printed; the guarded one must run on, say one line, and exit 0.
//
// CI only: it runs compiled programs, so it refuses anywhere else. The programs touch no home, no Keychain and no
// network; they run with a throwaway HOME all the same.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIST_BUILD_DEFINE } from "../../packages/core/src/build-kind";
import { sealFile } from "../seal-bun-doors";
import { testBuildDefineArg } from "../test-build";

if (process.env.GITHUB_ACTIONS !== "true") {
  console.error("unhandled-rejection-compiled: this compiles and runs programs, so it runs on a CI runner only");
  process.exit(2);
}

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const exe = process.platform === "win32" ? ".exe" : "";
// The engine build's flags (packages/cli/package.json, `compile:core`; scripts/build-daemon.ts's defines), with the repo root as the compile root.
const COMPILE_FLAGS = [
  "--define", DIST_BUILD_DEFINE, "--define", testBuildDefineArg(false),
  "--compile", "--root", root, "--no-compile-autoload-bunfig", "--no-compile-autoload-dotenv", "--no-compile-autoload-tsconfig", "--no-compile-autoload-package-json",
  "--define", "MOSS_PLUGIN_RUN_PROBE=false",
];

const work = mkdtempSync(join(tmpdir(), "moss-unhandled-probe-"));
let failed = false;
try {
  for (const name of ["bare", "guarded"] as const) {
    const entry = join(root, "scripts", "ci", "probes", `unhandled-${name}.ts`);
    const out = join(work, `unhandled-${name}${exe}`);
    const built = spawnSync(process.execPath, ["build", "--no-macros", ...COMPILE_FLAGS, entry, "--outfile", out], { cwd: root, encoding: "utf8" });
    if (built.status !== 0) {
      console.log(`[unhandled] ${name}: the compile failed (code ${built.status}): ${`${built.stdout}${built.stderr}`.trim().slice(0, 600)}`);
      failed = true;
      continue;
    }
    // Sealed as the engine is (Bun's environment doors made unsettable on macOS and Linux).
    try {
      sealFile(out);
    } catch (e) {
      console.log(`[unhandled] ${name}: the seal was not applied: ${e instanceof Error ? e.message : String(e)}`);
    }
    const started = Date.now();
    const run = spawnSync(out, [], { cwd: work, encoding: "utf8", timeout: 20_000, env: { ...process.env, HOME: work, USERPROFILE: work, MOSS_HOME: join(work, "moss") } });
    const ms = Date.now() - started;
    const ranOn = run.stdout.includes("still running 500 ms later");
    const said = run.stderr.split("\n").filter((l) => l.startsWith("unhandled rejection:")).length;
    const ended = run.error !== undefined ? `did not end: ${run.error.message}` : run.status === null ? `was ended by ${String(run.signal)}` : `exited with code ${run.status}`;
    console.log(`[unhandled] compiled, ${name === "bare" ? "without the guard" : "with the engine's guard"}: ${ended} after ${ms} ms; ran on to its 500 ms line: ${ranOn ? "yes" : "no"}; guard lines in its log: ${said}`);
    if (name === "bare") console.log(`[unhandled] so a compiled program with no handler ${ranOn && run.status === 0 ? "RUNS ON" : "ENDS"} on a promise nobody handles`);
    if (name === "guarded" && !(run.status === 0 && ranOn && said === 1)) {
      console.log("[unhandled] the guarded program must run on, exit 0 and say exactly one line");
      failed = true;
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
