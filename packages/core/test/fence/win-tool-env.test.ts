// The person's tools for a fenced command on Windows (lane PW): the PATH and tool homes read from the registry, never
// the rest of the environment; the PATH folders under the home never write roots.
import { describe, expect, test } from "bun:test";
import { childToolEnv, expandEnv, homePathFolders, parseRegQuery, personPathFolders, readPersonEnv, TOOL_HOME_VARS, toolHomeFolders } from "../../src/fence/win-tool-env";
import { winChildEnv, windowsRoots } from "../../src/fence/win-fenced";

const HOME = "C:\\Users\\me";
const MACHINE = [
  "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
  "    ComSpec    REG_EXPAND_SZ    %SystemRoot%\\system32\\cmd.exe",
  "    Path    REG_EXPAND_SZ    %SystemRoot%\\system32;C:\\Program Files\\nodejs\\;C:\\Program Files\\Git\\cmd;C:\\gone;C:\\Program Files\\nodejs",
  "    PATHEXT    REG_SZ    .COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC;.PY;.PYW",
  "    JAVA_HOME    REG_SZ    C:\\hostedtoolcache\\jdk",
  "    GOROOT    REG_SZ    C:\\missing-go",
  "    OPENAI_API_KEY    REG_SZ    sk-dummy123",
  "",
].join("\r\n");
const USER = [
  "HKEY_CURRENT_USER\\Environment",
  "    Path    REG_EXPAND_SZ    %USERPROFILE%\\.cargo\\bin;%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;",
  "    MOSS_TEST_SECRET    REG_SZ    dummy123",
  "    PNPM_HOME    REG_EXPAND_SZ    %LOCALAPPDATA%\\pnpm",
  "    TEMP    REG_EXPAND_SZ    %USERPROFILE%\\AppData\\Local\\Temp",
  "",
].join("\r\n");
const PROC = { USERPROFILE: HOME, SystemRoot: "C:\\Windows", LOCALAPPDATA: `${HOME}\\AppData\\Local` };
const THERE = new Set([
  "C:\\Windows\\system32", "C:\\Program Files\\nodejs", "C:\\Program Files\\Git\\cmd", `${HOME}\\.cargo\\bin`,
  `${HOME}\\AppData\\Local\\Microsoft\\WindowsApps`, "C:\\hostedtoolcache\\jdk", `${HOME}\\AppData\\Local\\pnpm`, `${HOME}\\.rustup`,
].map((p) => p.toLowerCase()));
const exists = (p: string) => THERE.has(p.replace(/[\\/]+$/, "").toLowerCase());
const env = readPersonEnv("C:\\Windows", { query: (k) => (k.startsWith("HKLM") ? MACHINE : USER) })!;

describe("the person's tools for a fenced command (registry)", () => {
  test("reg query's values are read by name and type; %VARS% expand from the user, the machine, then the engine's own", () => {
    expect(parseRegQuery(MACHINE).map((v) => v.name)).toEqual(["ComSpec", "Path", "PATHEXT", "JAVA_HOME", "GOROOT", "OPENAI_API_KEY"]);
    expect(env.user.get("PNPM_HOME")?.type).toBe("REG_EXPAND_SZ");
    expect(expandEnv("%USERPROFILE%\\x;%SystemRoot%;%NOPE%", env, PROC)).toBe(`${HOME}\\x;C:\\Windows;%NOPE%`);
  });

  test("the PATH: machine then user, expanded, existing, without duplicates (a trailing separator folded)", () => {
    expect(personPathFolders(env, { exists, processEnv: PROC })).toEqual([
      "C:\\Windows\\system32", "C:\\Program Files\\nodejs", "C:\\Program Files\\Git\\cmd", `${HOME}\\.cargo\\bin`, `${HOME}\\AppData\\Local\\Microsoft\\WindowsApps`,
    ]);
    expect(homePathFolders(personPathFolders(env, { exists, processEnv: PROC }), HOME)).toEqual([`${HOME}\\.cargo\\bin`, `${HOME}\\AppData\\Local\\Microsoft\\WindowsApps`]);
  });

  test("the child's tool env: PATHEXT, only the listed tool homes that exist, RUSTUP_HOME at the person's .rustup; never a secret; never a PATH entry in a write root", () => {
    const t = childToolEnv(env, { home: HOME, writeRoots: ["C:\\Program Files\\nodejs"], exists, processEnv: PROC });
    expect(t.path).not.toContain("C:\\Program Files\\nodejs");
    expect(t.pathext).toBe(".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC;.PY;.PYW");
    expect(t.vars).toEqual({ JAVA_HOME: "C:\\hostedtoolcache\\jdk", PNPM_HOME: `${HOME}\\AppData\\Local\\pnpm`, RUSTUP_HOME: `${HOME}\\.rustup` });
    expect(JSON.stringify(t)).not.toContain("dummy123");
    expect(TOOL_HOME_VARS).not.toContain("CARGO_HOME");
    expect(childToolEnv(null, { home: HOME, writeRoots: [] })).toEqual({ path: [], vars: {} });
  });

  test("winChildEnv: the fixed folders first, then the person's; a tool home never overrides a fixed variable", () => {
    const e = winChildEnv({ profileRoot: "C:\\t\\h", temp: "C:\\t", systemRoot: "C:\\Windows", gitRoot: "C:\\Program Files\\Git", gitTemplate: "C:\\m\\tpl",
      tools: { path: ["C:\\Windows\\System32", "C:\\Program Files\\nodejs"], pathext: ".EXE;.CMD", vars: { JAVA_HOME: "C:\\jdk", USERPROFILE: "C:\\Users\\me", CARGO_HOME: "C:\\Users\\me\\.cargo" } } });
    expect(e.PATH!.split(";")).toEqual(["C:\\Program Files\\Git\\cmd", "C:\\Program Files\\Git\\mingw64\\bin", "C:\\Program Files\\Git\\usr\\bin", "C:\\Windows\\System32", "C:\\Windows", "C:\\Windows\\System32\\Wbem", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0", "C:\\Program Files\\nodejs"]);
    expect(e.PATHEXT).toBe(".EXE;.CMD");
    expect(e.JAVA_HOME).toBe("C:\\jdk");
    expect(e.USERPROFILE).toBe("C:\\t\\h");
    expect(e.CARGO_HOME).toBeUndefined();
  });

  test("a PATH folder under the home is never a write root, nor anything inside it", () => {
    // The home as listed; .cargo holds a credential name, so it is written out by its folders (win-credential-roots.ts).
    const list = (d: string) => d === HOME ? [{ name: "Documents", kind: "folder" as const }, { name: "bin", kind: "folder" as const }, { name: ".cargo", kind: "folder" as const }]
      : d === `${HOME}\\.cargo` ? [{ name: "bin", kind: "folder" as const }, { name: "registry", kind: "folder" as const }] : undefined;
    const o = { home: HOME, temp: `${HOME}\\AppData\\Local\\Temp`, sessionTemp: `${HOME}\\AppData\\Local\\Temp\\moss-s`, homeFolders: () => [`${HOME}\\Documents`, `${HOME}\\bin`], homePath: [`${HOME}\\bin`, `${HOME}\\.cargo\\bin`], list };
    expect(windowsRoots([HOME, `${HOME}\\.cargo\\bin`, `${HOME}\\.cargo\\bin\\x`, `${HOME}\\.cargo`], o)).toEqual([`${HOME}\\Documents`, o.sessionTemp, `${HOME}\\.cargo\\registry`]);
  });

  test("the person's tool homes under the home (.rustup, a tool home set in the registry) are never write roots, so RUSTUP_HOME reaches the command at the fully automatic level", () => {
    const homes = toolHomeFolders(env, HOME, { exists, processEnv: PROC });
    // PNPM_HOME is under the home; JAVA_HOME (C:\\hostedtoolcache) is not; .rustup is the default RUSTUP_HOME.
    expect(homes).toEqual([`${HOME}\\AppData\\Local\\pnpm`, `${HOME}\\.rustup`]);
    expect(toolHomeFolders(null, HOME)).toEqual([]);
    const list = (d: string) => (d === HOME ? [{ name: ".rustup", kind: "folder" as const }, { name: "Documents", kind: "folder" as const }] : undefined);
    const o = { home: HOME, temp: `${HOME}\\AppData\\Local\\Temp`, sessionTemp: `${HOME}\\AppData\\Local\\Temp\\moss-s`, homeFolders: () => [], homePath: homes, list };
    const roots = windowsRoots([`${HOME}\\.rustup`, `${HOME}\\.rustup\\toolchains`, `${HOME}\\Documents`], o);
    expect(roots).toEqual([`${HOME}\\Documents`]);
    expect(childToolEnv(env, { home: HOME, writeRoots: roots, exists, processEnv: PROC }).vars.RUSTUP_HOME).toBe(`${HOME}\\.rustup`);
  });
});
