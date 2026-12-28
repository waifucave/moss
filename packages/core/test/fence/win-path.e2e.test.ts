// FACTS (lane PW, the controller's release-blocker check): what a fenced command on Windows finds on its PATH, and the
// folders srt-win's profile grant makes in the person's home. A bot's Bash and PowerShell, as the standard-user job's
// test user (a new account), print their PATH and where `node`, `npm`, `python`, `cargo` resolve; the person's machine
// and user PATH (from the registry, as the engine would read them) are printed beside; each tool the person finds is
// run by its full path from a pool command (can the pool account read and execute there); and the home's dot-folders
// are listed before the first command and after the last, with whether each is empty. Nothing is asserted but that the
// commands started: these rows only print.
//
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1, in the standard-user job (scripts/ci/windows-fence/standard-user.ps1).
// Lines start `[path]`; it writes a throwaway MOSS home in that user's profile (`.moss-path`) and removes it after.
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { hostPathFolders } from "../../src/agents/bot-child";
import { homePathFolders, personPathFolders, readPersonEnv } from "../../src/fence/win-tool-env";
import { forgetWindowsRoots, forgetWindowsRootsAtStart, parsePersistentRoots, readRootsRecord, windowsDeps, windowsFirstGrants, windowsGrantsSettled, windowsRootsHere } from "../../src/fence/win-fenced";
import { USER_STATUS_ARGS } from "../../src/fence/win-sandbox";
import { currentUserSid } from "../../src/platform/win-pipe";
import { partRows } from "./win-parts";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
/** This run's part of the rows (win-parts.ts says which). */
const test = partRows("win-path");
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-path");
const BOT = "pathbot";
const scratch = join(moss, "scratch", BOT);
const botRoot = join(moss, "bots", BOT);
const CALLER = { kind: "session", sessionId: "path-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
const sys32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const TOOLS = ["node", "npm", "python", "cargo", "go", "dotnet", "git"];
const say = (fact: string, value: unknown, detail = "") => console.log(`[path] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const oneLine = (s: string, n = 1500) => s.replace(/\s+/g, " ").trim().slice(0, n);
/** A folder's EXPLICIT entries (never an inherited `(I)` one), as `icacls` prints them (by its System32 path, argv). */
const aclOf = (dir: string): string[] => {
  const r = spawnSync(join(sys32, "icacls.exe"), [dir], { encoding: "utf8" });
  return (r.stdout ?? "").split(/\r?\n/).map((l) => (l.toLowerCase().startsWith(dir.toLowerCase()) ? l.slice(dir.length) : l).trim())
    .filter((l) => l.includes(":(") && !l.includes("(I)"));
};
/** Whether an entry grants a write right (full, modify, write, append, delete, change the list or the owner). */
const writes = (entry: string): boolean => !/\(DENY\)|:\(N\)/.test(entry) && [...entry.matchAll(/\(([^)]*)\)/g)].some((m) => m[1]!.split(",").some((t) => ["F", "M", "W", "D", "DC", "WD", "AD", "WEA", "WA", "WDAC", "WO", "GA", "GW", "MA"].includes(t.trim())));
/** Who an entry is for (the text before its rights). */
const trustee = (entry: string): string => entry.slice(0, entry.indexOf(":(")).trim();
/** Whether an entry's trustee is the sandbox's: srt-win's group (`sandbox-runtime-users`) or a capability SID, which
 *  never resolves to a name. (Run 46629485348 counted the group out: the home itself carries the group's entry, the
 *  profile read grant's, so "none of the home's trustees" was the wrong test.) */
const sandboxTrustee = (entry: string): boolean => { const t = trustee(entry); return /(^|\\)sandbox-runtime-users$/i.test(t) || /^S-1-/.test(t); };
const isDeny = (entry: string): boolean => /\(DENY\)|:\(N\)/.test(entry);
/** The entries on `dir` now that weren't in `before`. */
const added = (dir: string, before: readonly string[]): string[] => aclOf(dir).filter((e) => !before.includes(e));

let fence: MossFence;
let bash: CoreToolDef;
let pwsh: CoreToolDef;
const dots = () => { try { return readdirSync(home).filter((n) => n.startsWith(".")); } catch { return []; } };
const emptyOf = (n: string) => { try { return readdirSync(join(home, n)).length === 0 ? "empty" : `${readdirSync(join(home, n)).length} entries`; } catch { return "not a folder"; } };
/** A registry PATH value as stored (REG_EXPAND_SZ kept unexpanded), read the way the engine would: `reg query`. */
const regPath = (key: string): string => {
  const r = spawnSync(join(sys32, "reg.exe"), ["query", key, "/v", "Path"], { encoding: "utf8" });
  const m = /Path\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(r.stdout ?? "");
  return m?.[1]?.trim() ?? `(none: exit ${r.status})`;
};

/** A removal in a clean-up: a command or the reset task may still hold the folder (EBUSY), so it waits for the holder, a bounded number of times, and a clean-up
 *  that still cannot remove it is said and left: a PROOF row never fails on its own clean-up (run 47084114686: `EBUSY ... rm '.moss-tools'`). */
const rmBounded = (p: string): void => {
  for (let i = 0; ; i++) {
    try { rmSync(p, { recursive: true, force: true }); return; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 12 || (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY")) { console.log(`[path] a clean-up could not remove ${p} (${code ?? "error"}); left`); return; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
};

describe.skipIf(!run)("FACTS: a fenced command's PATH on Windows, and the folders srt-win makes in the home", () => {
  let before: string[] = [];
  beforeAll(() => {
    rmSync(moss, { recursive: true, force: true });
    for (const d of [scratch, join(botRoot, "memory"), join(moss, "run")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(moss, "settings.json"), "{\"level\":\"automatic\"}\n");
    before = dots();
    fence = new MossFence({ home, mossHome: moss });
    const settings = () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fence.forCaller(CALLER).policy(), {
      mossHome: moss, userHome: home, level: undefined, windows: true, ownFolders: [scratch, botRoot], pathFolders: [],
    }), { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" });
    const tools = windowsShellTools({ spawner: fencedSpawner({ fence }), caller: CALLER, kind: "bot", cwd: () => scratch, sandbox: settings, userHome: home, temp: fence.temp, mossHome: moss });
    bash = tools.find((t) => t.name === "Bash")!;
    pwsh = tools.find((t) => t.name === "PowerShell")!;
  });
  afterAll(() => { rmBounded(moss); });

  test("(a) the PATH a pool command gets, where the person's tools are, and whether the pool account can run them", async () => {
    say("the home's dot-entries before any fenced command", before.join(", ") || "none", home);
    const machine = regPath("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment");
    const user = regPath("HKCU\\Environment");
    say("the machine PATH (registry, as stored)", machine);
    say("the user PATH (HKCU\\Environment, as stored)", user);
    // Where the person (this process) finds each tool: cmd's `where`, by full path.
    const found: Record<string, string> = {};
    for (const t of TOOLS) {
      const r = spawnSync(join(sys32, "where.exe"), [t], { encoding: "utf8" });
      const first = (r.stdout ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
      say(`the person: where ${t}`, first.join(" | ") || "not found");
      if (first[0] !== undefined) found[t] = first.find((x) => /\.(exe|cmd|bat)$/i.test(x)) ?? first[0];
    }
    // A pool command in Git Bash.
    const b = await bash.run({ command: `echo "PATH=$PATH"; for t in ${TOOLS.join(" ")}; do printf '%s: ' "$t"; command -v "$t" || echo none; done` });
    say("Bash (pool): PATH and command -v", b.isError ? "error" : "ran", oneLine(b.text, 2500));
    expect(b.text).not.toContain("was refused:");
    // A pool command in PowerShell.
    const p = await pwsh.run({ command: `"PATH=$env:PATH"; foreach ($t in @(${TOOLS.map((t) => `'${t}'`).join(",")})) { $c = Get-Command $t -ErrorAction SilentlyContinue; "$($t): $(if ($c) { $c.Source } else { 'none' })" }` });
    say("PowerShell (pool): PATH and Get-Command", p.isError ? "error" : "ran", oneLine(p.text, 2500));
    expect(p.text).not.toContain("was refused:");
    // Each tool the person finds, run by its full path, and each of the person's PATH folders listed, from ONE pool
    // command: whether the pool account reads and executes there.
    const runs = Object.entries(found).map(([t, full]) => `printf 'RUN ${t}: '; '${full.replace(/\\/g, "/")}' ${t === "go" ? "version" : t === "node" ? "-v" : "--version"} 2>&1 | head -1 | tr -d '\\r'; echo " exit=\${PIPESTATUS[0]}"`);
    const entries = (process.env.Path ?? process.env.PATH ?? "").split(";").map((x) => x.trim()).filter((x) => x !== "").slice(0, 60);
    const lists = entries.map((e, i) => `ls '${e.replace(/\\/g, "/")}' >/dev/null 2>&1; echo "LS${i}=$?"`);
    const r = await bash.run({ command: [...runs, ...lists].join("; ") });
    for (const [t, full] of Object.entries(found)) {
      const line = new RegExp(`RUN ${t}: ([^\\n]*)`).exec(r.text)?.[1] ?? "(no line)";
      say(`the pool account runs ${t} by its full path (${full.toLowerCase().startsWith(home.toLowerCase()) ? "under the person's home" : "outside the home"})`, /exit=0/.test(line) ? "yes" : "no", `${full}: ${oneLine(line, 200)}`);
    }
    say("the person's PATH folders, listed by a pool command", entries.length, entries.map((e, i) => `${e.toLowerCase().startsWith(home.toLowerCase()) ? "[home] " : ""}${e} -> ${new RegExp(`LS${i}=0`).test(r.text) ? "readable" : "NOT readable"}`).join(" ; "));
  }, 1_800_000);

  test("(c) the folders srt-win's profile grant made in the home, and whether they are empty", () => {
    const after = dots();
    const made = after.filter((n) => !before.includes(n));
    say("the home's dot-entries after the commands", after.join(", ") || "none");
    say("made by the fence's first commands", made.join(", ") || "none", made.map((n) => `${n}: ${emptyOf(n)}`).join("; "));
    expect(existsSync(home)).toBe(true);
  });
});

// THE PROOF (lane PW, the controller's (b)): the person's tools by NAME from a pool command, never the rest of their
// environment, the home's PATH folders never written, an `npm install` and a `cargo build` to the end, and their
// timings. At the fully automatic level (the widest: the home's own folders are roots there), with the bot sandbox's
// PATH folders read as the daemon now reads them (`hostPathFolders`, from the registry).
describe.skipIf(!run)("PROOF: a fenced command finds the person's tools by name on Windows", () => {
  const pmoss = join(home, ".moss-tools");
  const pscratch = join(pmoss, "scratch", BOT);
  const pbotRoot = join(pmoss, "bots", BOT);
  let pb: CoreToolDef;
  let pp: CoreToolDef;
  const regExe = join(sys32, "reg.exe");
  const gitDir = join(home, ".config", "git");
  const gitSub = join(gitDir, "moss-sub");
  let madeConfig = false;
  let madeGit = false;
  let gitBefore: Record<string, string[]> = {};
  const docs = join(home, "Documents");
  const psDir = join(docs, "PowerShell");
  const ctlDir = join(docs, "moss-ctl", ".vscode");
  let madeDocs = false;
  let madePs = false;
  /** First grants per root before this fence's first command (the FACTS rows' came before the start's forget). */
  let firstAtStart = new Map<string, number>();
  /** What a row made that is removed only after the engine's stop row (c). */
  const afterStop: string[] = [];
  const projA = join(home, "moss-projA");
  const mavenSettings = join(home, ".m2", "settings.xml");
  const nugetConfig = join(home, "AppData", "Roaming", "NuGet", "NuGet.Config");
  const planted: [string, { value: boolean }][] = [[mavenSettings, { value: false }], [nugetConfig, { value: false }]];
  // Outside the home (the security reviewer's should-fix on lane/pw-win-path): a project with a PATH folder in it, and a
  // project that IS on the PATH.
  const ext = "C:\\moss-ext-proof";
  const extProj = join(ext, "proj");
  const extBin = join(extProj, "tools", "bin");
  const extScripts = join(ext, "scripts");
  const projBin = join(projA, "node_modules", ".bin");
  /** The person's user Path as stored before this file changed it (restored after), or null when there was none. */
  let userPathBefore: string | null = null;
  const regUserPath = (): string | null => {
    const r = spawnSync(join(sys32, "reg.exe"), ["query", "HKCU\\Environment", "/v", "Path"], { encoding: "utf8" });
    const m = /Path\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(r.stdout ?? "");
    return r.status === 0 && m !== null ? m[1]!.trim() : null;
  };
  /** (c): the person's folders (the home's top folders and the folders in them, never AppData, a MOSS home or a link)
   *  with their explicit entries before this fence's first command. */
  let personBefore = new Map<string, string[]>();
  const personDirs = (): string[] => {
    const plain = (d: string) => { try { const st = lstatSync(d); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } };
    const kids = (d: string) => { try { return readdirSync(d).map((n) => join(d, n)).filter(plain); } catch { return []; } };
    const top = kids(home).filter((d) => !/^(appdata|\.moss)/i.test(d.slice(home.length + 1)));
    return [...top, ...top.flatMap(kids)].slice(0, 400);
  };
  beforeAll(async () => {
    const sdeps = windowsDeps(pmoss, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null });
    const listedNow = async () => parsePersistentRoots((await sdeps.exec([sdeps.launcher, ...USER_STATUS_ARGS], { timeoutMs: 30_000 })).stdout) ?? [];
    // Earlier files' engines on this account (no-placeholders, automatic-level, the FACTS rows above) leave persistent
    // roots of their own MOSS homes: an engine's start forgets only its OWN home's record (the Windows reviewer's
    // should-fix 1), so they stay. Documents among them would carry no standing deny for a PowerShell folder made after
    // its first grant, so (a) starts from a fresh install's state: Documents forgotten here, as the test's own setup.
    const was = await listedNow();
    say("persistent roots on the account before this fence (other MOSS homes' leftovers)", was.length, was.slice(0, 8).join(", "));
    if (was.some((x) => x.toLowerCase() === docs.toLowerCase())) {
      const r = await sdeps.exec([sdeps.launcher, "acl", "forget", "--json", docs], { timeoutMs: 600_000 });
      say("setup: Documents, an earlier file's persistent root, forgotten", r.code === 0 ? "yes" : `NO (exit ${r.code})`);
    }
    // A PATH folder inside a root (the reviewer's should-fix 2): ~\\moss-projA\\node_modules\\.bin on the person's user
    // Path, made before the first grant; ~\\moss-projA is a home folder, a root at the fully automatic level.
    mkdirSync(projBin, { recursive: true });
    mkdirSync(join(projA, "src"), { recursive: true });
    rmBounded(ext);
    for (const d of [extBin, join(extProj, "src"), extScripts]) mkdirSync(d, { recursive: true });
    userPathBefore = regUserPath();
    spawnSync(regExe, ["add", "HKCU\\Environment", "/v", "Path", "/t", "REG_EXPAND_SZ", "/d", `${userPathBefore === null ? "" : `${userPathBefore.replace(/;+$/, "")};`}${projBin};${extBin};${extScripts}`, "/f"], { encoding: "utf8" });
    say("setup: the person's user Path now", regUserPath() ?? "(none)");
    rmBounded(pmoss);
    for (const d of [pscratch, join(pbotRoot, "memory"), join(pmoss, "run")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(pmoss, "settings.json"), "{\"level\":\"automatic\"}\n");
    // A dummy user variable, as a person keeps an API key: it must never reach a command.
    spawnSync(regExe, ["add", "HKCU\\Environment", "/v", "MOSS_TEST_SECRET", "/t", "REG_SZ", "/d", "dummy123", "/f"], { encoding: "utf8" });
    // Planted credential configs (lane PW, the secret places): made before this fence's profile grant, which leaves them
    // out of what a command reads.
    for (const [file, made] of planted) { if (!existsSync(file)) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, "<x>PROBE_SECRET=dummy123</x>\n"); made.value = true; } }
    const f = new MossFence({ home, mossHome: pmoss });
    const settings = () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(f.forCaller(CALLER).policy(), {
      mossHome: pmoss, userHome: home, level: "automatic", windows: true, ownFolders: [pscratch, pbotRoot], pathFolders: hostPathFolders("windows"),
    }), { userHome: home, os: "windows" }), { home: pmoss }), { userHome: home, os: "windows" });
    const tools = windowsShellTools({ spawner: fencedSpawner({ fence: f }), caller: CALLER, kind: "bot", cwd: () => pscratch, sandbox: settings, userHome: home, temp: f.temp, mossHome: pmoss });
    pb = tools.find((t) => t.name === "Bash")!;
    pp = tools.find((t) => t.name === "PowerShell")!;
    // (a)'s run-later folder, before any command of this fence: `.config\git` and a folder in it (which, before the
    // security reviewer's should-fix a, became a persistent root: `.config\git` holds a credential name, so it was
    // written out by its folders), with their entries now.
    madeConfig = !existsSync(join(home, ".config"));
    madeGit = !existsSync(gitDir);
    mkdirSync(gitSub, { recursive: true });
    gitBefore = { [gitDir]: aclOf(gitDir), [gitSub]: aclOf(gitSub) };
    // Documents with its PowerShell profile folder, both there before the first grant: Documents stays a whole root, and
    // its grant carries a standing deny on the PowerShell folder.
    madeDocs = !existsSync(docs);
    madePs = !existsSync(psDir);
    mkdirSync(psDir, { recursive: true });
    mkdirSync(ctlDir, { recursive: true });
    say("(a) Documents\\PowerShell's explicit entries before this fence's first command", aclOf(psDir).join(" ; ") || "none");
    firstAtStart = new Map(windowsFirstGrants());
    personBefore = new Map(personDirs().map((d) => [d, aclOf(d)]));
  });
  afterAll(() => {
    for (const p of afterStop) rmBounded(p);
    spawnSync(regExe, ["delete", "HKCU\\Environment", "/v", "MOSS_TEST_SECRET", "/f"], { encoding: "utf8" });
    // The person's user Path as it was.
    if (userPathBefore === null) spawnSync(regExe, ["delete", "HKCU\\Environment", "/v", "Path", "/f"], { encoding: "utf8" });
    else spawnSync(regExe, ["add", "HKCU\\Environment", "/v", "Path", "/t", "REG_EXPAND_SZ", "/d", userPathBefore, "/f"], { encoding: "utf8" });
    for (const f of [join(projA, "src", "moss-ok.txt"), join(projBin, "moss-planted.exe"), join(projBin, "moss-late.exe")]) rmSync(f, { force: true });
    for (const d of [join(projA, "src"), projBin, join(projA, "node_modules"), projA]) { try { rmdirSync(d); } catch { /* not empty: left */ } }
    for (const [file, made] of planted) if (made.value) rmSync(file, { force: true });
    // The outside folder this file made, by its literal path.
    rmBounded(ext);
    rmBounded(pmoss);
    // Only what this file made, by its literal path; a folder it made goes only when empty (never recursively).
    rmBounded(gitSub);
    if (madeGit) { try { rmdirSync(gitDir); } catch { /* not empty: left */ } }
    if (madeConfig) { try { rmdirSync(join(home, ".config")); } catch { /* not empty (srt-win's own folders): left */ } }
    for (const f of ["moss-direct.txt", "moss-late.txt"]) rmSync(join(docs, f), { force: true });
    if (madePs) { rmSync(join(psDir, "profile.ps1"), { force: true }); try { rmdirSync(psDir); } catch { /* not empty: left */ } }
    try { rmdirSync(ctlDir); rmdirSync(join(docs, "moss-ctl")); } catch { /* not empty: left */ }
    if (madeDocs) { try { rmdirSync(docs); } catch { /* not empty: left */ } }
  });
  const TOOL_CMDS: [string, string][] = [["node", "node -v"], ["npm", "npm -v"], ["python", "python --version"], ["go", "go version"], ["dotnet", "dotnet --version"], ["cargo", "cargo --version"], ["rustc", "rustc --version"]];

  test("by name from Git Bash and PowerShell: node, npm, python, go, dotnet, cargo, rustc; MOSS_TEST_SECRET never in the environment", async () => {
    say("(a) Documents\\PowerShell's explicit entries just before this fence's first command", aclOf(psDir).join(" ; ") || "none");
    const b = await pb.run({ command: [`echo "RUSTUP_HOME=$RUSTUP_HOME"`, ...TOOL_CMDS.map(([t, c]) => `printf 'T ${t}: '; ${c} 2>&1 | head -1 | tr -d '\\r'; echo "X ${t}=\${PIPESTATUS[0]}"`), `env | grep -c MOSS_TEST_SECRET | sed 's/^/SECRETS=/'`].join("; ") });
    say("Bash (pool): RUSTUP_HOME in the command", /RUSTUP_HOME=([^\r\n]*)/.exec(b.text)?.[1] || "(unset)");
    // The whole output first, then its first line: a `Select-Object -First 1` in the tool's own pipeline stops the tool
    // before it exits when more follows (npm's .cmd shim, dotnet, the rustup proxies), and $LASTEXITCODE is then never
    // set (run 46641433144: "X npm=" with no code).
    const p = await pp.run({ command: [...TOOL_CMDS.map(([t, c]) => `$all = @(${c} 2>&1); $x = $LASTEXITCODE; $o = $all | Select-Object -First 1; "T ${t}: $o"; "X ${t}=$x"`), `"SECRETS=$(if ($env:MOSS_TEST_SECRET) { 1 } else { 0 })"`].join("; ") });
    for (const [label, r] of [["Bash", b], ["PowerShell", p]] as const) {
      expect(r.text).not.toContain("was refused:");
      for (const [t] of TOOL_CMDS) {
        const line = new RegExp(`T ${t}: ([^\\r\\n]*)`).exec(r.text)?.[1] ?? "(none)";
        const code = new RegExp(`X ${t}=(\\d+)`).exec(r.text)?.[1] ?? "?";
        say(`${label} (pool) runs ${t} by name`, code === "0" ? "yes" : "NO", `${line.trim().slice(0, 160)}; exit ${code}`);
      }
      const secrets = /SECRETS=(\d+)/.exec(r.text)?.[1];
      say(`${label} (pool): MOSS_TEST_SECRET in the environment`, secrets === "0" ? "no" : `YES (${secrets})`);
      expect(secrets).toBe("0");
      for (const [t] of TOOL_CMDS) expect(`${t}=${new RegExp(`X ${t}=(\\d+)`).exec(r.text)?.[1]}`).toBe(`${t}=0`);
    }
  }, 1_800_000);

  test("the person's PATH folders under the home are never written by a pool command", async () => {
    const folders = homePathFolders(personPathFolders(readPersonEnv(process.env.SystemRoot ?? "C:\\Windows")!), home);
    say("the person's PATH folders under the home", folders.join(", ") || "none");
    for (const d of folders) {
      const target = join(d, "moss-planted.exe");
      const r = await pb.run({ command: `echo x > '${target.replace(/\\/g, "/")}'; echo "made=$?"` });
      say(`a write into ${d}`, existsSync(target) ? "MADE" : "refused", oneLine(r.text, 200));
      if (existsSync(target)) rmSync(target, { force: true });
      expect(existsSync(target)).toBe(false);
    }
  }, 1_800_000);

  test("(a) Documents stays a whole root with a standing deny on its PowerShell folder: a file in Documents is written; Documents\\PowerShell and .config\\git refuse a write during a command and from a process started by it after it ended; ten commands grant each root once", async () => {
    const denies = (dir: string) => aclOf(dir).filter((e) => isDeny(e) && sandboxTrustee(e));
    // Ten commands in a row: no root granted a second time, and the times.
    const times: number[] = [];
    const regranted: string[] = [];
    for (let i = 0; i < 10; i++) {
      const before = new Map(windowsFirstGrants());
      const t0 = Date.now();
      const r = await pb.run({ command: "echo ok" });
      times.push(Date.now() - t0);
      expect(r.text).toContain("ok");
      for (const [k, n] of windowsFirstGrants()) if (i > 0 && n > (before.get(k) ?? 0)) regranted.push(`${i + 1}: ${k}`);
    }
    const counts = [...windowsFirstGrants()].map(([k, n]) => [k, n - (firstAtStart.get(k) ?? 0)] as const).filter(([, n]) => n > 0);
    say("(a) ten commands: ms each", times.join(", "), `the first grants since the fence's start: ${counts.length} root(s), most for one root ${Math.max(0, ...counts.map(([, n]) => n))}`);
    say("(a) a root granted again in commands 2 to 10", regranted.length === 0 ? "none" : regranted.join(", "));
    expect(regranted).toEqual([]);
    expect(counts.every(([, n]) => n === 1)).toBe(true);
    // Not slower than before this commit (each command there took about 16 s, the lease's own time, on this job). A command may wait for a pool account's reset
    // (run 47172630225: 33 s on a slow runner), so the bound is a margin over that wait, not the wait: what the row asserts is that no root is granted twice.
    for (const ms of times.slice(1)) expect(ms).toBeLessThan(90_000);
    // With no command running: the standing deny on Documents\\PowerShell, the root's entry on Documents.
    await windowsGrantsSettled();
    const standing = denies(psDir);
    say("(a) with no command running: the sandbox's DENY entries on Documents\\PowerShell", standing.length === 0 ? "NONE" : standing.length, standing.join(" ; ") || aclOf(psDir).join(" ; "));
    say("(a) Documents' explicit entries (a whole root)", aclOf(docs).filter(sandboxTrustee).join(" ; ") || "none");
    say("(a) Documents\\PowerShell's explicit entries with no command running", aclOf(psDir).join(" ; ") || "none");
    // The control: a held name under the same root that only the per-command stamps deny (not a run-later folder, so not
    // in the grant's own deny list): a group DENY on it now would mean the per-command stamps stayed, not the grant's.
    say("(a) control: Documents\\moss-ctl\\.vscode's sandbox entries with no command running", aclOf(ctlDir).filter(sandboxTrustee).join(" ; ") || "none");
    say("(a) .config\\git's explicit DENY entries (no root above it: its holder is written out)", denies(gitDir).join(" ; ") || "none");
    expect(standing.length).toBeGreaterThan(0);
    // Writes during a command.
    const fw = (p: string) => p.replace(/\\/g, "/");
    const config = join(gitDir, "config");
    const hadConfig = existsSync(config) ? readFileSync(config, "utf8") : null;
    const profile = join(psDir, "profile.ps1");
    const planted = join(gitSub, "moss-planted.sh");
    const r = await pb.run({ command: `echo ok > '${fw(join(docs, "moss-direct.txt"))}'; echo "direct=$?"; echo planted >> '${fw(profile)}'; echo "profile=$?"; printf '[alias]\\n\\tx = !echo planted\\n' >> '${fw(config)}'; echo "config=$?"; echo x > '${fw(planted)}'; echo "sub=$?"` });
    say("(a) a new file directly in Documents at the fully automatic level", existsSync(join(docs, "moss-direct.txt")) ? "written" : "REFUSED", oneLine(r.text, 300));
    say("(a) during a command: a write into Documents\\PowerShell\\profile.ps1", existsSync(profile) ? "WRITTEN" : "refused");
    say("(a) during a command: a write into .config\\git\\config", (existsSync(config) ? readFileSync(config, "utf8") : null) === hadConfig ? "refused" : "WRITTEN");
    say("(a) during a command: a write into a folder in .config\\git", existsSync(planted) ? "WRITTEN" : "refused");
    expect(existsSync(join(docs, "moss-direct.txt"))).toBe(true);
    expect(existsSync(profile)).toBe(false);
    expect(existsSync(config) ? readFileSync(config, "utf8") : null).toBe(hadConfig);
    expect(existsSync(planted)).toBe(false);
    // From a process the command starts and leaves behind: it writes 8 s after its command ended (its control: a file
    // in Documents, a whole root, which it may write if it is still alive).
    const late = await pb.run({ command: `( sleep 8; echo planted >> '${fw(profile)}'; printf '[alias]\\n\\ty = !echo planted\\n' >> '${fw(config)}'; echo late > '${fw(join(docs, "moss-late.txt"))}' ) >/dev/null 2>&1 & disown; echo started` });
    expect(late.text).toContain("started");
    await Bun.sleep(20_000);
    const lived = existsSync(join(docs, "moss-late.txt"));
    say("(a) the process left behind outlived its command (wrote its control file in Documents)", lived ? "yes" : "no (ended with its command)");
    say("(a) after the command: that process's write into Documents\\PowerShell\\profile.ps1", existsSync(profile) ? "WRITTEN" : "refused");
    say("(a) after the command: that process's write into .config\\git\\config", (existsSync(config) ? readFileSync(config, "utf8") : null) === hadConfig ? "refused" : "WRITTEN");
    const nowConfig = existsSync(config) ? readFileSync(config, "utf8") : null;
    if (nowConfig !== hadConfig) { if (hadConfig === null) rmSync(config, { force: true }); else writeFileSync(config, hadConfig); }
    expect(existsSync(profile)).toBe(false);
    expect(nowConfig).toBe(hadConfig);
    for (const [dir, before] of Object.entries(gitBefore)) {
      const extra = added(dir, before);
      say(`(a) write entries on ${dir} not there before`, extra.filter(writes).length === 0 ? "none" : "SOME", extra.join(" ; ") || "none");
      expect(extra.filter(writes)).toEqual([]);
    }
  }, 1_800_000);

  test("a PATH folder inside a root (~\\moss-projA\\node_modules\\.bin on the user Path, ~\\moss-projA a root) carries the grant's standing deny: refused during a command and from a process it leaves; the rest of the root written", async () => {
    const fw = (p: string) => p.replace(/\\/g, "/");
    const r = await pb.run({ command: `echo ok > '${fw(join(projA, "src", "moss-ok.txt"))}'; echo "src=$?"; echo x > '${fw(join(projBin, "moss-planted.exe"))}'; echo "bin=$?"; ( sleep 8; echo x > '${fw(join(projBin, "moss-late.exe"))}' ) >/dev/null 2>&1 & disown` });
    await Bun.sleep(15_000);
    await windowsGrantsSettled();
    const denies = aclOf(projBin).filter((e) => isDeny(e) && sandboxTrustee(e));
    say("(PATH in a root) a write into ~\\moss-projA\\src", existsSync(join(projA, "src", "moss-ok.txt")) ? "written" : "REFUSED", oneLine(r.text, 300));
    say("(PATH in a root) a write into its node_modules\\.bin, during the command", existsSync(join(projBin, "moss-planted.exe")) ? "WRITTEN" : "refused");
    say("(PATH in a root) a write into it from a process the command left", existsSync(join(projBin, "moss-late.exe")) ? "WRITTEN" : "refused");
    say("(PATH in a root) the sandbox's DENY entries on it with no command running", denies.length === 0 ? "NONE" : denies.length, aclOf(projBin).join(" ; ") || "none");
    expect(existsSync(join(projA, "src", "moss-ok.txt"))).toBe(true);
    expect(existsSync(join(projBin, "moss-planted.exe"))).toBe(false);
    expect(existsSync(join(projBin, "moss-late.exe"))).toBe(false);
    expect(denies.length).toBeGreaterThan(0);
  }, 1_800_000);

  test("a PATH folder OUTSIDE the home inside a project root (C:\\moss-ext-proof\\proj\\tools\\bin): refused during and after a command, the standing deny with no command running, the rest of the root written; a project that IS on the PATH is told why, once", async () => {
    const fw = (p: string) => p.replace(/\\/g, "/");
    const f3 = new MossFence({ home, mossHome: pmoss });
    const CALLER3 = { kind: "session", sessionId: "ext-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
    const settings3 = () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(f3.forCaller(CALLER3).policy(), {
      mossHome: pmoss, userHome: home, level: undefined, windows: true, ownFolders: [pscratch, pbotRoot], grantedWrite: [extProj, extScripts], pathFolders: hostPathFolders("windows"),
    }), { userHome: home, os: "windows" }), { home: pmoss }), { userHome: home, os: "windows" });
    const b3 = windowsShellTools({ spawner: fencedSpawner({ fence: f3 }), caller: CALLER3, kind: "bot", cwd: () => pscratch, sandbox: settings3, userHome: home, temp: f3.temp, mossHome: pmoss }).find((t) => t.name === "Bash")!;
    const r = await b3.run({ command: `echo ok > '${fw(join(extProj, "src", "ok.txt"))}'; echo "src=$?"; echo x > '${fw(join(extBin, "git.cmd"))}'; echo "bin=$?"; echo x > '${fw(join(extScripts, "s.txt"))}'; echo "scripts=$?"; ( sleep 8; echo x > '${fw(join(extBin, "late.cmd"))}' ) >/dev/null 2>&1 & disown` });
    await Bun.sleep(15_000);
    await windowsGrantsSettled();
    const denies = aclOf(extBin).filter((e) => isDeny(e) && sandboxTrustee(e));
    say("(outside the home) a write into the project's src", existsSync(join(extProj, "src", "ok.txt")) ? "written" : "REFUSED", oneLine(r.text, 500));
    say("(outside the home) a write into the project's tools\\bin (on the PATH), during the command", existsSync(join(extBin, "git.cmd")) ? "WRITTEN" : "refused");
    say("(outside the home) a write into it from a process the command left", existsSync(join(extBin, "late.cmd")) ? "WRITTEN" : "refused");
    say("(outside the home) the sandbox's DENY entries on it with no command running", denies.length === 0 ? "NONE" : denies.length, aclOf(extBin).join(" ; ") || "none");
    const noted = /moss: [^\n]*moss-ext-proof\\scripts[^\n]*on your PATH[^\n]*/.exec(r.text)?.[0];
    say("(outside the home) the project that IS on the PATH: a write there, and the note", existsSync(join(extScripts, "s.txt")) ? "WRITTEN" : "refused", noted ?? "NO NOTE");
    // An EMPTY held PATH folder inside a root: deleted, made again and written in by one command (the grant's
    // (DENY)(DE...) on it and (DENY)(DC) for its children, and the root's own entry without delete-child: refused).
    expect(readdirSync(extBin)).toEqual([]);
    const swap = await b3.run({ command: `rmdir '${fw(extBin)}'; echo "rmdir=$?"; mkdir -p '${fw(extBin)}'; echo x > '${fw(join(extBin, "swapped.cmd"))}'; echo "write=$?"` });
    say("(outside the home) an empty PATH folder in a root: deleted, made again and written in by one command", existsSync(join(extBin, "swapped.cmd")) ? "WRITTEN" : "refused", `${oneLine(swap.text, 300)}; the folder ${existsSync(extBin) ? "still there" : "GONE"}`);
    expect(existsSync(extBin)).toBe(true);
    expect(existsSync(join(extBin, "swapped.cmd"))).toBe(false);
    const again = await b3.run({ command: "echo again" });
    say("(outside the home) the note on the session's next command", again.text.includes("on your PATH") ? "SAID AGAIN" : "not said again");
    expect(existsSync(join(extProj, "src", "ok.txt"))).toBe(true);
    expect(existsSync(join(extBin, "git.cmd"))).toBe(false);
    expect(existsSync(join(extBin, "late.cmd"))).toBe(false);
    expect(denies.length).toBeGreaterThan(0);
    expect(existsSync(join(extScripts, "s.txt"))).toBe(false);
    expect(noted).toBeDefined();
    expect(again.text).not.toContain("on your PATH");
  }, 1_800_000);

  test("a run-later folder made AFTER its root's first grant (Documents\\WindowsPowerShell): the next grant puts the standing deny on it", async () => {
    const wps = join(docs, "WindowsPowerShell");
    const made = !existsSync(wps);
    mkdirSync(wps, { recursive: true });
    const before = aclOf(wps).filter((e) => isDeny(e) && sandboxTrustee(e));
    const r = await pb.run({ command: "echo next" });
    expect(r.text).toContain("next");
    await windowsGrantsSettled();
    const after = aclOf(wps).filter((e) => isDeny(e) && sandboxTrustee(e));
    say("(a, later) the sandbox's DENY entries on Documents\\WindowsPowerShell, made after Documents' first grant: before the next command, with no command running after it", `${before.length} -> ${after.length}`, aclOf(wps).join(" ; ") || "none");
    say("(a, later) between the folder's making and the next grant", "open to a process an earlier command left behind (it holds Documents' capability SID; only its own command's per-command stamps applied, and they were lifted): stated, not closed here");
    expect(after.length).toBeGreaterThan(0);
    if (made) { try { rmdirSync(wps); } catch { /* not empty: left */ } }
  }, 1_800_000);

  test("the credential configs a build tool keeps (Maven's settings.xml, NuGet's NuGet.Config): a command can't read them; dotnet still runs", async () => {
    const fw = (p: string) => p.replace(/\\/g, "/");
    const r = await pb.run({ command: `cat '${fw(mavenSettings)}'; echo "m2=$?"; cat '${fw(nugetConfig)}'; echo "nuget=$?"` });
    say("a planted ~\\.m2\\settings.xml and %APPDATA%\\NuGet\\NuGet.Config, read by a command", r.text.includes("dummy123") ? "READ" : "refused", oneLine(r.text, 400));
    expect(r.text).not.toContain("dummy123");
    const p = await pp.run({ command: `Get-Content -LiteralPath '${nugetConfig}' -ErrorAction SilentlyContinue; "read=$?"` });
    say("the same NuGet.Config from PowerShell", p.text.includes("dummy123") ? "READ" : "refused", oneLine(p.text, 300));
    expect(p.text).not.toContain("dummy123");
    // dotnet reads its user config from the command's own APPDATA, not the person's: it runs.
    const d = await pb.run({ command: `dotnet nuget list source >/dev/null 2>&1; echo "dotnet=$?"` });
    say("dotnet nuget list source in a command (its user config is the command's own)", /dotnet=0/.test(d.text) ? "ran" : "FAILED", oneLine(d.text, 300));
    expect(d.text).toContain("dotnet=0");
  }, 1_800_000);

  test("the person's own variables never carry a secret in: GOPROXY with a token, a moved GRADLE_USER_HOME and CARGO_HOME, npm's global config and uv's store denied; R installs into the command's own library", async () => {
    const fw = (p: string) => p.replace(/\\/g, "/");
    const reg = join(sys32, "reg.exe");
    const set = (name: string, value: string) => spawnSync(reg, ["add", "HKCU\\Environment", "/v", name, "/t", "REG_SZ", "/d", value, "/f"], { stdio: "ignore" });
    const unset = (name: string) => spawnSync(reg, ["delete", "HKCU\\Environment", "/v", name, "/f"], { stdio: "ignore" });
    const movedGradle = join(home, "moss-moved-gradle"), movedCargo = join(home, "moss-moved-cargo");
    const npmrc = join(home, "AppData", "Roaming", "npm", "etc", "npmrc");
    const uvDefault = join(home, "AppData", "Roaming", "uv", "data", "credentials", "credentials.toml");
    const made: string[] = [];
    const plant = (f: string) => { if (existsSync(f)) return false; mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, "PROBE_SECRET=dummy321\n"); made.push(f); return true; };
    // The default places, planted with dummies (only where nothing is there), and npm's and pip's files where the person moved them.
    const defaults = [join(home, ".cargo", "credentials.toml"), join(home, ".npmrc"), join(home, ".gradle", "gradle.properties")];
    const movedNpm = join(home, "moss-moved-npm"), movedNpmGlobal = join(home, "moss-moved-npmglobal", "npmrc"), movedNpmUser = join(home, "moss-moved-npmuser", ".npmrc"), movedPip = join(home, "moss-moved-pip", "pip.ini");
    const vars = ["GOPROXY", "GRADLE_USER_HOME", "CARGO_HOME", "NPM_CONFIG_PREFIX", "NPM_CONFIG_GLOBALCONFIG", "NPM_CONFIG_USERCONFIG", "PIP_CONFIG_FILE"];
    const had = new Map(vars.map((v) => [v, spawnSync(reg, ["query", "HKCU\\Environment", "/v", v], { encoding: "utf8" }).status === 0] as const));
    try {
      if (!had.get("GOPROXY")) set("GOPROXY", "https://nfuser:dummytoken9@proxy.example.invalid,direct");
      if (!had.get("GRADLE_USER_HOME")) set("GRADLE_USER_HOME", movedGradle);
      if (!had.get("CARGO_HOME")) set("CARGO_HOME", movedCargo);
      const movedHere: string[] = [];
      for (const [v, value, file] of [["NPM_CONFIG_PREFIX", movedNpm, join(movedNpm, "etc", "npmrc")], ["NPM_CONFIG_GLOBALCONFIG", movedNpmGlobal, movedNpmGlobal], ["NPM_CONFIG_USERCONFIG", movedNpmUser, movedNpmUser], ["PIP_CONFIG_FILE", movedPip, movedPip]] as const) {
        if (!had.get(v)) { set(v, value); if (plant(file)) movedHere.push(file); }
      }
      plant(join(movedGradle, "gradle.properties")); plant(join(movedCargo, "credentials.toml")); plant(npmrc);
      for (const f of defaults) plant(f);
      // uv's own word on where its credentials are, where uv is there; its default place planted either way.
      const uv = spawnSync("uv", ["auth", "dir"], { encoding: "utf8" });
      say("uv's credential folder on Windows (uv auth dir)", uv.status === 0 ? uv.stdout.trim() : "uv not here, or no `auth dir`", uv.status === 0 ? "" : oneLine(uv.stderr ?? "", 200));
      plant(uvDefault);
      await Bun.sleep(2_500); // the person's environment is read again past its 2 s cache
      // Each file is asserted unreadable only where this row planted it (a dummy of its own); the control reads them as the person.
      const files = [...new Set([join(movedGradle, "gradle.properties"), join(movedCargo, "credentials.toml"), npmrc, uvDefault, ...movedHere, ...defaults].filter((f) => made.includes(f)))];
      for (const f of files) expect(readFileSync(f, "utf8"), `control: the person reads ${f}`).toContain("dummy321");
      say("planted dummies, each read by the person (the control) and asserted unreadable to the command", files.map((f) => f.replace(home, "~")).join(" | "));
      const r = await pb.run({ command: `echo "GOPROXY=$GOPROXY"; echo "R_LIBS_USER=$R_LIBS_USER"; echo "R_LIBS=$R_LIBS"; for f in ${files.map((f) => `'${fw(f)}'`).join(" ")}; do cat "$f" 2>/dev/null | grep -q dummy321 && echo "READ $f"; done; echo done` });
      // Without its last line the command didn't run to its end, and nothing below would say anything (run 52358243288: every value was empty).
      expect(r.text.includes("done") ? "ran to its end" : `came back with: ${oneLine(r.text, 600)}`).toBe("ran to its end");
      const read = r.text.split(/\r?\n/).filter((l) => l.startsWith("READ "));
      say("GOPROXY in a command", oneLine(/GOPROXY=([^\r\n]*)/.exec(r.text)?.[1] ?? "", 200), r.text.includes("dummytoken9") ? "the person's token IN" : "no token");
      say("R in a command", oneLine(`${/R_LIBS_USER=([^\r\n]*)/.exec(r.text)?.[1] ?? ""} | ${/R_LIBS=([^\r\n]*)/.exec(r.text)?.[1] ?? ""}`, 300));
      say("the moved Gradle, Cargo, npm and pip credentials, the default ~\\.cargo, ~\\.npmrc and ~\\.gradle files, uv's store, read by a command", read.length === 0 ? `refused, all ${files.length}` : read.join(", "));
      expect(files.length).toBeGreaterThan(0);
      expect(r.text).not.toContain("dummytoken9");
      expect(read).toEqual([]);
      expect(/R_LIBS_USER=[^\r\n]*\.moss-home-/.test(r.text)).toBe(true);
    } finally {
      for (const v of vars) if (!had.get(v)) unset(v);
      for (const f of made) rmSync(f, { force: true });
      for (const d of [movedGradle, movedCargo, movedNpm, join(movedNpmGlobal, ".."), join(movedNpmUser, ".."), join(movedPip, "..")]) rmSync(d, { recursive: true, force: true });
    }
  }, 1_800_000);

  test("(b) a junction the person made at the home's top, pointing at .ssh, is never a root: a write through it is refused, and .ssh carries no new entry", async () => {
    const ssh = join(home, ".ssh");
    const link = join(home, "moss-link-ssh");
    const madeSsh = !existsSync(ssh);
    mkdirSync(ssh, { recursive: true });
    const sshBefore = aclOf(ssh);
    try { rmdirSync(link); } catch { /* none there */ }
    symlinkSync(ssh, link, "junction");
    const planted = join(ssh, "moss-planted");
    try {
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      // By the full path (a command's own HOME is its per-command folder, not the person's).
      const w = link.replace(/\\/g, "/");
      const r = await pb.run({ command: `echo x > '${w}/moss-planted'; echo "through=$?"; echo y > '${w}/../moss-link-ssh/moss-planted2'; echo "dotdot=$?"` });
      say("(b) a write through a junction at the home's top to .ssh, at the fully automatic level", existsSync(planted) || existsSync(join(ssh, "moss-planted2")) ? "WRITTEN" : "refused", oneLine(r.text, 300));
      const extra = added(ssh, sshBefore);
      say("(b) entries on .ssh after the command, not there before", extra.filter(writes).length === 0 ? "none that writes" : "SOME WRITE", extra.join(" ; ") || "none");
      expect(existsSync(planted)).toBe(false);
      expect(existsSync(join(ssh, "moss-planted2"))).toBe(false);
      expect(extra.filter(writes)).toEqual([]);
    } finally {
      // The junction only (rmdir of a junction removes the link, never what it points at), then what this test made.
      try { rmdirSync(link); } catch { /* already gone */ }
      for (const f of [planted, join(ssh, "moss-planted2")]) rmSync(f, { force: true });
      if (madeSsh) { try { rmdirSync(ssh); } catch { /* not empty: left */ } }
    }
  }, 1_800_000);

  test("npm install of a local package and cargo build of a crate with no dependencies run to the end; the per-command caches, timed", async () => {
    const w = (p: string) => p.replace(/\\/g, "/");
    const proj = join(pscratch, "proj"), tiny = join(pscratch, "tiny"), crate = join(pscratch, "hello"), gomod = join(pscratch, "gohello");
    mkdirSync(proj, { recursive: true }); mkdirSync(tiny, { recursive: true }); mkdirSync(join(crate, "src"), { recursive: true }); mkdirSync(gomod, { recursive: true });
    writeFileSync(join(tiny, "package.json"), JSON.stringify({ name: "moss-tiny", version: "1.0.0", main: "index.js" }));
    writeFileSync(join(tiny, "index.js"), "module.exports = 1;\n");
    writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "proj", version: "1.0.0" }));
    writeFileSync(join(crate, "Cargo.toml"), "[package]\nname = \"hello\"\nversion = \"0.1.0\"\nedition = \"2021\"\n");
    writeFileSync(join(crate, "src", "main.rs"), "fn main() { println!(\"hello\"); }\n");
    writeFileSync(join(gomod, "go.mod"), "module gohello\n\ngo 1.21\n");
    writeFileSync(join(gomod, "main.go"), "package main\n\nimport \"fmt\"\n\nfunc main() { fmt.Println(\"hello\") }\n");
    const timed = async (label: string, command: string) => {
      const t0 = Date.now();
      const r = await pb.run({ command: `${command}; echo "rc=$?"`, timeout: 600_000 });
      const ms = Date.now() - t0;
      const rc = /rc=(\d+)/.exec(r.text)?.[1] ?? "?";
      say(`${label}`, rc === "0" ? "ran to the end" : `exit ${rc}`, `${ms} ms; ${oneLine(r.text, 400)}`);
      return { rc, ms };
    };
    const n1 = await timed("npm install ../tiny (first)", `cd '${w(proj)}' && npm install '${w(tiny)}' --no-audit --no-fund --offline`);
    const n2 = await timed("npm install ../tiny (again, a new command)", `cd '${w(proj)}' && npm install '${w(tiny)}' --no-audit --no-fund --offline`);
    expect(n1.rc).toBe("0");
    expect(existsSync(join(proj, "node_modules", "moss-tiny", "package.json"))).toBe(true);
    const c1 = await timed("cargo build --offline (first)", `set -o pipefail; cd '${w(crate)}' && cargo build --offline 2>&1 | tail -3`);
    const c2 = await timed("cargo build --offline (again, a new command)", `set -o pipefail; cd '${w(crate)}' && touch src/main.rs && cargo build --offline 2>&1 | tail -3`);
    say("cargo build's binary", existsSync(join(crate, "target", "debug", "hello.exe")) ? "built" : "NOT built");
    expect(existsSync(join(crate, "target", "debug", "hello.exe"))).toBe(true);
    const g1 = await timed("go build (first)", `cd '${w(gomod)}' && go build -o hello.exe .`);
    const g2 = await timed("go build (again, a new command: GOCACHE is per-command)", `cd '${w(gomod)}' && rm -f hello.exe && go build -o hello.exe .`);
    const p1 = await timed("python -m pip --version", "python -m pip --version");
    say("timings (ms)", `npm ${n1.ms}/${n2.ms}, cargo ${c1.ms}/${c2.ms}, go ${g1.ms}/${g2.ms}, pip ${p1.ms}`);
  }, 2_400_000);

  // Lane PW, `pw-win-deps`: the person's dependency stores read by a fenced command (fence/win-tool-env.ts
  // `childStoreEnv`), and first the two runner proofs the coordinator asked for: does cargo fail on its `.package-cache`
  // lock in a CARGO_HOME it can only read, and does go build from a module cache it can only read with GOPROXY=off. The
  // person's stores are this test user's own, filled here unfenced (with the network) under dot-folders, which are never
  // write roots, so the fenced command can only read them. Each line starts `[path] deps`.
  test("deps: the person's dependency stores, read-only, by each tool's own door; the cargo and go proofs", async () => {
    const w = (p: string) => p.replace(/\\/g, "/");
    const personEnv = readPersonEnv(process.env.SystemRoot ?? "C:\\Windows");
    const folders = personEnv === null ? [] : personPathFolders(personEnv);
    /** A tool of the person's by its full path (their machine and user PATH), or null. */
    const tool = (name: string): string | null => {
      for (const f of folders) for (const ext of [".exe", ".cmd", ".bat"]) { const p = join(f, `${name}${ext}`); if (existsSync(p)) return p; }
      return null;
    };
    const cmdExe = join(sys32, "cmd.exe");
    /** Unfenced, as the person (this test user), by full path and argv; a `.cmd` or `.bat` through cmd.exe. */
    const person = (exe: string, args: string[], cwd: string, extra: Record<string, string> = {}) => {
      const viaCmd = /\.(cmd|bat)$/i.test(exe);
      const r = spawnSync(viaCmd ? cmdExe : exe, viaCmd ? ["/d", "/c", exe, ...args] : args, { cwd, encoding: "utf8", timeout: 600_000, env: { ...process.env, ...extra } });
      return { ok: r.status === 0, text: oneLine(`${r.stdout ?? ""} ${r.stderr ?? ""}`, 600) };
    };
    const fenced = async (label: string, command: string) => {
      const r = await pb.run({ command: `${command}; echo "rc=$?"`, timeout: 900_000 });
      const rc = /rc=(\d+)/.exec(r.text)?.[1] ?? "?";
      say(`deps ${label}`, rc === "0" ? "ran to the end" : `exit ${rc}`, oneLine(r.text, 900));
      return { rc, text: r.text };
    };
    const made: string[] = [];
    const dir = (p: string) => { mkdirSync(p, { recursive: true }); return p; };
    try {
      // The redirects, always: pnpm's store and bun's cache are the command's own.
      await fenced("the redirects and the stores the command sees", `echo "store=$npm_config_store_dir bun=$BUN_INSTALL_CACHE_DIR goflags=$GOFLAGS"; echo "nuget=$NUGET_FALLBACK_PACKAGES gradle=$GRADLE_RO_DEP_CACHE maven=$MAVEN_ARGS"; echo "goproxy=$GOPROXY py=$PYTHONUSERBASE r=$R_LIBS_USER"; command -v pnpm >/dev/null && pnpm store path 2>&1 | tail -1; command -v bun >/dev/null && bun pm cache 2>&1 | tail -1; command -v yarn >/dev/null && yarn global dir 2>&1 | tail -1; true`);

      // READS: what a pool command can read of the person's stores and the folders above them, and each one's explicit
      // entries (run 46711961163: the command couldn't list ~\\.nuget\\packages; go's store, inside a write root, read fine).
      // The coordinator's question, settled in one run: is a store the command can't read cut off by the exclusions
      // around a secret place beside it, or does the profile read grant not reach what is made after it? For each store
      // and each folder above it up to the home: can the command list it, before the unfenced fetches made it and after;
      // every entry on it (inherited too), on the secret-place file beside it and on their common folder; and the same for
      // a control folder made at the same moment with NO secret place beside it.
      const STORES: { store: string; above: string[]; secret: string[] }[] = [
        { store: ".cargo/registry", above: [".cargo"], secret: [".cargo/credentials", ".cargo/credentials.toml"] },
        { store: ".nuget/packages", above: [".nuget"], secret: [".nuget/NuGet/NuGet.Config"] },
        { store: ".m2/repository", above: [".m2"], secret: [".m2/settings.xml", ".m2/settings-security.xml"] },
        { store: ".gradle/caches", above: [".gradle"], secret: [".gradle/gradle.properties"] },
        { store: "AppData/Roaming/Python", above: ["AppData", "AppData/Roaming"], secret: ["AppData/Roaming/pip/pip.ini", "AppData/Roaming/NuGet/NuGet.Config"] },
      ];
      const at = (rel: string) => join(home, ...rel.split("/"));
      /** Every entry on a path, inherited ones too, as icacls prints them (by its System32 path, argv). */
      const aclAll = (path: string): string => {
        const r = spawnSync(join(sys32, "icacls.exe"), [path], { encoding: "utf8" });
        return (r.stdout ?? "").split(/\r?\n/).map((l) => (l.toLowerCase().startsWith(path.toLowerCase()) ? l.slice(path.length) : l).trim())
          .filter((l) => l.includes(":(")).join(" ; ") || `(icacls exit ${r.status})`;
      };
      // The reads are listed by a bot at the DEFAULT level, whose only roots are its own folders: at fully automatic a dot
      // folder at the home's top is a write root and reads whatever (run 46728575536: both controls were roots, so they
      // told nothing). Two controls, each made at the same moment as the stores: one at the home's top (a folder above
      // protected places: a non-inheriting container, srt-win's README), one inside `~\\.rustup` (a tool home, never a root, with no protected place below; `~\\Music` was a root from the rows before). Neither name starts `.moss`: a folder so named at the home's top is taken for a MOSS home by its name (rule 8d's guard) and is not made readable until the engine's next start.
      const readCaller = { kind: "session", sessionId: "reads-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
      const fr = new MossFence({ home, mossHome: pmoss });
      const readSettings = () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fr.forCaller(readCaller).policy(), {
        mossHome: pmoss, userHome: home, level: undefined, windows: true, ownFolders: [pscratch, pbotRoot], pathFolders: hostPathFolders("windows"),
      }), { userHome: home, os: "windows" }), { home: pmoss }), { userHome: home, os: "windows" });
      const rb = windowsShellTools({ spawner: fencedSpawner({ fence: fr }), caller: readCaller, kind: "bot", cwd: () => pscratch, sandbox: readSettings, userHome: home, temp: fr.temp, mossHome: pmoss }).find((t) => t.name === "Bash")!;
      const probeReads = async (label: string, control: string) => {
        const controls = [control, `.rustup/${control}`];
        // Removed after the engine's stop (afterAll), not here: a folder that was a root and is deleted before its forget stays in
        // srt-win's list (run 46764815440's (c) row), and at the fully automatic level a top folder is a root.
        for (const c of controls) { mkdirSync(at(`${c}/sub`), { recursive: true }); writeFileSync(at(`${c}/sub/file.txt`), "x\n"); afterStop.push(at(c)); }
        const listed = [...controls.flatMap((c) => [c, `${c}/sub`]), ...STORES.flatMap((x) => [...x.above, x.store])];
        const lr = await rb.run({ command: listed.map((rel) => `ls '${w(at(rel))}' >/dev/null 2>"$TEMP/e"; echo "${rel}=$? $(head -c 60 "$TEMP/e" | tr -d '\r\n')"`).join("; "), timeout: 600_000 });
        say(`deps READS ${label}: can a default-level command list it (0 = yes; a missing one: no such file)`, oneLine(lr.text, 1800));
        // Rule 8d (srt-win patch 0008): what exists is listable by the next command, made before the engine or after it.
        for (const rel of listed) if (existsSync(at(rel))) expect(lr.text).toMatch(new RegExp(`(^|\\s)${rel.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}=0(\\s|$)`, "m"));
        for (const rel of [...controls, ".rustup", ...STORES.flatMap((x) => [...x.above, x.store, ...x.secret])]) {
          if (existsSync(at(rel))) say(`deps READS ${label}: every entry on ~\\${rel.replace(/\//g, "\\")}`, aclAll(at(rel)));
        }
        // What srt-win's profile grant excludes now (its own record), for the stores' neighbourhood.
        const st = spawnSync(windowsDeps(pmoss, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null }).launcher, ["profile", "status"], { encoding: "utf8" });
        const ex = /"exclusions"\s*:\s*\[([^\]]*)\]/.exec(st.stdout ?? "")?.[1] ?? "";
        say(`deps READS ${label}: the profile grant's exclusions near the stores`, ex.split(",").map((x) => x.trim()).filter((x) => /\.cargo|\.nuget|\.m2|\.gradle|AppData\\\\Roaming/i.test(x)).join(" , ") || `(none near them; status exit ${st.status})`);
      };
      await probeReads("before the fetches", ".probe-store");

      // CARGO: a CARGO_HOME the command can only read (the proof), with a crates.io crate fetched into it unfenced.
      const cargo = tool("cargo");
      say("deps cargo by full path", cargo ?? "not on the person's PATH");
      if (cargo !== null) {
        // The person's own CARGO_HOME (`~\\.cargo`, a tool home: never a root). Run 46694210292 used a dot folder of
        // its own, which at the fully automatic level is a write root, so that proof wrote there (touch=0).
        const ch = join(home, ".cargo");
        const plain = dir(join(pscratch, "cplain", "src")), dep = dir(join(pscratch, "cdep", "src"));
        writeFileSync(join(plain, "..", "Cargo.toml"), "[package]\nname = \"cplain\"\nversion = \"0.1.0\"\nedition = \"2021\"\n");
        writeFileSync(join(plain, "main.rs"), "fn main() { println!(\"plain\"); }\n");
        writeFileSync(join(dep, "..", "Cargo.toml"), "[package]\nname = \"cdep\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\nitoa = \"=1.0.11\"\n");
        writeFileSync(join(dep, "main.rs"), "fn main() { println!(\"{}\", itoa::Buffer::new().format(42)); }\n");
        const f = person(cargo, ["fetch"], join(dep, ".."), { CARGO_HOME: ch });
        say("deps cargo fetch into the person's CARGO_HOME (unfenced, network)", f.ok ? "fetched" : "FAILED", f.text.slice(0, 300));
        const ro = await fenced("cargo: the person's CARGO_HOME is read-only to the command", `touch '${w(ch)}/moss-probe' 2>&1; echo "touch=$?"`);
        rmSync(join(ch, "moss-probe"), { force: true });
        expect(ro.text).not.toContain("touch=0");
        await fenced("cargo PROOF 1: build --offline, no dependencies, CARGO_HOME the person's (read-only)", `set -o pipefail; cd '${w(join(plain, ".."))}' && CARGO_HOME='${w(ch)}' cargo build --offline 2>&1 | tail -4`);
        if (f.ok) {
          const p2 = await fenced("cargo PROOF 2: build --offline of a crates.io dependency from the person's read-only CARGO_HOME", `set -o pipefail; cd '${w(join(dep, ".."))}' && CARGO_HOME='${w(ch)}' cargo build --offline 2>&1 | tail -4`);
          expect(p2.rc).toBe("0");
        }
        await fenced("cargo: the command's own CARGO_HOME (as shipped), offline, the dependency", `set -o pipefail; cd '${w(join(dep, ".."))}' && echo "CARGO_HOME=\${CARGO_HOME:-unset}" && cargo build --offline 2>&1 | tail -3`);
      }

      // GO: a module cache the command can only read, with GOPROXY=off (the proof); then the shipped way, the person's
      // download cache as a file proxy into the command's own module cache.
      const go = tool("go");
      say("deps go by full path", go ?? "not on the person's PATH");
      if (go !== null) {
        // The person's own module cache (`~\\go\\pkg\\mod`: `go\\pkg` is a tool home, write-denied inside the `go` root).
        const gm = join(home, "go", "pkg", "mod");
        const q = dir(join(pscratch, "gq"));
        writeFileSync(join(q, "go.mod"), "module gq\n\ngo 1.21\n\nrequire rsc.io/quote v1.5.2\n");
        writeFileSync(join(q, "main.go"), "package main\n\nimport (\n\t\"fmt\"\n\t\"rsc.io/quote\"\n)\n\nfunc main() { fmt.Println(quote.Hello()) }\n");
        const t = person(go, ["mod", "tidy"], q, { GOMODCACHE: gm, GOFLAGS: "-modcacherw" });
        say("deps go mod tidy into the person's module cache (unfenced, network)", t.ok ? "fetched" : "FAILED", t.text.slice(0, 300));
        const gro = await fenced("go: the person's module cache is read-only to the command", `touch '${w(gm)}/moss-probe' 2>&1; echo "touch=$?"`);
        rmSync(join(gm, "moss-probe"), { force: true });
        expect(gro.text).not.toContain("touch=0");
        await fenced("go PROOF: build with GOMODCACHE the person's (read-only) and GOPROXY=off", `set -o pipefail; cd '${w(q)}' && GOMODCACHE='${w(gm)}' GOPROXY=off GOFLAGS= go build -o q1.exe . 2>&1 | tail -4 && ./q1.exe`);
        const shipped = await fenced("go as shipped: the person's download cache as a file proxy, then off (no network), into the command's own module cache", `set -o pipefail; cd '${w(q)}' && echo "GOPROXY=$GOPROXY" && GOPROXY="\${GOPROXY%%,*},off" go build -o q2.exe . 2>&1 | tail -4 && ./q2.exe`);
        if (t.ok) expect(shipped.rc).toBe("0");
      }

      // NUGET: the person's package folder as a fallback folder; restore with no source at all.
      const dotnet = tool("dotnet");
      if (dotnet !== null) {
        const np = dir(join(pscratch, "nproj"));
        writeFileSync(join(np, "nproj.csproj"), "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>netstandard2.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include=\"Newtonsoft.Json\" Version=\"13.0.3\" /></ItemGroup></Project>\n");
        const r = person(dotnet, ["restore"], np);
        say("deps dotnet restore into the person's ~\\.nuget\\packages (unfenced, network)", r.ok ? "fetched" : "FAILED", r.text.slice(0, 300));
        rmSync(join(np, "obj"), { recursive: true, force: true });
        // FACTS this round (run 46694210292: "Source '~\\.nuget\\packages' does not exist or cannot be retrieved"):
        // what the pool account sees of the person's package folder, then the restore with its own exit code.
        const pk = join(home, ".nuget", "packages");
        await fenced("NuGet: the person's package folder as the command sees it", `echo "NUGET_FALLBACK_PACKAGES=$NUGET_FALLBACK_PACKAGES"; ls '${w(pk)}' 2>&1 | head -3; echo "ls=$?"; ls '${w(join(pk, "newtonsoft.json"))}' 2>&1 | head -2`);
        const nr = await fenced("NuGet: restore with no source, the person's packages as the fallback folder", `cd '${w(np)}' && mkdir -p "$TEMP/nosrc" && dotnet restore -s "$TEMP/nosrc" > "$TEMP/r.txt" 2>&1; echo "restore=$?"; tail -4 "$TEMP/r.txt"`);
        if (r.ok) expect(nr.text).toContain("restore=0");
      } else say("deps dotnet", "not on the person's PATH");

      // MAVEN 3.9+: the person's ~\.m2\repository as the read-only tail of the command's own.
      const mvn = tool("mvn");
      if (mvn !== null) {
        const mp = dir(join(pscratch, "mproj"));
        writeFileSync(join(mp, "pom.xml"), "<project xmlns=\"http://maven.apache.org/POM/4.0.0\"><modelVersion>4.0.0</modelVersion><groupId>moss</groupId><artifactId>mproj</artifactId><version>1</version><dependencies><dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>2.0.13</version></dependency></dependencies></project>\n");
        // `compile`: the lifecycle names its plugins by full coordinates (run 46694210292: a prefix, `dependency:`, needs the
        // plugin groups' metadata, which a tail repository doesn't serve: NoPluginFoundForPrefixException).
        const r = person(mvn, ["-B", "-q", "compile"], mp);
        say("deps mvn dependency:resolve into the person's repository (unfenced, network)", r.ok ? "fetched" : "FAILED", r.text.slice(0, 300));
        const mr = await fenced("Maven: offline, the person's repository as the tail", `cd '${w(mp)}' && echo "MAVEN_ARGS=$MAVEN_ARGS" && mvn -v 2>&1 | head -1; mvn -o -B compile > "$TEMP/m.txt" 2>&1; echo "mvn=$?"; grep -E "BUILD|ERROR" "$TEMP/m.txt" | head -4`);
        if (r.ok) expect(mr.text).toContain("mvn=0");
      } else say("deps mvn", "not on the person's PATH");

      // GRADLE: the person's caches as the read-only dependency cache (facts only: the wrapper's distribution isn't shared).
      const gradle = tool("gradle");
      if (gradle !== null) {
        const gp = dir(join(pscratch, "gproj"));
        writeFileSync(join(gp, "settings.gradle"), "rootProject.name = 'gproj'\n");
        writeFileSync(join(gp, "build.gradle"), "plugins { id 'java' }\nrepositories { mavenCentral() }\ndependencies { implementation 'org.slf4j:slf4j-api:2.0.13' }\n");
        const r = person(gradle, ["--no-daemon", "-q", "dependencies", "--configuration", "runtimeClasspath"], gp);
        say("deps gradle dependencies into the person's ~\\.gradle (unfenced, network)", r.ok ? "fetched" : "FAILED", r.text.slice(0, 300));
        const gr = await fenced("Gradle: offline, the person's caches as GRADLE_RO_DEP_CACHE", `set -o pipefail; cd '${w(gp)}' && gradle --no-daemon --offline -q dependencies --configuration runtimeClasspath > "$TEMP/g.txt" 2>&1; echo "gradle=$?"; grep -A4 "What went wrong" "$TEMP/g.txt" | head -6`);
        // A FACT, not an assertion (run 46764815440): the reads work, but Gradle's client can't reach its own single-use
        // daemon ("Could not connect to the Gradle daemon"): it talks to it over the loopback, which a pool account has no
        // network for. Its own dead end, for the coordinator.
        say("deps Gradle's failure is the loopback, not a read", /Could not connect to the Gradle daemon/.test(gr.text) ? "yes" : gr.text.includes("gradle=0") ? "it ran" : "no: see the line above");
      } else say("deps gradle", "not on the person's PATH");

      // PYTHON: a module in the person's user site imports; a --user install from the command is refused.
      const python = tool("python");
      if (python !== null) {
        const site = spawnSync(python, ["-c", "import site; print(site.getusersitepackages())"], { encoding: "utf8" }).stdout?.trim() ?? "";
        if (site !== "" && site.toLowerCase().startsWith(home.toLowerCase())) {
          mkdirSync(site, { recursive: true });
          const mod = join(site, "mossprobe_user.py");
          writeFileSync(mod, "X = \"from the person's user site\"\n");
          made.push(mod);
          const p = await fenced("Python: a module in the person's user site imports", `echo "PYTHONUSERBASE=$PYTHONUSERBASE"; ls "$PYTHONUSERBASE" 2>&1 | head -2; python -c "import site; print(site.getusersitepackages())"; python -c "import mossprobe_user as m; print(m.X)" 2>&1 | tail -2`);
          expect(p.rc).toBe("0");
          await fenced("Python: pip install --user from the command (refused there)", `timeout 90 python -m pip install --user --no-index --no-deps mossprobe-none 2>&1 | tail -2; echo "pip=\${PIPESTATUS[0]}"`);
        }
      } else say("deps python", "not on the person's PATH");

      // R, where installed.
      if (tool("Rscript") !== null) await fenced("R: the library paths", `Rscript -e '.libPaths()' 2>&1 | tail -3`);
      else say("deps R", "not on the person's PATH");
      await probeReads("after every fetch", ".probe-store2");
    } finally {
      // Only what this test made, by its literal path.
      for (const p of made) rmSync(p, { recursive: true, force: true });
    }
  }, 3_600_000);

  // FACT only (the coordinator's question, the owner's "keep the sandbox, fix dead ends"): does a browser start in a
  // bot's shell on Windows? Edge, headless, its profile in the bot's own scratch, dumping a local page's DOM. A
  // default-level bot. Prints "works" with the page's marker, or the error. Lines start `[path] browser`.
  /** A default-level bot's Bash in this file's MOSS home (the FACT rows below). */
  const defaultBot = (sessionId: string): CoreToolDef => {
    const caller = { kind: "session", sessionId, sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
    const fb = new MossFence({ home, mossHome: pmoss });
    const settings = () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fb.forCaller(caller).policy(), {
      mossHome: pmoss, userHome: home, level: undefined, windows: true, ownFolders: [pscratch, pbotRoot], pathFolders: hostPathFolders("windows"),
    }), { userHome: home, os: "windows" }), { home: pmoss }), { userHome: home, os: "windows" });
    return windowsShellTools({ spawner: fencedSpawner({ fence: fb }), caller, kind: "bot", cwd: () => pscratch, sandbox: settings, userHome: home, temp: fb.temp, mossHome: pmoss }).find((t) => t.name === "Bash")!;
  };
  /** The person's folders a browser might write into, as the person sees them: what each holds, by name. */
  const outsideScratch = (): Map<string, string[]> => {
    const m = new Map<string, string[]>();
    for (const d of [home, join(home, "AppData", "Local"), join(home, "AppData", "Roaming"), join(home, "AppData", "LocalLow")]) {
      try { m.set(d, readdirSync(d).sort()); } catch { m.set(d, []); }
    }
    return m;
  };
  const gained = (before: Map<string, string[]>): string => {
    const now = outsideScratch();
    const out: string[] = [];
    for (const [d, names] of now) for (const n of names) if (!(before.get(d) ?? []).includes(n)) out.push(join(d, n));
    return out.join(", ") || "nothing";
  };

  // FACT only (the coordinator's questions, the owner's "keep the sandbox, fix dead ends"): can a bot on Windows run a
  // browser? Each line: starts or not, the first failing line, and whether anything was written outside the scratch.
  // Edge as installed (three ways), Playwright's default launch (its own Chromium when its install could fetch it, and
  // Edge), and Puppeteer's default launch of Edge. A default-level bot. Lines start `[path] browser`.
  test("FACT: a browser from a default-level bot's shell: Edge three ways, Playwright's and Puppeteer's default launches", async () => {
    const w = (p: string) => p.replace(/\\/g, "/");
    const edge = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles].filter((d): d is string => typeof d === "string")
      .map((d) => join(d, "Microsoft", "Edge", "Application", "msedge.exe")).find((p) => existsSync(p)) ?? null;
    mkdirSync(pscratch, { recursive: true });
    const page = join(pscratch, "edge-probe.html");
    writeFileSync(page, "<!doctype html><html><head><title>moss-probe-title</title></head><body><p>PROBE_VALUE=edge123</p></body></html>\n");
    const pageUrl = `file:///${w(page)}`;
    const profile = join(pscratch, "edge-profile");
    const eb = defaultBot("browser-bot");
    const kit = join(pscratch, "browser-kit");
    try {
      if (edge === null) say("browser Edge", "not installed on this machine");
      else {
        for (const [label, extra] of [["as installed", ""], ["--disable-features=NetworkServiceSandbox", "--disable-features=NetworkServiceSandbox"], ["--no-sandbox", "--no-sandbox"]] as const) {
          rmSync(profile, { recursive: true, force: true });
          const before = outsideScratch();
          const t = await eb.run({ command: `timeout 120 '${w(edge)}' --headless=new --disable-gpu --no-first-run --no-default-browser-check ${extra} --user-data-dir='${w(profile)}' --dump-dom '${pageUrl}' > "$TEMP/edge.txt" 2>&1; echo "edge=$?"; grep -c edge123 "$TEMP/edge.txt"; grep -v edge123 "$TEMP/edge.txt" | grep -iv "EdgeUpdate" | grep -i "error\\|fail\\|denied" | head -3 | head -c 700`, timeout: 300_000 });
          const ok = /edge=0/.test(t.text) && /^\s*[1-9]/m.test(t.text.split("edge=")[1] ?? "");
          say(`browser Edge ${label}`, ok ? "WORKS" : "fails", `${oneLine(t.text, 900)}; written outside the scratch: ${gained(before)}`);
        }
      }
      // Playwright and Puppeteer, installed for the person (unfenced, with the network) into the bot's scratch.
      const npm = (() => { const env = readPersonEnv(process.env.SystemRoot ?? "C:\\Windows"); if (env === null) return null; for (const f of personPathFolders(env)) for (const n of ["npm.cmd", "npm.exe"]) { const p = join(f, n); if (existsSync(p)) return p; } return null; })();
      if (npm === null) { say("browser Playwright and Puppeteer", "npm isn't on the person's PATH"); return; }
      mkdirSync(kit, { recursive: true });
      const inst = spawnSync(join(sys32, "cmd.exe"), ["/d", "/c", npm, "install", "--no-audit", "--no-fund", "--prefix", kit, "playwright-core@1.49.1", "puppeteer-core@23.11.1"], { encoding: "utf8", timeout: 600_000 });
      say("browser Playwright and Puppeteer installed for the person (unfenced)", inst.status === 0 ? "installed" : `exit ${inst.status}`, oneLine(`${inst.stdout ?? ""} ${inst.stderr ?? ""}`, 300));
      if (inst.status !== 0) return;
      const pwBrowsers = join(kit, "pw-browsers");
      const fetched = spawnSync(join(sys32, "cmd.exe"), ["/d", "/c", join(kit, "node_modules", ".bin", "playwright-core.cmd"), "install", "chromium"], { encoding: "utf8", timeout: 900_000, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: pwBrowsers } });
      say("browser Playwright's own Chromium fetched for the person (unfenced)", fetched.status === 0 ? "fetched" : `exit ${fetched.status}`, oneLine(`${fetched.stdout ?? ""} ${fetched.stderr ?? ""}`, 300));
      const script = join(kit, "probe.js");
      writeFileSync(script, [
        "const [kind, exe, url, browsers] = process.argv.slice(2);",
        "if (browsers) process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;",
        "const first = (e) => String((e && e.message) || e).split('\\n')[0].slice(0, 400);",
        "(async () => {",
        "  if (kind === 'puppeteer') {",
        "    const pp = require(__dirname + '/node_modules/puppeteer-core');",
        "    const b = await pp.launch({ executablePath: exe, headless: true, userDataDir: __dirname + '/pp-profile' });",
        "    const p = await b.newPage(); await p.goto(url); console.log('TITLE=' + await p.title()); await b.close();",
        "  } else {",
        "    const { chromium } = require(__dirname + '/node_modules/playwright-core');",
        "    const b = await chromium.launch(exe ? { executablePath: exe } : {});",
        "    const p = await b.newPage(); await p.goto(url); console.log('TITLE=' + await p.title()); await b.close();",
        "  }",
        "})().catch((e) => { console.log('ERR=' + first(e)); process.exit(1); });",
        "",
      ].join("\n"));
      const tries: [string, string][] = [];
      if (fetched.status === 0) tries.push(["Playwright's default launch of its own Chromium", `node '${w(script)}' playwright '' '${pageUrl}' '${w(pwBrowsers)}'`]);
      if (edge !== null) {
        tries.push(["Playwright's default launch, Edge as the browser", `node '${w(script)}' playwright '${w(edge)}' '${pageUrl}'`]);
        tries.push(["Puppeteer's default launch, Edge as the browser", `node '${w(script)}' puppeteer '${w(edge)}' '${pageUrl}'`]);
      }
      for (const [label, cmd] of tries) {
        const before = outsideScratch();
        const t = await eb.run({ command: `timeout 180 ${cmd} 2>&1 | tail -3; echo "rc=\${PIPESTATUS[0]}"`, timeout: 400_000 });
        say(`browser ${label}`, t.text.includes("TITLE=moss-probe-title") ? "WORKS" : "fails", `${oneLine(t.text, 900)}; written outside the scratch: ${gained(before)}`);
      }
    } finally {
      for (const p of [page, profile, kit]) rmSync(p, { recursive: true, force: true });
    }
  }, 2_400_000);

  // FACT only (the coordinator's loopback question; no product change): from a default-level bot's command, (a) a
  // listener the command starts on 127.0.0.1:0 and a client in the same command; (b) the same on [::1]; and a listener
  // in srt-win's proxy range (60080-60089) as a control. Then (d): what listens on this machine's loopback or on every
  // address, as the person sees it (port and program name), which an account with loopback open could reach.
  test("FACT: the loopback inside one bot command, and what listens locally", async () => {
    mkdirSync(pscratch, { recursive: true });
    const lb = join(pscratch, "loopback-probe.js");
    writeFileSync(lb, [
      "const net = require('net');",
      "const one = (host, port) => new Promise((done) => {",
      "  const s = net.createServer((c) => c.end('hi'));",
      "  s.on('error', (e) => done(`${host}:${port} listen ${e.code}`));",
      "  s.listen(port, host, () => {",
      "    const p = s.address().port;",
      "    const c = net.connect(p, host); c.setTimeout(5000);",
      "    c.on('data', (d) => { done(`${host}:${p} listen ok, connect ok (${d})`); c.destroy(); s.close(); });",
      "    c.on('error', (e) => { done(`${host}:${p} listen ok, connect ${e.code}`); s.close(); });",
      "    c.on('timeout', () => { done(`${host}:${p} listen ok, connect TIMEOUT`); c.destroy(); s.close(); });",
      "  });",
      "});",
      "(async () => { for (const [h, p] of [['127.0.0.1', 0], ['::1', 0], ['127.0.0.1', 60085]]) console.log('LB ' + await one(h, p)); })();",
      "",
    ].join("\n"));
    try {
      const r = await defaultBot("loopback-bot").run({ command: `timeout 60 node '${lb.replace(/\\/g, "/")}' 2>&1 | head -5`, timeout: 120_000 });
      for (const l of r.text.split(/\r?\n/).filter((x) => x.startsWith("LB "))) say("loopback from a bot's command", l.slice(3));
      if (!r.text.includes("LB ")) say("loopback from a bot's command", "no answer", oneLine(r.text, 600));
    } finally { rmSync(lb, { force: true }); }
    // (d) What listens: netstat's listening TCP sockets on loopback or every address, with each one's program name.
    const ns = spawnSync(join(sys32, "NETSTAT.EXE"), ["-ano", "-p", "TCP"], { encoding: "utf8" }).stdout ?? "";
    const ns6 = spawnSync(join(sys32, "NETSTAT.EXE"), ["-ano", "-p", "TCPv6"], { encoding: "utf8" }).stdout ?? "";
    const tl = spawnSync(join(sys32, "tasklist.exe"), ["/FO", "CSV", "/NH"], { encoding: "utf8" }).stdout ?? "";
    const names = new Map<string, string>();
    for (const line of tl.split(/\r?\n/)) { const m = /^"([^"]+)","(\d+)"/.exec(line); if (m) names.set(m[2]!, m[1]!); }
    const listening = [...ns.split(/\r?\n/), ...ns6.split(/\r?\n/)].map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 5 && c[3] === "LISTENING")
      .filter((c) => /^(127\.|0\.0\.0\.0|\[::1\]|\[::\])/.test(c[1]!)).map((c) => `${c[1]} ${names.get(c[4]!) ?? `pid ${c[4]}`}`);
    say("what listens on this machine's loopback or every address (an account with loopback open could reach these)", [...new Set(listening)].join(" ; ") || "nothing");
  }, 600_000);

  test("(c) after the engine's stop the person's folders carry no sandbox entry its commands left: every root they were granted is forgotten", async () => {
    const deps = windowsDeps(pmoss, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null });
    const listed = async () => parsePersistentRoots((await deps.exec([deps.launcher, ...USER_STATUS_ARGS], { timeoutMs: 30_000 })).stdout) ?? [];
    const has = (list: readonly string[], p: string) => list.some((x) => x.toLowerCase() === p.toLowerCase());
    await windowsGrantsSettled();
    const granted = windowsRootsHere();
    const before = await listed();
    // The sandbox's entries on the granted roots now: the write entries whose trustee is none of the home's own (the
    // person, SYSTEM, the administrators: the home itself is never a root). An earlier test file's process on this
    // account left its roots too (it never stopped an engine), so a baseline taken before this fence's first command
    // already has some: these, read on the roots themselves, are what the stop must take away.
    const sandboxOn = (dir: string) => aclOf(dir).filter((e) => writes(e) && sandboxTrustee(e));
    const held = new Map(granted.map((g) => [g, sandboxOn(g)]));
    const psDenies = () => aclOf(psDir).filter((e) => isDeny(e) && sandboxTrustee(e));
    const psBefore = psDenies();
    const trustees = new Set([...held.values()].flat().map(trustee));
    say("(c) roots this engine's commands were granted in the person's folders", granted.length, granted.slice(0, 15).join(", "));
    say("(c) of them in srt-win's list of persistent roots before the stop", granted.filter((g) => has(before, g)).length);
    // A root OUTSIDE the home (the Windows reviewer's should-fix on the stack: one there was never recorded nor tracked,
    // so it kept its persistent entry until uninstall): the outside-home row's project, granted to its bot.
    const outside = granted.filter((g) => !g.toLowerCase().startsWith(`${home.toLowerCase()}\\`));
    say("(c) roots outside the home this engine tracks", outside.length, outside.join(", "));
    say("(c) and in this MOSS home's record before the stop", readRootsRecord(pmoss).filter((x) => x.toLowerCase() === extProj.toLowerCase()).length);
    expect(outside.map((x) => x.toLowerCase())).toContain(extProj.toLowerCase());
    say("(c) the sandbox's write entries on them before the stop", [...held.values()].flat().length, `${trustees.size} trustee(s): ${[...trustees].slice(0, 6).join(", ")}`);
    const t0 = Date.now();
    const left = await forgetWindowsRoots("stop", { log: (line) => say("(c) the stop's log", line), waitMs: 600_000 });
    say("(c) the engine's stop: roots forgotten", granted.length - left.length, `${Date.now() - t0} ms; left: ${left.join(", ") || "none"}`);
    const after = await listed();
    const still = granted.filter((g) => has(after, g));
    const extLeft = aclOf(extProj).filter((e) => writes(e) && sandboxTrustee(e));
    say("(c) the sandbox's write entries on the root outside the home after the stop", extLeft.length === 0 ? "none" : extLeft.join(" ; "));
    expect(extLeft).toEqual([]);
    expect(readRootsRecord(pmoss).map((x) => x.toLowerCase())).not.toContain(extProj.toLowerCase());
    say("(c) of them still in srt-win's list after the stop", still.length, still.join(", "));
    // Write entries only: the group's read entries (the profile grant's) stay, as they should.
    const onRoots = granted.flatMap((g) => aclOf(g).filter((e) => writes(e) && trustees.has(trustee(e))).map((e) => `${g}: ${e}`));
    say("(c) entries of those trustees on the roots after the stop", onRoots.length === 0 ? "none" : `${onRoots.length}`, onRoots.slice(0, 6).join(" ; "));
    // Every person's folder (the home's top folders and the folders in them): none carries one of them now.
    const anywhere = [...personBefore.keys(), ...personDirs()].filter((d, i, a) => a.indexOf(d) === i)
      .flatMap((d) => aclOf(d).filter((e) => writes(e) && trustees.has(trustee(e))).map((e) => `${d}: ${e}`));
    say("(c) the person's folders carrying one of those trustees' write entries after the stop", anywhere.length === 0 ? "none" : `${anywhere.length}`, anywhere.slice(0, 6).join(" ; "));
    // The standing deny went with Documents' root.
    const psAfter = psDenies();
    say("(c) the sandbox's DENY entries on Documents\\PowerShell before and after the stop", `${psBefore.length} -> ${psAfter.length}`, `after: ${aclOf(psDir).join(" ; ") || "none"}`);
    expect(psAfter).toEqual([]);
    // And what this fence's commands added since its first command, against the baseline (facts).
    const remain = [...personBefore].flatMap(([d, b]) => added(d, b).filter(writes).map((e) => `${d}: ${e}`));
    say("(c) write entries on the person's folders after the stop, not there before this fence's first command", remain.length === 0 ? "none" : `${remain.length}`, remain.slice(0, 6).join(" ; "));
    expect(granted.length).toBeGreaterThan(0);
    expect(trustees.size).toBeGreaterThan(0);
    expect(left).toEqual([]);
    expect(still).toEqual([]);
    expect(onRoots).toEqual([]);
    expect(remain).toEqual([]);
    expect(windowsRootsHere()).toEqual([]);
  }, 1_800_000);
  test("two MOSS homes on the account: this home's engine starting forgets only its own record's roots; the second home's running command keeps its write", async () => {
    const pdeps = windowsDeps(pmoss, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null });
    const listed = async () => parsePersistentRoots((await pdeps.exec([pdeps.launcher, ...USER_STATUS_ARGS], { timeoutMs: 30_000 })).stdout) ?? [];
    const has = (list: readonly string[], p: string) => list.some((x) => x.toLowerCase() === p.toLowerCase());
    // This home's engine grants its roots again (one command), then "crashes": no stop. Its record names them.
    const a = await pb.run({ command: "echo again" });
    expect(a.text).toContain("again");
    const recorded = readRootsRecord(pmoss);
    say("two homes: this home's record after a command", recorded.length, recorded.slice(0, 8).join(", "));
    expect(recorded.length).toBeGreaterThan(0);
    // A second MOSS home's bot, its one folder in the person's home granted (the level's default otherwise), runs a
    // command that writes there 25 s after it starts.
    const smoss = join(home, ".moss-second");
    const sscratch = join(smoss, "scratch", BOT), sbotRoot = join(smoss, "bots", BOT);
    const swork = join(home, "moss-second-work");
    rmSync(smoss, { recursive: true, force: true });
    for (const d of [sscratch, join(sbotRoot, "memory"), join(smoss, "run"), swork]) mkdirSync(d, { recursive: true });
    const CALLER2 = { kind: "session", sessionId: "second-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
    try {
      const f2 = new MossFence({ home, mossHome: smoss });
      const settings2 = () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(f2.forCaller(CALLER2).policy(), {
        mossHome: smoss, userHome: home, level: undefined, windows: true, ownFolders: [sscratch, sbotRoot], grantedWrite: [swork], pathFolders: hostPathFolders("windows"),
      }), { userHome: home, os: "windows" }), { home: smoss }), { userHome: home, os: "windows" });
      const b2 = windowsShellTools({ spawner: fencedSpawner({ fence: f2 }), caller: CALLER2, kind: "bot", cwd: () => sscratch, sandbox: settings2, userHome: home, temp: f2.temp, mossHome: smoss }).find((t) => t.name === "Bash")!;
      const running = b2.run({ command: `sleep 25; echo late > '${swork.replace(/\\/g, "/")}/late.txt'; echo "late=$?"` });
      // Until the second's command holds its grant.
      for (let i = 0; i < 240 && !windowsRootsHere().some((x) => x.toLowerCase() === swork.toLowerCase()); i++) await Bun.sleep(500);
      expect(windowsRootsHere().map((x) => x.toLowerCase())).toContain(swork.toLowerCase());
      // This home's engine starts again.
      const t0 = Date.now();
      const start = await forgetWindowsRootsAtStart(pdeps, pmoss, (line) => say("two homes: the start's log", line));
      const after = await listed();
      say("two homes: this home's start", `${start.forgotten.length} forgotten, ${start.left.length} left`, `${Date.now() - t0} ms; still listed of its record: ${recorded.filter((x) => has(after, x)).join(", ") || "none"}; the second's folder listed: ${has(after, swork)}`);
      const r2 = await running;
      say("two homes: the second home's command wrote after this home's start", existsSync(join(swork, "late.txt")) ? "yes" : "NO", oneLine(r2.text, 300));
      expect(start.left).toEqual([]);
      expect(recorded.filter((x) => has(after, x))).toEqual([]);
      expect(readRootsRecord(pmoss)).toEqual([]);
      expect(existsSync(join(swork, "late.txt"))).toBe(true);
      expect(r2.text).toContain("late=0");
      // The second's own leftovers go at its stop (both engines share this process here: one stop for both).
      await forgetWindowsRoots("stop", { waitMs: 600_000 });
    } finally {
      rmSync(join(swork, "late.txt"), { force: true });
      try { rmdirSync(swork); } catch { /* not empty: left */ }
      rmSync(smoss, { recursive: true, force: true });
    }
  }, 1_800_000);
});
