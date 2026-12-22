// WS-23: the embedded chat/dispatch Worker is reached, in the compiled binary, by a PLAIN relative path
// (`core`'s `COMPILED_EMBEDDED_WORKER_ENTRY`) to a file passed as a SECOND `bun build --compile`
// entrypoint. Bun names an extra entrypoint by its path relative to the entrypoints' common root, so
// the file's NAME, its DIRECTORY (beside `src/main.ts`) and both compile scripts are one contract —
// and nothing but `bun run verify:embedded` would otherwise notice it breaking. This pins it cheaply.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { COMPILED_EMBEDDED_WORKER_ENTRY } from "../../core/src/runtime-sdk/embedded";
import { COMPILED_FD_RECEIVER_WORKER_ENTRY } from "../../core/src/cowork/native/fd-channel";
import { HOST_BUNDLE_ENTRIES, HOST_BUNDLE_FILES } from "../../core/src/plugin-host/bundles";
import { CLIENT_BUILDER_BUNDLE_FILE, CLIENT_BUILDER_ENTRY } from "../../core/src/registry/client-builds";

const CLI_DIR = join(import.meta.dir, "..");

/** Removes a folder, trying again a bounded number of times when the system still holds it (Windows keeps the folder of a
 *  binary that has just exited for a moment). Any other error, or the last try's, is thrown. */
function removeFolder(path: string): void {
  const HELD = ["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"];
  const TRIES = 10;
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (e) {
      if (attempt >= TRIES || !HELD.includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    }
  }
}
const manifest = JSON.parse(readFileSync(join(CLI_DIR, "package.json"), "utf8")) as { scripts: Record<string, string> };
const WORKER_FILE = join(CLI_DIR, "src", basename(COMPILED_EMBEDDED_WORKER_ENTRY));
/** The Worker graph's real source, bundled ALONE into the gitignored bundle the worker file imports. */
const WORKER_SOURCE_REL = "src/embedded-worker.source.ts";
const WORKER_BUNDLE_REL = ".build/embedded-worker.bundle.js";

describe("compile:core carries the embedded Worker entry (WS-23)", () => {
  test("the compiled entry is a plain `./<file>.ts` beside src/main.ts, and that file exists", () => {
    expect(COMPILED_EMBEDDED_WORKER_ENTRY).toMatch(/^\.\/[\w-]+\.ts$/);
    expect(existsSync(WORKER_FILE)).toBe(true);
    expect(dirname(WORKER_FILE)).toBe(join(CLI_DIR, "src"));
  });

  test("both compile scripts pre-bundle each worker graph ALONE, then pass src/main.ts and all worker files as entrypoints", () => {
    for (const name of ["compile", "compile:core"]) {
      const steps = manifest.scripts[name]!.split("&&").map((s) => s.trim().split(/\s+/));
      expect([name, steps.length]).toEqual([name, 9]);
      const [prebundle, prebundleFd, , , , prebundleSupervisor, prebundleKeys, prebundleProfile, compile] = steps as [string[], string[], string[], string[], string[], string[], string[], string[], string[]];
      // Steps 1, 2, 6, 7 and 8: each worker's graph, bundled on its own — never beside src/main.ts.
      for (const [step, source, bundle] of [[prebundle, WORKER_SOURCE_REL, WORKER_BUNDLE_REL], [prebundleFd, "src/fd-receiver-worker.source.ts", ".build/fd-receiver-worker.bundle.js"], [prebundleSupervisor, "src/linux-supervisor-worker.source.ts", ".build/linux-supervisor-worker.bundle.js"], [prebundleKeys, "src/project-keys-worker.source.ts", ".build/project-keys-worker.bundle.js"], [prebundleProfile, "src/win-profile-worker.source.ts", ".build/win-profile-worker.bundle.js"]] as const) {
        expect([name, step.slice(0, 2), step.filter((t) => t.startsWith("src/"))]).toEqual([name, ["bun", "build"], [source]]);
        expect([name, step.includes("--compile")]).toEqual([name, false]);
        expect([name, step[step.indexOf("--target") + 1], step[step.indexOf("--outfile") + 1]]).toEqual([name, "bun", bundle]);
      }
      // Step 9: the compile, whose extra entrypoints are the plain-path Worker files (steps 3 and 4, the plugin host's
      // bundles, and step 5, the client builder's, are pinned below).
      expect([name, compile.slice(0, 4), compile.filter((t) => t.startsWith("src/"))]).toEqual([
        name,
        ["bun", "build", "--compile", "--no-macros"],
        ["src/main.ts", `src/${basename(COMPILED_EMBEDDED_WORKER_ENTRY)}`, `src/${basename(COMPILED_FD_RECEIVER_WORKER_ENTRY)}`, "src/linux-supervisor-worker.ts", "src/project-keys-worker.ts", "src/win-profile-worker.ts", "src/sync-clock-preload.ts"],
      ]);
    }
  });

  // Lane M: a compiled core has no sources, so it starts a plugin-host process only from the two bundles it embeds
  // (plugin-host/bundles.ts). Each is HOST_BUNDLE_ENTRIES' own file, bundled alone for Bun with macros off into
  // `.build/<HOST_BUNDLE_FILES>`, and both are compile entrypoints (embedded files: `.bundle` takes Bun's file loader).
  test("both compile scripts bundle the plugin host's two entries alone, macros off, and embed both", () => {
    for (const name of ["compile", "compile:core"]) {
      const steps = manifest.scripts[name]!.split("&&").map((s) => s.trim().split(/\s+/));
      const compile = steps.at(-1)!;
      for (const [i, which] of [[2, "host"], [3, "worker"]] as const) {
        const step = steps[i]!;
        const out = `.build/${HOST_BUNDLE_FILES[which]}`;
        expect([name, step.slice(0, 2), step.includes("--compile"), step.includes("--no-macros")]).toEqual([name, ["bun", "build"], false, true]);
        expect([name, step[step.indexOf("--target") + 1], step[step.indexOf("--outfile") + 1]]).toEqual([name, "bun", out]);
        const sources = step.filter((t) => t.endsWith(".ts")).map((t) => join(CLI_DIR, t));
        expect([name, sources]).toEqual([name, [HOST_BUNDLE_ENTRIES[which]]]);
        expect([name, compile.filter((t) => t === out).length]).toEqual([name, 1]);
        expect([name, out.endsWith(".js") || out.endsWith(".ts")]).toEqual([name, false]);
      }
    }
  });

  // The registry's load-time client builder (registry/client-builds.ts): its child's entry, bundled alone for Bun with
  // macros off into `.build/moss-plugin-builder.bundle`, and embedded by the compile.
  test("both compile scripts bundle the client builder's entry alone, macros off, and embed it", () => {
    for (const name of ["compile", "compile:core"]) {
      const steps = manifest.scripts[name]!.split("&&").map((s) => s.trim().split(/\s+/));
      const compile = steps.at(-1)!;
      const step = steps[4]!;
      const out = `.build/${CLIENT_BUILDER_BUNDLE_FILE}`;
      expect([name, step.slice(0, 2), step.includes("--compile"), step.includes("--no-macros")]).toEqual([name, ["bun", "build"], false, true]);
      expect([name, step[step.indexOf("--target") + 1], step[step.indexOf("--outfile") + 1]]).toEqual([name, "bun", out]);
      expect([name, step.filter((t) => t.endsWith(".ts")).map((t) => join(CLI_DIR, t))]).toEqual([name, [CLIENT_BUILDER_ENTRY]]);
      expect([name, compile.filter((t) => t === out).length]).toEqual([name, 1]);
    }
  });

  test("the Cowork channel's receiver entry is a plain ./<file>.ts beside src/main.ts and imports only its pre-built bundle (bun run verify:fd-receiver proves it on the binary)", () => {
    expect(COMPILED_FD_RECEIVER_WORKER_ENTRY).toMatch(/^\.\/[\w-]+\.ts$/);
    const file = join(CLI_DIR, "src", basename(COMPILED_FD_RECEIVER_WORKER_ENTRY));
    expect(existsSync(file)).toBe(true);
    const importsOf = (path: string): string[] => [...readFileSync(path, "utf8").matchAll(/^import\s+"([^"]+)";$/gm)].map((m) => m[1]!);
    expect(importsOf(file)).toEqual(["../.build/fd-receiver-worker.bundle.js"]);
    expect(importsOf(join(CLI_DIR, "src", "fd-receiver-worker.source.ts"))).toEqual(["../../core/src/cowork/native/fd-receiver-worker"]);
    // main.ts routes the probe the gate runs
    expect(readFileSync(join(CLI_DIR, "src", "main.ts"), "utf8")).toContain('process.argv[2] === "__fd-receiver-probe"');
  });

  // Bun names each extra entrypoint by its path relative to the entrypoints' COMMON ROOT. An embedded file outside
  // src/ (the release build's bundled-plugins manifest, `.build/moss-bundled-plugins.manifest`) moved that root up to
  // packages/cli, so `./embedded-worker.ts` and `./fd-receiver-worker.ts` stopped resolving in every release core
  // (ModuleNotFound; the fd channel reported it as "syscall"). `--root src` pins it: build:daemon proves it on each
  // host core it builds (`__worker-entry-probe`, every OS), and verify:fd-receiver on a plain compile.
  test("the worker-entry probe loads the fd receiver's own compiled entry", async () => {
    const { PROBED_WORKER_ENTRY } = await import("../src/worker-entry-probe");
    expect(PROBED_WORKER_ENTRY).toBe(COMPILED_FD_RECEIVER_WORKER_ENTRY);
    expect(readFileSync(join(CLI_DIR, "src", "main.ts"), "utf8")).toContain('process.argv[2] === "__worker-entry-probe"');
  });

  test("the Linux fence's supervisor thread is a compiled entry the worker probe loads, and main.ts routes the shim, the relay and Claude Code's hook shim", async () => {
    const { COMPILED_SUPERVISOR_WORKER_ENTRY, SHIM_ARG, RELAY_ARG } = await import("../../core/src/fence/linux-fence-args");
    const { PROBED_WORKER_ENTRIES } = await import("../src/worker-entry-probe");
    expect(PROBED_WORKER_ENTRIES).toContain(COMPILED_SUPERVISOR_WORKER_ENTRY);
    const file = join(CLI_DIR, "src", basename(COMPILED_SUPERVISOR_WORKER_ENTRY));
    expect(existsSync(file)).toBe(true);
    expect([...readFileSync(file, "utf8").matchAll(/^import\s+"([^"]+)";$/gm)].map((m) => m[1])).toEqual(["../.build/linux-supervisor-worker.bundle.js"]);
    const main = readFileSync(join(CLI_DIR, "src", "main.ts"), "utf8");
    for (const arg of [SHIM_ARG, RELAY_ARG, "hook-shim"]) expect(main).toContain(`process.argv[2] === "${arg}"`);
  });

  test("the project keys' thread is a compiled entry the worker probe loads", async () => {
    const { COMPILED_PROJECT_KEYS_WORKER_ENTRY } = await import("../../core/src/runtime-sdk/project-keys");
    const { PROBED_WORKER_ENTRIES } = await import("../src/worker-entry-probe");
    expect(PROBED_WORKER_ENTRIES).toContain(COMPILED_PROJECT_KEYS_WORKER_ENTRY);
    const file = join(CLI_DIR, "src", basename(COMPILED_PROJECT_KEYS_WORKER_ENTRY));
    expect(existsSync(file)).toBe(true);
    expect([...readFileSync(file, "utf8").matchAll(/^import\s+"([^"]+)";$/gm)].map((m) => m[1])).toEqual(["../.build/project-keys-worker.bundle.js"]);
  });

  test("the Windows profile worker loads through the compiled worker probe", async () => {
    const { COMPILED_PROFILE_WORKER_ENTRY } = await import("../../core/src/fence/win-profile");
    const { PROBED_WORKER_ENTRIES } = await import("../src/worker-entry-probe");
    expect(PROBED_WORKER_ENTRIES).toContain(COMPILED_PROFILE_WORKER_ENTRY);
    expect(readFileSync(join(CLI_DIR, "src", basename(COMPILED_PROFILE_WORKER_ENTRY)), "utf8")).toContain('import "../.build/win-profile-worker.bundle.js"');
  });

  test("both compile scripts pin the compile's root to src/, so an embedded file elsewhere can't rename the Worker entries", () => {
    for (const name of ["compile", "compile:core"]) {
      const compile = manifest.scripts[name]!.split("&&").map((s) => s.trim().split(/\s+/)).at(-1)!;
      expect([name, compile[compile.indexOf("--root") + 1]]).toEqual([name, "src"]);
    }
  });

  // SECURITY (no-autoload): by default a `bun build --compile` binary reads the bunfig.toml (its
  // `preload` runs as the binary) and .env of the directory it is STARTED in. `moss` is a symlink to
  // `moss-core` that users run inside arbitrary repositories, so both are switched off at compile
  // time; the setting is baked into the executable, so every self-spawn (`__workflow-worker`,
  // `__runtime-workflow-worker`) inherits it. `bun run verify:runtimes` proves it on the real binary.
  test("both compile scripts switch off the cwd bunfig.toml and .env autoloads", () => {
    for (const name of ["compile", "compile:core"]) {
      const compile = manifest.scripts[name]!.split("&&").map((s) => s.trim().split(/\s+/)).at(-1)!;
      expect([name, compile.includes("--no-compile-autoload-bunfig"), compile.includes("--no-compile-autoload-dotenv")]).toEqual([name, true, true]);
      // #234's check 5: the plugin-run probe route is in no release build; only verify:fd-receiver flips this.
      expect([name, compile.join(" ").includes("--define MOSS_PLUGIN_RUN_PROBE=false")]).toEqual([name, true]);
    }
  });

  // Lane M's door audit: tsconfig.json and package.json are off by Bun's default today; saying so in the script
  // keeps a Bun that changes its default from turning them on (`bun run verify:sealed-core` checks the binary).
  test("both compile scripts switch off the cwd tsconfig.json and package.json autoloads too", () => {
    for (const name of ["compile", "compile:core"]) {
      const compile = manifest.scripts[name]!.split("&&").map((s) => s.trim().split(/\s+/)).at(-1)!;
      expect([name, compile.includes("--no-compile-autoload-tsconfig"), compile.includes("--no-compile-autoload-package-json")]).toEqual([name, true, true]);
      // The one exec argv the scripts bake in: the sync-call clock's preload, an entry of this compile at the binary's own
      // embedded root (scripts/build-daemon.ts swaps in the release's, which adds --use-system-ca and the target's root).
      expect([name, compile.filter((t) => t.includes("--compile-exec-argv"))]).toEqual([name, ["'--compile-exec-argv=--preload=/$bunfs/root/sync-clock-preload.js'"]]);
    }
  });

  test("the sync-call clock's preload is an entry beside src/main.ts that installs the clock and imports nothing else", () => {
    const file = join(CLI_DIR, "src", "sync-clock-preload.ts");
    expect(existsSync(file)).toBe(true);
    const imports = [...readFileSync(file, "utf8").matchAll(/^import\s+.*?from\s+"([^"]+)";$/gm)].map((m) => m[1]!);
    expect(imports).toEqual(["../../core/src/sync-clock"]);
    // The clock's own file reaches nothing of the core's: the preload's bundle stays a few lines.
    const clockImports = [...readFileSync(join(CLI_DIR, "..", "core", "src", "sync-clock.ts"), "utf8").matchAll(/^import\s+.*?from\s+"([^"]+)";$/gm)].map((m) => m[1]!);
    expect(clockImports).toEqual(["node:module"]);
  });

  test("the worker file imports only the pre-built bundle, and the bundle's source is the daemon package's own Worker entry", () => {
    const importsOf = (file: string): string[] => [...readFileSync(file, "utf8").matchAll(/^import\s+"([^"]+)";$/gm)].map((m) => m[1]!);
    expect(importsOf(WORKER_FILE)).toEqual([`../${WORKER_BUNDLE_REL}`]);
    expect(importsOf(join(CLI_DIR, WORKER_SOURCE_REL))).toEqual(["@waifucave/moss-core/embedded-worker"]);
  });

  // The regression itself (a release blocker for 0.118.0): with the npm-installed runtime, bundling
  // the Worker graph BESIDE src/main.ts (which dynamically `import()`s moss-core and the protocol)
  // left zod wrapped in `__esm` with no `init_*()` call from the runtime's MCP client, so the Worker
  // threw `new ZodLazy` at load. Build exactly what `compile:core` builds, minus `--compile`, and load
  // the Worker bundle: it must evaluate cleanly (off the main thread it installs nothing and exits).
  test("the Worker bundle built beside src/main.ts evaluates without error", async () => {
    const out = mkdtempSync(join(tmpdir(), "moss-worker-bundle-"));
    try {
      const run = (args: string[]): { code: number | null; stderr: string } => {
        const r = spawnSync(process.execPath, args, { cwd: CLI_DIR, encoding: "utf8", timeout: 60_000 });
        return { code: r.status, stderr: r.stderr ?? "" };
      };
      const pre = run(["build", "--no-macros", WORKER_SOURCE_REL, "--target", "bun", "--outfile", WORKER_BUNDLE_REL]);
      expect([pre.code, pre.stderr.includes("error")]).toEqual([0, false]);
      const both = run(["build", "--no-macros", "src/main.ts", `src/${basename(COMPILED_EMBEDDED_WORKER_ENTRY)}`, "--target", "bun", "--outdir", out]);
      expect([both.code, both.stderr.includes("error")]).toEqual([0, false]);
      const load = run([join(out, basename(COMPILED_EMBEDDED_WORKER_ENTRY).replace(/\.ts$/, ".js"))]);
      expect([load.code, load.stderr.trim()]).toEqual([0, ""]);
    } finally {
      removeFolder(out);
    }
  }, 120_000);
});

// The daemon seeds the skills MOSS ships (`computer-use`) into `<home>/sdk/skills` from text EMBEDDED in the
// binary (`core/src/migration/builtin-skills.ts`, a bun text import). A compiled `moss-core` has no
// `packages/core/skills/` to read — `import.meta.url` there is a virtual path — so the proof is a real
// `bun build --compile` of that module, run from a directory that holds no repo.
describe("compile:core carries the skills it seeds (the managed copy of computer-use)", () => {
  const CORE_DIR = join(CLI_DIR, "..", "core");
  const SEED_MODULE = join(CORE_DIR, "src", "migration", "builtin-skills.ts");

  test("the seeding module reads no path at run time: the text arrives by import, never by import.meta, __dirname or a skills/ directory", () => {
    const code = readFileSync(SEED_MODULE, "utf8").split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
    expect(code).toMatch(/import computerUseSkill from "\.\.\/\.\.\/skills\/computer-use\/SKILL\.md" with \{ type: "text" \};/);
    expect(code).not.toMatch(/import\.meta|__dirname|__filename|process\.cwd|readdirSync/);
  });

  test("a compiled binary seeds the exact bytes of packages/core/skills/computer-use/SKILL.md into a fresh home, from a directory with no repo", () => {
    const out = mkdtempSync(join(tmpdir(), "moss-seed-compile-"));
    const elsewhere = mkdtempSync(join(tmpdir(), "moss-seed-cwd-"));
    try {
      const entry = join(out, "entry.ts");
      writeFileSync(entry, `import { seedBuiltinSkills } from ${JSON.stringify(SEED_MODULE)};\nconsole.log(JSON.stringify(seedBuiltinSkills(process.argv[2]!)));\n`);
      const bin = join(out, "seeder");
      const build = spawnSync(process.execPath, ["build", "--compile", "--no-macros", "--no-compile-autoload-bunfig", "--no-compile-autoload-dotenv", entry, "--outfile", bin], { cwd: CLI_DIR, encoding: "utf8", timeout: 100_000 });
      expect([build.status, (build.stderr ?? "").includes("error")]).toEqual([0, false]);
      const home = join(out, "home");
      const run = spawnSync(bin, [home], { cwd: elsewhere, encoding: "utf8", timeout: 30_000 });
      expect([run.status, run.stderr.trim()]).toEqual([0, ""]);
      expect(JSON.parse(run.stdout.trim())).toEqual({ skills: { "computer-use": "seeded" } });
      const seeded = readFileSync(join(home, "sdk", "skills", "computer-use", "SKILL.md"), "utf8");
      expect(seeded).toBe(readFileSync(join(CORE_DIR, "skills", "computer-use", "SKILL.md"), "utf8"));
      expect(seeded.startsWith("---\nname: computer-use\n")).toBe(true);
    } finally {
      removeFolder(out);
      removeFolder(elsewhere);
    }
  }, 150_000);
});

