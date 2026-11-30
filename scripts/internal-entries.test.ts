import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { hookShimProblems, internalEntries, NOT_STARTED } from "./internal-entries";

const ROOT = join(import.meta.dir, "..");

describe("the compiled binary's internal entries are derived from main.ts's own routes", () => {
  const entries = internalEntries(ROOT);
  test("the entries mq-16 added are among them, and so are the constant-named workers", () => {
    for (const e of ["hook-shim", "__linux-sandbox-shim", "__linux-bus-relay", "bridge", "__worker-entry-probe", "__automation-worker", "__runtime-workflow-worker", "__workflow-worker"]) expect(entries).toContain(e);
  });
  test("every entry listed as not started is still a route (no stale reason)", () => {
    for (const e of Object.keys(NOT_STARTED)) expect(entries).toContain(e);
  });
  test("the plugin run probes (compiled out of a release) are not entries", () => {
    for (const e of ["__plugin-run-probe", "__plugin-host-probe", "__restrict-probe"]) expect(entries).not.toContain(e);
  });
});

describe.skipIf(process.platform === "win32")("the hook wrapper's rows hold from source, started the way Claude Code starts a hook", () => {
  test("no problems when the binary is `bun main.ts` (a stand-in for the compiled one)", () => {
    const wrapper = join(import.meta.dir, "..", "packages", "cli", "src", "main.ts");
    // `hookShimProblems` takes a program that is started as `<program> hook-shim ...`: a script that runs main.ts with bun.
    const stand = join(process.env.TMPDIR ?? "/tmp", `moss-stand-in-${process.pid}.sh`);
    require("node:fs").writeFileSync(stand, `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`, { mode: 0o755 });
    try {
      expect(hookShimProblems(stand, { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", MOSS_HOME: join(process.env.TMPDIR ?? "/tmp", "moss-stand-in-home") })).toEqual([]);
    } finally {
      require("node:fs").rmSync(stand, { force: true });
    }
  }, 120_000);
});
