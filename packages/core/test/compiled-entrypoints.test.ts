// A guard for one class of bug (lane MQ, mq-16): code that starts a SOURCE file by its path at run time (`process.execPath
// <import.meta.dir>/x.ts`) works from source and in tests, and does nothing in the compiled `moss-core`, where that path is under
// `/$bunfs` and the binary reads it as an ordinary argument (it printed its help and exited 0, and a fenced command on Linux
// "ran" without running). Every such use in `packages/core/src` must be covered, and this test says how:
//   dispatch  the compiled binary is started with an internal first argument that `packages/cli/src/main.ts` routes;
//   entry     the file (or its pre-built bundle) is an entrypoint of `compile:core`, reached by its plain name inside the binary;
//   dev       a development-only path (the compiled build never takes it).
// This scan sees one shape (an `import.meta.*` mention beside a quoted .ts name); the check complete by construction is `scripts/internal-entries.ts`, which
// derives every entry from main.ts's routes and STARTS each in the built binary (build:daemon, and the installed binary in the packages jobs).
// A use that is not in the table fails (a new one must be covered and listed); an entry that no longer matches fails too.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO = join(import.meta.dir, "../../..");
const SRC = join(REPO, "packages/core/src");

type Cover =
  | { kind: "dispatch"; main: string; note: string }
  | { kind: "entry"; compile: string; note: string }
  | { kind: "dev"; note: string };

/** `<file under packages/core/src>:<the .ts file it names>` -> how the compiled build handles it. */
const COVERED: Record<string, Cover> = {
  "agents/bridge/main.ts:main.ts": { kind: "dispatch", main: '"bridge"', note: "isCompiled() starts `<moss-core> bridge`" },
  "agents/claude-code/hook-shim.ts:hook-shim.ts": { kind: "dispatch", main: '"hook-shim"', note: "isCompiled() starts `<moss-core> hook-shim`" },
  "computer-use/worker-host.ts:entry.ts": { kind: "dispatch", main: "AUTOMATION_WORKER_ARG", note: "a $bunfs main starts `<moss-core> __automation-worker`" },
  "cowork/native/fd-channel.ts:fd-receiver-worker.ts": { kind: "entry", compile: "src/fd-receiver-worker.ts", note: "COMPILED_FD_RECEIVER_WORKER_ENTRY" },
  "plugin-host/bundles.ts:process-main.ts": { kind: "entry", compile: ".build/moss-plugin-host.bundle", note: "the pre-built host bundle" },
  "plugin-host/bundles.ts:worker-main.ts": { kind: "entry", compile: ".build/moss-plugin-worker.bundle", note: "the pre-built worker bundle" },
  "plugin-host/launch.ts:process-main.ts": { kind: "entry", compile: ".build/moss-plugin-host.bundle", note: "the pre-built host bundle" },
  "plugin-host/mux.ts:worker-main.ts": { kind: "entry", compile: ".build/moss-plugin-worker.bundle", note: "default only; process-main passes MOSS_PLUGIN_WORKER, the pre-built worker bundle" },
  "registry/client-builds.ts:client-build-main.ts": { kind: "entry", compile: ".build/moss-plugin-builder.bundle", note: "the pre-built builder bundle" },
  "runtime-sdk/embedded.ts:embedded-worker-entry.ts": { kind: "entry", compile: "src/embedded-worker.ts", note: "COMPILED_EMBEDDED_WORKER_ENTRY" },
  "runtime-sdk/embedded-worker-entry.ts:linux-confine-entry.ts": { kind: "dispatch", main: '"__linux-confine"', note: "the runtime's Linux worker launcher" },
  "runtime-sdk/embedded.ts:runtime-workflow-worker-entry.ts": { kind: "dispatch", main: "RUNTIME_WORKFLOW_WORKER_ARG", note: "compiled: `<moss-core> __runtime-workflow-worker`" },
  "workflows/runtime.ts:subprocess-entry.ts": { kind: "dispatch", main: '"__workflow-worker"', note: "compiled: `<moss-core> __workflow-worker`" },
  "fence/fenced-process.ts:linux-bus-relay.ts": { kind: "dispatch", main: '"__linux-bus-relay"', note: "`<moss-core> __linux-bus-relay`, routed by main.ts" },
  "fence/fenced-process.ts:linux-sandbox-shim.ts": { kind: "dispatch", main: '"__linux-sandbox-shim"', note: "`<moss-core> __linux-sandbox-shim`, routed by main.ts" },
  "fence/runtime-sockets.ts:linux-sandbox-shim.ts": { kind: "dispatch", main: '"__linux-sandbox-shim"', note: "the agent runtime's inner socket shim: `<moss-core> __linux-sandbox-shim --inner`, routed by main.ts" },
  "fence/win-profile.ts:win-profile-worker.ts": { kind: "entry", compile: "src/win-profile-worker.ts", note: "COMPILED_PROFILE_WORKER_ENTRY" },
  "fence/linux-sandbox-shim.ts:linux-supervisor-worker.ts": { kind: "entry", compile: "src/linux-supervisor-worker.ts", note: "the supervisor thread, by its plain name inside the binary" },
  "runtime-sdk/project-thread.ts:project-keys-worker.ts": { kind: "entry", compile: "src/project-keys-worker.ts", note: "COMPILED_PROJECT_KEYS_WORKER_ENTRY" },
};

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "tests" || name === "testing" || name === "node_modules") continue;
      sources(p, out);
    } else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".proof.ts")) out.push(p);
  }
  return out;
}

/** Every `import.meta.dir|url|path|dirname` line that names a `.ts` file: "<file>:<name>.ts". */
function uses(): string[] {
  const found = new Set<string>();
  for (const file of sources(SRC)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // a comment
      if (!/import\.meta\.(dir|url|path|dirname)\b/.test(line)) return;
      // The `.ts` name is on the line, or on the next one (a `join(import.meta.dir,\n "x.ts")`).
      for (const m of `${line}\n${lines[i + 1] ?? ""}`.matchAll(/["'`](?:\.\/|(?:\.\.\/)*)?(?:[\w-]+\/)*([\w-]+\.ts)["'`]/g)) found.add(`${relative(SRC, file)}:${m[1]}`);
    });
  }
  return [...found].sort();
}

const compileCore = (): string => (JSON.parse(readFileSync(join(REPO, "packages/cli/package.json"), "utf8")) as { scripts: Record<string, string> }).scripts["compile:core"]!;
const mainTs = (): string => readFileSync(join(REPO, "packages/cli/src/main.ts"), "utf8");

describe("every run-time use of a source file's path is covered in the compiled binary", () => {
  test("no use is missing from the table, and none in the table is gone", () => {
    const seen = uses();
    const known = Object.keys(COVERED).sort();
    expect({ uncovered: seen.filter((u) => !known.includes(u)), stale: known.filter((u) => !seen.includes(u)) }).toEqual({ uncovered: [], stale: [] });
  });

  for (const [use, cover] of Object.entries(COVERED)) {
    test(`${use}: ${cover.kind}`, () => {
      if (cover.kind === "dispatch") {
        // main.ts routes the internal first argument, positionally (argv[2]) or as an argument anywhere (the older workers).
        const re = new RegExp(`process\\.argv(\\[2\\] === |\\.includes\\()${cover.main.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
        expect(re.test(mainTs())).toBe(true);
      } else if (cover.kind === "entry") {
        expect(compileCore()).toContain(cover.compile);
      }
    });
  }
});
