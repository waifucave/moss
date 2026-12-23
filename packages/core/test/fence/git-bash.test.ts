// Where Git for Windows' bash is (`fence/git-bash.ts`, the one lookup `windowsShells` and `windowsHookShell` share): the
// setting first, then the two standard installs, the registry's install folder, Scoop; a place with no bash is passed over.
// Pure: places and sources are given, so it runs on any OS. The real registry and a bash that runs: test/parity/windows/git-bash.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findGitBash, installPathOf, gitBashSourcesFor, LIVE_GIT_BASH_SOURCES, lookAtShells, NO_GIT_BASH_SOURCES, thereAtLastLook } from "../../src/fence/git-bash";
import { windowsHookShell } from "../../src/fence/spawn";
import { windowsShells } from "../../src/fence/win-fenced";
import { gitBashPathFrom, Settings } from "../../src/settings";

const std = "C:\\Program Files\\Git\\bin\\bash.exe";
const has = (...places: string[]) => (p: string) => places.includes(p);
const none = { setting: () => undefined, registry: () => [] as string[] };

describe("the last look", () => {
  // Folders of these rows' own names: what was seen is kept for the process.
  const env = { ProgramFiles: "C:\\last-look\\Program Files", SystemRoot: "C:\\last-look\\Windows" };
  const bash = "C:\\last-look\\Program Files\\Git\\bin\\bash.exe";
  const ps = "C:\\last-look\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

  test("a disk that doesn't answer holds nobody up: the answer is the last look's, and the new one is taken when it comes", async () => {
    await lookAtShells(env, none, async (p) => p === bash || p === ps);
    let answer: (is: boolean) => void = () => {};
    let asked = 0;
    const stuck = (_p: string) => { asked++; return new Promise<boolean>((r) => { answer = r; }); };
    expect(findGitBash(env, (p) => thereAtLastLook(p, stuck), none)).toBe(bash);
    // Asked again meanwhile: the look on its way is shared.
    expect(thereAtLastLook(bash, stuck)).toBe(true);
    expect(asked).toBe(1);
    answer(false);
    await Bun.sleep(0);
    expect(findGitBash(env, (p) => thereAtLastLook(p, async () => false), none)).toBeNull();
  });

  test("a command's start looks anew first: a Git installed or removed since is seen", async () => {
    await lookAtShells(env, none, async (p) => p === ps);
    await lookAtShells(env, none, async () => true);
    expect(findGitBash(env, (p) => thereAtLastLook(p, async () => true), none)).toBe(bash);
    // A look that began before it and answers after it changes nothing.
    let late: (is: boolean) => void = () => {};
    thereAtLastLook(ps, () => new Promise<boolean>((r) => { late = r; }));
    await lookAtShells(env, none, async () => false);
    late(true);
    await Bun.sleep(0);
    expect(windowsShells(env, (p) => thereAtLastLook(p, async () => false), none)).toEqual({ bash: null, powershell: null });
  });
});

describe("findGitBash", () => {
  test("the standard places as before: all users first, then this user; PATH is never looked in", () => {
    const env = { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", PATH: "C:\\evil" };
    expect(findGitBash(env, has(std), none)).toBe(std);
    const mine = "C:\\Users\\me\\AppData\\Local\\Programs\\Git\\bin\\bash.exe";
    expect(findGitBash(env, has(mine), none)).toBe(mine);
    expect(findGitBash(env, has("C:\\evil\\bash.exe", "C:\\evil\\Git\\bin\\bash.exe"), none)).toBeNull();
    expect(findGitBash({ PATH: "C:\\Program Files\\Git\\bin" }, () => true, none)).toBeNull();
  });

  test("the registry's InstallPath finds a Git the standard folders miss, in the order the registry gave", () => {
    const env = { ProgramFiles: "C:\\Program Files" };
    const reg = { setting: () => undefined, registry: () => ["D:\\Dev\\Git", "E:\\Other\\Git"] };
    expect(findGitBash(env, has("D:\\Dev\\Git\\bin\\bash.exe", "E:\\Other\\Git\\bin\\bash.exe"), reg)).toBe("D:\\Dev\\Git\\bin\\bash.exe");
    expect(findGitBash(env, has("E:\\Other\\Git\\bin\\bash.exe"), reg)).toBe("E:\\Other\\Git\\bin\\bash.exe");
    // The standard install still comes before the registry's.
    expect(findGitBash(env, has(std, "D:\\Dev\\Git\\bin\\bash.exe"), reg)).toBe(std);
  });

  test("Scoop: %SCOOP% when set, else %USERPROFILE%\\scoop, and the global one", () => {
    expect(findGitBash({ USERPROFILE: "C:\\Users\\me" }, has("C:\\Users\\me\\scoop\\apps\\git\\current\\bin\\bash.exe"), none)).toBe("C:\\Users\\me\\scoop\\apps\\git\\current\\bin\\bash.exe");
    expect(findGitBash({ USERPROFILE: "C:\\Users\\me", SCOOP: "D:\\scoop" }, has("D:\\scoop\\apps\\git\\current\\bin\\bash.exe"), none)).toBe("D:\\scoop\\apps\\git\\current\\bin\\bash.exe");
    expect(findGitBash({ ProgramData: "C:\\ProgramData" }, has("C:\\ProgramData\\scoop\\apps\\git\\current\\bin\\bash.exe"), none)).toBe("C:\\ProgramData\\scoop\\apps\\git\\current\\bin\\bash.exe");
  });

  test("the setting names bash.exe or the Git folder, wins over every other place, and a setting that holds no bash is passed over", () => {
    const env = { ProgramFiles: "C:\\Program Files" };
    const set = (v: string) => ({ setting: () => v, registry: () => [] as string[] });
    expect(findGitBash(env, has(std, "D:\\G\\bin\\bash.exe"), set("D:\\G\\bin\\bash.exe"))).toBe("D:\\G\\bin\\bash.exe");
    expect(findGitBash(env, has(std, "D:\\G\\bin\\bash.exe"), set("D:\\G"))).toBe("D:\\G\\bin\\bash.exe");
    expect(findGitBash(env, has(std, "D:\\G\\bin\\bash.exe"), set('"D:\\G"'))).toBe("D:\\G\\bin\\bash.exe");
    expect(findGitBash(env, has(std), set("D:\\gone"))).toBe(std);
    expect(findGitBash(env, has(std), set("relative\\bash.exe"))).toBe(std);
  });

  test("a lone bash.exe never names a whole drive for the fence's read grant (it sits in a bin folder of an install folder)", () => {
    const env = {};
    const set = (v: string) => ({ setting: () => v, registry: () => [] as string[] });
    expect(findGitBash(env, () => true, set("C:\\bash.exe"))).toBeNull();
    expect(findGitBash(env, () => true, set("C:\\bin\\bash.exe"))).toBeNull();
    expect(findGitBash(env, () => true, set("C:\\Tools\\bash.exe"))).toBeNull();
  });

  test("a setting or registry reader that throws is passed over, and an injected environment reads neither the registry nor settings.json", () => {
    const boom = { setting: () => { throw new Error("x"); }, registry: () => { throw new Error("y"); } };
    expect(findGitBash({ ProgramFiles: "C:\\Program Files" }, has(std), boom)).toBe(std);
    expect(findGitBash({}, () => true)).toBeNull();
  });
});

describe("the two doors use it", () => {
  test("windowsShells and windowsHookShell find a Git the registry names, and keep their answers elsewhere", () => {
    const reg = { setting: () => undefined, registry: () => ["D:\\Dev\\Git"] };
    const there = has("D:\\Dev\\Git\\bin\\bash.exe", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    const env = { SystemRoot: "C:\\Windows" };
    expect(windowsShells(env, there, reg)).toEqual({ bash: "D:\\Dev\\Git\\bin\\bash.exe", powershell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" });
    expect(windowsHookShell(env, there, reg)).toMatchObject({ shell: "git-bash" });
    expect(windowsHookShell(env, there, reg).argv("x")).toEqual(["D:\\Dev\\Git\\bin\\bash.exe", "-c", "x"]);
    expect(windowsHookShell(env, () => false, NO_GIT_BASH_SOURCES).shell).toBe("cmd");
  });
});

describe("the setting", () => {
  test("gitBashPath is one optional string; absent or blank means MOSS looks for itself", () => {
    expect(Settings.parse({ schemaVersion: 3, gitBashPath: "D:\\Dev\\Git" }).gitBashPath).toBe("D:\\Dev\\Git");
    expect(Settings.parse({ schemaVersion: 3 }).gitBashPath).toBeUndefined();
    expect(() => Settings.parse({ schemaVersion: 3, gitBashPath: "" })).toThrow();
    expect(gitBashPathFrom(Settings.parse({ schemaVersion: 3, gitBashPath: "  D:\\Dev\\Git " }))).toBe("D:\\Dev\\Git");
    expect(gitBashPathFrom(Settings.parse({ schemaVersion: 3, gitBashPath: "   " }))).toBeUndefined();
    expect(gitBashPathFrom(undefined)).toBeUndefined();
  });

  test("installPathOf reads reg query's InstallPath line", () => {
    const out = "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\GitForWindows\r\n    InstallPath    REG_SZ    C:\\Program Files\\Git\r\n\r\n";
    expect(installPathOf(out)).toBe("C:\\Program Files\\Git");
    expect(installPathOf("ERROR: The system was unable to find the specified registry key or value.")).toBeUndefined();
  });
});

describe("the setting is read live from settings.json", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "git-bash-home-")));
  const saved = process.env.MOSS_HOME;
  process.env.MOSS_HOME = home;
  afterAll(() => {
    if (saved === undefined) delete process.env.MOSS_HOME; else process.env.MOSS_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  });
  const write = (text: string) => writeFileSync(join(home, "settings.json"), text);

  test("a change applies at the next lookup, a file that doesn't parse keeps the last good value, a removed key clears it", () => {
    expect(LIVE_GIT_BASH_SOURCES.setting()).toBeUndefined();
    write(JSON.stringify({ schemaVersion: 3, gitBashPath: "D:\\Dev\\Git" }));
    expect(LIVE_GIT_BASH_SOURCES.setting()).toBe("D:\\Dev\\Git");
    write(JSON.stringify({ schemaVersion: 3, gitBashPath: "E:\\Other\\Git" }));
    expect(LIVE_GIT_BASH_SOURCES.setting()).toBe("E:\\Other\\Git");
    write("{ not json");
    expect(LIVE_GIT_BASH_SOURCES.setting()).toBe("E:\\Other\\Git");
    write(JSON.stringify({ schemaVersion: 3 }));
    expect(LIVE_GIT_BASH_SOURCES.setting()).toBeUndefined();
  });

  test("the home the daemon was started with is the one read when the caller has it, whatever MOSS_HOME says", () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), "git-bash-home2-")));
    try {
      writeFileSync(join(other, "settings.json"), JSON.stringify({ schemaVersion: 3, gitBashPath: "F:\\Mine\\Git" }));
      expect(gitBashSourcesFor(other).setting()).toBe("F:\\Mine\\Git");
    } finally { rmSync(other, { recursive: true, force: true }); }
  });
});
