// scripts/platform-tests.ts: which test files run on macOS (`*.darwin.test.ts`) and which on Linux, and the check
// that keeps a macOS-only test from sitting, unmarked, in a file that runs on Linux.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  configProblems, endLine, gatesOnDarwin, isClearCrash, isDarwinTest, macosFiles, parseArgs, parseConfig, parseJunit, runProblems, runsElsewhere, select, shardOf, slowestTests,
  onlyNamed, skipProblems, testFiles, usesDarwinOnly,
} from "./platform-tests";

const repo = join(import.meta.dir, "..");

describe("platform-tests", () => {
  test("a *.darwin.test.ts file is macOS's, every other test file Linux's", () => {
    expect(isDarwinTest("scripts/embed-runtimes.darwin.test.ts")).toBe(true);
    expect(isDarwinTest("scripts/layout.test.ts")).toBe(false);
    expect(isDarwinTest("scripts/darwin.test.ts")).toBe(false);
    const files = ["a.test.ts", "b.darwin.test.ts", "c/d.test.ts"];
    expect(select(files, true)).toEqual(["b.darwin.test.ts"]);
    expect(select(files, false)).toEqual(["a.test.ts", "c/d.test.ts"]);
  });

  test("the scripts' macOS tests are the reviewed few, and the rest run on Linux", () => {
    const files = testFiles(repo, "scripts");
    expect(select(files, true)).toEqual([
      "scripts/build-winter.darwin.test.ts", "scripts/cowork-native-bundle.darwin.test.ts", "scripts/cu-live/generic.darwin.test.ts",
      "scripts/dev-plugin-bun.darwin.test.ts", "scripts/embed-computer-helper.darwin.test.ts", "scripts/embed-cowork-native.darwin.test.ts", "scripts/embed-headless-helper.darwin.test.ts",
      "scripts/embed-runtimes.darwin.test.ts", "scripts/mac-icons.darwin.test.ts",
    ]);
    expect(select(files, false)).toContain("scripts/platform-tests.test.ts");
    expect(files.some((f) => f.includes("node_modules"))).toBe(false);
  });

  test("no test file that runs on Linux gates tests on macOS (it would run nowhere)", () => {
    const unmarked = select(testFiles(repo, "scripts"), false).filter((f) => gatesOnDarwin(readFileSync(join(repo, f), "utf8")));
    expect(unmarked).toEqual([]);
    // The examples spell the platform out of pieces, so this file doesn't trip its own check.
    const q = `"${"dar"}${"win"}"`;
    expect(gatesOnDarwin(`test.skipIf(process.platform !== ${q})("x", () => {});`)).toBe(true);
    expect(gatesOnDarwin(`describe.if(process.platform === ${q.replaceAll('"', "'")})('x', () => {});`)).toBe(true);
    expect(gatesOnDarwin(`if (process.platform !== ${q}) return;`)).toBe(true);
    expect(gatesOnDarwin('expect(target).toBe("darwin-arm64");')).toBe(false);
    expect(gatesOnDarwin('test.skipIf(process.platform === "win32")("x", () => {});')).toBe(false);
  });

  test("a run fails when it selected nothing, bun failed, or bun ran fewer files than it was given", () => {
    expect(runProblems(0, "Ran 12 tests across 3 files. [1.00s]", 3)).toEqual([]);
    expect(runProblems(0, "Ran 0 tests across 0 files.", 0)).toContain("no test files were selected");
    expect(runProblems(1, "Ran 12 tests across 3 files.", 3)).toEqual(["bun test exited 1"]);
    expect(runProblems(null, "", 3)).toEqual(["bun test exited on a signal", 'bun printed no "Ran N tests across M files" summary']);
    expect(runProblems(0, "Ran 10 tests across 2 files.", 3)).toEqual(["bun ran 2 files, fewer than the 3 selected: files were dropped"]);
  });

  test("its arguments: a root, one side, and Linux's shard and lists", () => {
    expect(parseArgs(["--root", "scripts", "--darwin"])).toEqual({ root: "scripts", cwd: undefined, darwin: true, shard: undefined, config: undefined, checkKnownFailures: false, list: false, timeoutMs: undefined, slowest: 0 });
    expect(parseArgs(["--root", "scripts", "--darwin", "--timeout", "20000", "--slowest", "10"])).toMatchObject({ timeoutMs: 20000, slowest: 10 });
    expect(() => parseArgs(["--root", "scripts", "--darwin", "--timeout", "20s"])).toThrow(/positive whole number/);
    expect(() => parseArgs(["--root", "scripts", "--darwin", "--slowest", "0"])).toThrow(/positive whole number/);
    expect(parseArgs(["--root", "packages/core", "--cwd", "packages/core", "--not-darwin", "--shard", "2/3", "--config", "c.json", "--check-known-failures", "--list"]))
      .toEqual({ root: "packages/core", cwd: "packages/core", darwin: false, shard: { k: 2, n: 3 }, config: "c.json", checkKnownFailures: true, list: true, timeoutMs: undefined, slowest: 0 });
    expect(() => parseArgs(["--darwin"])).toThrow(/--root/);
    expect(() => parseArgs(["--root", "scripts"])).toThrow(/exactly one/);
    expect(() => parseArgs(["--root", "scripts", "--darwin", "--not-darwin"])).toThrow(/exactly one/);
    expect(() => parseArgs(["--root", "x", "--not-darwin", "--shard", "4/3"])).toThrow(/K\/N/);
    // macOS's tests shard too (the macOS job runs the core's in parts).
    expect(parseArgs(["--root", "x", "--darwin", "--shard", "1/3"])).toMatchObject({ darwin: true, shard: { k: 1, n: 3 } });
  });

  test("Linux's shards deal every file once, in path order", () => {
    const files = ["a", "b", "c", "d", "e", "f", "g"];
    const parts = [1, 2, 3].map((k) => shardOf(files, k, 3));
    expect(parts).toEqual([["a", "d", "g"], ["b", "e"], ["c", "f"]]);
    expect(parts.flat().sort()).toEqual(files);
  });

  test("the macOS job takes the *.darwin.test.ts files and the mixed ones that import the helper", () => {
    const src: Record<string, string> = {
      "a.darwin.test.ts": "", "b.test.ts": 'import { darwinTest } from "../helpers/darwin-only";', "c.test.ts": "import { test } from \"bun:test\";",
    };
    expect(macosFiles(Object.keys(src), (f) => src[f]!)).toEqual(["a.darwin.test.ts", "b.test.ts"]);
    expect(usesDarwinOnly(src["b.test.ts"]!)).toBe(true);
  });

  test("the reviewed lists: entries need an owner, a cause or a reason, name Linux files, and go stale loudly", () => {
    expect(() => parseConfig(JSON.stringify({ linuxKnownFailures: { "x.test.ts": { owner: "A" } } }))).toThrow(/owner and a cause/);
    expect(() => parseConfig(JSON.stringify({ linuxSkips: { "x.test.ts": "" } }))).toThrow(/reason/);
    const q = `"${"dar"}${"win"}"`;
    const src: Record<string, string> = {
      "gated.test.ts": `test.skipIf(process.platform !== ${q})("x", () => {});`,
      "marked.test.ts": `import { darwinTest } from "./helpers/darwin-only";\ntest.skipIf(process.platform !== ${q})("x", () => {});`,
      "plain.test.ts": "test(\"x\", () => {});",
    };
    const cfg = parseConfig(JSON.stringify({ linuxKnownFailures: { "gone.test.ts": { owner: "A", cause: "c" } }, darwinGateAllowed: { "plain.test.ts": "r" } }));
    expect(configProblems(cfg, Object.keys(src), (f) => src[f]!)).toEqual([
      "linuxKnownFailures lists gone.test.ts, which is not a test file Linux runs (moved, renamed or marked .darwin?)",
      "gated.test.ts gates tests on darwin but runs on Linux: name it *.darwin.test.ts, or mark its macOS tests with darwinTest/darwinDescribe (test/helpers/darwin-only.ts)",
      "darwinGateAllowed lists plain.test.ts, which no longer looks like a darwin gate: remove the entry",
    ]);
  });

  test("Linux's skips: only a marked file or a reviewed one may skip or run nothing, and a review that skipped nothing is stale", () => {
    const xml = [
      '<testsuites name="bun test" tests="9">',
      '  <testsuite name="a.test.ts" file="a.test.ts" tests="3" assertions="3" failures="0" skipped="1" time="0">',
      '    <testsuite name="inner" file="a.test.ts" tests="3" skipped="1" failures="0">',
      '    </testsuite>',
      '  </testsuite>',
      '  <testsuite name="b.test.ts" file="b.test.ts" tests="4" failures="0" skipped="0" time="0">',
      '  </testsuite>',
      '  <testsuite name="c.test.ts" file="c.test.ts" tests="2" failures="0" skipped="2" time="0">',
      '  </testsuite>',
      '</testsuites>',
    ].join("\n");
    const ran = parseJunit(xml);
    expect(ran.get("a.test.ts")).toEqual({ tests: 3, skipped: 1, failures: 0 });
    expect(ran.size).toBe(3);
    const src: Record<string, string> = { "a.test.ts": "", "b.test.ts": "", "c.test.ts": 'import { darwinTest } from "./helpers/darwin-only";', "d.test.ts": "" };
    const cfg = parseConfig(JSON.stringify({ linuxSkips: { "b.test.ts": "r" } }));
    expect(skipProblems(Object.keys(src), ran, cfg, (f) => src[f]!)).toEqual([
      "a.test.ts skipped 1 of 3 tests on Linux: mark its macOS tests (darwinTest/darwinDescribe or *.darwin.test.ts), or review the skip in linuxSkips",
      "linuxSkips lists b.test.ts, which skipped nothing on Linux: remove the entry",
      "d.test.ts ran no tests on Linux: mark its macOS tests (darwinTest/darwinDescribe or *.darwin.test.ts), or review the skip in linuxSkips",
    ]);
  });

  test("a todo is pending on every OS, not a Linux skip: it doesn't count as skipped", () => {
    const xml = [
      '<testsuites name="bun test" tests="5">',
      '  <testsuite name="t.test.ts" file="t.test.ts" tests="3" failures="0" skipped="2" time="0">',
      '    <testsuite name="Tree" file="t.test.ts" tests="3" failures="0" skipped="2">',
      '      <testcase name="ok" file="t.test.ts" />',
      '      <testcase name="later" file="t.test.ts">',
      '        <skipped message="TODO" />',
      '      </testcase>',
      '      <testcase name="gated" file="t.test.ts">',
      '        <skipped />',
      '      </testcase>',
      '    </testsuite>',
      '  </testsuite>',
      '  <testsuite name="u.test.ts" file="u.test.ts" tests="2" failures="0" skipped="1" time="0">',
      '    <testcase name="pending" file="u.test.ts">',
      '      <skipped message="TODO" />',
      '    </testcase>',
      '  </testsuite>',
      '  <testsuite name="e.test.ts" file="e.test.ts" tests="0" failures="0" skipped="0" time="0" />',
      '</testsuites>',
    ].join("\n");
    const ran = parseJunit(xml);
    expect(ran.get("t.test.ts")).toEqual({ tests: 3, skipped: 1, failures: 0 });
    expect(ran.get("u.test.ts")).toEqual({ tests: 2, skipped: 0, failures: 0 });
    expect(ran.get("e.test.ts")).toEqual({ tests: 0, skipped: 0, failures: 0 });
  });

  test("the slowest tests, from bun's JUnit report: slowest first, named by file, suite and test", () => {
    const xml = [
      '<testsuites name="bun test" tests="4">',
      '  <testsuite name="a.test.ts" file="a.test.ts" tests="3" failures="0" skipped="0" time="6">',
      '    <testsuite name="sync.config" file="a.test.ts" tests="2" failures="0" skipped="0" time="5.2">',
      '      <testcase name="a real daemon serves &quot;the effort&quot;" classname="sync.config" time="5.129" file="a.test.ts" line="3" assertions="2" />',
      '      <testcase name="quick" classname="sync.config" time="0.004" file="a.test.ts" line="9" assertions="1" />',
      '    </testsuite>',
      '    <testcase name="top level" classname="" time="0.8" file="a.test.ts" line="20" assertions="1">',
      '      <skipped message="TODO" />',
      '    </testcase>',
      '  </testsuite>',
      '  <testsuite name="b.test.ts" file="b.test.ts" tests="1" failures="0" skipped="0" time="2">',
      '    <testcase name="mid" classname="B" time="2.25" file="b.test.ts" line="1" assertions="1" />',
      '  </testsuite>',
      '</testsuites>',
    ].join("\n");
    expect(slowestTests(xml, 3)).toEqual([
      { seconds: 5.129, test: 'a.test.ts > sync.config > a real daemon serves "the effort"' },
      { seconds: 2.25, test: "b.test.ts > B > mid" },
      { seconds: 0.8, test: "a.test.ts > top level" },
    ]);
    expect(slowestTests(xml, 10)).toHaveLength(4);
  });

  test("a clear Bun crash is exit 133 or a signal with no summary", () => {
    expect(isClearCrash(133, "")).toBe(true);
    expect(isClearCrash(null, "")).toBe(true);
    expect(isClearCrash(133, "Ran 3 tests across 1 file.")).toBe(false);
    expect(isClearCrash(1, "")).toBe(false);
  });

  test("the core's reviewed lists match its tree: every Linux file that gates on darwin is marked or reviewed", () => {
    const root = join(repo, "packages", "core");
    const rel = (f: string) => f.slice("packages/core/".length);
    const linux = select(testFiles(repo, "packages/core"), false).map(rel);
    const cfg = parseConfig(readFileSync(join(root, "test", "platform-ci.json"), "utf8"));
    expect(configProblems(cfg, linux, (f) => readFileSync(join(root, f), "utf8"))).toEqual([]);
    // Each Linux known failure names its owner lane and its cause.
    for (const e of Object.values(cfg.linuxKnownFailures)) expect(e.owner).toMatch(/^[A-M]$/);
  });

  test("a file under a run-elsewhere folder is in no Linux shard, and an entry for a folder with no files is stale", () => {
    expect(() => parseConfig(JSON.stringify({ runElsewhereFolders: { "test/parity/windows": "r" } }))).toThrow(/ending in \//);
    expect(() => parseConfig(JSON.stringify({ runElsewhereFolders: { "test/parity/windows/": "" } }))).toThrow(/reason/);
    const cfg = parseConfig(JSON.stringify({ runElsewhereFolders: { "test/parity/windows/": "r", "test/parity/gone/": "r" } }));
    expect(runsElsewhere("test/parity/windows/a.test.ts", cfg)).toBe(true);
    expect(runsElsewhere("test/parity/windows-user/a.test.ts", cfg)).toBe(false);
    const files = ["test/parity/windows/a.test.ts", "test/other.test.ts"];
    expect(files.filter((f) => !runsElsewhere(f, cfg))).toEqual(["test/other.test.ts"]);
    expect(configProblems(cfg, files, () => "")).toEqual(["runElsewhereFolders lists test/parity/gone/, which holds no test file: remove the entry"]);
  });

  test("the end line says how a shard ended: bun's exit and signal, the counts it parsed, and the checks that made the script fail", () => {
    const out = "Ran 12 tests across 3 files. [1.00s]";
    const junit = new Map([["a.test.ts", { tests: 8, skipped: 1, failures: 0 }], ["b.test.ts", { tests: 4, skipped: 0, failures: 0 }]]);
    expect(endLine("Linux shard 3/3", { exitCode: 0, signal: null, output: out }, junit, [], 0)).toBe(
      "platform-tests: Linux shard 3/3 ended: bun exit 0, signal none; summary 12 tests across 3 files; junit 12 tests, 0 failed, 1 skipped; checks that failed: none (the script found nothing to fail); the script exits 0");
    const bad = endLine("Linux shard 3/3", { exitCode: 1, signal: null, output: out }, undefined, ["bun test exited 1", "bun wrote no JUnit report"], 1);
    expect(bad).toContain("bun exit 1, signal none");
    expect(bad).toContain("no junit report");
    expect(bad).toContain("checks that failed: bun test exited 1 | bun wrote no JUnit report; the script exits 1");
    expect(endLine("macOS", { exitCode: null, signal: "SIGKILL", output: "" }, undefined, [], 1)).toContain("bun exit none, signal SIGKILL; no summary line");
  });

  test("--only-file keeps the files a list names, relative to the root; a path outside the root or not run on this side names none", () => {
    const files = ["a/x.test.ts", "b/y.test.ts", "b/z.test.ts"];
    expect(onlyNamed(files, "packages/core/b/y.test.ts\nplan: 1 core test file(s)\n\npackages/core/a/x.test.ts\npackages/cli/b/z.test.ts\npackages/core/c/gone.test.ts\n", "packages/core")).toEqual(["a/x.test.ts", "b/y.test.ts"]);
    expect(onlyNamed(files, "", "packages/core")).toEqual([]);
    expect(parseArgs(["--root", "packages/core", "--not-darwin", "--only-file", "/tmp/x.txt"]).onlyFile).toBe("/tmp/x.txt");
    expect(parseArgs(["--root", "packages/core", "--not-darwin"]).onlyFile).toBeUndefined();
  });
});
