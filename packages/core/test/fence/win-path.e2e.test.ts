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
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { hostPathFolders } from "../../src/agents/bot-child";
import { homePathFolders, personPathFolders, readPersonEnv } from "../../src/fence/win-tool-env";
import { forgetWindowsRoots, parsePersistentRoots, windowsDeps, windowsGrantsSettled, windowsRootsHere } from "../../src/fence/win-fenced";
import { USER_STATUS_ARGS } from "../../src/fence/win-sandbox";
import { currentUserSid } from "../../src/platform/win-pipe";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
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
  afterAll(() => { rmSync(moss, { recursive: true, force: true }); });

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
  /** (c): the person's folders (the home's top folders and the folders in them, never AppData, a MOSS home or a link)
   *  with their explicit entries before this fence's first command. */
  let personBefore = new Map<string, string[]>();
  const personDirs = (): string[] => {
    const plain = (d: string) => { try { const st = lstatSync(d); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } };
    const kids = (d: string) => { try { return readdirSync(d).map((n) => join(d, n)).filter(plain); } catch { return []; } };
    const top = kids(home).filter((d) => !/^(appdata|\.moss)/i.test(d.slice(home.length + 1)));
    return [...top, ...top.flatMap(kids)].slice(0, 400);
  };
  beforeAll(() => {
    rmSync(pmoss, { recursive: true, force: true });
    for (const d of [pscratch, join(pbotRoot, "memory"), join(pmoss, "run")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(pmoss, "settings.json"), "{\"level\":\"automatic\"}\n");
    // A dummy user variable, as a person keeps an API key: it must never reach a command.
    spawnSync(regExe, ["add", "HKCU\\Environment", "/v", "MOSS_TEST_SECRET", "/t", "REG_SZ", "/d", "dummy123", "/f"], { encoding: "utf8" });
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
    personBefore = new Map(personDirs().map((d) => [d, aclOf(d)]));
  });
  afterAll(() => {
    spawnSync(regExe, ["delete", "HKCU\\Environment", "/v", "MOSS_TEST_SECRET", "/f"], { encoding: "utf8" });
    rmSync(pmoss, { recursive: true, force: true });
    // Only what this file made, by its literal path; a folder it made goes only when empty (never recursively).
    rmSync(gitSub, { recursive: true, force: true });
    if (madeGit) { try { rmdirSync(gitDir); } catch { /* not empty: left */ } }
    if (madeConfig) { try { rmdirSync(join(home, ".config")); } catch { /* not empty (srt-win's own folders): left */ } }
  });
  const TOOL_CMDS: [string, string][] = [["node", "node -v"], ["npm", "npm -v"], ["python", "python --version"], ["go", "go version"], ["dotnet", "dotnet --version"], ["cargo", "cargo --version"], ["rustc", "rustc --version"]];

  test("by name from Git Bash and PowerShell: node, npm, python, go, dotnet, cargo, rustc; MOSS_TEST_SECRET never in the environment", async () => {
    const b = await pb.run({ command: [...TOOL_CMDS.map(([t, c]) => `printf 'T ${t}: '; ${c} 2>&1 | head -1 | tr -d '\\r'; echo "X ${t}=\${PIPESTATUS[0]}"`), `env | grep -c MOSS_TEST_SECRET | sed 's/^/SECRETS=/'`].join("; ") });
    const p = await pp.run({ command: [...TOOL_CMDS.map(([t, c]) => `$o = (${c} 2>&1 | Select-Object -First 1); "T ${t}: $o"; "X ${t}=$LASTEXITCODE"`), `"SECRETS=$(if ($env:MOSS_TEST_SECRET) { 1 } else { 0 })"`].join("; ") });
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

  test("(a) at the fully automatic level no run-later folder is a root: a write into .config\\git\\config and into a folder in .config\\git is refused, and after ten commands neither carries a new entry", async () => {
    for (let i = 0; i < 10; i++) {
      const r = await pb.run({ command: "echo ok" });
      expect(r.text).toContain("ok");
    }
    const config = join(gitDir, "config");
    const had = existsSync(config) ? readFileSync(config, "utf8") : null;
    const planted = join(gitSub, "moss-planted.sh");
    const r = await pb.run({ command: `printf '[alias]\\n\\tx = !echo planted\\n' >> '${config.replace(/\\/g, "/")}'; echo "config=$?"; echo x > '${planted.replace(/\\/g, "/")}'; echo "sub=$?"` });
    const now = existsSync(config) ? readFileSync(config, "utf8") : null;
    say("(a) a write into .config\\git\\config at the fully automatic level", now === had ? "refused" : "WRITTEN", oneLine(r.text, 300));
    say("(a) a write into .config\\git\\moss-sub at the fully automatic level", existsSync(planted) ? "WRITTEN" : "refused");
    for (const [dir, before] of Object.entries(gitBefore)) {
      const extra = added(dir, before);
      say(`(a) entries on ${dir} after ten commands, not there before`, extra.filter(writes).length === 0 ? "none that writes" : "SOME WRITE", `${extra.length} new: ${extra.join(" ; ") || "none"}; all now: ${aclOf(dir).join(" ; ")}`);
      expect(extra.filter(writes)).toEqual([]);
    }
    if (now !== had) { if (had === null) rmSync(config, { force: true }); else writeFileSync(config, had); }
    expect(now).toBe(had);
    expect(existsSync(planted)).toBe(false);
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
    const c1 = await timed("cargo build --offline (first)", `cd '${w(crate)}' && cargo build --offline 2>&1 | tail -3`);
    const c2 = await timed("cargo build --offline (again, a new command)", `cd '${w(crate)}' && touch src/main.rs && cargo build --offline 2>&1 | tail -3`);
    say("cargo build's binary", existsSync(join(crate, "target", "debug", "hello.exe")) ? "built" : "NOT built");
    expect(existsSync(join(crate, "target", "debug", "hello.exe"))).toBe(true);
    const g1 = await timed("go build (first)", `cd '${w(gomod)}' && go build -o hello.exe .`);
    const g2 = await timed("go build (again, a new command: GOCACHE is per-command)", `cd '${w(gomod)}' && rm -f hello.exe && go build -o hello.exe .`);
    const p1 = await timed("python -m pip --version", "python -m pip --version");
    say("timings (ms)", `npm ${n1.ms}/${n2.ms}, cargo ${c1.ms}/${c2.ms}, go ${g1.ms}/${g2.ms}, pip ${p1.ms}`);
  }, 2_400_000);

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
    const homeTrustees = new Set(aclOf(home).map(trustee));
    const sandboxOn = (dir: string) => aclOf(dir).filter((e) => writes(e) && !homeTrustees.has(trustee(e)));
    const held = new Map(granted.map((g) => [g, sandboxOn(g)]));
    const trustees = new Set([...held.values()].flat().map(trustee));
    say("(c) roots this engine's commands were granted in the person's folders", granted.length, granted.slice(0, 15).join(", "));
    say("(c) of them in srt-win's list of persistent roots before the stop", granted.filter((g) => has(before, g)).length);
    say("(c) the sandbox's write entries on them before the stop", [...held.values()].flat().length, `${trustees.size} trustee(s): ${[...trustees].slice(0, 6).join(", ")}`);
    const t0 = Date.now();
    const left = await forgetWindowsRoots("stop", { log: (line) => say("(c) the stop's log", line), waitMs: 600_000 });
    say("(c) the engine's stop: roots forgotten", granted.length - left.length, `${Date.now() - t0} ms; left: ${left.join(", ") || "none"}`);
    const after = await listed();
    const still = granted.filter((g) => has(after, g));
    say("(c) of them still in srt-win's list after the stop", still.length, still.join(", "));
    const onRoots = granted.flatMap((g) => aclOf(g).filter((e) => trustees.has(trustee(e))).map((e) => `${g}: ${e}`));
    say("(c) entries of those trustees on the roots after the stop", onRoots.length === 0 ? "none" : `${onRoots.length}`, onRoots.slice(0, 6).join(" ; "));
    // Every person's folder (the home's top folders and the folders in them): none carries one of them now.
    const anywhere = [...personBefore.keys(), ...personDirs()].filter((d, i, a) => a.indexOf(d) === i)
      .flatMap((d) => aclOf(d).filter((e) => writes(e) && trustees.has(trustee(e))).map((e) => `${d}: ${e}`));
    say("(c) the person's folders carrying one of those trustees' write entries after the stop", anywhere.length === 0 ? "none" : `${anywhere.length}`, anywhere.slice(0, 6).join(" ; "));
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
});
