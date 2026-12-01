// The person's shell asked for their tool homes too, and asked again on a slow timer (lane PW, `pw-person-env`): the
// one boot resolution (`login-shell-path.ts`) prints the tool-home variables beside the PATH; `refreshLoginShell` asks
// again without touching the engine's PATH; a failed or slow answer keeps the last good one; the held folders (the
// broker's card, a bot's shell, downloads, the agents' own rules) take the latest answer.
//
// The rows with a real shell run on the CI runners only (a throwaway HOME whose profile sets a tool home and adds a
// PATH folder after boot); here they are skipped.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyLoginShellPath, forgetLoginShellAnswer, latestLoginShell, LOGIN_SHELL_PATH_END, LOGIN_SHELL_PATH_START, LOGIN_SHELL_PROBE_ENV,
  LOGIN_SHELL_TOOL_VARS, LOGIN_SHELL_TOOLS_END, LOGIN_SHELL_TOOLS_START, loginShellRefresher, parseMarkedPath, parseMarkedToolHomes, profileDigest, profileStamps,
  refreshLoginShell, type ShellRunner,
} from "../src/login-shell-path";
import { personHeldFolders } from "../src/approvals/held-folders";
import { botChildSandboxSettings, hostShellHeldFolders } from "../src/agents/bot-child";
import { MossFence } from "../src/fence/fence";
import { botSandboxSettings } from "../src/fence/sandbox-settings";

const temps: string[] = [];
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "lane-pw-env-"))); temps.push(d); return d; };
afterEach(() => forgetLoginShellAnswer());
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const answer = (tools: Record<string, string>, path: string) =>
  `noise${LOGIN_SHELL_TOOLS_START}${Object.entries(tools).map(([k, v]) => `${k}=${v}\x1f`).join("")}${LOGIN_SHELL_TOOLS_END}${LOGIN_SHELL_PATH_START}${path}${LOGIN_SHELL_PATH_END}`;
const runner = (stdout: string, seen?: Array<Record<string, string | undefined>>): ShellRunner => async (_s, _a, _t, env) => { seen?.push(env); return { kind: "ok", stdout }; };

describe("the tool homes beside the PATH", () => {
  test("parsed by name: only the listed variables, absolute and set; anything else between the markers is dropped", () => {
    const out = parseMarkedToolHomes(answer({ JAVA_HOME: "/opt/jdk", GOROOT: "", PNPM_HOME: "rel/x", AWS_SECRET_ACCESS_KEY: "/dummy123" }, "/usr/bin"));
    expect(out).toEqual({ JAVA_HOME: "/opt/jdk" });
    expect(parseMarkedToolHomes(`${LOGIN_SHELL_PATH_START}/usr/bin${LOGIN_SHELL_PATH_END}`)).toBeUndefined();
    expect(LOGIN_SHELL_TOOL_VARS).toContain("RUSTUP_HOME");
    for (const v of LOGIN_SHELL_TOOL_VARS) expect(v).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
  });

  test("boot: the shell is told it is MOSS asking (a variable a profile can test), and its answer is kept", async () => {
    const seen: Array<Record<string, string | undefined>> = [];
    const env: Record<string, string | undefined> = { PATH: "/usr/bin", SHELL: "/bin/bash" };
    await applyLoginShellPath({ env, run: runner(answer({ JAVA_HOME: "/opt/jdk" }, "/x/bin:/usr/bin"), seen) });
    expect(seen[0]![LOGIN_SHELL_PROBE_ENV]).toBe("1");
    expect(env[LOGIN_SHELL_PROBE_ENV]).toBeUndefined();
    expect(env.PATH).toBe("/x/bin:/usr/bin");
    expect(latestLoginShell()).toMatchObject({ path: ["/x/bin", "/usr/bin"], toolHomes: { JAVA_HOME: "/opt/jdk" } });
  });

  test("a re-run never changes the engine's PATH; a failed, slow or markerless one keeps the last good answer", async () => {
    const env: Record<string, string | undefined> = { PATH: "/usr/bin", SHELL: "/bin/bash" };
    expect(await refreshLoginShell({ env, run: runner(answer({ JAVA_HOME: "/opt/jdk" }, "/later/bin:/usr/bin")) })).toBe(true);
    expect(env.PATH).toBe("/usr/bin");
    const good = latestLoginShell();
    expect(good?.path).toContain("/later/bin");
    expect(await refreshLoginShell({ env, run: async () => ({ kind: "timeout" }) })).toBe(false);
    expect(await refreshLoginShell({ env, run: async () => ({ kind: "error", reason: "exit 1" }) })).toBe(false);
    expect(await refreshLoginShell({ env, run: runner("no markers") })).toBe(false);
    expect(await refreshLoginShell({ env, run: async () => { throw new Error("spawn failed"); } })).toBe(false);
    expect(latestLoginShell()).toBe(good);
    expect(await refreshLoginShell({ env: { ...env, MOSS_LOGIN_SHELL_PATH: "off" }, run: runner(answer({}, "/other")) })).toBe(false);
    expect(latestLoginShell()).toBe(good);
  });

  test.skipIf(process.platform === "win32")("the held folders take the latest answer: its PATH folders and its tool homes (existing folders)", () => {
    const home = temp();
    const jdk = join(home, "jdk"), bin = join(home, "later-bin");
    mkdirSync(jdk); mkdirSync(bin);
    const os = process.platform === "darwin" ? "macos" as const : "linux" as const;
    const held = personHeldFolders(os, home, { PATH: "/usr/bin" }, { path: [bin], toolHomes: { JAVA_HOME: jdk, GOROOT: join(home, "missing") } });
    expect(held.pathFolders).toContain(bin);
    expect(held.toolHomes).toContain(jdk);
    expect(held.toolHomes).not.toContain(join(home, "missing"));
  });

  test.skipIf(process.platform === "win32")("a bot's shell holds them by name (never a write root, nor anything in one)", async () => {
    const home = temp();
    const jdk = join(home, "jdk");
    mkdirSync(jdk);
    await refreshLoginShell({ env: { PATH: "/usr/bin", SHELL: "/bin/bash" }, run: runner(answer({ JAVA_HOME: jdk }, `${join(home, "b")}:/usr/bin`)) });
    const held = hostShellHeldFolders(process.platform === "darwin" ? "macos" : "linux", home);
    expect(held).toContain(jdk);
    expect(held).toContain(join(home, "b"));
  });

  test.skipIf(process.platform === "win32")("drawn: a tool home inside a bot child's root is write-denied there, and never one of its write roots", async () => {
    const home = temp();
    const root = join(home, "work"), jdk = join(home, "work", "jdk");
    mkdirSync(jdk, { recursive: true });
    await refreshLoginShell({ env: { PATH: "/usr/bin", SHELL: "/bin/bash" }, run: runner(answer({ JAVA_HOME: jdk }, "/usr/bin")) });
    const drawn = botChildSandboxSettings({ allowWrite: [root], denyWrite: [], denyRead: [] } as never, {
      os: process.platform === "darwin" ? "macos" : "linux", userHome: home, mossHome: join(home, ".moss"), root, level: undefined,
    }).filesystem;
    expect(drawn?.denyWrite).toContain(jdk);
    expect(drawn?.allowWrite ?? []).not.toContain(jdk);
  });
});

describe("the re-run only when a start file changed (the security reviewer's blocker 1)", () => {
  test.skipIf(process.platform === "win32")("a held start file's change runs the shell once; a file a profile sources by a variable (~/.nvm/nvm.sh) runs it never; no change, no run", async () => {
    const home = temp();
    mkdirSync(join(home, ".nvm"));
    writeFileSync(join(home, ".zshrc"), "export NVM_DIR=\"$HOME/.nvm\"\n\\. \"$NVM_DIR/nvm.sh\"\n");
    writeFileSync(join(home, ".nvm", "nvm.sh"), "true\n");
    let runs = 0;
    const run: ShellRunner = async () => { runs++; return { kind: "ok", stdout: answer({}, "/usr/bin") }; };
    const stamps = () => profileStamps(home, []);
    const r = loginShellRefresher({ env: { PATH: "/usr/bin", SHELL: "/bin/bash" }, run }, { stamps, since: stamps() });
    for (let i = 0; i < 3; i++) expect(await r.tick()).toBe("unchanged");
    // A stamp moved with the content the same (the reviewer's should-fix a: a link count changing the ctime): with the
    // content's digest, nothing runs.
    const d = loginShellRefresher({ env: { PATH: "/usr/bin", SHELL: "/bin/bash" }, run }, { stamps, since: "", digest: () => profileDigest(home, []), sinceDigest: profileDigest(home, []) });
    expect(await d.tick()).toBe("unchanged");
    expect(runs).toBe(0);
    writeFileSync(join(home, ".nvm", "nvm.sh"), "true; echo planted\n");
    expect(await r.tick()).toBe("unchanged");
    expect(runs).toBe(0);
    writeFileSync(join(home, ".zshrc"), "export PATH=\"$HOME/bin:$PATH\"\n");
    expect(await r.tick()).toBe("answered");
    expect(runs).toBe(1);
    for (let i = 0; i < 3; i++) expect(await r.tick()).toBe("unchanged");
    expect(runs).toBe(1);
    // A start file made where there was none counts as a change too.
    writeFileSync(join(home, ".bash_profile"), "true\n");
    expect(await r.tick()).toBe("answered");
    expect(runs).toBe(2);
  });

  test.skipIf(process.platform === "win32")("a start file linked into a write root: its target is write-denied for a bot's shell, so following the link in the stamps lets no bot cause a run", () => {
    const home = temp();
    const dots = join(home, "dotfiles"), moss = join(home, ".moss");
    mkdirSync(dots); mkdirSync(moss);
    writeFileSync(join(dots, "zshrc"), "true\n");
    symlinkSync(join(dots, "zshrc"), join(home, ".zshrc"));
    const os = process.platform === "darwin" ? "macos" as const : "linux" as const;
    const fence = new MossFence({ os, home, mossHome: moss, temp: join(home, "tmp") });
    const policy = fence.forCaller({ kind: "session", sessionId: "s", sessionKind: "bot", bot: "b" } as never).policy();
    const drawn = botSandboxSettings(policy, { mossHome: moss, userHome: home, level: "automatic", grantedWrite: [dots], ownFolders: [], pathFolders: [] }).filesystem;
    expect(drawn?.allowWrite ?? []).toContain(dots);
    expect(drawn?.denyWrite ?? []).toContain(join(dots, "zshrc"));
  });

  test.skipIf(process.platform === "win32")("after a boot that fell back, a bot's sandbox draws and the held folders' reads run no shell; only a start file's change does", async () => {
    const home = temp();
    writeFileSync(join(home, ".bash_profile"), "true\n");
    let runs = 0;
    const run: ShellRunner = async () => { runs++; return runs === 1 ? { kind: "timeout" } : { kind: "ok", stdout: answer({}, "/usr/bin") }; };
    const env: Record<string, string | undefined> = { PATH: "/usr/bin", SHELL: "/bin/bash", HOME: home };
    const stamps = () => profileStamps(home, []);
    const since = stamps();
    expect((await applyLoginShellPath({ env, run, exists: () => false })).source).toBe("fallback");
    const r = loginShellRefresher({ env, run }, { stamps, since });
    const os = process.platform === "darwin" ? "macos" as const : "linux" as const;
    for (let i = 0; i < 5; i++) {
      botChildSandboxSettings({ allowWrite: [home], denyWrite: [], denyRead: [] } as never, { os, userHome: home, mossHome: join(home, ".moss"), root: home, level: undefined });
      hostShellHeldFolders(os, home);
      personHeldFolders(os, home);
      expect(await r.tick()).toBe("unchanged");
    }
    expect(runs).toBe(1);
    appendFileSync(join(home, ".bash_profile"), "# edited\n");
    expect(await r.tick()).toBe("answered");
    expect(runs).toBe(2);
  });

  test.skipIf(process.platform === "win32")("the content hash reads regular files only: a start file that is a FIFO never blocks it", () => {
    const home = temp();
    expect(Bun.spawnSync(["/usr/bin/mkfifo", join(home, ".zshrc")]).exitCode).toBe(0);
    writeFileSync(join(home, ".bashrc"), "true\n");
    const t0 = Date.now();
    const a = profileDigest(home, []);
    expect(Date.now() - t0).toBeLessThan(5_000);
    appendFileSync(join(home, ".bashrc"), "# edited\n");
    expect(profileDigest(home, [])).not.toBe(a);
  });

  test("the LAST marker block is the answer (MOSS prints its own last); answers only grow within a run", async () => {
    const early = answer({ JAVA_HOME: "/fake" }, "/fake/bin");
    const real = answer({ JAVA_HOME: "/opt/jdk" }, "/a/bin:/usr/bin");
    expect(parseMarkedPath(`${early}${real}`)).toBe("/a/bin:/usr/bin");
    expect(parseMarkedToolHomes(`${early}${real}`)).toEqual({ JAVA_HOME: "/opt/jdk" });
    const env = { PATH: "/usr/bin", SHELL: "/bin/bash" };
    await refreshLoginShell({ env, run: runner(real) });
    await refreshLoginShell({ env, run: runner(answer({ JAVA_HOME: "/opt/jdk2" }, "/b/bin")) });
    const now = latestLoginShell()!;
    expect(now.path).toEqual(expect.arrayContaining(["/a/bin", "/b/bin", "/usr/bin"]));
    expect(Object.values(now.toolHomes)).toEqual(expect.arrayContaining(["/opt/jdk", "/opt/jdk2"]));
    expect(now.toolHomes.JAVA_HOME).toBe("/opt/jdk2");
  });
});

// The runners: a real login shell in a throwaway HOME (never the real one), its profile changed after "boot".
const onRunner = process.platform !== "win32" && process.env.CI !== undefined;
describe.skipIf(!onRunner)("PROOF on the runner: a profile that sets a tool home and adds a PATH folder after boot", () => {
  const shells = ["/bin/bash", "/bin/zsh"].filter((s) => existsSync(s));
  for (const shell of shells) {
    test(`${shell}: boot, then the profile changes, then a re-run sees it; the engine's PATH stays; a slow one keeps the answer`, async () => {
      const home = temp();
      const jdk = join(home, "jdk"), later = join(home, "later-bin"), probe = join(home, "probe-bin");
      for (const d of [jdk, later, probe]) mkdirSync(d);
      const profile = shell.endsWith("zsh") ? ".zprofile" : ".bash_profile";
      // The profile sources a file written after boot, and adds a folder only when MOSS is the one asking.
      writeFileSync(join(home, profile), `[ -f "$HOME/later.sh" ] && . "$HOME/later.sh"\nif [ "$${LOGIN_SHELL_PROBE_ENV}" = 1 ]; then PATH="$HOME/probe-bin:$PATH"; fi\nexport PATH\n`);
      const env: Record<string, string | undefined> = { HOME: home, SHELL: shell, PATH: "/usr/bin:/bin", ZDOTDIR: home, PROBE_SECRET: "dummy123" };
      const boot = await applyLoginShellPath({ env, timeoutMs: 15_000 });
      expect(boot.source).toBe("login-shell");
      expect(latestLoginShell()?.path).toContain(probe);
      expect(latestLoginShell()?.path).not.toContain(later);
      expect(latestLoginShell()?.toolHomes.JAVA_HOME).toBeUndefined();
      const bootPath = env.PATH;

      // As shipped: the timer looks at the start files' stamps and runs the shell only when they changed.
      const stamps = () => profileStamps(home, [home]);
      const r = loginShellRefresher({ env, timeoutMs: 15_000 }, { stamps, since: stamps() });
      // A file the profile sources (as `~/.nvm/nvm.sh` is) changed: nothing runs.
      writeFileSync(join(home, "later.sh"), `export JAVA_HOME="$HOME/jdk"\nPATH="$HOME/later-bin:$PATH"\n`);
      expect(await r.tick()).toBe("unchanged");
      expect(latestLoginShell()?.path).not.toContain(later);
      // The person edits their profile: one run, which sees the sourced file too.
      appendFileSync(join(home, profile), "# edited\n");
      expect(await r.tick()).toBe("answered");
      expect(await r.tick()).toBe("unchanged");
      expect(env.PATH).toBe(bootPath);
      expect(latestLoginShell()?.path).toContain(later);
      expect(latestLoginShell()?.toolHomes.JAVA_HOME).toBe(jdk);
      const os = process.platform === "darwin" ? "macos" as const : "linux" as const;
      const held = personHeldFolders(os, home, env);
      expect(held.pathFolders).toContain(later);
      expect(held.toolHomes).toContain(jdk);
      // No other variable comes back (a dummy set in the environment, reported as visible or not).
      console.log(`PROBE_SECRET visible in the answer: ${JSON.stringify(latestLoginShell()).includes("dummy123")}`);
      expect(JSON.stringify(latestLoginShell()).includes("dummy123")).toBe(false);

      const good = latestLoginShell();
      writeFileSync(join(home, "later.sh"), `sleep 20\n`);
      appendFileSync(join(home, profile), "# edited again\n");
      const slow = loginShellRefresher({ env, timeoutMs: 1_000 }, { stamps, since: "" });
      expect(await slow.tick()).toBe("kept");
      expect(latestLoginShell()).toBe(good);
    }, 60_000);
  }
});
