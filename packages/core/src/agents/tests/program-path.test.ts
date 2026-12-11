// The path an adapter is handed for the person's own agent program (program-path.ts): an npm `.cmd` shim is never handed
// on; what it runs is. The shim is laid out as npm writes it; the layout is on disk here, `win32` is the platform given.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { shimTargetOf, startablePath } from "../program-path";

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

describe("an npm .cmd shim is never handed to an adapter", () => {
  test("the shim's target is read from npm's own text (both spellings of the folder variable)", () => {
    expect(shimTargetOf(shim("node_modules\\pkg\\cli.js"), "/p")).toBe("/p/node_modules/pkg/cli.js");
    expect(shimTargetOf(shim("node_modules\\pkg\\cli.js", "%~dp0"), "/p")).toBe("/p/node_modules/pkg/cli.js");
    expect(shimTargetOf("@echo off\r\necho hi\r\n", "/p")).toBeUndefined();
  });

  test("a shim over a native exe: the exe", () => {
    const p = prefix();
    put(join(p, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"));
    put(join(p, "claude.cmd"), shim("node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"));
    expect(startablePath("claude", "CLAUDE_CODE_EXECUTABLE", join(p, "claude.cmd"), "win32")).toEqual({ ok: true, path: join(p, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe") });
  });

  test("a shim over cli.js: the .js, for the adapter that runs one; nothing for one that spawns the path", () => {
    const p = prefix();
    put(join(p, "node_modules", "pkg", "package.json"), "{}");
    put(join(p, "node_modules", "pkg", "cli.js"));
    put(join(p, "claude.cmd"), shim("node_modules\\pkg\\cli.js"));
    expect(startablePath("claude", "CLAUDE_CODE_EXECUTABLE", join(p, "claude.cmd"), "win32")).toEqual({ ok: true, path: join(p, "node_modules", "pkg", "cli.js") });
    expect(startablePath("claude", "SOME_PATH", join(p, "claude.cmd"), "win32")).toMatchObject({ ok: false });
  });

  test("codex: the launcher .js is not handed, the native exe nested under the package is", () => {
    const p = prefix();
    const pkg = join(p, "node_modules", "@openai", "codex");
    put(join(pkg, "package.json"), "{}");
    put(join(pkg, "bin", "codex.js"));
    const native = join(pkg, "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "codex", "codex.exe");
    put(native);
    put(join(dirname(native), "..", "path", "rg.exe"));
    put(join(p, "codex.cmd"), shim("node_modules\\@openai\\codex\\bin\\codex.js"));
    expect(startablePath("codex", "CODEX_PATH", join(p, "codex.cmd"), "win32")).toEqual({ ok: true, path: native });
  });

  test("codex with the platform package installed beside the main one is found too", () => {
    const p = prefix();
    put(join(p, "node_modules", "@openai", "codex", "package.json"), "{}");
    put(join(p, "node_modules", "@openai", "codex", "bin", "codex.js"));
    const native = join(p, "node_modules", "@openai", "codex-win32-x64", "vendor", "t", "codex", "codex.exe");
    put(native);
    put(join(p, "codex.cmd"), shim("node_modules\\@openai\\codex\\bin\\codex.js"));
    expect(startablePath("codex", "CODEX_PATH", join(p, "codex.cmd"), "win32")).toEqual({ ok: true, path: native });
  });

  test("codex with no native exe anywhere: refused with a reason, never the .cmd or the .js", () => {
    const p = prefix();
    put(join(p, "node_modules", "@openai", "codex", "package.json"), "{}");
    put(join(p, "node_modules", "@openai", "codex", "bin", "codex.js"));
    put(join(p, "codex.cmd"), shim("node_modules\\@openai\\codex\\bin\\codex.js"));
    const r = startablePath("codex", "CODEX_PATH", join(p, "codex.cmd"), "win32");
    expect(r.ok).toBe(false);
  });

  test("off Windows, or for a program that is not a shim, the found path as it is", () => {
    expect(startablePath("claude", "CLAUDE_CODE_EXECUTABLE", "/usr/bin/claude", "linux")).toEqual({ ok: true, path: "/usr/bin/claude" });
    expect(startablePath("claude", "CLAUDE_CODE_EXECUTABLE", "C:\\x\\claude.exe", "win32")).toEqual({ ok: true, path: "C:\\x\\claude.exe" });
    expect(startablePath("claude", "CLAUDE_CODE_EXECUTABLE", "/x/claude.cmd", "linux")).toEqual({ ok: true, path: "/x/claude.cmd" });
  });
});
