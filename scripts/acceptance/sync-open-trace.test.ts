// The acceptance run's tracer of the engine's own file calls into a live folder (sync-open-trace*.ts): the path judgement,
// and, in a child Bun started with the preload as the run starts its source engines, that a call is said before it runs
// whichever way the module named `node:fs` (named, namespace and default imports, `require`, `realpathSync.native`) and
// for Bun's own entry points. The live folder here is a plain folder at a live folder's path: nothing is mounted.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as shim from "./sync-open-trace-fs";
import { TRACED_FS } from "./sync-open-trace-preload";
import { judge, liveKind, parseLines, TRACE_ENV, TRACE_PRELOAD, TRACE_SLOW_ENV, traceArgs, type TraceLine } from "./sync-open-trace";

const HOME = "/r/user/.moss";
const k = (p: string, recursive = false, fold = false) => liveKind(p, { names: ["beta"], homes: [HOME], recursive, fold });

describe("liveKind: by the path's text alone", () => {
  test("under a bot's home/<Computer> is inside, the folder itself is the point", () => {
    expect(k(`${HOME}/scratch/alpha/home/beta/project/notes.md`)).toBe("inside");
    expect(k(`${HOME}/scratch/alpha/home/beta`)).toBe("point");
    expect(k(`${HOME}/scratch/alpha/home/beta/`)).toBe("point");
    expect(k(`${HOME}/scratch/_/s1/home/beta/x`)).toBe("inside");
  });
  test("`..` is resolved; another computer's name, the bot's own files and other folders are not live", () => {
    expect(k(`${HOME}/scratch/alpha/home/x/../beta/f`)).toBe("inside");
    expect(k(`${HOME}/scratch/alpha/home/beta/../gamma/f`)).toBeUndefined();
    expect(k(`${HOME}/scratch/alpha/home/gamma/f`)).toBeUndefined();
    expect(k(`${HOME}/scratch/alpha/notes.md`)).toBeUndefined();
    expect(k("/r/user/project/home/beta/f")).toBeUndefined();
  });
  test("case is folded where the volume folds it", () => {
    expect(k(`${HOME}/scratch/alpha/home/Beta/f`, false, true)).toBe("inside");
    expect(k(`${HOME}/scratch/alpha/home/Beta/f`, false, false)).toBeUndefined();
  });
  test("a recursive call at or above a live folder's parents is above; not a plain one", () => {
    for (const p of ["/", "/r", HOME, `${HOME}/scratch`, `${HOME}/scratch/alpha`, `${HOME}/scratch/alpha/home`, `${HOME}/scratch/_/s1/home`]) expect(k(p, true)).toBe("above");
    expect(k(`${HOME}/scratch`, false)).toBeUndefined();
    expect(k(`${HOME}/scratch/alpha/project`, true)).toBeUndefined();
    expect(k(`${HOME}/sessions`, true)).toBeUndefined();
  });
  test("any name with *", () => {
    expect(liveKind(`${HOME}/scratch/a/home/whatever/f`, { names: ["*"], homes: [], fold: false })).toBe("inside");
  });
});

describe("the switch and the verdict", () => {
  test("the preload only when the switch is set", () => {
    expect(traceArgs({})).toEqual([]);
    expect(traceArgs({ [TRACE_ENV]: "" })).toEqual([]);
    expect(traceArgs({ [TRACE_ENV]: "Beta" })).toEqual(["--preload", TRACE_PRELOAD]);
  });
  test("the shim exports every traced name", () => {
    for (const t of TRACED_FS) expect(Object.keys(shim)).toContain(t.name);
  });
  test("judge: main thread callers by stack, a Worker's apart, the engines' counts", () => {
    const at = (line: TraceLine) => ({ file: "daemon-1.log", line });
    const v = judge([
      at({ ev: "on", pid: 1, thread: "main" }),
      at({ ev: "enter", fn: "lstatSync", path: "/a", kind: "inside", thread: "main", stack: "s1", pid: 1 }),
      at({ ev: "enter", fn: "lstatSync", path: "/b", kind: "inside", thread: "main", stack: "s1", pid: 1 }),
      at({ ev: "enter", fn: "statSync", path: "/c", kind: "point", thread: "worker", stack: "s2", pid: 1 }),
      at({ ev: "count", pid: 1, thread: "main", calls: 40, modules: 7 }),
    ]);
    expect(v.into).toHaveLength(1);
    expect(v.into[0]!.count).toBe(2);
    expect(v.worker).toHaveLength(1);
    expect(v.engines).toEqual([{ file: "daemon-1.log", pid: 1, thread: "main", calls: 40, modules: 7 }]);
  });
});

describe("the preload in a child Bun, as the run starts a source engine", () => {
  test("every way of calling node:fs, and Bun's own, is said before the call; nothing outside the live folder is", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "sync-open-trace-")));
    try {
      const home = join(dir, "user", ".moss");
      const live = join(home, "scratch", "alpha", "home", "Beta");
      mkdirSync(join(live, "project"), { recursive: true });
      writeFileSync(join(live, "project", "notes.md"), "note");
      mkdirSync(join(dir, "elsewhere"), { recursive: true });
      const f = join(dir, "fixture");
      mkdirSync(f, { recursive: true });
      const note = JSON.stringify(join(live, "project", "notes.md"));
      writeFileSync(join(f, "named.ts"), `import { readFileSync, statSync, existsSync } from "node:fs";\nexport function namedCalls() { readFileSync(${note}); statSync(${note}); existsSync(${note}); statSync(${JSON.stringify(join(dir, "elsewhere"))}); }\n`);
      writeFileSync(join(f, "ns.ts"), `import * as nfs from "fs";\nexport function nsCalls() { nfs.lstatSync(${note}); }\n`);
      writeFileSync(join(f, "dflt.ts"), `import dfs from "node:fs";\nexport function defaultCalls() { dfs.readdirSync(${JSON.stringify(live)}); }\n`);
      writeFileSync(join(f, "req.ts"), `const rfs = require("node:fs");\nexport function requireCalls() { rfs.accessSync(${note}); }\n`);
      writeFileSync(join(f, "cjs.cjs"), `const { openSync, closeSync } = require("fs");\nmodule.exports = function cjsCalls() { closeSync(openSync(${note}, "r")); };\n`);
      writeFileSync(join(f, "nat.ts"), `import { realpathSync } from "node:fs";\nexport function nativeCalls() { realpathSync.native(${note}); }\n`);
      writeFileSync(join(f, "bun.ts"), `export function bunCalls() { const was = process.cwd(); process.chdir(${JSON.stringify(live)}); process.chdir(was); [...new Bun.Glob("*").scanSync({ cwd: ${JSON.stringify(join(home, "scratch"))} })]; Bun.spawnSync(["true"], { cwd: ${JSON.stringify(live)} }); }\n`);
      writeFileSync(join(f, "main.ts"), [
        `import { namedCalls } from "./named";`, `import { nsCalls } from "./ns";`, `import { defaultCalls } from "./dflt";`,
        `import { requireCalls } from "./req";`, `import { nativeCalls } from "./nat";`, `import { bunCalls } from "./bun";`,
        `const cjsCalls = require("./cjs.cjs");`,
        `namedCalls(); nsCalls(); defaultCalls(); requireCalls(); cjsCalls(); nativeCalls(); bunCalls();`, "",
      ].join("\n"));
      const r = Bun.spawnSync([process.execPath, "--preload", TRACE_PRELOAD, join(f, "main.ts")], {
        cwd: dir,
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: join(dir, "user"), MOSS_HOME: home, [TRACE_ENV]: "Beta", [TRACE_SLOW_ENV]: "0" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const err = r.stderr.toString();
      if (r.exitCode !== 0) console.error(err.slice(0, 4000));
      expect(r.exitCode).toBe(0);
      const lines = parseLines(err);
      expect(lines.some((l) => l.ev === "on" && l.thread === "main")).toBe(true);
      const enter = lines.filter((l) => l.ev === "enter");
      const said = (fn: string, from: string, kind = "inside") => enter.some((l) => l.fn === fn && l.kind === kind && (l.stack ?? "").includes(from));
      expect(said("readFileSync", "named.ts")).toBe(true);
      expect(said("statSync", "named.ts")).toBe(true);
      expect(said("existsSync", "named.ts")).toBe(true);
      expect(said("lstatSync", "ns.ts")).toBe(true);
      expect(said("readdirSync", "dflt.ts", "point")).toBe(true);
      expect(said("accessSync", "req.ts")).toBe(true);
      expect(said("openSync", "cjs.cjs")).toBe(true);
      expect(said("realpathSync.native", "nat.ts")).toBe(true);
      expect(said("process.chdir", "bun.ts", "point")).toBe(true);
      expect(said("Glob#scanSync", "bun.ts", "above")).toBe(true);
      expect(said("Bun.spawnSync", "bun.ts", "point")).toBe(true);
      // Outside the live folder: never said before the call.
      expect(enter.some((l) => (l.path ?? "").includes("elsewhere"))).toBe(false);
      // The after-call line (the threshold 0 here): with its time and stack.
      expect(lines.some((l) => l.ev === "slow" && typeof l.ms === "number" && (l.stack ?? "") !== "")).toBe(true);
      // The count line, at the child's exit: calls seen and modules pointed at the traced node:fs.
      const counts = lines.filter((l) => l.ev === "count");
      expect(counts.length).toBeGreaterThan(0);
      expect(counts.at(-1)!.calls!).toBeGreaterThan(0);
      expect(counts.at(-1)!.modules!).toBeGreaterThanOrEqual(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("without the switch the preload changes nothing and says nothing", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "sync-open-trace-off-")));
    try {
      writeFileSync(join(dir, "main.ts"), `import { statSync } from "node:fs";\nstatSync(${JSON.stringify(dir)});\n`);
      const r = Bun.spawnSync([process.execPath, "--preload", TRACE_PRELOAD, join(dir, "main.ts")], { cwd: dir, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir }, stdout: "pipe", stderr: "pipe" });
      expect(r.exitCode).toBe(0);
      expect(parseLines(r.stderr.toString())).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
