// Test hooks that start or wait on a process or a build name their own timeout (scripts/hook-timeouts.ts): under bun's 5 s default a
// loaded runner fails them as "(fail) (unnamed)", with no test named.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultTimeoutDirs, defaultTimeoutTestFiles, hookCalls, PLAIN_BUN_TEST_DIRS, ROOT, untimedSlowHooks } from "./hook-timeouts";

describe("reading a hook call", () => {
  test("a hook with a timeout as its second argument has one; a hook without has none", () => {
    const src = [
      "beforeAll(async () => { await build(); }, 60_000);",
      "afterAll(async () => { await stop(); });",
      "beforeEach(() => { f(1, 2); });",
    ].join("\n");
    expect(hookCalls(src).map((h) => [h.hook, h.line, h.hasTimeout])).toEqual([["beforeAll", 1, true], ["afterAll", 2, false], ["beforeEach", 3, false]]);
  });

  test("parentheses, commas and braces in strings, templates, comments and regular expressions do not end the body", () => {
    const src = [
      "beforeAll(async () => {",
      "  const a = \"),\"; const b = ')}'; // ), 5",
      "  /* }), 9 */ const c = `${a + \"),\"}),`;",
      "  const r = /[)}],/; if (/\\),/.test(a)) {}",
      "  Bun.spawnSync([\"sleep\", \"1\"]);",
      "});",
    ].join("\n");
    const [h] = hookCalls(src);
    expect(h!.hasTimeout).toBe(false);
    expect(h!.body).toContain("Bun.spawnSync");
    expect(untimedSlowHooks(src)).toHaveLength(1);
  });

  test("a hook's name in an import, a comment or a string is not a call", () => {
    expect(hookCalls('import { afterAll, beforeAll } from "bun:test";\n// beforeAll(() => spawn("x"))\nconst s = "afterAll(";')).toEqual([]);
  });
});

describe("which hooks need a timeout", () => {
  test("a hook that spawns, execs, builds or awaits a process's exit, with no timeout", () => {
    for (const body of ["await browser.shutdown()", "Bun.spawn(['x'])", "spawnSync('x')", "execFileSync('x')", "await Bun.build({})", "await buildGallery(dir)", "await child.exited", "await $`ls`", "await startWorker({})"]) {
      expect(untimedSlowHooks(`beforeAll(async () => { ${body}; });`)).toHaveLength(1);
      expect(untimedSlowHooks(`beforeAll(async () => { ${body}; }, 60_000);`)).toHaveLength(0);
    }
  });

  test("an awaiting teardown, where the file's setup names a timeout", () => {
    expect(untimedSlowHooks("beforeAll(async () => { h = await start(); }, 60_000);\nafterAll(async () => { await h.stop(); });")).toHaveLength(1);
    expect(untimedSlowHooks("beforeAll(async () => { h = await start(); }, 60_000);\nafterAll(async () => { await h.stop(); }, 30_000);")).toHaveLength(0);
    // a teardown that awaits nothing, or a file whose setup is quick, is left alone
    expect(untimedSlowHooks("beforeAll(async () => { h = await start(); }, 60_000);\nafterAll(() => { rmSync(d); });")).toHaveLength(0);
    expect(untimedSlowHooks("beforeAll(() => { h = fake(); });\nafterAll(async () => { await h.close(); });")).toHaveLength(0);
  });

  test("a hook that spawns a process with no timeout is flagged", () => {
    expect(untimedSlowHooks("beforeAll(() => { child = Bun.spawn(['some-tool']); });")).toHaveLength(1);
  });

  test("an in-process build helper in a hook is not flagged", () => {
    for (const body of ["buildFixture()", "compileSchema(x)", "await buildHarness()", "server.shutdown()"]) expect(untimedSlowHooks(`beforeAll(async () => { ${body}; });`)).toHaveLength(0);
  });

  test("an in-process fake's start or a plain call is not a process", () => {
    expect(untimedSlowHooks("beforeEach(async () => { hub = startHost(); await controller.start(); });")).toHaveLength(0);
  });
});

describe("the repo's tests", () => {
  test("the scan covers the workspaces' tests and not the core's (which run with --timeout 20000)", () => {
    const dirs = defaultTimeoutDirs();
    expect(dirs).toContain("plugins/moss/plugins/shell/");
    expect(dirs).toEqual(expect.arrayContaining([...PLAIN_BUN_TEST_DIRS]));
    expect(dirs).not.toContain("packages/core/");
    expect(defaultTimeoutTestFiles()).toContain("plugins/moss/plugins/shell/test/gallery.test.ts");
  });

  test("every hook that runs under bun's 5 s default and starts or waits on a process or a build names its timeout", () => {
    const found: string[] = [];
    for (const file of defaultTimeoutTestFiles()) {
      for (const h of untimedSlowHooks(readFileSync(join(ROOT, file), "utf8"))) found.push(`${file}:${h.line} ${h.hook}`);
    }
    expect(found).toEqual([]);
  });
});
