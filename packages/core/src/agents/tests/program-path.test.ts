// The path an adapter is handed for the person's own agent program (program-path.ts): an npm `.cmd` shim is never handed
// on; what it runs is. The shim is laid out as npm writes it; the layout is on disk here, `win32` is the platform given.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { programPlan, shimTargetOf, startablePath } from "../program-path";

const temps: string[] = [];
afterAll(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});
const prefix = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-ppath-")));
  temps.push(d);
  return d;
};
const put = (path: string, body = "x") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
};
const shim = (entry: string, dp0 = "%dp0%") =>
  `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "${dp0}\\${entry}" %*\r\n`;

/** npm's shim over a native program. */
const alone = (entry: string) => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\${entry}"   %*\r\n`;

describe("an npm .cmd shim is never handed to an adapter", () => {
  test("the shim's target is read from npm's own text (both spellings of the folder variable)", () => {
    expect(shimTargetOf(shim("node_modules\\pkg\\cli.js"), "/p")).toBe(resolve("/p/node_modules/pkg/cli.js"));
    expect(shimTargetOf(shim("node_modules\\pkg\\cli.js", "%~dp0"), "/p")).toBe(resolve("/p/node_modules/pkg/cli.js"));
    expect(shimTargetOf("@echo off\r\necho hi\r\n", "/p")).toBeUndefined();
  });

  test("a shim over a native exe: the exe", () => {
    const p = prefix();
    put(join(p, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"));
    put(join(p, "claude.cmd"), shim("node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"));
    expect(startablePath("claude", "CLAUDE_CODE_EXECUTABLE", join(p, "claude.cmd"), "win32")).toEqual({ ok: true, path: join(p, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe") });
  });

  test("a shim over cli.js: the .js the shim runs", () => {
    const p = prefix();
    put(join(p, "node_modules", "pkg", "package.json"), "{}");
    put(join(p, "node_modules", "pkg", "cli.js"));
    put(join(p, "claude.cmd"), shim("node_modules\\pkg\\cli.js"));
    expect(startablePath("claude", "CLAUDE_CODE_EXECUTABLE", join(p, "claude.cmd"), "win32")).toEqual({ ok: true, path: join(p, "node_modules", "pkg", "cli.js") });
  });

  test("codex (.cmd shim) is handed as it is", () => {
    const p = prefix();
    put(join(p, "node_modules", "@openai", "codex", "bin", "codex.js"));
    put(join(p, "codex.cmd"), shim("node_modules\\@openai\\codex\\bin\\codex.js"));
    expect(startablePath("codex", "CODEX_PATH", join(p, "codex.cmd"), "win32")).toEqual({ ok: true, path: join(p, "codex.cmd") });
  });

  test("codex's in a folder cmd.exe would read as its own is refused by name: its adapter starts the .cmd itself; one over an exe is the exe", () => {
    const p = join(prefix(), "R&D"), codex = join(p, "node_modules", "@openai", "codex", "bin", "codex.js"), exe = join(p, "node_modules", "codex", "codex.exe");
    put(codex);
    put(exe);
    put(join(p, "codex.cmd"), shim("node_modules\\@openai\\codex\\bin\\codex.js"));
    put(join(p, "codex2.cmd"), alone("node_modules\\codex\\codex.exe"));
    expect(startablePath("codex", "CODEX_PATH", join(p, "codex.cmd"), "win32")).toEqual({ ok: false, reason: expect.stringContaining("command prompt reads as its own") });
    expect(startablePath("codex", "CODEX_PATH", join(p, "codex2.cmd"), "win32")).toEqual({ ok: true, path: exe });
  });

  test("off Windows, or for a program that is not a shim, the found path as it is", () => {
    expect(startablePath("claude", "CLAUDE_CODE_EXECUTABLE", "/usr/bin/claude", "linux")).toEqual({ ok: true, path: "/usr/bin/claude" });
    expect(startablePath("claude", "CLAUDE_CODE_EXECUTABLE", "C:\\x\\claude.exe", "win32")).toEqual({ ok: true, path: "C:\\x\\claude.exe" });
    expect(startablePath("claude", "CLAUDE_CODE_EXECUTABLE", "/x/claude.cmd", "linux")).toEqual({ ok: true, path: "/x/claude.cmd" });
  });
});

describe("a program in a folder whose name holds an & or a ^ (Windows)", () => {
  const cli = "node_modules\\pkg\\cli.js";
  test("what npm's shim runs is started without it: the script on the node.exe beside it, or the program itself", () => {
    for (const name of ["R&D 100% x", "up ^ down"]) {
      const p = join(prefix(), name), js = join(p, "node_modules", "pkg", "cli.js"), exe = join(p, "node_modules", "pkg", "agent.exe");
      for (const f of [js, exe, join(p, "node.exe")]) put(f);
      put(join(p, "agent.cmd"), shim(cli));
      put(join(p, "native.cmd"), alone("node_modules\\pkg\\agent.exe"));
      expect(programPlan(join(p, "agent.cmd"), ["acp", "a & b"], {}, "win32")).toEqual({ file: join(p, "node.exe"), args: [js, "acp", "a & b"], verbatim: false });
      expect(programPlan(join(p, "native.cmd"), ["acp"], {}, "win32")).toEqual({ file: exe, args: ["acp"], verbatim: false });
    }
  });

  test("where that can't be told it is refused as before: another .cmd, a script with options of its own, variables it sets, a file that is gone, no node", () => {
    const p = join(prefix(), "R&D");
    put(join(p, "node_modules", "pkg", "cli.js"));
    put(join(p, "node.exe"));
    const texts = { other: "@echo off\r\necho hi\r\n", options: shim(cli).replace('"%_prog%"  ', '"%_prog%" --flag '), variables: shim(cli).replace("CALL :find_dp0", "CALL :find_dp0\r\n@SET NODE_PATH=C:\\x"), gone: shim("node_modules\\pkg\\gone.js") };
    for (const [name, text] of Object.entries(texts)) {
      put(join(p, `${name}.cmd`), text);
      expect(() => programPlan(join(p, `${name}.cmd`), [], {}, "win32"), name).toThrow("a .cmd's path holds a character cmd.exe would read");
    }
    rmSync(join(p, "node.exe"));
    put(join(p, "agent.cmd"), shim(cli));
    expect(() => programPlan(join(p, "agent.cmd"), [], { PATH: "" }, "win32")).toThrow("a .cmd's path holds");
  });

  test("anywhere else the .cmd is started as it was, a single % in its path too", () => {
    const p = join(prefix(), "Class 100% x");
    put(join(p, "agent.cmd"), shim(cli));
    expect(programPlan(join(p, "agent.cmd"), ["acp"], {}, "win32")).toMatchObject({ args: ["/d", "/s", "/c", `""${join(p, "agent.cmd")}" "acp""`], verbatim: true });
    expect(programPlan("/x/R&D/agent.cmd", ["acp"], {}, "linux")).toEqual({ file: "/x/R&D/agent.cmd", args: ["acp"], verbatim: false });
  });
});
