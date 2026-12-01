// The person's tools for a fenced command on Windows (lane PW): the PATH and tool homes read from the registry, never
// the rest of the environment; the PATH folders under the home never write roots.
import { describe, expect, test } from "bun:test";
import { childToolEnv, enginePathFolders, expandEnv, homePathFolders, parseRegQuery, personPathFolders, readPersonEnv, readPersonEnvNow, TOOL_HOME_VARS, toolHomeFolders } from "../../src/fence/win-tool-env";
import { standingDenies } from "../../src/fence/win-credential-roots";
import { onPathNote, planFromSettings, winChildEnv, windowsRoots } from "../../src/fence/win-fenced";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";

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

  test("a PATH folder under the home is never a write root (a folder inside .cargo\\bin is no root either: it is a run-later folder)", () => {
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
    const o = { home: HOME, temp: `${HOME}\\AppData\\Local\\Temp`, sessionTemp: `${HOME}\\AppData\\Local\\Temp\\moss-s`, homeFolders: () => [], toolHomes: homes, list };
    const roots = windowsRoots([`${HOME}\\.rustup`, `${HOME}\\.rustup\\toolchains`, `${HOME}\\Documents`], o);
    expect(roots).toEqual([`${HOME}\\Documents`]);
    expect(childToolEnv(env, { home: HOME, writeRoots: roots, exists, processEnv: PROC }).vars.RUSTUP_HOME).toBe(`${HOME}\\.rustup`);
  });

  test("the read a command shares (awaited): both keys by reg.exe's argv, every folder they name stat'ed once with a bound; one that doesn't answer is left out and named once", async () => {
    const calls: string[][] = [];
    const exec = async (argv: readonly string[]) => { calls.push([...argv]); return { code: 0, stdout: argv[2]!.startsWith("HKLM") ? MACHINE : USER, stderr: "" }; };
    const lines: string[] = [];
    const slow = `${HOME}\\AppData\\Local\\Microsoft\\WindowsApps`;
    const isFolder = async (p: string) => { if (p.toLowerCase() === slow.toLowerCase()) await new Promise((r) => setTimeout(r, 200)); return exists(p); };
    const got = await readPersonEnvNow({ systemRoot: "C:\\Windows", home: HOME, exec, isFolder, statBoundMs: 50, log: (l) => lines.push(l), processEnv: PROC });
    expect(calls).toEqual([["C:\\Windows\\System32\\reg.exe", "query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"], ["C:\\Windows\\System32\\reg.exe", "query", "HKCU\\Environment"]]);
    expect(got.env).not.toBeNull();
    expect(got.exists(`${HOME}\\.cargo\\bin`)).toBe(true);
    expect(got.exists(slow)).toBe(false);
    expect(lines.filter((l) => l.includes("WindowsApps")).length).toBe(1);
    expect(personPathFolders(got.env!, { exists: got.exists, processEnv: PROC })).toEqual(personPathFolders(env, { exists: (p) => exists(p) && p.toLowerCase() !== slow.toLowerCase(), processEnv: PROC }));
    // Run 46657704509: a read asked with NO home (the bot sandbox's draw, `latestPersonPathValue`) is shared with the
    // command's draw, so it stats the home's candidates too (the engine's own profile): `.rustup` there, never "missing".
    const noHome = await readPersonEnvNow({ systemRoot: "C:\\Windows", exec, isFolder, statBoundMs: 50, processEnv: PROC });
    expect(noHome.exists(`${HOME}\\.rustup`)).toBe(true);
    // A tool's well-known folder under the home is held whether or not a variable names it (`~\\.dotnet` with no
    // DOTNET_ROOT), and so never a root; `go\\pkg`, not `go`.
    const dot = new Set([`${HOME}\\.dotnet`, `${HOME}\\go\\pkg`, `${HOME}\\go`].map((x) => x.toLowerCase()));
    const homes = toolHomeFolders(env, HOME, { exists: (p) => dot.has(p.toLowerCase()), processEnv: PROC });
    expect(homes).toEqual(expect.arrayContaining([`${HOME}\\.dotnet`, `${HOME}\\go\\pkg`]));
    expect(homes).not.toContain(`${HOME}\\go`);
    const top = (d: string) => (d === HOME ? [{ name: ".dotnet", kind: "folder" as const }, { name: "go", kind: "folder" as const }] : undefined);
    expect(windowsRoots([`${HOME}\\.dotnet`, `${HOME}\\go`], { home: HOME, temp: `${HOME}\\T`, sessionTemp: `${HOME}\\T\\s`, homeFolders: () => [], toolHomes: homes, list: top })).toEqual([`${HOME}\\go`]);
    // The machine key unread: no environment at all (the caller judges by the engine's own Path, never passing it on).
    const none = await readPersonEnvNow({ systemRoot: "C:\\Windows", exec: async () => ({ code: 1, stdout: "", stderr: "" }) });
    expect(none.env).toBeNull();
  });

  test("the registry unread: the engine's own Path for judging only; a PATH folder or a tool home inside a root is one of the grant's standing denies", () => {
    expect(enginePathFolders({ Path: `C:\\Windows\\system32;${HOME}\\tools;;relative;"${HOME}\\tools\\";${HOME}\\bin\\` })).toEqual(["C:\\Windows\\system32", `${HOME}\\tools`, `${HOME}\\bin`]);
    const bin = `${HOME}\\projA\\node_modules\\.bin`;
    const folder = (p: string) => ({ isSymbolicLink: () => false, isDirectory: () => [bin, `${HOME}\\projA`, `${HOME}\\projA\\node_modules`].some((x) => x.toLowerCase() === p.toLowerCase()) });
    expect(standingDenies([`${HOME}\\projA`], [bin, `${HOME}\\elsewhere\\bin`], folder)).toEqual([bin]);
  });

  test("the person's PATH folders and tool homes WHEREVER they are: never a root nor inside one; the session told once which folder and why", () => {
    // JAVA_HOME at C:\\hostedtoolcache\\jdk is outside the home: with `anywhere` it counts too.
    expect(toolHomeFolders(env, HOME, { exists, processEnv: PROC, anywhere: true })).toEqual(["C:\\hostedtoolcache\\jdk", `${HOME}\\AppData\\Local\\pnpm`, `${HOME}\\.rustup`]);
    const never = ["D:\\dev\\tools\\bin", "D:\\scripts"];
    const onPath: string[] = [];
    const o = { home: HOME, temp: `${HOME}\\AppData\\Local\\Temp`, sessionTemp: `${HOME}\\AppData\\Local\\Temp\\moss-s`, homeFolders: () => [], homePath: never, toolHomes: ["D:\\sdk"], onPath, list: () => [] };
    // A PATH folder is never a root ITSELF (a PATH lookup isn't recursive: a project inside one stays a root); a tool
    // home, nor anything inside it; a volume's root never, whatever is on the PATH.
    expect(windowsRoots(["D:\\dev", "D:\\scripts", "D:\\scripts\\sub", "D:\\dev\\tools\\bin\\x", "D:\\sdk", "D:\\sdk\\x", "D:\\"], o)).toEqual(["D:\\dev", "D:\\scripts\\sub", "D:\\dev\\tools\\bin\\x"]);
    expect(onPath).toEqual(["D:\\scripts", "D:\\sdk", "D:\\sdk\\x"]);
    const note = onPathNote("session:s1", ["D:\\scripts", `${HOME}\\bin`], HOME);
    expect(note).toBe("moss: D:\\scripts, ~\\bin are on your PATH or hold a tool's own files (what your shells run by name), so commands may not write there (a global install puts programs where your shells find them); to run one such command, ask to run that one command outside the sandbox; a file tool's change there asks you each time.\n");
    // Once per session and folder; another session is told too.
    expect(onPathNote("session:s1", ["D:\\scripts"], HOME)).toBeNull();
    expect(onPathNote("session:s2", ["D:\\scripts"], HOME)).toContain("D:\\scripts is on your PATH or holds a tool's own files");
  });
});

// Run 46661513296: a granted folder that IS on the PATH (outside the home) was refused but never said. The bot sandbox
// left it out silently (its own deny covered it), so the Windows leg never saw it to drop it and say why.
describe("a granted root that is a PATH folder reaches the Windows leg, which drops it and says so", () => {
  test("kept in the drawn roots with its deny; dropped by windowsRoots into onPath; the note names it", () => {
    const ext = "C:\\moss-ext-proof\\scripts";
    const drawn = botSandboxSettings({ allowWrite: [], denyWrite: [], denyRead: [] } as never, {
      mossHome: `${HOME}\\.moss`, userHome: HOME, level: undefined, windows: true, grantedWrite: [ext], ownFolders: [], pathFolders: [ext],
    });
    expect(drawn.filesystem?.allowWrite ?? []).toContain(ext);
    expect(drawn.filesystem?.denyWrite ?? []).toContain(ext);
    const onPath: string[] = [];
    const roots = windowsRoots(planFromSettings(drawn).writeRoots, { home: HOME, temp: `${HOME}\\T`, sessionTemp: `${HOME}\\T\\s`, homeFolders: () => [], homePath: [ext], onPath, list: () => [] });
    expect(roots).not.toContain(ext);
    expect(onPath).toEqual([ext]);
    expect(onPathNote("bot:test-ext", onPath, HOME)).toContain("C:\\moss-ext-proof\\scripts is on your PATH");
  });
});
