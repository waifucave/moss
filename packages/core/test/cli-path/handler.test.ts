// "Use moss in the terminal" end to end on throwaway homes: the switch's get and set over real files (the person's home and the
// MOSS home are temp folders, never the account's), the link to the engine, and a new zsh, bash and fish started with that temp
// HOME finding `moss` where the link is. Nothing here runs `moss`: the engine is a dummy file.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliPathHandler, LINE_MARK, MADE_MARK, type CliPathDeps, type StoredPath, type UserPathStore } from "../../src/cli-path";
import { linkValue } from "../../src/cli-path/link";
import { darwinTest, onDarwin } from "../helpers/darwin-only";

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

/** A person's home and a MOSS home in it, with a dummy engine at the home's engine place. */
function world(o: { engine?: boolean } = {}): { home: string; moss: string; engine: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-path-")));
  roots.push(root);
  const home = join(root, "person");
  const moss = join(home, ".moss");
  const engine = join(moss, "bin", "daemon", "moss-core");
  mkdirSync(join(moss, "bin", "daemon"), { recursive: true });
  if (o.engine !== false) { writeFileSync(engine, "#!/bin/sh\nexit 0\n"); chmodSync(engine, 0o755); }
  return { home, moss, engine };
}

function deps(w: { home: string; moss: string }, shell: string, extra: Partial<CliPathDeps> = {}): CliPathDeps {
  return { os: "linux", home: w.home, mossHome: w.moss, servesDefaultHome: true, execPath: "/usr/local/bin/bun", accountShell: () => shell, env: {}, ...extra };
}

const read = (p: string): string => readFileSync(p, "utf8");

describe.skipIf(process.platform === "win32")("macOS and Linux", () => {
  test("zsh: on adds the line to .zshrc once and links bin/moss to the engine; off removes exactly that and the link", async () => {
    const w = world();
    const rc = join(w.home, ".zshrc");
    mkdirSync(w.home, { recursive: true });
    writeFileSync(rc, "export A=1\nsource ~/.aliases");
    const h = cliPathHandler(deps(w, "/bin/zsh", { os: "macos" }));
    expect(await h.get()).toEqual({ available: true, on: false, say: "New terminal windows see the change; windows already open don't." });
    const on = await h.set(true);
    expect(on.on).toBe(true);
    expect(on.say).toContain("New terminal windows");
    expect(read(rc)).toBe(`export A=1\nsource ~/.aliases\ncase ":$PATH:" in *":$HOME/.moss/bin:"*) ;; *) export PATH="$HOME/.moss/bin:$PATH" ;; esac ${LINE_MARK}`);
    expect(readlinkSync(join(w.moss, "bin", "moss"))).toBe("daemon/moss-core");
    await h.set(true);
    expect(read(rc).split(LINE_MARK).length).toBe(2);
    expect((await h.set(false)).on).toBe(false);
    expect(read(rc)).toBe("export A=1\nsource ~/.aliases");
    expect(existsSync(join(w.moss, "bin", "moss"))).toBe(false);
    // Nothing else in the home was made.
    expect(existsSync(join(w.home, ".zprofile")) || existsSync(join(w.home, ".bash_profile")) || existsSync(join(w.home, ".profile"))).toBe(false);
  });

  test("a missing file is created with the made mark and removed at off; an existing empty one is kept", async () => {
    const w = world();
    const h = cliPathHandler(deps(w, "/bin/zsh"));
    await h.set(true);
    expect(read(join(w.home, ".zshrc"))).toContain(MADE_MARK);
    await h.set(false);
    expect(existsSync(join(w.home, ".zshrc"))).toBe(false);
    writeFileSync(join(w.home, ".zshrc"), "");
    await h.set(true);
    await h.set(false);
    expect(existsSync(join(w.home, ".zshrc"))).toBe(true);
    expect(read(join(w.home, ".zshrc"))).toBe("");
  });

  test("bash on macOS: the login file that exists (.profile), never a new .bash_profile beside it", async () => {
    const w = world();
    mkdirSync(w.home, { recursive: true });
    writeFileSync(join(w.home, ".profile"), "export P=1\n");
    const h = cliPathHandler(deps(w, "/bin/bash", { os: "macos" }));
    expect((await h.set(true)).on).toBe(true);
    expect(existsSync(join(w.home, ".bash_profile"))).toBe(false);
    expect(existsSync(join(w.home, ".bashrc"))).toBe(false);
    expect(read(join(w.home, ".profile"))).toContain(LINE_MARK);
    await h.set(false);
    expect(read(join(w.home, ".profile"))).toBe("export P=1\n");
  });

  test("bash on Linux: .bashrc and the login file (a new .profile when there is none); both made files go at off", async () => {
    const w = world();
    const h = cliPathHandler(deps(w, "/usr/bin/bash"));
    expect((await h.set(true)).on).toBe(true);
    expect(read(join(w.home, ".bashrc"))).toContain(MADE_MARK);
    expect(read(join(w.home, ".profile"))).toContain(MADE_MARK);
    expect(existsSync(join(w.home, ".bash_profile"))).toBe(false);
    await h.set(false);
    expect(existsSync(join(w.home, ".bashrc")) || existsSync(join(w.home, ".profile"))).toBe(false);
  });

  test("fish: its own conf.d file, only when fish is the account's shell; off removes one MOSS made, whatever the shell is now", async () => {
    const w = world();
    const h = cliPathHandler(deps(w, "/usr/bin/fish"));
    await h.set(true);
    const f = join(w.home, ".config", "fish", "conf.d", "moss.fish");
    expect(read(f)).toBe(`if not contains -- "$HOME/.moss/bin" $PATH; set -gx PATH "$HOME/.moss/bin" $PATH; end ${MADE_MARK}\n`);
    await h.set(false);
    expect(existsSync(f)).toBe(false);
    expect(existsSync(join(w.home, ".config", "fish", "conf.d"))).toBe(true);
    // zsh with fish's config folder there: no fish file.
    const z = cliPathHandler(deps(w, "/bin/zsh"));
    expect((await z.set(true)).on).toBe(true);
    expect(existsSync(f)).toBe(false);
    expect(existsSync(join(w.home, ".zshrc"))).toBe(true);
    await z.set(false);
    // A fish file MOSS made while fish was the shell goes at off from zsh.
    await h.set(true);
    expect(existsSync(f)).toBe(true);
    await z.set(false);
    expect(existsSync(f) || existsSync(join(w.home, ".zshrc"))).toBe(false);
  });

  test.skipIf(process.getuid?.() === 0)("a startup file that can't be read (mode 000) keeps its bytes: on writes nothing, off leaves it, and the result names it", async () => {
    const w = world();
    mkdirSync(w.home, { recursive: true });
    const rc = join(w.home, ".zshrc");
    writeFileSync(rc, "export SECRET_ALIAS=1\n");
    chmodSync(rc, 0o000);
    try {
      const h = cliPathHandler(deps(w, "/bin/zsh"));
      const on = await h.set(true);
      expect(on.on).toBe(false);
      expect(on.say).toBe(`${rc} couldn't be read, so MOSS left it as it is.`);
      expect(existsSync(join(w.moss, "bin", "moss"))).toBe(false);
      expect((await h.set(false)).say).toBe(`${rc} couldn't be read, so MOSS left it as it is.`);
    } finally { chmodSync(rc, 0o644); }
    expect(read(rc)).toBe("export SECRET_ALIAS=1\n");
  });

  test("a .zshrc that is a symbolic link to nothing is left as it is, on and off, and the result names it", async () => {
    const w = world();
    mkdirSync(w.home, { recursive: true });
    const rc = join(w.home, ".zshrc");
    symlinkSync(join(w.home, "dotfiles", "zshrc-not-there"), rc);
    const h = cliPathHandler(deps(w, "/bin/zsh"));
    expect((await h.set(true)).say).toBe(`${rc} couldn't be read, so MOSS left it as it is.`);
    expect(readlinkSync(rc)).toBe(join(w.home, "dotfiles", "zshrc-not-there"));
    expect(existsSync(join(w.home, "dotfiles"))).toBe(false);
    await h.set(false);
    expect(lstatSync(rc).isSymbolicLink()).toBe(true);
    expect(readlinkSync(rc)).toBe(join(w.home, "dotfiles", "zshrc-not-there"));
  });

  test("the shell comes from the account (the password database) before $SHELL", async () => {
    const w = world();
    await cliPathHandler(deps(w, "/bin/zsh", { env: { SHELL: "/bin/bash" } })).set(true);
    expect(existsSync(join(w.home, ".zshrc"))).toBe(true);
    expect(existsSync(join(w.home, ".bashrc"))).toBe(false);
    const w2 = world();
    await cliPathHandler(deps(w2, "", { env: { SHELL: "/bin/bash" } })).set(true);
    expect(existsSync(join(w2.home, ".bashrc"))).toBe(true);
  });

  test("off takes the line out of every file it is in, whatever the shell is now", async () => {
    const w = world();
    await cliPathHandler(deps(w, "/bin/zsh")).set(true);
    await cliPathHandler(deps(w, "/bin/bash")).set(false);
    expect(existsSync(join(w.home, ".zshrc"))).toBe(false);
  });

  test("a shell MOSS has no line for: not available, and nothing written", async () => {
    const w = world();
    const h = cliPathHandler(deps(w, "/bin/tcsh"));
    const s = await h.set(true);
    expect(s).toMatchObject({ available: false, on: false });
    expect(s.say).toContain("tcsh");
    expect(existsSync(join(w.moss, "bin", "moss"))).toBe(false);
  });

  test("another home than the default, or no engine to name: not available, and nothing written", async () => {
    const w = world();
    expect(await cliPathHandler(deps(w, "/bin/zsh", { servesDefaultHome: false })).set(true)).toMatchObject({ available: false, on: false });
    const bare = world({ engine: false });
    expect(await cliPathHandler(deps(bare, "/bin/zsh")).set(true)).toMatchObject({ available: false, on: false });
    expect(existsSync(join(w.home, ".zshrc")) || existsSync(join(bare.home, ".zshrc"))).toBe(false);
  });

  test("the link: absolute to a running engine with no home copy, replaced when the target moves, refreshed at start", async () => {
    const w = world({ engine: false });
    const elsewhere = join(w.home, "app", "moss-core");
    mkdirSync(join(w.home, "app"), { recursive: true });
    writeFileSync(elsewhere, "");
    const h = cliPathHandler(deps(w, "/bin/zsh", { execPath: elsewhere }));
    await h.set(true);
    const link = join(w.moss, "bin", "moss");
    expect(readlinkSync(link)).toBe(elsewhere);
    // The engine install places the home's copy: the link still works (on), and the next start points it at the copy.
    writeFileSync(w.engine, "");
    expect((await h.get()).on).toBe(true);
    h.refreshLink();
    expect(readlinkSync(link)).toBe("daemon/moss-core");
    expect((await h.get()).on).toBe(true);
    // A start never makes a link that isn't there, nor touches a startup file.
    await h.set(false);
    h.refreshLink();
    expect(existsSync(link)).toBe(false);
  });

  test("a file at bin/moss that isn't MOSS's link is left as it is", async () => {
    const w = world();
    writeFileSync(join(w.moss, "bin", "moss"), "mine");
    const s = await cliPathHandler(deps(w, "/bin/zsh")).set(true);
    expect(s.available).toBe(false);
    expect(read(join(w.moss, "bin", "moss"))).toBe("mine");
    expect(existsSync(join(w.home, ".zshrc"))).toBe(false);
  });

  test("a startup file that is a symbolic link (dotfiles): the file it names is edited, the link and the mode stay", async () => {
    const w = world();
    mkdirSync(join(w.home, "dotfiles"), { recursive: true });
    const real = join(w.home, "dotfiles", "zshrc");
    writeFileSync(real, "export D=1\n");
    chmodSync(real, 0o600);
    symlinkSync(real, join(w.home, ".zshrc"));
    const h = cliPathHandler(deps(w, "/bin/zsh"));
    await h.set(true);
    expect(lstatSync(join(w.home, ".zshrc")).isSymbolicLink()).toBe(true);
    expect(read(real)).toContain(LINE_MARK);
    expect(statSync(real).mode & 0o777).toBe(0o600);
    await h.set(false);
    expect(read(real)).toBe("export D=1\n");
  });

  test("the state is read from the files: a line the person deleted by hand shows off", async () => {
    const w = world();
    const h = cliPathHandler(deps(w, "/bin/zsh"));
    await h.set(true);
    writeFileSync(join(w.home, ".zshrc"), "");
    expect((await h.get()).on).toBe(false);
  });
});

describe("Windows (the registry behind a fake)", () => {
  // The link's file is written with the OS's own paths: on a Windows runner only (cli · windows-x64).
  test.skipIf(process.platform !== "win32")("on: moss.cmd beside the engine and the folder on the user's Path; off: both gone", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-cli-path-win-")));
    roots.push(root);
    const moss = join(root, ".moss");
    mkdirSync(join(moss, "bin", "daemon"), { recursive: true });
    writeFileSync(join(moss, "bin", "daemon", "moss-core.exe"), "");
    let reg: StoredPath | null = { value: "%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps", kind: "REG_EXPAND_SZ" };
    let broadcasts = 0;
    const store: UserPathStore = { read: async () => reg, write: async (v) => { reg = v.value === "" ? null : v; }, broadcast: async () => { broadcasts++; return true; } };
    // Windows paths on any runner: the test names them with win32 joins through the handler's own (os: "windows").
    const h = cliPathHandler({ os: "windows", home: root, mossHome: moss, servesDefaultHome: true, execPath: "C:\\x\\bun.exe", env: {}, userPath: store });
    expect((await h.get()).on).toBe(false);
    expect((await h.set(true)).on).toBe(true);
    expect(read(join(moss, "bin", "moss.cmd"))).toBe(linkValue(moss, join(moss, "bin", "daemon", "moss-core.exe"), "windows"));
    expect(read(join(moss, "bin", "moss.cmd"))).toContain('@"%~dp0daemon\\moss-core.exe" %*');
    expect(reg?.value).toBe(`%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;${join(moss, "bin")}`);
    expect(broadcasts).toBe(1);
    expect((await h.set(false)).on).toBe(false);
    expect(reg?.value).toBe("%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps");
    expect(existsSync(join(moss, "bin", "moss.cmd"))).toBe(false);
    // Off when the registry refuses: the link still goes, and the result says the Path wasn't changed.
    await h.set(true);
    store.write = async () => { throw new Error("refused"); };
    const off = await h.set(false);
    expect(off.say).toBe("Your Path couldn't be changed. Try again in a moment.");
    expect(existsSync(join(moss, "bin", "moss.cmd"))).toBe(false);
  });

  test("the .cmd names the home's engine beside it, or another engine by its full path", () => {
    expect(linkValue("C:\\Users\\P\\.moss", "C:\\Users\\P\\.moss\\bin\\daemon\\moss-core.exe", "windows")).toBe('@rem MOSS: Use moss in the terminal\r\n@"%~dp0daemon\\moss-core.exe" %*\r\n');
    expect(linkValue("C:\\Users\\P\\.moss", "C:\\Program Files\\MOSS Code\\resources\\daemon\\moss-core.exe", "windows")).toContain('@"C:\\Program Files\\MOSS Code\\resources\\daemon\\moss-core.exe" %*');
  });
});

/** Whether a shell is on this machine (a row for a missing one is skipped by name, never passed silently). */
function shellAt(name: string): string | undefined {
  for (const d of ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"]) if (existsSync(join(d, name))) return join(d, name);
  return undefined;
}

/** A new login, interactive shell on the temp home: minimal environment, no stdin, bounded; what `command -v moss` printed. */
function newShellFinds(shell: string, args: string[], home: string): string {
  const r = spawnSync(shell, args, {
    env: { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TERM: "dumb", LANG: "C" },
    stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 20_000, cwd: home,
  });
  return (r.stdout ?? "").trim().split("\n").filter((l) => l.startsWith("/")).pop() ?? "";
}

/** One row: `command -v moss` in a new shell of this kind finds `<MOSS home>/bin/moss` after on, still after the engine's copy is replaced, and not after off. */
async function shellRow(at: string, os: "macos" | "linux"): Promise<void> {
  const args = ["-lic", "command -v moss"];
  const w = world();
  mkdirSync(w.home, { recursive: true });
  const h = cliPathHandler(deps(w, at, { os }));
  const ours = join(w.moss, "bin", "moss");
  expect(newShellFinds(at, args, w.home)).not.toBe(ours);
  expect((await h.set(true)).on).toBe(true);
  expect(newShellFinds(at, args, w.home)).toBe(ours);
  // An update replaces the engine's copy: the link names its place, and a new shell still finds it.
  renameSync(w.engine, `${w.engine}.old`);
  writeFileSync(w.engine, "#!/bin/sh\nexit 0\n");
  chmodSync(w.engine, 0o755);
  h.refreshLink();
  expect(newShellFinds(at, args, w.home)).toBe(ours);
  await h.set(false);
  expect(newShellFinds(at, args, w.home)).not.toBe(ours);
}

describe.skipIf(process.platform === "win32")("a new terminal's shell finds moss (temp HOME)", () => {
  const os = onDarwin ? "macos" : "linux";
  const zsh = shellAt("zsh"), bash = shellAt("bash"), fish = shellAt("fish");
  // Every Mac has zsh, its default shell (the macOS job runs this file: it imports the darwin-only helper).
  darwinTest("zsh on macOS: `zsh -lic` finds <MOSS home>/bin/moss after on, not after off", () => shellRow(zsh!, "macos"), 60_000);
  // bash is on both runners.
  test.if(bash !== undefined)("bash: `bash -lic` finds <MOSS home>/bin/moss after on, not after off", () => shellRow(bash!, os), 60_000);
  // Skipped where they aren't installed (most Linux runners have neither).
  test.if(!onDarwin && zsh !== undefined)("zsh on Linux, where installed: `zsh -lic` finds it after on, not after off", () => shellRow(zsh!, "linux"), 60_000);
  test.if(fish !== undefined)("fish, where installed: `fish -lic` finds it after on, not after off", () => shellRow(fish!, os), 60_000);
});
