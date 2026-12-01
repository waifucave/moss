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
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";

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
