// The person's tools for a fenced command on Windows (lane PW): the PATH and tool homes read from the registry, never
// the rest of the environment; the PATH folders under the home never write roots.
import { describe, expect, test } from "bun:test";
import { canChangePermissions, childStoreEnv, childToolEnv, enginePathFolders, expandEnv, goFileProxy, homePathFolders, movedStoreFiles, movedStoreSecrets, npmReadStampDenied, stampableStoreSecrets, parseRegQuery, personPathFolders, readPersonEnv, readPersonEnvNow, storeCandidates, STORE_VARS, TOOL_HOME_VARS, toolHomeFolders } from "../../src/fence/win-tool-env";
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

  test("a tool-home variable is passed on only as an absolute folder that exists: a value that is a token, a flag, a relative path, a UNC share or a missing folder never reaches the child", () => {
    const reg = (head: string, rows: [string, string][]) => [head, ...rows.map(([n, v]) => `    ${n}    REG_SZ    ${v}`), ""].join("\r\n");
    const odd = readPersonEnv("C:\\Windows", {
      query: (k) => (k.startsWith("HKLM")
        ? reg("HKEY_LOCAL_MACHINE\\X", [["JAVA_HOME", "sk-dummy123"], ["GOROOT", "-Xmx1g"], ["ANDROID_HOME", "..\\sdk"], ["DOTNET_ROOT", "\\\\evil\\share\\dotnet"], ["NVM_HOME", "C:\\gone"]])
        : reg("HKEY_CURRENT_USER\\Environment", [["PNPM_HOME", "dummy-token-9"], ["VOLTA_HOME", "C:\\hostedtoolcache\\jdk"]])),
    })!;
    const vars = childToolEnv(odd, { home: HOME, writeRoots: [], exists, processEnv: PROC }).vars;
    expect(vars).toEqual({ VOLTA_HOME: "C:\\hostedtoolcache\\jdk", RUSTUP_HOME: `${HOME}\\.rustup` });
    expect(Object.values(vars).every((v) => /^[A-Za-z]:\\/.test(v) && exists(v))).toBe(true);
    expect(JSON.stringify(vars)).not.toMatch(/dummy|-Xmx|evil|\.\.|gone/);
  });

  test("a moved credential file the person can't change (an administrator's machine-wide npm prefix) is left out of the by-name denies and said once; one in the home, one they can write, one that isn't there stay", async () => {
    const said: string[] = [];
    const there = new Set(["c:\\npm\\prefix\\etc\\npmrc", "d:\\mine\\npmrc"]);
    const out = await stampableStoreSecrets(["C:\\npm\\prefix\\etc\\npmrc", "D:\\mine\\npmrc", `${HOME}\\x\\npmrc`, "E:\\gone\\npmrc"], {
      home: HOME, exists: (p) => there.has(p.toLowerCase()), writable: (p) => p.toLowerCase().startsWith("d:"), say: (l) => said.push(l),
    });
    expect(out).toEqual(["D:\\mine\\npmrc", `${HOME}\\x\\npmrc`, "E:\\gone\\npmrc"]);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("C:\\npm\\prefix\\etc\\npmrc");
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

// Lane PW, `pw-win-deps`: the person's dependency stores, read-only by each tool's own read-only door, and two
// redirects to the command's own folders.
describe("the person's dependency stores for a fenced command", () => {
  const RUN = "C:\\ProgramData\\srt\\run\\p1";
  const stores = new Set([`${HOME}\\.nuget\\packages`, `${HOME}\\.gradle\\caches\\modules-2`, `${HOME}\\.m2\\repository`,
    `${HOME}\\go\\pkg\\mod\\cache\\download`, `${HOME}\\AppData\\Roaming\\Python`, `${HOME}\\Documents\\R\\win-library`].map((p) => p.toLowerCase()));
  const all = (p: string) => stores.has(p.replace(/[\\/]+$/, "").toLowerCase());

  test("each store the person has, by its tool's read-only variable; the redirects always", () => {
    expect(childStoreEnv(env, { home: HOME, runHome: RUN, exists: all, processEnv: PROC })).toEqual({
      npm_config_store_dir: `${RUN}\\AppData\\Local\\pnpm\\store`,
      BUN_INSTALL_CACHE_DIR: `${RUN}\\.bun\\install\\cache`,
      GOFLAGS: "-modcacherw",
      NUGET_FALLBACK_PACKAGES: `${HOME}\\.nuget\\packages`,
      GRADLE_RO_DEP_CACHE: `${HOME}\\.gradle\\caches`,
      MAVEN_ARGS: `-Dmaven.repo.local.tail=${HOME}\\.m2\\repository`,
      GOPROXY: "file:///C:/Users/me/go/pkg/mod/cache/download,off",
      PYTHONUSERBASE: `${HOME}\\AppData\\Roaming\\Python`,
      R_LIBS_USER: `${RUN}\\R\\library`,
      R_LIBS: `${RUN}\\R\\library;${HOME}\\Documents\\R\\win-library\\%v`,
    });
    for (const k of Object.keys(childStoreEnv(env, { home: HOME, runHome: RUN, exists: all, processEnv: PROC }))) expect(STORE_VARS).toContain(k);
  });

  test("none there: only the redirects; the registry read: nothing; the person's own variables are followed", () => {
    expect(Object.keys(childStoreEnv(env, { home: HOME, runHome: RUN, exists: () => false, processEnv: PROC })).sort()).toEqual(["BUN_INSTALL_CACHE_DIR", "GOFLAGS", "R_LIBS", "R_LIBS_USER", "npm_config_store_dir"]);
    expect(Object.keys(childStoreEnv(null, { home: HOME, runHome: RUN })).sort()).toEqual(["BUN_INSTALL_CACHE_DIR", "GOFLAGS", "npm_config_store_dir"]);
    const own = readPersonEnv("C:\\Windows", { query: (k) => (k.startsWith("HKLM") ? MACHINE : [
      "HKEY_CURRENT_USER\\Environment",
      "    GOMODCACHE    REG_SZ    D:\\gomod", "    GOPROXY    REG_SZ    https://corp.example/go,off",
      "    NUGET_PACKAGES    REG_SZ    D:\\nuget", "    GRADLE_USER_HOME    REG_SZ    D:\\gradle", "    R_LIBS_USER    REG_SZ    D:\\rlib\\%v", "",
    ].join("\r\n")) })!;
    const c = storeCandidates(own, HOME, PROC);
    expect([c.goDownload, c.nuget, c.gradle]).toEqual(["D:\\gomod\\cache\\download", "D:\\nuget", "D:\\gradle\\caches\\modules-2"]);
    const there = new Set(["d:\\gomod\\cache\\download", "d:\\nuget", "d:\\gradle\\caches\\modules-2"]);
    const out = childStoreEnv(own, { home: HOME, runHome: RUN, exists: (p) => there.has(p.toLowerCase()), processEnv: PROC });
    // Never the person's own proxy (a URL can carry their credentials; a pool account has no network for it).
    expect(out.GOPROXY).toBe("file:///D:/gomod/cache/download,off");
    expect(out.NUGET_FALLBACK_PACKAGES).toBe("D:\\nuget");
    expect(out.GRADLE_RO_DEP_CACHE).toBe("D:\\gradle\\caches");
    // R installs into the command's own library; the person's is read behind it.
    expect(out.R_LIBS_USER).toBe(`${RUN}\\R\\library`);
    expect(out.R_LIBS).toBe(`${RUN}\\R\\library;D:\\rlib\\%v`);
  });

  test("a person's GOPROXY with a credential in it never reaches a command; the credential files beside a moved store are named", () => {
    const own = readPersonEnv("C:\\Windows", { query: (k) => (k.startsWith("HKLM") ? MACHINE : [
      "HKEY_CURRENT_USER\\Environment",
      "    GOPROXY    REG_SZ    https://me:dummytoken@proxy.corp,direct", "    GRADLE_USER_HOME    REG_SZ    D:\\gradle",
      "    CARGO_HOME    REG_SZ    %USERPROFILE%\\tools\\cargo", "    NPM_CONFIG_PREFIX    REG_SZ    D:\\npm", "",
    ].join("\r\n")) })!;
    const out = childStoreEnv(own, { home: HOME, runHome: RUN, exists: () => true, processEnv: PROC });
    expect(JSON.stringify(out)).not.toContain("dummytoken");
    expect(movedStoreSecrets(own, PROC)).toEqual(["D:\\gradle\\gradle.properties", `${HOME}\\tools\\cargo\\credentials`, `${HOME}\\tools\\cargo\\credentials.toml`, "D:\\npm\\etc\\npmrc"]);
    expect(movedStoreSecrets(null)).toEqual([]);
    // npm's per-user config and pip's, where the person moved them (absolute paths only).
    const moved = readPersonEnv("C:\\Windows", { query: (k) => (k.startsWith("HKLM") ? MACHINE : [
      "HKEY_CURRENT_USER\\Environment",
      "    NPM_CONFIG_USERCONFIG    REG_SZ    D:\\cfg\\.npmrc", "    PIP_CONFIG_FILE    REG_SZ    D:\\cfg\\pip.ini", "    NPM_CONFIG_GLOBALCONFIG    REG_SZ    relative\\npmrc", "",
    ].join("\r\n")) })!;
    expect(movedStoreSecrets(moved, PROC)).toEqual(["D:\\cfg\\.npmrc", "D:\\cfg\\pip.ini"]);
  });

  test("MAVEN_ARGS is left out for a path it can't carry; GOPROXY's file URL escapes and refuses its separators", () => {
    const spaced = "C:\\Users\\Mo Ss";
    const there = (p: string) => p.toLowerCase() === `${spaced}\\.m2\\repository`.toLowerCase();
    expect(childStoreEnv(env, { home: spaced, runHome: RUN, exists: there, processEnv: PROC }).MAVEN_ARGS).toBeUndefined();
    // Nor one with a character `mvn.cmd` would take for its own when it expands MAVEN_ARGS.
    for (const c of ["&", "|", "^", "<", ">"]) {
      const odd = `C:\\Users\\a${c}b`;
      expect(childStoreEnv(env, { home: odd, runHome: RUN, exists: (p) => p.toLowerCase() === `${odd}\\.m2\\repository`.toLowerCase(), processEnv: PROC }).MAVEN_ARGS).toBeUndefined();
    }
    expect(goFileProxy("C:\\Users\\Mo Ss\\go\\pkg\\mod\\cache\\download")).toBe("file:///C:/Users/Mo%20Ss/go/pkg/mod/cache/download");
    expect(goFileProxy("C:\\a,b\\x")).toBeUndefined();
    expect(goFileProxy("\\\\server\\share\\x")).toBeUndefined();
  });

  test("the child's environment carries them, and nothing else rides in under a store's name", () => {
    const e = winChildEnv({ profileRoot: RUN, temp: "C:\\t", systemRoot: "C:\\Windows", gitRoot: null, gitTemplate: "C:\\g",
      stores: { GOPROXY: "file:///C:/x,off", PATH: "C:\\evil", OPENAI_API_KEY: "dummy123" } });
    expect(e.GOPROXY).toBe("file:///C:/x,off");
    expect(e.PATH).not.toContain("evil");
    expect(e.OPENAI_API_KEY).toBeUndefined();
  });
});

describe("whether the person can change a credential file's permissions", () => {
  const run = async (answers: { opened: boolean; error: number }[]) => {
    let i = 0, slept = 0;
    const r = await canChangePermissions(() => answers[Math.min(i++, answers.length - 1)]!, { sleep: async () => { slept++; } });
    return { r, tries: i, slept };
  };
  test("only access denied is a no; a lock is tried again and, still busy, counts as changeable so the stamp decides", async () => {
    expect(await run([{ opened: true, error: 0 }])).toEqual({ r: true, tries: 1, slept: 0 });
    expect(await run([{ opened: false, error: 5 }])).toEqual({ r: false, tries: 1, slept: 0 });
    // A sharing violation that clears: changeable after a retry.
    expect(await run([{ opened: false, error: 32 }, { opened: true, error: 0 }])).toEqual({ r: true, tries: 2, slept: 1 });
    // One that clears into access denied: a no.
    expect(await run([{ opened: false, error: 33 }, { opened: false, error: 5 }])).toEqual({ r: false, tries: 2, slept: 1 });
    // Still busy after the retries: changeable (never "can't change", which would leave the file undenied).
    expect(await run([{ opened: false, error: 32 }])).toEqual({ r: true, tries: 4, slept: 3 });
    // Any other error (gone, a name Windows can't open) is no answer about the permissions.
    expect((await run([{ opened: false, error: 2 }])).r).toBe(true);
    expect((await run([{ opened: false, error: 123 }])).r).toBe(true);
  });

  test("only the launcher’s access denial changing this global npm file's read permissions counts", () => {
    const config = "C:\\npm\\prefix\\etc\\npmrc";
    const own = readPersonEnv("C:\\Windows", { query: (k) => k.startsWith("HKLM") ? MACHINE : [
      "HKEY_CURRENT_USER\\Environment", "    NPM_CONFIG_PREFIX    REG_SZ    C:\\npm\\prefix",
      "    NPM_CONFIG_USERCONFIG    REG_SZ    D:\\config\\.npmrc", "",
    ].join("\r\n") })!;
    expect(movedStoreFiles(own, PROC)).toEqual({ globalNpm: [config], other: ["D:\\config\\.npmrc"] });
    const p = "\\\\?\\" + config;
    const stderr = `srt-win: deny '${p}': recompose '${p}' (SbAceSet { grant: None, deny: Some(ReadDeny), deny_fdc: false, deny_delete: false }): recompose '${p}': SetNamedSecurityInfoW('${p}'): WIN32_ERROR=0x00000005\r\n`;
    const result = { code: 1, stderr, stdout: "" };
    expect(npmReadStampDenied(config, result)).toBe(true);
    expect(npmReadStampDenied("D:\\config\\.npmrc", result)).toBe(false);
    for (const other of [stderr.replace("ReadDeny", "WriteDeny"), stderr.replace("00000005", "00000020"),
      stderr.replace("SetNamedSecurityInfoW", "GetNamedSecurityInfoW"), stderr.replace(p, "C:\\other"), "Access denied"]) {
      expect(npmReadStampDenied(config, { ...result, stderr: other })).toBe(false);
    }
  });
});
