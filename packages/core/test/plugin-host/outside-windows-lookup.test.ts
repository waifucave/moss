// How `outside.run` finds a named program on Windows's terms (`;` between PATH folders, PATHEXT's `.exe` `.cmd` `.bat`
// `.com`, no execute bit, names without regard to case), run on any OS with the platform named. The real Windows rows
// (a `.cmd` and an `.exe` actually run, the usage plugins) are in test/parity/windows/.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { envValue, findProgram } from "../../src/plugin-host/api/outside";

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});
const win = { platform: "win32" as const, pathext: ".COM;.EXE;.BAT;.CMD;.VBS;.PS1" };

describe("findProgram on Windows's terms", () => {
  test("a .cmd and an .exe are found by their bare names on a ';'-split PATH, without an execute bit", async () => {
    const a = temp("lookup-a-");
    const b = temp("lookup-b-");
    writeFileSync(join(a, "tool.cmd"), "@echo off\r\n");
    writeFileSync(join(b, "other.exe"), "MZ");
    chmodSync(join(a, "tool.cmd"), 0o644);
    const path = `${a};${b}`;
    expect(await findProgram("tool", path, [], win)).toBe(join(a, "tool.cmd"));
    expect(await findProgram("other", path, [], win)).toBe(join(b, "other.exe"));
    expect(await findProgram("tool.cmd", path, [], win)).toBe(join(a, "tool.cmd"));
    expect(await findProgram("missing", path, [], win)).toBeUndefined();
  });

  test("PATHEXT's order decides, and only programs MOSS can start count (never a .ps1 or the extensionless npm shell script)", async () => {
    const a = temp("lookup-order-");
    writeFileSync(join(a, "both.cmd"), "@echo off\r\n");
    writeFileSync(join(a, "both.exe"), "MZ");
    writeFileSync(join(a, "script"), "#!/bin/sh\n");
    writeFileSync(join(a, "script.ps1"), "echo\n");
    expect(await findProgram("both", a, [], win)).toBe(join(a, "both.exe"));
    expect(await findProgram("both", a, [], { platform: "win32", pathext: ".CMD;.EXE" })).toBe(join(a, "both.cmd"));
    expect(await findProgram("script", a, [], win)).toBeUndefined();
  });

  test("a PATH folder inside MOSS's home, the plugin's folder or one it can write is still skipped, however its letters are cased", async () => {
    const root = temp("lookup-skip-");
    const mine = join(root, "plugin");
    const users = join(root, "users");
    mkdirSync(mine, { recursive: true });
    mkdirSync(users, { recursive: true });
    writeFileSync(join(mine, "tool.cmd"), "@echo off\r\n");
    writeFileSync(join(users, "tool.cmd"), "@echo off\r\n");
    expect(await findProgram("tool", `${mine};${users}`, [mine], win)).toBe(join(users, "tool.cmd"));
    expect(await findProgram("tool", `${mine}`, [mine.toUpperCase().replace(root.toUpperCase(), root)], win)).toBeUndefined();
    expect(await findProgram("tool", `"${users}"`, [mine], win)).toBe(join(users, "tool.cmd"));
  });

  test("off Windows nothing changes: ':' between folders, the execute bit, no extension added", async () => {
    const a = temp("lookup-posix-");
    writeFileSync(join(a, "tool"), "#!/bin/sh\n");
    writeFileSync(join(a, "tool.cmd"), "x");
    expect(await findProgram("tool", a, [], { platform: "linux" })).toBeUndefined();
    chmodSync(join(a, "tool"), 0o755);
    expect(await findProgram("tool", `/nonexistent:${a}`, [], { platform: "linux" })).toBe(join(a, "tool"));
    expect(await findProgram("tool.cmd", a, [], { platform: "linux" })).toBeUndefined();
  });
});

describe("envValue", () => {
  test("Windows keeps the spelling the system gave (Path) and compares names without regard to case; elsewhere the name is exact", () => {
    expect(envValue({ Path: "C:\\x" }, "PATH", true)).toBe("C:\\x");
    expect(envValue({ PATHEXT: ".EXE" }, "pathext", true)).toBe(".EXE");
    expect(envValue({ Path: "C:\\x" }, "PATH", false)).toBeUndefined();
    expect(envValue({ PATH: "/bin" }, "PATH", false)).toBe("/bin");
  });
});
