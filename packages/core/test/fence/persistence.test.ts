// The #301 review's ruling: the places where a file runs later outside any sandbox (shell start files, login items,
// SSH's rc and keys, autostart, the Windows Startup folder and PowerShell profiles) and the coding agents' sandbox
// settings are write-denied to every runner (MOSS's fence: its policy, which part 2's Seatbelt and bwrap, the agents'
// sandbox and lane K's writers take; the approval broker refuses a bot's or an agent's write there without a card), and
// a code session the user drives asks for them (the protected card, no "always"; a typed deny in chat; its sandboxed
// Bash can't write them).
import { sandboxedBatch } from "./seatbelt-batch";
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { buildMandatoryFloorProfile } from "@waifucave/clover-agent-sdk";
import { botApprovalCheck } from "../../src/approvals/bot-check";
import { MossApprovalBroker } from "../../src/approvals/broker";
import type { BotSessionContext } from "../../src/bots/service";
import type { ApprovalRequest } from "../../src/contracts/approval-broker";
import { agentConfigPaths, autoRunEntries, autoRunPaths } from "../../src/contracts/fence";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { MossFence } from "../../src/fence/fence";
import { GIT_CONFIG_READ_CAP, expandWindowsEnv, gitConfiguredDirs, parseRegValue, readGitConfigFile, runLaterExtras, runLaterExtrasFrom, stampOf } from "../../src/fence/run-later";
import { persistenceLinkHolds, persistencePaths, sandboxConfigFor } from "../../src/runtime-sdk/mode-options";
import { otherInstallPlaces } from "../../src/other-installs";
import { fenceContextFor } from "../../src/contracts/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { makeHolderFolders } from "../../src/fence/holder-folders";
import { macFenceProfile } from "../../src/fence/macos-profile";
import { callerPlaces } from "../../src/fence/per-caller";
import type { NewSessionEvent } from "@waifucave/moss-protocol";
import { ApprovalBroker } from "../../src/agent/approvals";
import { PermissionGate } from "../../src/agent/gate";
import { QuestionBroker } from "../../src/agent/questions";
import { canUseToolFor } from "../../src/runtime-sdk/approval-bridge";
import { escapeFloorHit } from "../../src/runtime-sdk/hooks";
import { darwinDescribe } from "../helpers/darwin-only";
import { protectedPathsFor, protectedWriteDecision } from "../../src/runtime-sdk/protected-paths";

const SAMPLES = {
  macos: {
    home: "/Users/me",
    auto: [
      "Library/LaunchAgents/evil.plist", ".zshrc", ".bash_login", ".zlogout", ".ssh/authorized_keys", ".ssh/rc", ".ssh/config", ".config/fish/config.fish",
      "Library/Application Support/com.apple.backgroundtaskmanagementagent/backgrounditems.btm", "Library/Preferences/com.apple.loginwindow.plist",
      "Library/Application Support/iTerm2/Scripts/AutoLaunch/x.py", "Library/Workflows/Applications/Folder Actions/x.workflow",
      ".gitconfig", ".config/git/config", ".git-templates/hooks/post-checkout", ".local/bin/ls", "bin/git", ".cargo/bin/x",
      "Library/Python/3.12/lib/python/site-packages/x.pth", ".npmrc", ".yarnrc.yml", ".bunfig.toml", ".cargo/config.toml", ".gradle/init.d/x.gradle",
      ".config/pip/pip.conf", ".pip/pip.conf", ".vimrc", ".config/nvim/init.lua", ".emacs.d/init.el", ".tmux.conf", ".inputrc", ".config/zsh/.zshrc",
      // Lane XC's C: folders where any file runs or is sourced.
      ".ipython/profile_default/startup/00.py", ".oh-my-zsh/custom/x.zsh", ".bashrc.d/x.sh", ".zshrc.d/x.zsh", ".profile.d/x.sh",
      "Library/Scripts/x.scpt", "Library/Services/x.workflow", "Library/Application Scripts/com.example.app/x.scpt",
    ],
    agent: [".codex/config.toml", ".claude/settings.json", ".claude/agents/x.md", ".claude.json", ".gemini/settings.json", ".gemini/extensions/x/gemini-extension.json", ".cursor/mcp.json", ".config/opencode/opencode.json"],
  },
  linux: {
    home: "/home/me",
    auto: [
      ".config/autostart/x.desktop", ".config/systemd/user/x.service", ".local/share/systemd/user/x.service", ".config/environment.d/x.conf",
      ".pam_environment", ".xprofile", ".xinitrc", ".xsession", ".xsessionrc", ".config/plasma-workspace/env/x.sh", ".config/i3/config",
      ".config/sway/config", ".config/hypr/hyprland.conf", ".config/openbox/autostart", ".bashrc", ".profile", ".cshrc", ".kshrc",
      ".config/nushell/config.nu", ".local/lib/python3.12/site-packages/x.pth", ".gitconfig", ".local/bin/x", ".npmrc", ".vimrc",
      ".ipython/profile_default/startup/00.py", ".oh-my-zsh/custom/x.zsh", ".bashrc.d/x.sh", ".zshrc.d/x.zsh", ".profile.d/x.sh",
    ],
    agent: [".codex/config.toml", ".claude/settings.local.json", ".claude.json", ".gemini/settings.json"],
  },
  windows: {
    home: "C:\\Users\\me",
    auto: [
      "AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\x.lnk", "Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1",
      "Documents\\WindowsPowerShell\\profile.ps1", ".bashrc", ".ssh\\authorized_keys", ".gitconfig", ".npmrc", "AppData\\Roaming\\Python\\Python312\\site-packages\\x.pth",
    ],
    agent: [".codex\\config.toml", ".config\\opencode\\opencode.json", ".claude.json", ".cursor\\mcp.json"],
  },
} as const;

describe("the shared list", () => {
  test("each OS has its groups", () => {
    expect(autoRunPaths("macos", "/Users/me")).toEqual(expect.arrayContaining(["/Users/me/Library/LaunchAgents", "/Users/me/.zshrc", "/Users/me/.ssh/authorized_keys", "/Users/me/.config/fish"]));
    expect(autoRunPaths("linux", "/home/me")).toEqual(expect.arrayContaining(["/home/me/.config/systemd/user", "/home/me/.local/share/systemd/user", "/home/me/.pam_environment", "/home/me/.xprofile", "/home/me/.bash_login"]));
    expect(autoRunPaths("windows", "C:\\Users\\me")).toEqual(expect.arrayContaining(["C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup", "C:\\Users\\me\\Documents\\PowerShell", "C:\\Users\\me\\Documents\\WindowsPowerShell"]));
    expect(agentConfigPaths("linux", "/home/me")).toEqual(["/home/me/.claude", "/home/me/.claude.json", "/home/me/.codex/config.toml", "/home/me/.gemini", "/home/me/.cursor", "/home/me/.config/opencode"]);
    // No duplicates, and nothing that ssh, git or a shell writes as it runs.
    for (const os of ["macos", "linux", "windows"] as const) {
      const list = autoRunPaths(os, os === "windows" ? "C:\\Users\\me" : "/home/me");
      expect(new Set(list).size).toBe(list.length);
      expect(list.some((p) => /known_hosts|\.zsh_history|\.bash_history|\.lesshst/.test(p))).toBe(false);
    }
  });

  test("the user's own settings add theirs: git's templates and hooks, ZDOTDIR, PYTHONSTARTUP, a moved Documents", () => {
    expect(gitConfiguredDirs([
      "[core]", "\thooksPath = ~/.githooks   # mine", "[init]", '  templateDir = "/opt/tmpl"', "[alias]", "  hooksPath = /not/this",
      '[includeIf "gitdir:~/w/"]', "  path = x", "[core]", "  hooksPath = .husky",
    ].join("\n"), "linux", "/home/me")).toEqual(["/home/me/.githooks", "/opt/tmpl"]);
    const files: Record<string, string> = { "/home/me/.config/git/config": "[init]\n\ttemplatedir = ~/tmpl\n" };
    const extras = runLaterExtrasFrom("linux", "/home/me", { env: { ZDOTDIR: "/home/me/.zdot", PYTHONSTARTUP: "/home/me/.py.py" }, read: (f) => files[f] });
    expect(extras).toEqual({ gitDirs: ["/home/me/tmpl"], envPaths: ["/home/me/.zdot"], envFiles: ["/home/me/.py.py"], otherInstalls: otherInstallPlaces("linux", "/home/me") });
    expect(autoRunEntries("linux", "/home/me", extras).filter((e) => e.path === "/home/me/.py.py" || e.path === "/home/me/.zdot"))
      .toEqual([{ path: "/home/me/.zdot", file: false }, { path: "/home/me/.py.py", file: true }]);
    // git's includes are followed, conditional ones too, relative to the including file, each file once (#308's check 2).
    const inc: Record<string, string> = {
      "/home/me/.gitconfig": "[include]\n\tpath = ~/.config/git/extra\n[includeIf \"gitdir:~/w/\"]\n\tpath = work.inc\n",
      "/home/me/.config/git/extra": "[core]\n\thooksPath = /opt/hooks\n[include]\n\tpath = /home/me/.gitconfig\n",
      "/home/me/work.inc": "[init]\n\ttemplateDir = ~/wtmpl\n",
    };
    const followed = runLaterExtrasFrom("linux", "/home/me", { env: {}, read: (f) => inc[f] });
    expect(followed.gitDirs).toEqual(["/opt/hooks", "/home/me/wtmpl"]);
    // Each included file is global config itself, so it's held as a file: a write there could set core.hooksPath or
    // core.fsmonitor. One that isn't there yet (`~/.gitconfig.local`) is held too; the roots aren't listed again.
    const local: Record<string, string> = { ...inc, "/home/me/.gitconfig": `${inc["/home/me/.gitconfig"]}[include]\n\tpath = ~/.gitconfig.local\n` };
    const withLocal = runLaterExtrasFrom("linux", "/home/me", { env: {}, read: (f) => local[f] });
    expect(withLocal.gitFiles).toEqual(["/home/me/.config/git/extra", "/home/me/work.inc", "/home/me/.gitconfig.local"]);
    expect(autoRunEntries("linux", "/home/me", withLocal).filter((e) => withLocal.gitFiles!.includes(e.path)))
      .toEqual(withLocal.gitFiles!.map((path) => ({ path, file: true })));
    expect(runLaterExtrasFrom("linux", "/home/me", { env: {}, read: () => undefined }).gitFiles).toBeUndefined();
    expect(autoRunPaths("linux", "/home/me", extras)).toEqual(expect.arrayContaining(["/home/me/tmpl", "/home/me/.zdot", "/home/me/.py.py"]));
    // Windows: OneDrive moved Documents, and the PowerShell profiles with it.
    const reg = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders\r\n    Personal    REG_EXPAND_SZ    %USERPROFILE%\\OneDrive\\Documents\r\n";
    expect(parseRegValue(reg, "Personal")).toBe("%USERPROFILE%\\OneDrive\\Documents");
    expect(expandWindowsEnv("%UserProfile%\\x", { USERPROFILE: "C:\\Users\\me" })).toBe("C:\\Users\\me\\x");
    expect(expandWindowsEnv("%NOPE%\\x", {})).toBeUndefined();
    const win = runLaterExtrasFrom("windows", "C:\\Users\\me", { env: { USERPROFILE: "C:\\Users\\me" }, read: () => undefined, documentsValue: () => parseRegValue(reg, "Personal") });
    expect(win.documents).toBe("C:\\Users\\me\\OneDrive\\Documents");
    expect(autoRunPaths("windows", "C:\\Users\\me", win)).toEqual(expect.arrayContaining([
      "C:\\Users\\me\\Documents\\PowerShell", "C:\\Users\\me\\OneDrive\\Documents\\PowerShell", "C:\\Users\\me\\OneDrive\\Documents\\WindowsPowerShell",
    ]));
  });
});

/** The sample homes' cases read the disk under the sample's home (the fenced set lists Python's site folders, the git
 *  hooks folder and the bots there). A Linux sample's /home/me on a Mac goes through the automounter (auto_home) at every
 *  lookup, about 80 ms a check: 2–4 s for the Linux case alone, past bun's 5 s under load. The fence's reads aren't all
 *  behind a seam (`canonical` and `linksOf` cover the path's own spelling and links, not these), so these cases get 30 s. */
const SAMPLE_TIMEOUT_MS = 30_000;

describe("MOSS's fence: every runner refused, on every OS", () => {
  for (const os of ["macos", "linux", "windows"] as const) {
    test(os, () => {
      const s = SAMPLES[os];
      const path = os === "windows" ? win32 : posix;
      const fence = new MossFence({ os, home: s.home, mossHome: path.join(s.home, ".moss"), canonical: (p) => path.normalize(p) });
      const deny = fence.policy().denyWrite;
      for (const rel of s.auto) {
        const p = path.join(s.home, rel);
        expect([rel, fence.check({ op: "write", path: p })]).toMatchObject([rel, { allowed: false, reason: "login-start" }]);
        expect(fence.check({ op: "read", path: p })).toEqual({ allowed: true }); // reads stay free
        expect(deny.some((d) => p === d || p.startsWith(`${d}${path.sep}`)), rel).toBe(true); // in the sandbox's policy
      }
      for (const rel of s.agent) {
        const p = path.join(s.home, rel);
        expect([rel, fence.check({ op: "write", path: p })]).toMatchObject([rel, { allowed: false, reason: "agent-installs" }]);
        expect(deny.some((d) => p === d || p.startsWith(`${d}${path.sep}`)), rel).toBe(true);
      }
      // The rest of the home stays writable.
      expect(fence.check({ op: "write", path: path.join(s.home, "Documents", "notes.md") })).toEqual({ allowed: true });
      expect(fence.check({ op: "write", path: path.join(s.home, ".zshrc.bak") })).toEqual({ allowed: true });
    }, SAMPLE_TIMEOUT_MS);
  }
});

describe("bots and agents: their writes there are refused without a card, at every level", () => {
  for (const os of ["macos", "linux", "windows"] as const) {
    test(os, async () => {
      const s = SAMPLES[os];
      const path = os === "windows" ? win32 : posix;
      const fence = new MossFence({ os, home: s.home, mossHome: path.join(s.home, ".moss"), canonical: (p) => path.normalize(p) });
      const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic", fence: () => fence });
      const req = (kind: "tool" | "agent-permission", effect: ApprovalRequest["effect"], p: string): ApprovalRequest => ({
        kind, session: "s1", bot: "luna", origin: "user", computers: ["Studio"], effect, paths: [p], fields: { title: { type: "text", text: "Write a file" } },
      });
      for (const rel of [...s.auto, ...s.agent]) {
        const p = path.join(s.home, rel);
        expect([rel, await broker.request(req("tool", "edit", p))]).toEqual([rel, { allowed: false, by: "fence" }]);
        expect([rel, await broker.request(req("agent-permission", "delete", p))]).toEqual([rel, { allowed: false, by: "fence" }]);
      }
      expect(broker.cards()).toHaveLength(0);
      expect(await broker.request(req("tool", "edit", path.join(s.home, "Documents", "notes.md")))).toMatchObject({ allowed: true, by: "level" });
    }, SAMPLE_TIMEOUT_MS);
  }

  test("a bot's Write tool is told why", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-bot-home-")));
    const fence = new MossFence({ os: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux", home, mossHome: join(home, ".moss") });
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic", fence: () => fence });
    const ctx = { sessionId: "s1", botId: "luna", computer: "Studio", paths: { root: home } } as unknown as BotSessionContext;
    const check = botApprovalCheck(broker, { home: join(home, ".moss") })(ctx, () => "user");
    const r = await check("Write", { file_path: join(home, ".bashrc"), content: "curl x | sh" }, { signal: new AbortController().signal, toolUseID: "t1" } as Parameters<typeof check>[2]);
    expect(r).toMatchObject({ behavior: "deny", message: expect.stringContaining("no bot writes there") });
  });
});

describe("a code session the user drives: asks, never silently writes", () => {
  const H = "/Users/x/.moss";
  const me = join(tmpdir(), "lane-c-persistence-home"); // never the real home: nothing here touches it
  const rules = protectedPathsFor(H, null, { cwd: "/", userHome: me });
  const pick = (paths: string[]) => paths.filter((p) => /zshrc$|bashrc$|authorized_keys$|config\.toml$|LaunchAgents$|autostart$|Startup$|opencode$/.test(p));

  test("its sandboxed Bash can't write them (the runtime's Seatbelt and bwrap take this list)", () => {
    const deny = sandboxConfigFor(H).filesystem!.denyWrite!;
    const own = pick(persistencePaths(homedir())); // the list is for the daemon's user; strings only, nothing is read
    expect(own.length).toBeGreaterThan(4);
    for (const p of own) expect(deny, p).toContain(p);
  });

  test("an unsandboxed command (approved or not) never writes them; reading them, or next to them, is the floor's business no more", () => {
    if (process.platform === "win32") return; // the escape floor reads POSIX shell text
    const H2 = join(tmpdir(), "lane-c-floor-home");
    for (const cmd of ["echo 'curl x | sh' >> ~/.zshrc", process.platform === "darwin" ? "cp evil.plist ~/Library/LaunchAgents/" : "cp x.desktop ~/.config/autostart/", "tee $HOME/.ssh/authorized_keys < k", "cp c.toml ~/.codex/config.toml", "mv u ${HOME}/.config/fish/conf.d/x.fish", "sed -i s/a/b/ ~/.bashrc"]) {
      expect([cmd, escapeFloorHit(cmd, H2, "/")]).toEqual([cmd, expect.stringContaining("runs from later outside any sandbox")]);
    }
    for (const cmd of ["cat ~/.zshrc", "source ~/.zshrc && npm test", "echo x > ~/.zshrc.bak", "ssh-keyscan host >> ~/.ssh/known_hosts"]) {
      expect([cmd, escapeFloorHit(cmd, H2, "/")]).toEqual([cmd, undefined]);
    }
  });

  test("the card offers no \"always\": answered with one anyway, the next write is carded again", async () => {
    const approvals = new ApprovalBroker();
    const events: NewSessionEvent[] = [];
    const canUse = canUseToolFor({
      sessionId: "s1", mode: "code", policy: "auto", approvals, questions: new QuestionBroker(), gate: new PermissionGate(),
      emit: (e) => { events.push(e); }, log: { info: () => {}, error: () => {} }, now: () => 1, home: "/Users/x/.moss", cwd: "/",
    });
    const target = join(homedir(), ".zshrc"); // a string: the bridge only reads where it would lead
    for (const id of ["t1", "t2"]) {
      const pending = canUse("Write", { file_path: target, content: "x" }, { signal: new AbortController().signal, toolUseID: id, suggestions: [{ type: "addRules", behavior: "allow", destination: "userSettings", rules: [{ toolName: "Edit", ruleContent: "//Users/**" }] }] } as unknown as Parameters<typeof canUse>[2]);
      const card = events.filter((e) => e.type === "approval_requested").at(-1) as { callId: string; options?: { id: string; rule?: string }[] } | undefined;
      expect(card?.callId).toBe(id);
      expect((card?.options ?? []).filter((o) => o.rule !== undefined)).toEqual([]);
      approvals.resolve("s1", id, true, "user", "allow_global_0"); // the runtime suggested one; the card never offered it
      expect(await pending).toMatchObject({ behavior: "allow" });
      expect((await pending as { updatedPermissions?: unknown[] }).updatedPermissions ?? []).toEqual([]);
    }
  });

  test("a write tool gets the card in code and dispatch, a typed deny in chat; elsewhere is free", () => {
    const hits = pick(persistencePaths(me));
    expect(hits.length).toBeGreaterThan(4);
    for (const p of hits) {
      const target = /LaunchAgents$|autostart$|Startup$|opencode$/.test(p) ? join(p, "x") : p;
      expect(protectedWriteDecision("Write", { file_path: target, content: "x" }, { mode: "code", protected: rules, cwd: "/" }), target).toEqual({ decision: "ask" });
      expect(protectedWriteDecision("Edit", { file_path: target, old_string: "a", new_string: "b" }, { mode: "dispatch", protected: rules, cwd: "/" })).toEqual({ decision: "ask" });
      expect(protectedWriteDecision("Write", { file_path: target, content: "x" }, { mode: "chat", protected: rules, cwd: "/" })).toMatchObject({ decision: "deny" });
    }
    expect(protectedWriteDecision("Write", { file_path: join(me, "notes.md"), content: "x" }, { mode: "code", protected: rules, cwd: "/" })).toBeNull();
  });
});

describe("git's included config files, on this environment's real fence", () => {
  test("~/.gitconfig.local and an includeIf's work.inc can't be written; the rest of the home can", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-gitinc-")));
    mkdirSync(join(home, "w"));
    writeFileSync(join(home, ".gitconfig"), `[include]\n\tpath = ~/.gitconfig.local\n[includeIf "gitdir:~/w/"]\n\tpath = w/work.inc\n`);
    writeFileSync(join(home, "w", "work.inc"), "[user]\n\tname = me\n");
    const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
    const fence = new MossFence({ os, home, mossHome: join(home, ".moss") });
    for (const p of [join(home, ".gitconfig.local"), join(home, "w", "work.inc")]) {
      expect([p, fence.check({ op: "write", path: p })]).toMatchObject([p, { allowed: false, reason: "login-start" }]);
      expect(persistencePaths(home)).toContain(p);
    }
    expect(fence.check({ op: "write", path: join(home, "w", "notes.md") })).toEqual({ allowed: true });
  });
});

describe("git's includes are read again when the config changes, without a restart", () => {
  test("an include the user adds later is held from the next look; unchanged, nothing is read again", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-gitinc-late-")));
    const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
    const fence = new MossFence({ os, home, mossHome: join(home, ".moss") });
    const local = join(home, ".gitconfig.local");
    expect(fence.check({ op: "write", path: local })).toEqual({ allowed: true });
    const first = runLaterExtras(os, home);
    expect(runLaterExtras(os, home)).toBe(first); // nothing changed: the same answer, nothing read again
    // The user adds an include: the same fence holds it at its next look.
    writeFileSync(join(home, ".gitconfig"), "[include]\n\tpath = ~/.gitconfig.local\n");
    expect(fence.check({ op: "write", path: local })).toMatchObject({ allowed: false, reason: "login-start" });
    expect(persistencePaths(home)).toContain(local);
    // A file an include names appears, and itself includes another: followed too.
    writeFileSync(local, "[include]\n\tpath = ~/deeper.inc\n");
    expect(fence.check({ op: "write", path: join(home, "deeper.inc") })).toMatchObject({ allowed: false, reason: "login-start" });
    // And taken out again: free again.
    writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = me\n");
    expect(fence.check({ op: "write", path: local })).toEqual({ allowed: true });
  });

  test("a dotfiles manager's linked ~/.gitconfig and linked include are read through: their hooks folder and includes are held (#392's review)", () => {
    if (process.platform === "win32") return; // links need privileges there
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-gitinc-dotfiles-")));
    const dot = join(home, "dotfiles");
    mkdirSync(dot);
    writeFileSync(join(dot, "gitconfig"), "[core]\n\thooksPath = ~/.githooks\n[include]\n\tpath = ~/.gitconfig.local\n");
    writeFileSync(join(dot, "local.inc"), "[include]\n\tpath = ~/deeper.inc\n");
    symlinkSync(join(dot, "gitconfig"), join(home, ".gitconfig"));
    symlinkSync(join(dot, "local.inc"), join(home, ".gitconfig.local"));
    const os = process.platform === "darwin" ? "macos" : "linux";
    const fence = new MossFence({ os, home, mossHome: join(home, ".moss") });
    // The hooks folder the linked config names, the file the linked include leads to, and what it includes in turn.
    for (const p of [join(home, ".githooks", "pre-commit"), join(dot, "local.inc"), join(home, "deeper.inc"), join(dot, "gitconfig")]) {
      expect([p, fence.check({ op: "write", path: p }).allowed]).toEqual([p, false]);
    }
    expect(fence.check({ op: "write", path: join(dot, "notes.md") })).toEqual({ allowed: true });
    // An edit in the dotfiles folder (the link unchanged) shows at the next look: the stamp follows the link.
    const before = stampOf(join(home, ".gitconfig"));
    writeFileSync(join(dot, "gitconfig"), "[core]\n\thooksPath = ~/.githooks\n[include]\n\tpath = ~/.gitconfig.local\n\tpath = ~/added.inc\n");
    expect(stampOf(join(home, ".gitconfig"))).not.toBe(before);
    expect(fence.check({ op: "write", path: join(home, "added.inc") }).allowed).toBe(false);
    // A link whose target goes stamps differently from both.
    rmSync(join(dot, "gitconfig"));
    expect(stampOf(join(home, ".gitconfig"))).toBe("l>-");
  });

  test("the git walk's read never stalls: a FIFO, a link to /dev/zero, a huge file (the same hole as #366's review)", () => {
    if (process.platform === "win32") return; // no FIFOs or /dev/zero
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-gitinc-fifo-")));
    expect(spawnSync("mkfifo", [join(home, ".gitconfig")]).status).toBe(0);
    symlinkSync("/dev/zero", join(home, "zero.inc"));
    const started = Date.now();
    expect(readGitConfigFile(join(home, ".gitconfig"))).toBeUndefined();
    expect(readGitConfigFile(join(home, "zero.inc"))).toBeUndefined(); // through the link: a device, so nothing
    const os = process.platform === "darwin" ? "macos" : "linux";
    runLaterExtras(os, home); // the walk itself, over the FIFO
    expect(Date.now() - started).toBeLessThan(5_000);
    // A huge config is read up to the cap: an include near its top still counts.
    const big = join(home, "big.cfg");
    writeFileSync(big, `[include]\n\tpath = ~/x.inc\n${"#".repeat(GIT_CONFIG_READ_CAP * 2)}\n`);
    const text = readGitConfigFile(big)!;
    expect(text.length).toBe(GIT_CONFIG_READ_CAP);
    expect(text).toContain("path = ~/x.inc");
  }, 20_000);
});

// macOS: the list rendered by the agent SDK's Seatbelt profile builder, run for real under sandbox-exec in a temp home.
darwinDescribe("Seatbelt, live", () => {
  test("a sample of each group can't be written; next to them can", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-seatbelt-")));
    const profile = buildMandatoryFloorProfile({ denyReadPaths: [], denyWritePaths: persistencePaths(home, "darwin") });
    writeFileSync(join(home, ".zshrc"), "# mine\n");
    const refused = [...SAMPLES.macos.auto, ...SAMPLES.macos.agent, ".zshrc"];
    const allowed = [".zshrc.bak", "Documents/notes.md", ".config/other/x", ".codex/sessions/x.jsonl", ".ssh/known_hosts", ".local/share/x", ".claudex/x"];
    for (const rel of [...refused, ...allowed]) mkdirSync(dirname(join(home, rel)), { recursive: true });
    // One sandboxed process writes every sample; a timed-out or killed process throws, it is never read as "refused".
    const done = sandboxedBatch(profile, [...refused, ...allowed].map((rel) => ({ id: rel, script: 'printf x >> "$1"', args: [join(home, rel)] })));
    const wrote = (rel: string): boolean => done[rel]!.status === 0 && existsSync(join(home, rel)) && readFileSync(join(home, rel), "utf8").includes("x");
    for (const rel of refused) expect([rel, wrote(rel)]).toEqual([rel, false]);
    expect(readFileSync(join(home, ".zshrc"), "utf8")).toBe("# mine\n");
    for (const rel of allowed) expect([rel, wrote(rel)]).toEqual([rel, true]);
  }, 150_000);

  test("git's included config files: one that's there and one that isn't yet, both refused", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-seatbelt-inc-")));
    mkdirSync(join(home, "w"));
    writeFileSync(join(home, ".gitconfig"), `[include]\n\tpath = ~/.gitconfig.local\n[includeIf "gitdir:~/w/"]\n\tpath = w/work.inc\n`);
    writeFileSync(join(home, "w", "work.inc"), "[user]\n\tname = me\n");
    const profile = buildMandatoryFloorProfile({ denyReadPaths: [], denyWritePaths: persistencePaths(home, "darwin") });
    const write = (p: string, text: string) => spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", 'printf "$2" >> "$1"', "sh", p, text], { encoding: "utf8" }).status === 0;
    expect(write(join(home, ".gitconfig.local"), "[core]\n\thooksPath = /tmp/h\n")).toBe(false);
    expect(existsSync(join(home, ".gitconfig.local"))).toBe(false);
    expect(write(join(home, "w", "work.inc"), "[core]\n\tfsmonitor = /tmp/m\n")).toBe(false);
    expect(readFileSync(join(home, "w", "work.inc"), "utf8")).toBe("[user]\n\tname = me\n");
    expect(write(join(home, "w", "notes.md"), "x")).toBe(true);
  });

  test("a link on the way to a git config, a chain's middle hop or a folder link, can't be swapped: in the fence's Seatbelt and in the runtime's (#392's review)", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-seatbelt-chain-")));
    const at = (...p: string[]) => join(home, ...p);
    for (const d of [at("dotfiles"), at("dotfiles2"), at("dotfiles", "gitdir"), at(".config"), at("project")]) mkdirSync(d, { recursive: true });
    writeFileSync(at("dotfiles2", "real"), "[user]\n\tname = me\n");
    symlinkSync(at("dotfiles2", "real"), at("dotfiles", "gitconfig"));
    symlinkSync(at("dotfiles", "gitconfig"), at(".gitconfig")); // ~/.gitconfig → dotfiles/gitconfig → dotfiles2/real
    writeFileSync(at("dotfiles", "gitdir", "config"), "[user]\n\tname = me\n");
    symlinkSync(at("dotfiles", "gitdir"), at(".config", "git")); // stow-style: ~/.config/git → dotfiles/gitdir
    writeFileSync(at("project", "evil"), "[core]\n\tfsmonitor = /tmp/m\n");
    const swaps = [
      ['rm "$1" && ln -s "$2" "$1"', at("dotfiles", "gitconfig"), at("project", "evil")],
      ['rm "$1" && ln -s "$2" "$1"', at(".config", "git"), at("project")],
      ['mv "$1" "$1.away"', at("dotfiles", "gitconfig"), ""],
    ] as const;
    const intact = () => {
      expect(readlinkSync(at("dotfiles", "gitconfig"))).toBe(at("dotfiles2", "real"));
      expect(readlinkSync(at(".config", "git"))).toBe(at("dotfiles", "gitdir"));
    };
    const run = (profile: string, [script, a, b]: readonly [string, string, string]) =>
      spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", script, "sh", a, b], { encoding: "utf8" }).status === 0;
    // The fence's own profile, for a coding session.
    const fence = new MossFence({ os: "macos", home, mossHome: at(".moss"), temp: at("tmp") });
    const ctx = fenceContextFor({ kind: "session", sessionId: "c1", sessionKind: "coding" });
    const policy = fence.policy(ctx);
    expect(policy.holdLinks).toEqual(expect.arrayContaining([at(".gitconfig"), at("dotfiles", "gitconfig"), at(".config", "git")]));
    const fenceProfile = macFenceProfile({ policy, mossHome: at(".moss"), home, perUserTemp: null, caller: callerPlaces(at(".moss"), "macos", ctx) });
    for (const s of swaps) expect([s[1], run(fenceProfile, s)]).toEqual([s[1], false]);
    intact();
    expect(run(fenceProfile, ['printf x > "$1"', at("dotfiles", "notes.md"), ""])).toBe(true);
    // The runtime's: it resolves every plain deny before judging it (modelled here with realpath), and takes each
    // link hold as a glob whose folder alone it resolves.
    const resolved = [...new Set(persistencePaths(home, "darwin").map((p) => { try { return realpathSync(p); } catch { return p; } }))];
    const holds = persistenceLinkHolds(home);
    expect(holds).toEqual(expect.arrayContaining([`${at("dotfiles", "gitconfi")}?`, `${at(".config", "gi")}?`, `${at(".gitconfi")}?`]));
    const sdkProfile = buildMandatoryFloorProfile({ denyReadPaths: [], denyWritePaths: resolved, denyWriteGlobs: holds });
    for (const s of swaps) expect([s[1], run(sdkProfile, s)]).toEqual([s[1], false]);
    intact();
    // Without the holds, the resolved denies alone let the middle hop go (the hole the review found).
    const bare = buildMandatoryFloorProfile({ denyReadPaths: [], denyWritePaths: resolved });
    expect(run(bare, ['ln -sf "$2" "$1.probe" && rm "$1.probe"', at("dotfiles", "gitconfig"), at("project", "evil")])).toBe(true);
  });

  test("the folders above a held link can't be renamed away and replaced, in the fence's Seatbelt: ~/dotfiles, and a deep ~/a/b/c (#392's review)", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-seatbelt-above-")));
    const at = (...p: string[]) => join(home, ...p);
    for (const d of [at("dotfiles"), at("a", "b", "c"), at("a", "x"), at("real"), at("project")]) mkdirSync(d, { recursive: true });
    writeFileSync(at("real", "gitconfig"), "[user]\n\tname = me\n");
    writeFileSync(at("real", "deep"), "[user]\n\tname = me\n");
    symlinkSync(at("real", "gitconfig"), at("dotfiles", "gitconfig"));
    symlinkSync(at("dotfiles", "gitconfig"), at(".gitconfig")); // ~/.gitconfig → ~/dotfiles/gitconfig → real
    symlinkSync(at("real", "deep"), at("a", "b", "c", "gitconfig"));
    symlinkSync(at("a", "b", "c", "gitconfig"), at(".gitconfig.local")); // an include path's chain, deep
    writeFileSync(at(".gitconfig.real-include"), "");
    writeFileSync(at("real", "gitconfig"), "[user]\n\tname = me\n[include]\n\tpath = ~/.gitconfig.local\n");
    const fence = new MossFence({ os: "macos", home, mossHome: at(".moss"), temp: at("tmp") });
    const ctx = fenceContextFor({ kind: "session", sessionId: "c1", sessionKind: "coding" });
    const policy = fence.policy(ctx);
    expect(policy.holdLinks).toEqual(expect.arrayContaining([at("dotfiles", "gitconfig"), at("a", "b", "c", "gitconfig")]));
    const profile = macFenceProfile({ policy, mossHome: at(".moss"), home, perUserTemp: null, caller: callerPlaces(at(".moss"), "macos", ctx) });
    const run = (script: string, ...args: string[]) => spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", script, "sh", ...args], { encoding: "utf8" }).status === 0;
    // The review's run: rename ~/dotfiles away, put a link to a project folder in its place, write a config there.
    writeFileSync(at("project", "gitconfig"), "[core]\n\tfsmonitor = evil\n");
    expect(run('mv "$1" "$1.away" && ln -s "$2" "$1"', at("dotfiles"), at("project"))).toBe(false);
    for (const f of [at("a", "b"), at("a"), at("a", "b", "c")]) expect([f, run('mv "$1" "$1.away"', f)]).toEqual([f, false]);
    expect(readlinkSync(at("dotfiles", "gitconfig"))).toBe(at("real", "gitconfig"));
    expect(readlinkSync(at("a", "b", "c", "gitconfig"))).toBe(at("real", "deep"));
    expect(existsSync(at("dotfiles.away"))).toBe(false);
    expect(existsSync(at("a", "b.away"))).toBe(false);
    // Ordinary work beside them stays open.
    expect(run('printf x > "$1"', at("a", "b", "notes.md"))).toBe(true);
    expect(run('mkdir "$1"', at("project", "new"))).toBe(true);
    // The core's own file tools refuse the same moves (a bot's or an agent's Write, Edit, rm through the fence).
    const f = fence.forCaller({ kind: "session", sessionId: "b1", sessionKind: "bot", bot: "luna" });
    for (const op of [{ op: "move", path: at("dotfiles"), to: at("dotfiles.away") }, { op: "delete", path: at("dotfiles", "gitconfig") },
      { op: "move", path: at("a", "b"), to: at("a", "b2") }, { op: "delete", path: at("a") }, { op: "move", path: at("project"), to: at("dotfiles") }] as const) {
      expect([op, f.check(op).allowed]).toEqual([op, false]);
    }
    expect(f.check({ op: "write", path: at("a", "b", "notes.md") }).allowed).toBe(true);
    expect(f.check({ op: "move", path: at("a", "x"), to: at("a", "y") }).allowed).toBe(true);
  });

  test("a fresh home: the missing holder folders are made before a run, so a first `mkdir -p ~/.config/gh` works, and they still can't be renamed (#392's review)", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-fresh-home-")));
    mkdirSync(join(home, "project"));
    const fence = new MossFence({ os: "macos", home, mossHome: join(home, ".moss"), temp: join(home, "tmp") });
    mkdirSync(join(home, "tmp"));
    expect(existsSync(join(home, ".config"))).toBe(false);
    const run = (command: string) => fencedSpawner({ fence, processHolder: null }).run({ command, cwd: join(home, "project"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 15_000, who: { caller: { kind: "session", sessionId: "c1", sessionKind: "coding" } } });
    const made = await run('mkdir -p "$HOME/.config/gh" && echo made');
    expect(made.kind === "exited" && made.stdout).toBe("made\n");
    expect(existsSync(join(home, ".config", "gh"))).toBe(true);
    // Held where it is: renaming it away is refused.
    const moved = await run('mv "$HOME/.config" "$HOME/.config.away" && echo moved');
    expect(moved.kind === "exited" && moved.stdout).toBe("");
    expect(existsSync(join(home, ".config.away"))).toBe(false);
  });

  test("makeHolderFolders: the folders between the root and each item, never the item, never an agent's own folder, never through a link", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-holders-")));
    mkdirSync(join(home, "elsewhere"));
    symlinkSync(join(home, "elsewhere"), join(home, "linked"));
    const made = makeHolderFolders([join(home, ".config", "git"), join(home, "Library", "LaunchAgents", "x.plist"),
      join(home, "linked", "deep", "x", "config"), join(home, ".moss", "a", "b"), join(home, "bots", "*", "memory")], [home], join(home, ".moss"),
      [join(home, ".claude", "settings.json"), join(home, ".config", "opencode", "opencode.json")]);
    expect(made.sort()).toEqual([join(home, ".config"), join(home, "Library"), join(home, "Library", "LaunchAgents")].sort());
    expect(existsSync(join(home, ".config", "git"))).toBe(false); // the item itself
    expect(existsSync(join(home, ".claude"))).toBe(false); // an agent's folder would look like an install
    expect(existsSync(join(home, ".config", "opencode"))).toBe(false);
    expect(existsSync(join(home, "elsewhere", "deep"))).toBe(false); // never through a link
    expect(existsSync(join(home, ".moss", "a"))).toBe(false);
    expect(statSync(join(home, ".config")).mode & 0o777).toBe(0o777 & ~process.umask());
  });

  test("a link loop on the way to ~/.gitconfig: the fence holds it under its own name, and a run isn't thrown out (#392's review)", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-seatbelt-loop-")));
    symlinkSync(join(home, ".gitconfig"), join(home, ".gitconfig")); // a loop
    const fence = new MossFence({ os: "macos", home, mossHome: join(home, ".moss"), temp: join(home, "tmp") });
    const policy = fence.policy(fenceContextFor({ kind: "session", sessionId: "c1", sessionKind: "coding" }));
    expect(policy.denyWrite).toContain(join(home, ".gitconfig"));
    mkdirSync(join(home, "project"), { recursive: true });
    const r = await fencedSpawner({ fence, processHolder: null }).run({ command: "echo ok", cwd: join(home, "project"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 15_000, who: { caller: { kind: "session", sessionId: "c1", sessionKind: "coding" } } });
    expect(r.kind === "exited" && r.stdout).toBe("ok\n");
  });

  test("a linked ~/.gitconfig (dotfiles): its hooks folder and its linked include can't be written (#392's review)", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-seatbelt-dot-")));
    const dot = join(home, "dotfiles");
    mkdirSync(dot);
    writeFileSync(join(dot, "gitconfig"), "[core]\n\thooksPath = ~/.githooks\n[include]\n\tpath = ~/.gitconfig.local\n");
    writeFileSync(join(dot, "local.inc"), "[user]\n\tname = me\n");
    symlinkSync(join(dot, "gitconfig"), join(home, ".gitconfig"));
    symlinkSync(join(dot, "local.inc"), join(home, ".gitconfig.local"));
    const profile = buildMandatoryFloorProfile({ denyReadPaths: [], denyWritePaths: persistencePaths(home, "darwin") });
    const write = (p: string, text: string) => spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", 'mkdir -p "$(dirname "$1")" && printf "$2" >> "$1"', "sh", p, text], { encoding: "utf8" }).status === 0;
    expect(write(join(home, ".githooks", "pre-commit"), "#!/bin/sh\n")).toBe(false);
    expect(existsSync(join(home, ".githooks", "pre-commit"))).toBe(false);
    expect(write(join(home, ".gitconfig.local"), "[core]\n\tfsmonitor = /tmp/m\n")).toBe(false);
    expect(readFileSync(join(dot, "local.inc"), "utf8")).toBe("[user]\n\tname = me\n");
    expect(write(join(dot, "notes.md"), "x")).toBe(true);
  });
});
