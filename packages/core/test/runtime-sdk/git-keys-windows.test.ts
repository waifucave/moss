// The agent runtime's path keys on Windows against real git (the condition for runtime 0.0.119, which reads git's own files and starts no git).
// For a plain repository, a linked worktree, a junction to a repository and an 8.3 short path, on the same folders:
//   * `compatibilityKeys` (0.0.119) gives the very strings the git-spawning keys MOSS ran before gave (0.0.117's keys.ts, copied below, which
//     asks `git rev-parse --git-common-dir`): the transcript, memory and temp keys name the folders a person's conversations and memory are in;
//   * `gitDiscover` (0.0.119) names the same git dir, common dir and checkout top folder `git rev-parse` gives: the folders are compared
//     after both sides are turned into their long form (GetLongPathName), since one side may spell a folder by its 8.3 short name.
// Each folder's raw strings are printed, equal or not. Windows only: the windows fence unit job runs it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve as resolvePath } from "node:path";
import { compatibilityKeys, gitDiscover, transcriptProjectKey, type CompatibilityKeys } from "@waifucave/clover-agent-sdk";

// --- 0.0.117's keys.ts (the same in 0.0.118), in behaviour ---------------------------------------------------------------------------
/** 0.0.117 normalizes to NFC on macOS only; this file runs on Windows, where a path is kept as it is. */
function platformNormalize(p: string): string {
  return p;
}
function resolveCanonical(raw: string): string {
  const resolved = resolvePath(raw);
  try {
    return platformNormalize(realpathSync(resolved));
  } catch {
    return platformNormalize(resolved);
  }
}
function runGit(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}
function isWithin(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
}
function registeredWorktrees(commonDir: string): string[] {
  try {
    return runGit(["--git-dir", commonDir, "worktree", "list", "--porcelain"])
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .map((line) => resolveCanonical(line.slice("worktree ".length)));
  } catch {
    return [];
  }
}
function configuredWorktree(commonDir: string): string | null {
  try {
    const raw = runGit(["--git-dir", commonDir, "config", "--get", "core.worktree"]);
    return raw.length > 0 ? resolveCanonical(isAbsolute(raw) ? raw : resolvePath(commonDir, raw)) : null;
  } catch {
    return null;
  }
}
function gitCommonRoot(resolvedCwd: string): string | null {
  let commonDir: string;
  try {
    const raw = runGit(["-C", resolvedCwd, "rev-parse", "--git-common-dir"]);
    commonDir = platformNormalize(realpathSync(isAbsolute(raw) ? raw : resolvePath(resolvedCwd, raw)));
  } catch {
    return null;
  }
  const candidate = dirname(commonDir);
  if (isWithin(resolvedCwd, candidate)) return candidate;
  if (registeredWorktrees(commonDir).some((worktree) => isWithin(resolvedCwd, worktree))) return candidate;
  const configured = configuredWorktree(commonDir);
  if (configured !== null && isWithin(resolvedCwd, configured)) return configured;
  return null;
}
function gitKeys(cwd: string): CompatibilityKeys {
  const resolvedCwd = resolveCanonical(cwd);
  const cwdKey = transcriptProjectKey(resolvedCwd);
  const commonRoot = gitCommonRoot(resolvedCwd);
  const memoryKey = commonRoot === null ? cwdKey : transcriptProjectKey(commonRoot);
  return { transcriptProjectKey: cwdKey, memoryProjectKey: memoryKey, tempProjectKey: cwdKey };
}
// ---------------------------------------------------------------------------------------------------------------------------------------

/** What `git rev-parse` says of `cwd`, each path through the same realpath the keys use. */
function gitSays(cwd: string): Folders {
  const at = (raw: string) => platformNormalize(realpathSync(isAbsolute(raw) ? raw : resolvePath(cwd, raw)));
  return {
    gitDir: at(runGit(["-C", cwd, "rev-parse", "--absolute-git-dir"])),
    commonDir: at(runGit(["-C", cwd, "rev-parse", "--git-common-dir"])),
    worktreeRoot: at(runGit(["-C", cwd, "rev-parse", "--show-toplevel"])),
  };
}

/** A bare repository has no top folder: `gitDiscover` names it null. */
type Folders = { gitDir: string; commonDir: string; worktreeRoot: string | null };

/** Each path in its long form, through kernel32's GetLongPathName in one Windows PowerShell call; a path it can't expand is kept as given. */
function longForms(paths: readonly string[]): string[] {
  const script = [
    "$sig = '[DllImport(\"kernel32.dll\", CharSet = CharSet.Unicode, SetLastError = true)] public static extern uint GetLongPathName(string s, System.Text.StringBuilder b, uint n);'",
    "Add-Type -MemberDefinition $sig -Name LongPath -Namespace MossGitKeys | Out-Null",
    "$out = foreach ($p in (ConvertFrom-Json $env:MOSS_LONG_PATHS)) { $b = New-Object System.Text.StringBuilder 32768; $n = [MossGitKeys.LongPath]::GetLongPathName($p, $b, 32768); if ($n -gt 0 -and $n -lt 32768) { $b.ToString() } else { $p } }",
    "ConvertTo-Json -Compress -InputObject @($out)",
  ].join("\n");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const printed = execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
    encoding: "utf8", env: { ...process.env, MOSS_LONG_PATHS: JSON.stringify(paths) }, stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const long = JSON.parse(printed) as unknown;
  if (!Array.isArray(long) || long.length !== paths.length) throw new Error(`GetLongPathName answered ${printed}`);
  return long.map(String);
}
function longFolders(f: Folders): Folders {
  const [gitDir, commonDir, worktreeRoot] = longForms(f.worktreeRoot === null ? [f.gitDir, f.commonDir] : [f.gitDir, f.commonDir, f.worktreeRoot]);
  return { gitDir: gitDir!, commonDir: commonDir!, worktreeRoot: f.worktreeRoot === null ? null : worktreeRoot! };
}

describe.skipIf(process.platform !== "win32")("the runtime's path keys against real git on Windows", () => {
  const made = { base: "", plain: "", linked: "", junction: "", short: "" };
  // Every folder is made before the first key is asked for (the keys are memoized for a few seconds per folder).
  beforeAll(() => {
    made.base = mkdtempSync(join(tmpdir(), "moss-git-keys-"));
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=moss", "-c", "user.email=moss@example.invalid", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    // A long name, so that the folder has an 8.3 short name that differs from it.
    made.plain = join(made.base, "a plain repository folder");
    mkdirSync(made.plain);
    git(made.plain, "init", "-q");
    git(made.plain, "commit", "-q", "--allow-empty", "-m", "first");
    made.linked = join(made.base, "linked worktree");
    git(made.plain, "worktree", "add", "-q", "--detach", made.linked);
    made.junction = join(made.base, "junction to the repository");
    execFileSync("cmd.exe", ["/d", "/c", "mklink", "/J", made.junction, made.plain], { stdio: ["ignore", "pipe", "pipe"] });
    made.short = execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${made.plain.replace(/'/g, "''")}').ShortPath`], { encoding: "utf8" }).trim();
  });
  afterAll(() => {
    if (made.base === "") return;
    try { runGit(["-C", made.plain, "worktree", "remove", "--force", made.linked]); } catch { /* removed with the folder */ }
    rmSync(made.base, { recursive: true, force: true });
  });

  const folders: Array<[string, () => string]> = [
    ["a plain repository", () => made.plain], ["a linked worktree", () => made.linked], ["a junction to a repository", () => made.junction], ["an 8.3 short path", () => made.short],
  ];

  test("the 8.3 short path is a short name of the repository's folder, not its long one", () => {
    console.log(`8.3: ${JSON.stringify(made.short)} for ${JSON.stringify(made.plain)}`);
    expect(made.short).not.toBe(made.plain);
    expect(made.short).toContain("~");
  });

  for (const [label, folderOf] of folders) {
    test(`${label}: compatibilityKeys gives the strings the git-spawning keys gave`, () => {
      const folder = folderOf();
      const before = gitKeys(folder);
      const now = { ...compatibilityKeys(folder) };
      console.log(`${label} (${JSON.stringify(folder)}) keys: git ${JSON.stringify(before)} | 0.0.119 ${JSON.stringify(now)} | equal ${JSON.stringify(before) === JSON.stringify(now)}`);
      expect(now).toEqual(before);
    });

    test(`${label}: gitDiscover names git rev-parse's git dir, common dir and top folder`, () => {
      const folder = folderOf();
      const said = gitSays(folder);
      const d = gitDiscover(folder);
      const found: Folders | null = d === null ? null : { gitDir: d.gitDir, commonDir: d.commonDir, worktreeRoot: d.worktreeRoot };
      const saidLong = longFolders(said);
      const foundLong = found === null ? null : longFolders(found);
      console.log(`${label} (${JSON.stringify(folder)}) discovery: git ${JSON.stringify(said)} | 0.0.119 ${JSON.stringify(found)} | equal ${JSON.stringify(said) === JSON.stringify(found)} | long forms equal ${JSON.stringify(saidLong) === JSON.stringify(foundLong)}`);
      expect(foundLong).toEqual(saidLong);
    });
  }
});
