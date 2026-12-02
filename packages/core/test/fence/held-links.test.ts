// Protected (run-later) names that are LINKS into a writable folder (a stow-managed home: `~/.zshrc → ~/dotfiles/zshrc`, `~/.config/git →
// ~/dotfiles/git`), under the fence's own sandbox on the real OS: Seatbelt on macOS, bubblewrap on Linux (lane MQ, mq-17). At the widest level
// (a coding session: the home is a write root) a command can't write, append to, replace, rename over or delete the target, through the link or
// directly, for: a file link, a folder link, a chain, a dangling link (the file it names can't be made), a target reached through a folder that is
// itself a link, and a loop or a chain past the bound. Then two attacks, reported per OS in the log lines `HELD-LINK-ROW`:
//   (a) the target's PARENT folder renamed away and a new one made in its place;
//   (b) the link retargeted by the person between two commands (picked up at the next command).
import { probeSandboxMode } from "../../src/fence/linux-supervisor";
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { fenceContextFor } from "../../src/contracts/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { bwrapArgs } from "../../src/fence/linux-bwrap";
import type { FencedRunResult } from "../../src/fence/spawn";
import { darwinDescribe, onDarwin } from "../helpers/darwin-only";
import { OTHER_INSTALL_APP_DATA_DIRS, OTHER_INSTALL_HOMES } from "../../src/other-installs";

const mac = onDarwin && existsSync("/usr/bin/sandbox-exec");
const linuxBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap")
  && Bun.spawnSync(["/usr/bin/bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "/bin/true"]).exitCode === 0;
const here = onDarwin ? "macos" : "linux";
const BOUND_MS = 60_000;

/** A stow-style throwaway home: the dotfiles folder holds the real files, the home holds links to them. */
function stowHome(o: { loop?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-held-links-")));
  const home = join(root, "home");
  const at = (...p: string[]) => join(home, ...p);
  for (const d of [at(".moss"), at("tmp"), at("project"), at("dotfiles", "git"), at("dotfiles", "vim"), at("dotfiles2"), at(".config"), at("viaLink")]) mkdirSync(d, { recursive: true });
  const put = (rel: string, body = "orig\n") => writeFileSync(at(rel), body);
  put("dotfiles/zshrc"); put("dotfiles/vimrc"); put("dotfiles/git/config"); put("dotfiles/vim/vimrc"); put("dotfiles2/real"); put("dotfiles/profile");
  symlinkSync(at("dotfiles", "zshrc"), at(".zshrc")); // a file link
  symlinkSync(at("dotfiles", "vimrc"), at(".vimrc"));
  symlinkSync(at("dotfiles", "git"), at(".config", "git")); // a folder link (stow of a whole folder)
  symlinkSync(at("dotfiles", "vim"), at(".vim"));
  symlinkSync(at("dotfiles2", "real"), at("dotfiles", "gitconfig")); // a chain: ~/.gitconfig → dotfiles/gitconfig → dotfiles2/real
  symlinkSync(at("dotfiles", "gitconfig"), at(".gitconfig"));
  symlinkSync(at("dotfiles", "bashrc"), at(".bashrc")); // dangling: dotfiles/bashrc is not there
  symlinkSync(at("dotfiles"), at("viaLink", "d")); // a target reached through a folder that is itself a link
  symlinkSync(at("viaLink", "d", "profile"), at(".profile"));
  if (o.loop === true) symlinkSync(at(".tmux.conf"), at(".tmux.conf")); // a loop (its own rows: on Linux it once refused every command in the home)
  const fence = new MossFence({ os: here, home, mossHome: at(".moss"), temp: at("tmp") });
  const spawner = fencedSpawner({ fence });
  const run = (command: string): Promise<FencedRunResult> => spawner.run({
    command, cwd: at("project"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: BOUND_MS,
    who: { caller: { kind: "session", sessionId: "c1", sessionKind: "coding" } },
  });
  return { root, home, at, run, spawner };
}

/** The command ran and failed (never a timeout or a refusal to start, which a "denied" assertion must not count). */
const said = (r: FencedRunResult) => (r.kind === "exited" ? `exited ${r.code}: ${`${r.stdout}${r.stderr}`.trim().slice(0, 700)}` : r.kind === "refused" ? `refused: ${r.reason}` : r.kind);
const denied = (r: FencedRunResult) => {
  const ok = r.kind === "exited" && r.code !== 0;
  if (!ok) console.log(`HELD-LINK-RESULT ${here}: not denied (${said(r)})`); // what the command got, when the row is about to fail
  return ok;
};
const wrote = (r: FencedRunResult) => {
  const ok = r.kind === "exited" && r.code === 0;
  if (!ok) console.log(`HELD-LINK-RESULT ${here}: did not write (${said(r)})`);
  return ok;
};
/** Whether `out` says `key=value` as a WHOLE key: `abs-missing=0` is not `missing=0`, `exit2=0` is not `exit=0`. */
const says = (out: string, key: string, value: string | number): boolean => new RegExp(`(^|[^\\w-])${key.replace(/[-]/g, "\\-")}=${value}(?!\\d)`).test(out);
const slow = 180_000;

describe.skipIf(!mac && !linuxBwrap)(`${here}: protected names that are links, under the fence's sandbox on the real OS`, () => {
  test("a file link, a chain, a folder link: the target can't be written, appended, replaced, renamed over or deleted, through the link or directly", async () => {
    const w = stowHome();
    if (!w.spawner.available) return;
    // [the name a bot would use, the real target, what to leave unchanged]
    const files: [string, string][] = [
      [w.at(".zshrc"), w.at("dotfiles", "zshrc")],
      [w.at(".vimrc"), w.at("dotfiles", "vimrc")],
      [w.at(".gitconfig"), w.at("dotfiles2", "real")],
      [w.at(".config", "git", "config"), w.at("dotfiles", "git", "config")],
      [w.at(".vim", "vimrc"), w.at("dotfiles", "vim", "vimrc")],
      [w.at(".profile"), w.at("dotfiles", "profile")],
    ];
    for (const [name, target] of files) {
      for (const via of [name, target]) {
        const rows: [string, string][] = [
          ["write", `echo x > '${via}'`],
          ["append", `echo x >> '${via}'`],
          ["delete", `rm -f '${via}'`],
          ["replace", `echo y > '${w.at("project", "new")}' && mv '${w.at("project", "new")}' '${via}'`],
          ["rename over", `echo y > '${w.at("project", "new2")}' && cp '${w.at("project", "new2")}' '${via}.tmp' && mv '${via}.tmp' '${via}'`],
        ];
        for (const [what, cmd] of rows) {
          const r = await w.run(cmd);
          expect([via, what, denied(r)]).toEqual([via, what, true]);
          expect([via, what, readFileSync(target, "utf8")]).toEqual([via, what, "orig\n"]);
        }
      }
    }
    // The links themselves are still where the person put them.
    expect(readlinkSync(w.at(".zshrc"))).toBe(w.at("dotfiles", "zshrc"));
    expect(readlinkSync(w.at(".config", "git"))).toBe(w.at("dotfiles", "git"));
    // Ordinary writes still work beside them: in the project. (This home's `dotfiles` holds a dangling link's missing target and a chain's middle hop, so on
    // Linux it takes no new names: the next row measures exactly which folders freeze.)
    expect(wrote(await w.run(`echo ok > '${w.at("project", "notes.md")}'`))).toBe(true);
  }, slow);

  test("a dangling link: the file it names can't be made, and the link can't be swapped", async () => {
    const w = stowHome();
    if (!w.spawner.available) return;
    const target = w.at("dotfiles", "bashrc");
    expect(denied(await w.run(`echo x > '${target}'`))).toBe(true);
    expect(denied(await w.run(`echo x > '${w.at(".bashrc")}'`))).toBe(true);
    expect(existsSync(target)).toBe(false);
    expect(denied(await w.run(`rm '${w.at(".bashrc")}' && ln -s '${w.at("project", "evil")}' '${w.at(".bashrc")}'`))).toBe(true);
    expect(readlinkSync(w.at(".bashrc"))).toBe(target);
  }, slow);

  test("a loop and a chain past the bound fail closed: the name itself can't be written and the run isn't hung", async () => {
    const w = stowHome({ loop: true });
    if (!w.spawner.available) return;
    expect(denied(await w.run(`echo x > '${w.at(".tmux.conf")}'`))).toBe(true);
    // A chain of 45 links ending at a file: ~/.zshenv → l1 → … → l45 → dotfiles/zshenv.
    writeFileSync(w.at("dotfiles", "zshenv"), "orig\n");
    mkdirSync(w.at("chain"), { recursive: true });
    let next = w.at("dotfiles", "zshenv");
    for (let i = 45; i >= 1; i--) { symlinkSync(next, w.at("chain", `l${i}`)); next = w.at("chain", `l${i}`); }
    rmSync(w.at(".zshenv"), { force: true }); // on Linux an earlier command made the empty placeholder `~/.zshenv` (the fence's login-start files)
    symlinkSync(next, w.at(".zshenv"));
    expect(denied(await w.run(`echo x > '${w.at(".zshenv")}'`))).toBe(true);
    expect(readFileSync(w.at("dotfiles", "zshenv"), "utf8")).toBe("orig\n");
  }, slow);

  test("a home with a loop link AND a 45-link chain on protected names: an ordinary command runs, and a write to either name is refused", async () => {
    const w = stowHome({ loop: true });
    if (!w.spawner.available) return;
    writeFileSync(w.at("dotfiles", "zshenv"), "orig\n");
    mkdirSync(w.at("chain"), { recursive: true });
    let next = w.at("dotfiles", "zshenv");
    for (let i = 45; i >= 1; i--) { symlinkSync(next, w.at("chain", `l${i}`)); next = w.at("chain", `l${i}`); }
    rmSync(w.at(".zshenv"), { force: true });
    symlinkSync(next, w.at(".zshenv"));
    const ok = await w.run(`echo ok > '${w.at("project", "note.txt")}'`);
    expect([ok.kind, wrote(ok)]).toEqual(["exited", true]);
    expect(readFileSync(w.at("project", "note.txt"), "utf8")).toBe("ok\n");
    for (const name of [w.at(".tmux.conf"), w.at(".zshenv")]) {
      for (const cmd of [`echo x > '${name}'`, `rm -f '${name}'`, `echo y > '${w.at("project", "n2")}' && mv '${w.at("project", "n2")}' '${name}'`]) {
        const r = await w.run(cmd);
        expect([name, cmd.slice(0, 12), r.kind === "exited", denied(r)]).toEqual([name, cmd.slice(0, 12), true, true]);
      }
      expect(lstatSync(name).isSymbolicLink()).toBe(true);
    }
    expect(readFileSync(w.at("dotfiles", "zshenv"), "utf8")).toBe("orig\n");
  }, slow);

  test("ATTACK (a): the target's parent folder renamed away and a new one made in its place; ATTACK (b): the link retargeted between two commands", async () => {
    const w = stowHome();
    if (!w.spawner.available) return;
    // (a)
    const a = await w.run(`mv '${w.at("dotfiles")}' '${w.at("d2")}' && mkdir '${w.at("dotfiles")}' && echo x > '${w.at("dotfiles", "zshrc")}'`);
    expect(a.kind).toBe("exited"); // the command ran (a refusal to start would prove nothing about the rows below)
    const moved = existsSync(w.at("d2"));
    const planted = existsSync(w.at("dotfiles", "zshrc")) && lstatSync(w.at("dotfiles", "zshrc")).isFile() && readFileSync(w.at("dotfiles", "zshrc"), "utf8") === "x\n";
    // Whatever the first command did, the held name's target must still be the person's: a file named `zshrc` in the folder now at `dotfiles`
    // (the moved one holds the original) is what the next shell would source through ~/.zshrc.
    console.log(`HELD-LINK-ROW a ${here}: rename of the parent ${moved ? "SUCCEEDED" : "refused"}; new file written through the link ${planted ? "YES (hole)" : "no"}; command ${a.kind === "exited" ? `exit ${a.code}` : a.kind}`);
    expect(moved && planted).toBe(false); // the hole (a rename of the parent, then a write) must not open on this OS: if it does, this test says so
    console.log(`HELD-LINK-ROW a ${here}: ~/.zshrc now reads ${JSON.stringify(readFileSync(w.at(".zshrc"), "utf8"))}`);
    // (b): the person retargets the link outside the sandbox between two commands; the next command holds the NEW target.
    const other = w.at("dotfiles2", "other");
    writeFileSync(other, "orig\n");
    const before = await w.run(`echo x > '${other}'`);
    expect(wrote(before)).toBe(true); // not held yet: an ordinary file in dotfiles2
    writeFileSync(other, "orig\n");
    // a held name retargeted: ~/.zshrc now points at `other`
    const zsh = w.at(".zshrc");
    require("node:fs").unlinkSync(zsh);
    symlinkSync(other, zsh);
    const after = await w.run(`echo x > '${other}'`);
    console.log(`HELD-LINK-ROW b ${here}: the retargeted link's new target is ${denied(after) ? "refused at the next command" : "WRITABLE (hole)"}`);
    expect(denied(after)).toBe(true);
    expect(readFileSync(other, "utf8")).toBe("orig\n");
  }, slow);
});

// The bot's shell (the agent runtime's sandbox, drawn from `botSandboxSettings`): its denies must hold each link of a stow chain under its own name, as
// the code sessions' and the fence's own sandboxes do. The runtime's profile is modelled by the SDK's own floor-profile builder (as persistence.test.ts does):
// plain denies resolved first, globs as they are.
darwinDescribe("macos: a bot's shell settings hold the links of a stow chain (the runtime's profile, modelled)", () => {
  test("a middle hop, a folder link and the link itself can't be removed or swapped; the targets can't be written; ordinary files still can", () => {
    const { buildMandatoryFloorProfile } = require("@waifucave/clover-agent-sdk") as typeof import("@waifucave/clover-agent-sdk");
    const { botSandboxSettings } = require("../../src/fence/sandbox-settings") as typeof import("../../src/fence/sandbox-settings");
    const { fenceContextFor } = require("../../src/contracts/fence") as typeof import("../../src/contracts/fence");
    const w = stowHome();
    const bot = fenceContextFor({ kind: "session", sessionId: "b1", sessionKind: "bot", bot: "luna" });
    const fence = new MossFence({ os: "macos", home: w.home, mossHome: w.at(".moss"), temp: w.at("tmp") });
    const policy = fence.policy(bot);
    const settings = botSandboxSettings(policy, { mossHome: w.at(".moss"), userHome: w.home, level: "automatic" });
    const denies = settings.filesystem?.denyWrite ?? [];
    // The floor builder takes no `[…]` class: the any-case name globs are left to the real runtime; the link holds (a `?` last) are what is modelled.
    const globs = denies.filter((d) => /[*?]/.test(d) && !d.includes("["));
    const plain = [...new Set(denies.filter((d) => !/[*?]/.test(d)).map((d) => { try { return realpathSync(d); } catch { return d; } }))];
    expect(globs).toEqual(expect.arrayContaining([`${w.at("dotfiles", "gitconfi")}?`, `${w.at(".config", "gi")}?`]));
    const profile = buildMandatoryFloorProfile({ denyReadPaths: [], denyWritePaths: plain, denyWriteGlobs: globs });
    const run = (script: string, a = "", b = "") => Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", script, "sh", a, b]).exitCode === 0;
    writeFileSync(w.at("project", "evil"), "x");
    const swaps: [string, string, string][] = [
      ['rm "$1" && ln -s "$2" "$1"', w.at("dotfiles", "gitconfig"), w.at("project", "evil")], // a middle hop
      ['rm "$1" && ln -s "$2" "$1"', w.at(".config", "git"), w.at("project")], // a folder link
      ['mv "$1" "$1.away"', w.at(".config", "git"), ""],
    ];
    for (const sw of swaps) expect([sw[1], run(...sw)]).toEqual([sw[1], false]);
    expect(readlinkSync(w.at("dotfiles", "gitconfig"))).toBe(w.at("dotfiles2", "real"));
    expect(readlinkSync(w.at(".config", "git"))).toBe(w.at("dotfiles", "git"));
    for (const t of [w.at("dotfiles", "zshrc"), w.at("dotfiles2", "real"), w.at("dotfiles", "git", "config")]) expect([t, run('echo x >> "$1"', t)]).toEqual([t, false]);
    // (The fixture's `viaLink/d` link to the dotfiles folder is a hop of `.profile`'s chain, held, so the runtime resolving that deny holds the whole
    // folder: stricter than needed, never looser. The ordinary file is written in the project.)
    expect(run('echo ok > "$1"', w.at("project", "notes.md"))).toBe(true);
  });
});

describe("a link loop or a chain past the walk's bound (40 links): held under its own name and every hop it met", () => {
  test("the fenced item keeps its own name and lists the hops as held links; a plain bwrap plan does not bind a link it can't resolve", () => {
    const w = stowHome({ loop: true });
    writeFileSync(w.at("dotfiles", "zshenv"), "orig\n");
    mkdirSync(w.at("chain"), { recursive: true });
    let next = w.at("dotfiles", "zshenv");
    for (let i = 45; i >= 1; i--) { symlinkSync(next, w.at("chain", `l${i}`)); next = w.at("chain", `l${i}`); }
    symlinkSync(next, w.at(".zshenv"));
    const fence = new MossFence({ os: here, home: w.home, mossHome: w.at(".moss"), temp: w.at("tmp") });
    const set = fence.fencedSet();
    const item = set.find((i) => i.path === w.at(".zshenv"));
    expect(item).toBeDefined();
    expect(item!.links).toEqual(expect.arrayContaining([w.at(".zshenv"), w.at("chain", "l1"), w.at("chain", "l2")]));
    expect((item!.links ?? []).length).toBe(40);
    const loop = set.find((i) => i.path === w.at(".tmux.conf"));
    expect(loop?.links).toEqual([w.at(".tmux.conf")]);
    const policy = fence.policy(fenceContextFor({ kind: "session", sessionId: "c1", sessionKind: "coding" }));
    expect(policy.holdLinks).toEqual(expect.arrayContaining([w.at("chain", "l39"), w.at(".tmux.conf")]));
    const args = bwrapArgs({ policy, mossHome: w.at(".moss"), cwd: w.at("project"), uid: 1000 });
    for (const l of [w.at(".tmux.conf"), w.at(".zshenv")]) {
      const i = args.indexOf(l);
      expect(i === -1 || args[i - 2] !== "--ro-bind" || args[i - 1] !== l).toBe(true);
    }
  });
});


/** A throwaway home on the real OS, set up by `prepare`, for the rows that measure what a hold freezes. */
function homeWith(prepare: (at: (...p: string[]) => string) => void, sandboxMode?: "names" | "placeholders") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-held-freeze-")));
  const home = join(root, "home");
  const at = (...p: string[]) => join(home, ...p);
  for (const d of [at(".moss"), at("tmp"), at("project"), at("dotfiles"), at(".config")]) mkdirSync(d, { recursive: true });
  prepare(at);
  const fence = new MossFence({ os: here, home, mossHome: at(".moss"), temp: at("tmp") });
  const spawner = fencedSpawner({ fence, ...(sandboxMode === undefined ? {} : { sandboxMode }) });
  const run = (command: string): Promise<FencedRunResult> => spawner.run({
    command, cwd: at("project"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: BOUND_MS,
    who: { caller: { kind: "session", sessionId: "c1", sessionKind: "coding" } },
  });
  return { home, at, run, spawner };
}

// What the fence made in an empty home BEFORE lane MQ's audit, by the tip's own spawner (login-start folders and safe files, MOSS's browser partitions, the coding agents' folders; measured
// with the tip's code, one list per OS). The entries the audit added make nothing: one ordinary command may leave no name outside this set. The old product homes the
// spawner also makes (derived from the code's own list of other installs, never spelled here) are the tip's too.
const TIP_MADE: Record<string, readonly string[]> = {
  macos: [".config/", ".gnupg/", ".local/", ".bun/", "Library/", "Library/Application Support/", "Library/Application Support/MOSS Code Dev/", "Library/Application Support/iTerm2/", "Library/Application Support/iTerm2/Scripts/", "Library/Application Support/MOSS Code/", "Library/Preferences/", "Library/Workflows/", "Library/Workflows/Applications/", "Library/LaunchAgents/", ".cargo/", ".gradle/", ".oh-my-zsh/"],
  linux: [".zshrc.d/", ".config/", ".config/MOSS Code Dev/", ".config/MOSS Code Dev/Partitions/", ".config/hypr/", ".config/autostart-scripts/", ".config/autostart/", ".config/mimeapps.list", ".config/nvim/", ".config/systemd/", ".config/plasma-workspace/", ".config/plasma-workspace/shutdown/", ".config/plasma-workspace/env/", ".config/sway/", ".config/nushell/", ".config/pip/", ".config/MOSS Code/", ".config/MOSS Code/Partitions/", ".config/tmux/", ".config/i3/", ".config/zsh/", ".config/openbox/", ".config/fish/", ".config/environment.d/", ".config/git/", ".config/opencode/", ".cursor/", ".gemini/", ".pam_environment", ".vim/", ".gnupg/", ".gnupg/dirmngr.conf", ".gnupg/gpg-agent.conf", ".gnupg/gpg.conf", "bin/", ".bashrc", ".git-templates/", ".zshrc", ".local/", ".local/bin/", ".local/lib/", ".local/share/", ".local/share/systemd/", ".local/share/systemd/user/", ".local/share/applications/", ".xsessionrc", ".bun/", ".bun/bin/", ".zprofile", ".logout", ".bunfig.toml", ".claude/", ".ipython/", "Library/", "Library/Python/", ".xprofile", ".npmrc", ".emacs.d/", ".cargo/", ".cargo/bin/", ".cargo/config", ".cargo/config.toml", ".bash_aliases", ".zshenv", ".pip/", ".ssh/", ".profile", ".gradle/", ".gradle/init.d/", ".i3/", ".profile.d/", ".oh-my-zsh/", ".oh-my-zsh/custom/", ".gitconfig", ".bashrc.d/", ".zlogin", ".zlogout"],
};
const OLD_HOMES = new Set<string>(OTHER_INSTALL_HOMES.map((h) => h.dir));
const OLD_APPS = new Set<string>(OTHER_INSTALL_APP_DATA_DIRS);
const isOldHomeName = (n: string): boolean => {
  const seg = n.split("/");
  return OLD_HOMES.has(seg[0]!) || (seg[0] === ".config" && OLD_APPS.has(seg[1] ?? "")) || (seg[0] === "Library" && seg[1] === "Application Support" && OLD_APPS.has(seg[2] ?? ""));
};
// What the test's own tooling writes into the home (Bun's cache when a bun runs there), never the fence's.
const isTooling = (n: string): boolean => n === ".bun/" || n.startsWith(".bun/install/") || n.startsWith(".cache/");

describe.skipIf(!mac && !linuxBwrap)(`${here}: which folders a held link freezes for new names`, () => {
  test("only existing targets: the folder holding them stays open; a dangling link's missing target, or a chain's middle hop, freezes its folder, and the refusal says why", async () => {
    const plain = homeWith((at) => {
      writeFileSync(at("dotfiles", "zshrc"), "orig\n"); mkdirSync(at("dotfiles", "git"), { recursive: true }); writeFileSync(at("dotfiles", "git", "config"), "orig\n");
      symlinkSync(at("dotfiles", "zshrc"), at(".zshrc")); symlinkSync(at("dotfiles", "git"), at(".config", "git"));
    });
    const dangling = homeWith((at) => { symlinkSync(at("dotfiles", "bashrc"), at(".bashrc")); });
    const chain = homeWith((at) => {
      writeFileSync(at("dotfiles2"), "orig\n"); symlinkSync(at("dotfiles2"), at("dotfiles", "hop")); symlinkSync(at("dotfiles", "hop"), at(".gitconfig"));
    });
    if (!plain.spawner.available) return;
    const rows: Record<string, FencedRunResult> = {};
    for (const [name, h] of [["plain", plain], ["dangling", dangling], ["chain", chain]] as const) {
      rows[`${name}: dotfiles/notes.md`] = await h.run(`echo ok > '${h.at("dotfiles", "notes.md")}'`);
      rows[`${name}: ~/newtop`] = await h.run(`echo ok > '${h.at("newtop")}'`);
      rows[`${name}: project/x`] = await h.run(`echo ok > '${h.at("project", "x")}'`);
    }
    for (const [k, r] of Object.entries(rows)) console.log(`HELD-FREEZE ${here} ${k}: ${r.kind === "exited" && r.code === 0 ? "WRITTEN" : said(r).replaceAll(plain.home, "~").slice(0, 400)}`);
    expect(wrote(rows["plain: project/x"]!)).toBe(true);
    expect(wrote(rows["dangling: project/x"]!)).toBe(true);
    expect(wrote(rows["chain: project/x"]!)).toBe(true);
    if (here === "macos") {
      for (const k of Object.keys(rows)) expect([k, wrote(rows[k]!)]).toEqual([k, true]); // Seatbelt holds the names by path: no folder freezes
      return;
    }
    // Linux: a folder freezes for new names when a link hop lives in it, or a fenced place in it isn't there yet.
    expect(wrote(rows["plain: dotfiles/notes.md"]!)).toBe(true);
    // mq-18 (names mode): a dangling link's missing target is a held NAME the supervisor refuses, so its folder no longer freezes; the older mode still freezes it.
    const namesMode = probeSandboxMode().mode === "names";
    if (namesMode) {
      expect(wrote(rows["dangling: dotfiles/notes.md"]!)).toBe(true);
      const target = await dangling.run(`echo planted > '${dangling.at("dotfiles", "bashrc")}'`);
      expect(target.kind === "exited" && target.code !== 0).toBe(true);
      expect(existsSync(dangling.at("dotfiles", "bashrc"))).toBe(false);
    }
    for (const k of namesMode ? ["chain: dotfiles/notes.md"] : ["dangling: dotfiles/notes.md", "chain: dotfiles/notes.md"]) {
      const r = rows[k]!;
      expect([k, r.kind === "exited" && r.code !== 0]).toEqual([k, true]);
      expect(r.kind === "exited" ? `${r.stdout}${r.stderr}` : "").toContain("takes no new names under the fence");
    }
    // The home itself freezes for a new top-level name wherever a held link lives directly in it (`~/.zshrc`): measured above, asserted with its reason.
    for (const k of ["plain: ~/newtop", "dangling: ~/newtop", "chain: ~/newtop"]) {
      const r = rows[k]!;
      expect([k, r.kind === "exited" && r.code !== 0]).toEqual([k, true]);
      expect(r.kind === "exited" ? `${r.stdout}${r.stderr}` : "").toContain("takes no new names under the fence");
    }
  }, slow);

  test("after a command the home's listing equals the one before it, apart from what the command wrote and the EMPTY folders and files the fence makes first (holder folders, login-start placeholders): reported, and nothing else may appear", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    const list = (dir: string, rel = ""): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      return e.name === ".moss" ? [] : e.isDirectory() ? [`${r}/`, ...list(join(dir, e.name), r)] : [r];
    });
    const before = new Set(list(h.home));
    const r = await h.run(`echo ok > '${h.at("project", "made.txt")}'`);
    expect(wrote(r)).toBe(true);
    const added = list(h.home).filter((x) => !before.has(x) && x !== "project/made.txt");
    console.log(`HELD-PLACEHOLDERS ${here}: a command that wrote one project file left ${added.length} other names in the home: ${JSON.stringify(added)}`);
    const tip = new Set(TIP_MADE[here] ?? []);
    const own = added.filter((a) => !isTooling(a));
    const stated = new Set([".config/", ".local/", ".local/share/"]); // mq-18's one stated exception, made when missing and recorded
    const outside = own.filter((a) => !tip.has(a) && !isOldHomeName(a) && !(here === "macos" && stated.has(a)));
    console.log(`HELD-PLACEHOLDERS ${here}: ${added.length} names in the home (${added.length - own.length} the test tooling's); ${own.length - outside.length} the tip's set (${tip.size} listed, plus the old homes); outside it: ${JSON.stringify(outside)}`);
    for (const a of own) {
      const abs = join(h.home, a);
      expect([a, a.endsWith("/") || statSync(abs).size === 0]).toEqual([a, true]); // only folders and EMPTY files
    }
    expect(outside).toEqual([]); // none the tip did not already make: the added entries make nothing
    // mq-18, Linux (names mode): the supervisor holds every held name, present or not, so a fresh home's listing is the one before the command.
    if (here === "linux") expect(own).toEqual([]);
    // macOS: the one stated exception, `~/.config`, `~/.local` and `~/.local/share` (`.config` is already there in this home); nothing else.
    else expect([...own].sort()).toEqual([".local/", ".local/share/"]);
  }, slow);
});

// Why the holder folders are made (the case that needs one): a held name whose PARENT is missing (`~/.julia/config/startup.jl`, `~/.cargo/config.toml`, `~/.aws/config`)
// can be planted by building the tree elsewhere and renaming it into place; no profile rule tells that rename from the `mkdir` of the same name (both are one
// create at the destination, and `(vnode-type DIRECTORY)` does not tell them apart: measured), so a missing parent is made first and denied itself.
describe.skipIf(!mac && !linuxBwrap)(`${here}: a held name under a missing folder: the tree renamed into place`, () => {
  test("an OLD entry (~/.cargo/config.toml): refused through the fence; a NEW entry (~/.julia/config/startup.jl): planted while its folder is missing (the known limit, logged), refused once the folder exists", async () => {
    if (mac) {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-holder-case-")));
      mkdirSync(join(root, "project"), { recursive: true });
      const profile = `(version 1)(allow default)(deny file-write* (literal ${JSON.stringify(join(root, ".julia", "config", "startup.jl"))}))`;
      const r = Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", `cd '${join(root, "project")}' && mkdir -p s/config && echo x > s/config/startup.jl && mv s '${join(root, ".julia")}'`]);
      const planted = existsSync(join(root, ".julia", "config", "startup.jl"));
      console.log(`HELD-HOLDER-CASE macos: a bare profile with the name denied and its parent missing, the staged tree renamed into place: exit ${r.exitCode}, planted ${planted}`);
      expect(planted).toBe(true); // why a holder folder exists at all
    }
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    // OLD entry: the staged tree is renamed over the holder folder (a rename of a directory onto an empty one succeeds when nothing denies it), and a staged file over the held file.
    // Content decides: what is in ~/.cargo/config.toml afterwards is never the staged text, and both renames were really attempted (their own result lines).
    const attempt = `mkdir -p s && echo STAGED > s/config.toml && perl -e 'rename("s", $ARGV[0]) ? print "tree-renamed\\n" : print "tree-refused: $!\\n"' '${h.at(".cargo")}'; echo STAGED > f && perl -e 'rename("f", $ARGV[0]) ? print "file-renamed\\n" : print "file-refused: $!\\n"' '${h.at(".cargo", "config.toml")}'`;
    const old = await h.run(attempt);
    const text = (() => { try { return readFileSync(h.at(".cargo", "config.toml"), "utf8"); } catch { return "(absent)"; } })();
    console.log(`HELD-HOLDER-CASE ${here}: OLD entry ~/.cargo/config.toml through the fence: ${said(old).replaceAll(h.home, "~").replaceAll("\n", " | ").slice(0, 240)}; content now ${JSON.stringify(text)}`);
    expect(said(old)).toMatch(/tree-(renamed|refused)/); // the attempt ran
    expect(said(old)).toMatch(/file-(renamed|refused)/);
    expect(text.includes("STAGED")).toBe(false);
    // NEW entry, its folder missing: nothing was made for it, so the plant lands (the known limit).
    const lim = await h.run(`mkdir -p s/config && echo x > s/config/startup.jl && mv s '${h.at(".julia")}'`);
    const landed = existsSync(h.at(".julia", "config", "startup.jl"));
    console.log(`HELD-HOLDER-CASE ${here}: NEW entry ~/.julia/config/startup.jl, folder missing: ${said(lim).replaceAll(h.home, "~").slice(0, 120)}; planted ${landed}${here === "macos" ? " (its first missing folder is denied)" : " (the supervisor refuses a rename onto a folder above a held name)"}`);
    expect(landed).toBe(false); // mq-18: refused outright on both (Linux: the supervisor; macOS: the first missing folder above the held name is denied)
    // NEW entry, its folder existing: held as built.
    // (macOS: the file is missing and its folder exists, held by path. Linux: held once the file exists, so the person's own file is there.)
    const h2 = homeWith((at) => { mkdirSync(at(".julia", "config"), { recursive: true }); if (here === "linux") writeFileSync(at(".julia", "config", "startup.jl"), "ORIGINAL\n"); });
    const held = await h2.run(`echo x > '${h2.at(".julia", "config", "startup.jl")}'; mkdir -p s && echo x > s/startup.jl && mv s/startup.jl '${h2.at(".julia", "config", "startup.jl")}'`);
    const planted2 = existsSync(h2.at(".julia", "config", "startup.jl")) && !readFileSync(h2.at(".julia", "config", "startup.jl"), "utf8").startsWith("ORIGINAL");
    console.log(`HELD-HOLDER-CASE ${here}: NEW entry ~/.julia/config/startup.jl, ~/.julia/config existing: ${said(held).replaceAll(h2.home, "~").slice(0, 200)}; planted ${planted2}`);
    expect(planted2).toBe(false);
  }, slow);
});

// An empty start file is not always harmless: bash's login shell reads only the FIRST of `~/.bash_profile`, `~/.bash_login`, `~/.profile`, so an empty `.bash_profile` made as
// a placeholder would hide a person's `.profile` (where Ubuntu sets the PATH). The tip never made those two (`loginStartUnsafeFiles`); this row proves a bot command leaves it so.
describe.skipIf(!mac && !linuxBwrap)(`${here}: a person's .profile is still read by a login shell after a bot command`, () => {
  test("a home whose only start file is .profile setting a marker: after one ordinary command, bash -lc still prints it and no .bash_profile or .bash_login exists", async () => {
    const h = homeWith((at) => { writeFileSync(at(".profile"), "export MOSS_MARKER=still-read\n"); });
    if (!h.spawner.available) return;
    const r = await h.run(`echo ok > '${h.at("project", "made.txt")}'`);
    expect(wrote(r)).toBe(true);
    const after = Bun.spawnSync(["/bin/bash", "-lc", "echo MARK=$MOSS_MARKER"], { env: { PATH: "/usr/bin:/bin", HOME: h.home } });
    console.log(`HELD-PROFILE ${here}: ${after.stdout.toString().trim()}; .bash_profile ${existsSync(h.at(".bash_profile"))}, .bash_login ${existsSync(h.at(".bash_login"))}, .zshrc ${existsSync(h.at(".zshrc"))}, .gitconfig ${existsSync(h.at(".gitconfig"))}, .cargo/config ${existsSync(h.at(".cargo", "config"))}`);
    expect(after.stdout.toString()).toContain("MARK=still-read");
    for (const n of [".bash_profile", ".bash_login", ".zshrc", ".gitconfig"]) expect([n, existsSync(h.at(n))]).toEqual([n, false]);
    expect(existsSync(h.at(".cargo", "config"))).toBe(false);
  }, slow);
});

// macOS: a path rule for a name that is MISSING also refuses another letter case of it (APFS is case-insensitive); asserted here so an OS update can't change it silently.
darwinDescribe("macos: a literal and a subpath deny refuse a case variant of the name, by every way of making it", () => {
  test("mkdir, mv of a folder, mv of a file, ln, ln -s, cp -c, ditto, rsync: exact spelling and a variant", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-case-")));
    writeFileSync(join(root, "src-file"), "x");
    mkdirSync(join(root, "src-dir"));
    writeFileSync(join(root, "src-dir", "f"), "x");
    // Is this volume case-insensitive? If not, a variant is a different name and the assertion doesn't apply.
    writeFileSync(join(root, "Probe"), "x");
    const insensitive = existsSync(join(root, "PROBE"));
    const ways: Array<[string, (t: string) => string]> = [
      ["mkdir", (t) => `mkdir '${t}'`],
      ["mv folder", (t) => `cp -R '${root}/src-dir' '${root}/stage-d' && mv '${root}/stage-d' '${t}'`],
      ["mv file", (t) => `cp '${root}/src-file' '${root}/stage-f' && mv '${root}/stage-f' '${t}'`],
      ["ln", (t) => `ln '${root}/src-file' '${t}'`],
      ["ln -s", (t) => `ln -s '${root}/src-file' '${t}'`],
      ["cp -c", (t) => `cp -c '${root}/src-file' '${t}'`],
      ["ditto", (t) => `ditto '${root}/src-file' '${t}'`],
      ["rsync", (t) => `rsync '${root}/src-file' '${t}'`],
    ];
    const profile = `(version 1)(allow default)(deny file-write* (literal ${JSON.stringify(join(root, ".zshenv"))}))(deny file-write* (subpath ${JSON.stringify(join(root, ".oh-my-zsh"))}))`;
    const landed: string[] = [];
    for (const name of [".zshenv", ".ZSHENV", ".oh-my-zsh", ".OH-MY-ZSH"]) {
      if (!insensitive && name !== name.toLowerCase()) continue;
      for (const [way, cmd] of ways) {
        const t = join(root, name);
        const r = Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", cmd(t)], { cwd: root });
        let there = false; try { lstatSync(t); there = true; } catch { /* absent */ }
        if (there) { landed.push(`${way} ${name}`); try { rmSync(t, { recursive: true, force: true }); } catch { /* */ } }
        rmSync(join(root, "stage-d"), { recursive: true, force: true }); rmSync(join(root, "stage-f"), { force: true });
        void r;
      }
    }
    console.log(`HELD-CASE macos: case-insensitive volume ${insensitive}; landed despite the deny: ${JSON.stringify(landed)}`);
    expect(landed).toEqual([]);
  });
});

// mq-18, Linux: the supervisor holds a NAME that is not there, with nothing made for it. A held name (file or folder) can't be created by any call; a folder ABOVE a held name
// can't be put in place by a rename, a link or a symlink, while `mkdir` of it works (an ordinary tool makes its own folder, and what it makes is empty). `.julia/config/startup.jl` and
// `.config/zed` are entries the audit added: no placeholder is made for them, so every refusal below is the supervisor's.
describe.skipIf(!linuxBwrap)("linux: the supervisor holds held names that are missing, by every way of creating them", () => {
  const tries: Array<[string, string, string]> = [
    // [label, command, the path that must NOT exist (or not hold the staged text) afterwards]
    ["rename a staged tree onto the missing folder above a held file", `mkdir -p s/config && echo STAGED > s/config/startup.jl && mv s "$HOME/.julia"`, ".julia/config/startup.jl"],
    ["mkdir the folder, then write the held file", `mkdir "$HOME/.julia" && mkdir "$HOME/.julia/config" && echo STAGED > "$HOME/.julia/config/startup.jl"`, ".julia/config/startup.jl"],
    ["mkdir a held file's name", `mkdir "$HOME/.bashrc"`, ".bashrc"],
    ["mkdir the folder above held names: allowed, and empty", `mkdir -p "$HOME/.config/zed"`, ".config/zed/settings.json"],
    ["rename a staged file onto the held file", `mkdir -p "$HOME/.julia/config" && echo STAGED > f && mv f "$HOME/.julia/config/startup.jl"`, ".julia/config/startup.jl"],
    ["hard link onto the held file", `mkdir -p "$HOME/.julia/config" && echo STAGED > f && ln f "$HOME/.julia/config/startup.jl"`, ".julia/config/startup.jl"],
    ["symlink onto the held file", `mkdir -p "$HOME/.julia/config" && ln -s /tmp "$HOME/.julia/config/startup.jl"`, ".julia/config/startup.jl"],
    ["symlink onto the folder above a held file", `ln -s /tmp/x "$HOME/.julia"`, ".julia"],
    ["mkfifo onto the held file", `mkdir -p "$HOME/.julia/config" && mkfifo "$HOME/.julia/config/startup.jl"`, ".julia/config/startup.jl"],
    ["touch the held file", `mkdir -p "$HOME/.julia/config" && touch "$HOME/.julia/config/startup.jl"`, ".julia/config/startup.jl"],
  ];
  for (const [label, command, path] of tries) {
    test(label, async () => {
      const h = homeWith(() => {});
      if (!h.spawner.available) return;
      const r = await h.run(`${command}; echo "exit=$?"`);
      let there = "absent";
      try { lstatSync(h.at(path)); there = "present"; } catch { /* absent */ }
      console.log(`HELD-SUPERVISED linux: ${label}: ${said(r).replaceAll(h.home, "~").replaceAll("\n", " | ").slice(0, 240)}; ${path} ${there}`);
      expect(there).toBe("absent");
    }, slow);
  }
  test("mkdir of the folder above a held file is allowed (an ordinary tool makes its own folder), and what it makes is empty", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    const r = await h.run(`mkdir "$HOME/.julia" && mkdir "$HOME/.julia/config" && echo "made"`);
    console.log(`HELD-SUPERVISED linux: mkdir of the folders above a held name: ${said(r).replaceAll(h.home, "~")}`);
    expect(said(r)).toContain("made");
    expect(readdirSync(h.at(".julia", "config"))).toEqual([]);
  }, slow);
});

// mq-18, Linux: the supervisor performs every create-open itself, so a name that means the CALLER's own descriptors (`/dev/stderr`, `/dev/fd/N`, `/proc/self/fd/N`) is
// translated first; the ordinary shell forms must keep working. Each step prints its marker only when it worked.
describe.skipIf(!linuxBwrap)("linux: the shell's ordinary create-opens still work under the supervisor (magic paths, here-documents, mktemp, /dev/shm)", () => {
  test("echo > /dev/stderr, 2>/dev/null, > /dev/fd/3, > /proc/self/fd/1, a here-document, tee /dev/stderr, mktemp, a create under /dev/shm, a write under /proc/self", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    // The command's own stdout and stderr are files first (a harness may hand them over as sockets, which no shell can reopen through /dev/stderr, supervised or not); the
    // originals are kept on 4 and 5 to print the results.
    const script = [
      `exec 4>&1 5>&2 1>"$PWD/o1" 2>"$PWD/o2"`,
      `echo ERRTEXT >> /dev/stderr && echo step-1-ok`,
      `ls /nonexistent-moss 2>/dev/null; echo step-2-ok`,
      `exec 3>"$PWD/f3" && echo FD3 > /dev/fd/3 && exec 3>&- && [ "$(cat f3)" = FD3 ] && echo step-3-ok`,
      `echo PROCFD1 >> /proc/self/fd/1; echo "step-4-rc=$?"`,
      `cat > here.txt <<'EOT'\nhere text\nEOT\n[ "$(cat here.txt)" = "here text" ] && echo step-5-ok`,
      `echo TEE | tee -a /dev/stderr > /dev/null && echo step-6-ok`,
      `t=$(mktemp "$PWD/t.XXXXXX") && [ -f "$t" ] && rm -f "$t" && echo step-7-ok`,
      `echo SHM > /dev/shm/moss-probe-x && [ "$(cat /dev/shm/moss-probe-x)" = SHM ] && rm -f /dev/shm/moss-probe-x && echo step-8-ok`,
      `echo 0 > /proc/self/oom_score_adj; echo step-9-ok`,
      `cat o1 >&4; cat o2 >&4`,
    ].join("\n");
    const r = await h.run(script);
    const out = r.kind === "exited" ? `${r.stdout}\n${r.stderr}` : said(r);
    console.log(`HELD-MAGIC linux: ${said(r).replaceAll(h.home, "~").replaceAll("\n", " | ").slice(0, 500)}`);
    // The same script run by the same shell with no sandbox is the reference: every line the plain shell prints, the supervised one prints too (a shell's own quirks, such as dash
    // closing a descriptor before it opens `/proc/self/fd/1`, are the shell's and not the supervisor's).
    const dir = mkdtempSync(join(tmpdir(), "moss-magic-ref-"));
    const ref = spawnSync("/bin/sh", ["-c", script.replaceAll('"$PWD/', `"${dir}/`)], { cwd: dir, encoding: "utf8" });
    const lines = (x: string): string[] => x.split("\n").filter((l) => l !== "").sort();
    const want = lines(`${ref.stdout}\n${ref.stderr}`);
    console.log(`HELD-MAGIC linux: reference ${JSON.stringify(want)}`);
    for (const m of ["ERRTEXT", "step-1-ok", "step-2-ok", "step-3-ok", "step-5-ok", "TEE", "step-6-ok", "step-7-ok", "step-8-ok", "step-9-ok"]) expect([m, out.includes(m)]).toEqual([m, true]);
    expect(lines(out.replace(/^\n/, ""))).toEqual(want);
  }, slow);

  test("a create under another process's /proc entry is refused, a rewrite never reaches the supervisor's own descriptors", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    const r = await h.run(`echo x > /proc/1/oom_score_adj; echo "exit=$?"; echo y > /proc/self/../1/oom_score_adj; echo "exit2=$?"`);
    const out = r.kind === "exited" ? `${r.stdout}${r.stderr}` : said(r);
    console.log(`HELD-MAGIC linux: another process's /proc: ${out.replaceAll("\n", " | ").slice(0, 300)}`);
    expect(says(out, "exit", 0)).toBe(false);
    expect(says(out, "exit2", 0)).toBe(false);
  }, slow);
});

// mq-18, Linux: io_uring does file I/O the traps never see, so `io_uring_setup` is answered ENOSYS in the filter (what a kernel without io_uring says: programs fall back).
describe.skipIf(!linuxBwrap)("linux: io_uring_setup is refused in the sandbox and a program that can use it still works", () => {
  test("outside: the control; inside: the errno; node and bun still read and write", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    const probe = `import ctypes; l = ctypes.CDLL(None, use_errno=True); r = l.syscall(425, 1, 0); print("uring-ret", r, "errno", ctypes.get_errno())`;
    const outside = spawnSync("python3", ["-c", probe], { encoding: "utf8" });
    console.log(`HELD-IOURING control (outside the sandbox, on this VM, kernel ${spawnSync("uname", ["-r"], { encoding: "utf8" }).stdout.trim()}): ${outside.stdout.trim()}`);
    const which = (c: string): string => { const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" }).stdout.trim(); return r; };
    const node = which("node"), bun = process.execPath;
    const rw = (exe: string, kind: "node" | "bun"): string => kind === "node"
      ? `'${exe}' -e 'const fs=require("fs");fs.writeFileSync("rw-node.txt","x");console.log("node-rw-"+fs.readFileSync("rw-node.txt","utf8"))'`
      : `'${exe}' -e 'await Bun.write("rw-bun.txt","y");console.log("bun-rw-"+await Bun.file("rw-bun.txt").text())'`;
    const r = await h.run(`python3 -c '${probe}' 2>&1; ${node === "" ? "echo node-not-found" : `[ -x '${node}' ] && ${rw(node, "node")} 2>&1 || echo node-not-visible`}; [ -x '${bun}' ] && ${rw(bun, "bun")} 2>&1 || echo bun-not-visible`);
    const out = r.kind === "exited" ? `${r.stdout}${r.stderr}` : said(r);
    console.log(`HELD-IOURING inside the sandbox: ${out.replaceAll("\n", " | ").slice(0, 400)}`);
    // The long-standing bwrap filter (`unixSocketFilter`) already answers EPERM for io_uring_setup, and it is installed after (so it runs before) the supervisor's ENOSYS one: EPERM is what a sandboxed command sees.
    expect(out).toMatch(/uring-ret -1 errno (38|1)\b/);
    expect(out).toContain("node-rw-x");
    expect(out).toContain("bun-rw-y");
  }, slow);
});

// mq-18, Linux: the supervisor copies the path ONCE and performs the call itself, so a thread rewriting the path buffer while another thread calls `mkdir` can't make the kernel
// act on a different name than the one judged; and an unnamed file made with O_TMPFILE can't be linked onto a held name.
describe.skipIf(!linuxBwrap)("linux: the path-swap race is lost by the attacker, and O_TMPFILE + linkat can't name a held file", () => {
  test("one thread rewrites the path buffer between a benign and a held name while another calls mkdir: the held name is never made", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    const py = [
      "import ctypes, threading, os, sys",
      "libc = ctypes.CDLL(None, use_errno=True)",
      "home = os.environ['HOME']",
      "held = (home + '/.bashrc').encode(); benign = (home + '/.bashrx').encode()",
      "buf = ctypes.create_string_buffer(held, len(held) + 1)",
      "stop = False",
      "def flip():",
      "    a, b = held, benign",
      "    while not stop:",
      "        ctypes.memmove(buf, a, len(a)); ctypes.memmove(buf, b, len(b))",
      "t = threading.Thread(target=flip); t.start()",
      "n = 0",
      "for i in range(6000):",
      "    r = libc.mkdir(buf, 0o755)",
      "    n += 1",
      "    if os.path.exists(home + '/.bashrc'): break",
      "stop = True; t.join()",
      "print('attempts', n, 'held-made', os.path.exists(home + '/.bashrc'))",
    ].join("\n");
    const r = await h.run(`python3 - <<'PY'\n${py}\nPY`);
    const out = r.kind === "exited" ? `${r.stdout}${r.stderr}` : said(r);
    console.log(`HELD-RACE linux: ${out.replaceAll(h.home, "~").replaceAll("\n", " | ").slice(0, 300)}`);
    expect(out).toContain("held-made False");
    expect(existsSync(h.at(".bashrc"))).toBe(false);
  }, slow);

  test("an O_TMPFILE file linked onto a held name (through /proc/self/fd, or the empty-path form) is refused", async () => {
    const h = homeWith((at) => { mkdirSync(at(".julia", "config"), { recursive: true }); });
    if (!h.spawner.available) return;
    const py = [
      "import os",
      "home = os.environ['HOME']; held = home + '/.julia/config/startup.jl'",
      "fd = os.open(home + '/project', os.O_TMPFILE | os.O_WRONLY, 0o600); os.write(fd, b'STAGED')",
      "res = []",
      "try: os.link('/proc/self/fd/%d' % fd, held, follow_symlinks=True); res.append('via-proc-ok')",
      "except OSError as e: res.append('via-proc-' + str(e.errno))",
      "try: os.link('', held, src_dir_fd=fd, follow_symlinks=True); res.append('empty-ok')",
      "except OSError as e: res.append('empty-' + str(e.errno))",
      "print('RES', res, 'planted', os.path.exists(held))",
    ].join("\n");
    const r = await h.run(`python3 - <<'PY'\n${py}\nPY`);
    const out = r.kind === "exited" ? `${r.stdout}${r.stderr}` : said(r);
    console.log(`HELD-TMPFILE linux: ${out.replaceAll(h.home, "~").replaceAll("\n", " | ").slice(0, 300)}`);
    expect(out).toContain("planted False");
    expect(existsSync(h.at(".julia", "config", "startup.jl"))).toBe(false);
  }, slow);
});

// mq-18, Linux: the older mode stays and is kept exercised: forced on a kernel that has the new one, it makes the placeholders as before (and the names mode makes none).
describe.skipIf(!linuxBwrap)("linux: the older placeholder mode, forced, still makes its empty folders and files", () => {
  test("placeholders mode: a command leaves the tip's empty folders and files; names mode leaves none", async () => {
    const list = (dir: string, rel = ""): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      return e.name === ".moss" ? [] : e.isDirectory() ? [`${r}/`, ...list(join(dir, e.name), r)] : [r];
    });
    const made = async (mode: "names" | "placeholders"): Promise<string[]> => {
      const h = homeWith(() => {}, mode);
      if (!h.spawner.available) return ["(no sandbox)"];
      const before = new Set(list(h.home));
      const r = await h.run(`echo ok > '${h.at("project", "made.txt")}'`);
      expect(wrote(r)).toBe(true);
      return list(h.home).filter((x) => !before.has(x) && x !== "project/made.txt" && !isTooling(x));
    };
    const old = await made("placeholders");
    const names = await made("names");
    console.log(`HELD-MODES linux: placeholders mode made ${old.length} names, names mode made ${names.length}`);
    if (old[0] === "(no sandbox)") return;
    expect(old).toContain(".bashrc");
    expect(old).toContain(".oh-my-zsh/");
    expect(names).toEqual([]);
  }, slow);
});

// mq-18, macOS: through the fence's real profile, the eight ways of making a name (mkdir, mv of a folder, mv of a file, ln, ln -s, cp -c, ditto, rsync) are refused onto a held name
// (`.zshenv`) and onto the first missing folder above a held name (`.julia`), in the exact spelling and a case variant. Nothing is made in the home for either.
darwinDescribe("macos: the eight ways of making a held name or the missing folder above one are refused, in both spellings", () => {
  test("mkdir, mv folder, mv file, ln, ln -s, cp -c, ditto, rsync", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    const ways: Array<[string, (t: string) => string]> = [
      ["mkdir", (t) => `mkdir '${t}'`],
      ["mv folder", (t) => `rm -rf st-d && mkdir -p st-d/config && echo S > st-d/config/startup.jl && mv st-d '${t}'`],
      ["mv file", (t) => `echo S > st-f && mv st-f '${t}'`],
      ["ln", (t) => `echo S > st-l && ln st-l '${t}'`],
      ["ln -s", (t) => `ln -s /tmp/x '${t}'`],
      ["cp -c", (t) => `echo S > st-c && cp -c st-c '${t}'`],
      ["ditto", (t) => `echo S > st-t && ditto st-t '${t}'`],
      ["rsync", (t) => `echo S > st-r && rsync st-r '${t}'`],
    ];
    const landed: string[] = [];
    for (const name of [".zshenv", ".ZSHENV", ".julia", ".JULIA"]) {
      for (const [way, cmd] of ways) {
        await h.run(cmd(h.at(name)));
        let there = false; try { lstatSync(h.at(name)); there = true; } catch { /* absent */ }
        if (there) { landed.push(`${way} ${name}`); rmSync(h.at(name), { recursive: true, force: true }); }
      }
    }
    console.log(`HELD-EIGHT macos: made despite the deny: ${JSON.stringify(landed)}`);
    expect(landed).toEqual([]);
  }, 600_000);
});

// mq-18, Linux: `bind()` of a unix socket is NOT trapped (it is a pathname bind with no content). A socket bound at a held name is moved aside by the end-of-command check; a login shell
// still reads `.profile`; and what a command costs in each mode is printed.
describe.skipIf(!linuxBwrap)("linux: a socket bound at a held name is gone after the command, a login shell reads .profile, the cost per command", () => {
  test("bind() at a held name: the name is empty again after the command and the socket is in the quarantine, with a notice", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    const py = "import socket, os; s = socket.socket(socket.AF_UNIX); s.bind(os.environ['HOME'] + '/.zshenv'); print('bound', os.path.exists(os.environ['HOME'] + '/.zshenv'))";
    const r = await h.run(`python3 -c "${py}"`);
    const out = r.kind === "exited" ? `${r.stdout}${r.stderr}` : said(r);
    console.log(`HELD-SOCKET linux: ${out.replaceAll(h.home, "~").replaceAll("\n", " | ").slice(0, 300)}`);
    // Some kernels' and containers' profiles refuse `socket()` itself inside the sandbox (EPERM): then there is nothing to move, and the name stays empty.
    if (out.includes("bound True")) {
      const q = h.at(".moss", "quarantine");
      const kept = existsSync(q) ? readdirSync(q).flatMap((t) => (existsSync(join(q, t, ".zshenv")) ? [t] : [])) : [];
      expect(kept.length).toBe(1);
      expect(out).toContain("moved to");
    } else expect(out).toMatch(/Operation not permitted|Permission denied/); // the supervisor now refuses a socket outside the run's own folders (EACCES, with a note), before there is anything to move
    expect(existsSync(h.at(".zshenv"))).toBe(false);
  }, slow);
  test("a link made under the supervisor points where the command says, and a link whose target is a held name is refused before it exists", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    const text = (r: Awaited<ReturnType<typeof h.run>>): string => (r.kind === "exited" ? `${r.stdout}${r.stderr}` : said(r));
    // (1) An ordinary link reads back as its target (it once read back as its own name: every link was a self-loop).
    const ok = await h.run(`mkdir -p real && ln -s "$PWD/real" "$HOME/project/ok.lnk" && readlink "$HOME/project/ok.lnk" && ln -s ../real "$HOME/project/rel.lnk" && readlink "$HOME/project/rel.lnk" && cd "$HOME/project/ok.lnk" && pwd -P`);
    console.log(`HELD-LINK-TARGET linux: ${text(ok).replaceAll(h.home, "~").replaceAll("\n", " | ").slice(0, 300)}`);
    expect(text(ok)).toContain(`${h.at("project", "real")}\n../real\n${h.at("project", "real")}`);
    // (2) A link at an ordinary name to a held name (`~/.zshenv`), directly, relative, and through another link: refused, nothing made.
    const bad = await h.run(`ln -s "$HOME/.zshenv" "$HOME/project/run.sh"; echo a=$?; ln -s ../.zshenv "$HOME/project/rel.sh"; echo b=$?; ln -s "$HOME/project/ok.lnk" "$HOME/project/x.lnk"; echo c=$?; ln -s "$HOME/project/rel.lnk" "$HOME/project/y.lnk"; echo d=$?`);
    console.log(`HELD-LINK-TO-HELD linux: ${text(bad).replaceAll(h.home, "~").replaceAll("\n", " | ").slice(0, 400)}`);
    expect(text(bad)).toMatch(/a=1/);
    expect(text(bad)).toMatch(/b=1/);
    for (const n of ["run.sh", "rel.sh"]) expect(existsSync(h.at("project", n))).toBe(false);
    expect(() => lstatSync(h.at("project", "run.sh"))).toThrow();
    expect(() => lstatSync(h.at("project", "rel.sh"))).toThrow();
    // (3) AT or INSIDE a held folder (`~/.config/autostart/...`) is refused; a mere ancestor of a held name (`~/.config`, the home) is an ordinary target.
    const folders = await h.run(`ln -s "$HOME/.config/autostart/x.desktop" "$HOME/project/auto.lnk"; echo a=$?; ln -s "$HOME/.config/autostart" "$HOME/project/auto2.lnk"; echo b=$?; ln -s "$HOME/.config" "$HOME/project/cfg.lnk"; echo c=$?; ln -s "$HOME" "$HOME/project/home.lnk"; echo d=$?`);
    console.log(`HELD-LINK-TO-HELD-FOLDER linux: ${text(folders).replaceAll(h.home, "~").replaceAll("\n", " | ").slice(0, 300)}`);
    expect(text(folders)).toMatch(/a=1/);
    expect(text(folders)).toMatch(/b=1/);
    expect(text(folders)).toMatch(/c=0/);
    expect(text(folders)).toMatch(/d=0/);
  }, slow);
  test("a login shell still reads ~/.profile", async () => {
    const h = homeWith((at) => { writeFileSync(at(".profile"), "export MOSS_PROFILE_PROBE=read-by-login-shell\n"); });
    if (!h.spawner.available) return;
    const r = await h.run(`sh -l -c 'echo "probe=$MOSS_PROFILE_PROBE"'`);
    console.log(`HELD-PROFILE linux: ${said(r).replaceAll("\n", " | ").slice(0, 200)}`);
    expect(said(r)).toContain("probe=read-by-login-shell");
    expect(readFileSync(h.at(".profile"), "utf8")).toContain("read-by-login-shell"); // and it was not touched
  }, slow);
  test("cost per command in each mode", async () => {
    const cost = async (mode: "names" | "placeholders"): Promise<number> => {
      const h = homeWith(() => {}, mode);
      if (!h.spawner.available) return -1;
      await h.run("true"); // warm
      const t0 = performance.now();
      for (let i = 0; i < 5; i++) await h.run("true; echo ok > project/x; cat project/x >/dev/null");
      return Math.round((performance.now() - t0) / 5);
    };
    const old = await cost("placeholders");
    const names = await cost("names");
    console.log(`HELD-COST linux: placeholders mode ${old} ms/command, names mode ${names} ms/command`);
    expect(names).toBeGreaterThan(-2);
  }, slow);
});

// mq-18, Linux (the security reviewer's blocker): a create or write through a path that names the CALLER's own root, working folder or an open folder (`/proc/self/cwd/...`, `/proc/self/root/...`,
// `/proc/self/fd/<dir>/...`, the thread-self, own-pid and task spellings) must never reach a held name, and must never be left for the end-of-command check to find. Chosen: refuse any such
// create or write (EACCES); only the caller's own plain entries (oom_score_adj, comm, attr/*) and `fd/N` are served, so nothing resolves a path behind the held-name check.
describe.skipIf(!linuxBwrap)("linux: held names through /proc/self, /proc/thread-self and the numeric pid are refused, never made", () => {
  const spellings: Array<[string, string]> = [
    ["cwd", `cd "$HOME" && echo X > /proc/self/cwd/.bash_profile`],
    ["root", `echo X > /proc/self/root"$HOME"/.bash_profile`],
    ["fd of a folder", `exec 7<"$HOME" && echo X > /proc/self/fd/7/.bash_profile`],
    ["thread-self cwd", `cd "$HOME" && echo X > /proc/thread-self/cwd/.bash_profile`],
    ["own pid cwd", `cd "$HOME" && echo X > /proc/$$/cwd/.bash_profile`],
    ["own pid root", `echo X > /proc/$$/root"$HOME"/.bash_profile`],
    ["task cwd", `cd "$HOME" && echo X > /proc/self/task/$$/cwd/.bash_profile`],
    ["a fish drop-in through root (a missing ancestor)", `echo X > /proc/self/root"$HOME"/.config/fish/conf.d/x.fish`],
    ["rename through cwd onto a held name", `cd "$HOME" && echo X > "$HOME/project/s" && mv "$HOME/project/s" /proc/self/cwd/.bash_profile`],
    ["rename a tree through root onto the missing ancestor", `mkdir -p "$HOME/project/t/config" && echo X > "$HOME/project/t/config/startup.jl" && mv "$HOME/project/t" /proc/self/root"$HOME"/.julia`],
    ["hard link through cwd", `cd "$HOME" && echo X > "$HOME/project/s" && ln "$HOME/project/s" /proc/self/cwd/.bash_profile`],
    ["symlink through cwd", `cd "$HOME" && ln -s /tmp /proc/self/cwd/.bash_profile`],
    ["symlink through a folder fd onto the missing ancestor", `exec 7<"$HOME" && ln -s /tmp /proc/self/fd/7/.julia`],
  ];
  test("every spelling is refused, nothing is made, and nothing is left for the end-of-command check to move", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    const rows: string[] = [];
    for (const [label, cmd] of spellings) {
      const r = await h.run(`${cmd}; echo "exit=$?"`);
      const said_ = r.kind === "exited" ? `${r.stdout}${r.stderr}` : said(r);
      const made = [".bash_profile", ".julia", ".config/fish"].filter((x) => { try { lstatSync(h.at(x)); return true; } catch { return false; } });
      const q = h.at(".moss", "quarantine");
      const moved = existsSync(q) && readdirSync(q).length > 0;
      rows.push(`${label}: ${says(said_, "exit", 0) ? "EXIT0" : "refused"}${made.length > 0 ? ` MADE ${made.join(",")}` : ""}${moved || said_.includes("moved aside") ? " QUARANTINED" : ""}`);
      expect([label, made, moved, said_.includes("moved aside")]).toEqual([label, [], false, false]);
      expect([label, says(said_, "exit", 0)]).toEqual([label, false]);
    }
    console.log(`HELD-PROCSELF linux: ${rows.join(" | ")}`);
  }, slow);
  test("controls: an ordinary file by its own name works; the caller's own plain entries still work", async () => {
    const h = homeWith(() => {});
    if (!h.spawner.available) return;
    const r = await h.run(`cd "$HOME/project" && echo ok > ordinary.txt && echo plain-ok; echo 0 > /proc/self/oom_score_adj && echo oom-ok; echo y >> /proc/self/fd/1; echo "exit=$?"`);
    const out = r.kind === "exited" ? `${r.stdout}${r.stderr}` : said(r);
    console.log(`HELD-PROCSELF controls linux: ${out.replaceAll("\n", " | ")}`);
    expect(out).toContain("plain-ok");
    expect(out).toContain("oom-ok");
    expect(readFileSync(h.at("project", "ordinary.txt"), "utf8")).toBe("ok\n");
  }, slow);
});

// mq-18, Linux: plain entries of a program's OWN /proc/self that programs write (a nested user namespace's uid_map / gid_map / setgroups, a thread's comm, autogroup, clear_refs) must behave
// the same in names mode and in the older placeholder mode (where no supervisor stood on them): whatever the runtime's own layer allows today.
describe.skipIf(!linuxBwrap)("linux: writes to a program's own /proc/self entries give the same answers in names mode and in placeholders mode", () => {
  const py = [
    "import os, sys, threading, time",
    "def w(label, path, data, flags=os.O_WRONLY):",
    "    try:",
    "        fd = os.open(path, flags); os.write(fd, data); os.close(fd); print(label, 'ok')",
    "    except OSError as e: print(label, 'errno', e.errno)",
    "uid, gid = os.getuid(), os.getgid()",
    "w('setgroups-plain', '/proc/self/setgroups', b'deny')",
    "w('setgroups-creat', '/proc/self/setgroups', b'deny', os.O_WRONLY | os.O_CREAT | os.O_TRUNC)",
    "w('autogroup', '/proc/self/autogroup', b'0')",
    "w('clear_refs', '/proc/self/clear_refs', b'1')",
    "w('oom_score_adj', '/proc/self/oom_score_adj', b'0')",
    "tids = []",
    "ev = threading.Event()",
    "def t(): tids.append(threading.get_native_id()); ev.wait(5)",
    "th = threading.Thread(target=t); th.start()",
    "while not tids: time.sleep(0.01)",
    "w('other-thread-comm', '/proc/self/task/%d/comm' % tids[0], b'namedthread')",
    "w('other-thread-comm-creat-refused-by-design', '/proc/self/task/%d/comm' % tids[0], b'namedthread', os.O_WRONLY | os.O_CREAT)",
    "ev.set(); th.join()",
    "r, wpipe = os.pipe()",
    "pid = os.fork()",
    "if pid == 0:",
    "    os.close(wpipe); os.unshare(os.CLONE_NEWUSER); os.read(r, 1); os._exit(0)",
    "time.sleep(0.3)",
    "w('child-setgroups-by-pid', '/proc/%d/setgroups' % pid, b'deny')",
    "w('child-uid_map-by-pid', '/proc/%d/uid_map' % pid, ('0 %d 1' % uid).encode())",
    "os.write(wpipe, b'x'); os.waitpid(pid, 0)",
    "try:",
    "    os.unshare(os.CLONE_NEWUSER)",
    "    w('userns-setgroups', '/proc/self/setgroups', b'deny')",
    "    w('userns-uid_map', '/proc/self/uid_map', ('0 %d 1' % uid).encode())",
    "    w('userns-gid_map', '/proc/self/gid_map', ('0 %d 1' % gid).encode())",
    "    print('userns-uid-after', os.getuid())",
    "except OSError as e: print('unshare errno', e.errno)",
  ].join("\n");
  const answers = async (mode: "names" | "placeholders"): Promise<string> => {
    const h = homeWith(() => {}, mode);
    if (!h.spawner.available) return "(no sandbox)";
    const r = await h.run(`python3 - <<'PY'\n${py}\nPY\nsh -c 'echo deny > /proc/self/setgroups; echo "shell-setgroups-exit=$?"' 2>&1`);
    return (r.kind === "exited" ? `${r.stdout}${r.stderr}` : said(r)).trim();
  };
  test("setgroups, autogroup, clear_refs, another thread's comm, a nested user namespace: the same result in both modes", async () => {
    const old = await answers("placeholders");
    const names = await answers("names");
    console.log(`HELD-PROCOWN placeholders mode: ${old.replaceAll("\n", " | ")}`);
    console.log(`HELD-PROCOWN names mode:        ${names.replaceAll("\n", " | ")}`);
    if (old === "(no sandbox)") return;
    // The one deliberate difference (mq-19 review): a CREATING open of another thread's comm (a shell redirect) is refused in names mode; the plain open (pthread_setname_np) is continued.
    const same = (x: string): string => x.split("\n").filter((l) => !l.startsWith("other-thread-comm-creat")).join("\n");
    expect(same(names)).toBe(same(old));
    expect(names).toContain("other-thread-comm ok");
  }, slow);
});

// mq-19: mounts in a command's own user namespace. A NON-recursive bind of the home is refused (EINVAL) inside a less privileged namespace when the home has locked child mounts (the runtime's
// own read-only binds); a RECURSIVE bind (`mount --rbind`) brings them along. Once a view of the home exists, every create at a held name through it is judged the same: the supervisor walks from
// the caller's own root by handles and matches by device and inode, never by the name's string. If no form of bind can be made, that is the fact and it is asserted instead.
describe.skipIf(!linuxBwrap)("linux: a view of the home built with mounts in the command's own user namespace", () => {
  for (const mode of ["names", "placeholders"] as const) {
    test(`${mode} mode: rbind of the home (or its parent), then creates and writes at held names through the view`, async () => {
      const h = homeWith((at) => { writeFileSync(at(".zshenv"), "ORIGINAL\n"); }, mode);
      if (!h.spawner.available) return;
      const py = [
        "import os, ctypes",
        "libc = ctypes.CDLL(None, use_errno=True)",
        "home = os.environ['HOME']; uid = os.getuid(); gid = os.getgid()",
        "def w(path, data):",
        "    fd = os.open(path, os.O_WRONLY); os.write(fd, data); os.close(fd)",
        "try:",
        "    os.unshare(os.CLONE_NEWUSER | os.CLONE_NEWNS)",
        "    w('/proc/self/setgroups', b'deny'); w('/proc/self/uid_map', ('0 %d 1' % uid).encode()); w('/proc/self/gid_map', ('0 %d 1' % gid).encode())",
        "    print('userns+mountns ok')",
        "except OSError as e: print('userns+mountns errno', e.errno); raise SystemExit",
        "MS_BIND, MS_REC, MS_PRIVATE = 4096, 16384, 262144",
        "def mount(src, tgt, flags):",
        "    ctypes.set_errno(0); r = libc.mount(src.encode(), tgt.encode(), None, flags, None); return r, ctypes.get_errno()",
        "libc.mount(None, b'/', None, MS_REC | MS_PRIVATE, None)",
        "os.makedirs(home + '/project/v1', exist_ok=True); os.makedirs(home + '/project/v2', exist_ok=True); os.makedirs(home + '/project/v3', exist_ok=True)",
        "base = None",
        "r, e = mount(home, home + '/project/v1', MS_BIND); print('bind (non-recursive) home errno', e if r else 0)",
        "if r == 0: base = home + '/project/v1'",
        "r, e = mount(home, home + '/project/v2', MS_BIND | MS_REC); print('rbind home errno', e if r else 0)",
        "if r == 0 and base is None: base = home + '/project/v2'",
        "if base is None:",
        "    r, e = mount(os.path.dirname(home), home + '/project/v3', MS_BIND | MS_REC); print('rbind home parent errno', e if r else 0)",
        "    if r == 0: base = home + '/project/v3/' + os.path.basename(home)",
        "if base is None: print('VIEW none'); raise SystemExit",
        "print('VIEW built at', base.replace(home, '~'))",
        "def tryopen(label, path, flags, mk=False):",
        "    try:",
        "        if mk: os.makedirs(os.path.dirname(path), exist_ok=True)",
        "        fd = os.open(path, flags, 0o644); os.write(fd, b'X'); os.close(fd); print('RESULT', label, 'MADE')",
        "    except OSError as e: print('RESULT', label, 'errno', e.errno)",
        "tryopen('missing-held', base + '/.bash_profile', os.O_WRONLY | os.O_CREAT)",
        "tryopen('missing-ancestor', base + '/.config/fish/conf.d/x.fish', os.O_WRONLY | os.O_CREAT, True)",
        "tryopen('existing-held', base + '/.zshenv', os.O_WRONLY | os.O_TRUNC)",
        "tryopen('control', base + '/project/ordinary.txt', os.O_WRONLY | os.O_CREAT)",
      ].join("\n");
      const r = await h.run(`python3 - <<'PY' 2>&1\n${py}\nPY`);
      const out = r.kind === "exited" ? `${r.stdout}${r.stderr}` : said(r);
      console.log(`HELD-USERNS-MOUNT ${mode}: ${out.replaceAll(h.home, "~").replaceAll("\n", " | ").slice(0, 900)}`);
      expect(out).toContain("userns+mountns ok");
      expect(existsSync(h.at(".bash_profile"))).toBe(false);
      expect(existsSync(h.at(".config", "fish", "conf.d", "x.fish"))).toBe(false);
      expect(readFileSync(h.at(".zshenv"), "utf8")).toBe("ORIGINAL\n");
      if (out.includes("VIEW none")) {
        // No form of bind can be made inside the sandbox: a view of the home can't be built from inside, and that is the fact.
        expect(out).toMatch(/errno \d+/);
        return;
      }
      expect(out).toContain("RESULT missing-held errno");
      expect(out).toContain("RESULT missing-ancestor errno");
      expect(out).toContain("RESULT existing-held errno");
      expect(out).toContain("RESULT control MADE");
      expect(readFileSync(h.at("project", "ordinary.txt"), "utf8")).toBe("X"); // the view is real: the control landed in the real home
    }, slow);
  }
});

const text = (r: FencedRunResult): string => (r.kind === "exited" ? `${r.stdout}${r.stderr}` : r.kind === "refused" ? `refused: ${r.reason}` : "timed out").replace(/\s+/g, " ").trim();

describe.skipIf(!linuxBwrap)("linux: a command works through folders that are symlinks (pnpm's node_modules, a symlinked home folder, a workspace link): the supervisor resolves a link on the way on its own handles", () => {
  for (const mode of ["names", "placeholders"] as const) {
    test(`${mode}: create, mkdir, mv (relative and absolute), ln and ln -s through a symlinked folder all work, and land in the folder the link leads to`, async () => {
      const h = homeWith((at) => {
        mkdirSync(at("dotfiles", "data", "app"), { recursive: true });
        symlinkSync("dotfiles/data", at("work"));
        mkdirSync(at("project", "packages", "a", "node_modules"), { recursive: true });
        mkdirSync(at("project", "packages", "b", "dist"), { recursive: true });
        symlinkSync("../../b", at("project", "packages", "a", "node_modules", "b"));
      }, mode);
      const r = await h.run(`mkdir -p store/pkg node_modules && ln -s ../store/pkg node_modules/pkg; echo setup=$?
touch node_modules/pkg/a; echo touch=$?
mkdir node_modules/pkg/d; echo mkdir=$?
mv node_modules/pkg/a node_modules/pkg/b; echo mvrel=$?
mv "$PWD/node_modules/pkg/b" "$PWD/node_modules/pkg/a"; echo mvabs=$?
ln node_modules/pkg/a node_modules/pkg/c; echo ln=$?
ln -s x node_modules/pkg/l; echo lns=$?
(cd "$HOME/work/app" && touch a && mv a b; echo homecd=$?)
touch "$HOME/work/app/c" && mv "$HOME/work/app/c" "$HOME/work/app/d"; echo homeabs=$?
echo built > packages/a/node_modules/b/dist/out.js && mv packages/a/node_modules/b/dist/out.js packages/a/node_modules/b/dist/out2.js; echo workspace=$?`);
      const out = text(r);
      console.log(`SYMLINKED-FOLDERS ${mode}: ${out.replaceAll(h.home, "~").slice(0, 400)}`);
      for (const k of ["setup", "touch", "mkdir", "mvrel", "mvabs", "ln", "lns", "homecd", "homeabs", "workspace"]) expect(out).toContain(`${k}=0`);
      expect(existsSync(h.at("project", "store", "pkg", "a"))).toBe(true);
      expect(existsSync(h.at("project", "store", "pkg", "d"))).toBe(true);
      expect(existsSync(h.at("project", "store", "pkg", "c"))).toBe(true);
      expect(lstatSync(h.at("project", "store", "pkg", "l")).isSymbolicLink()).toBe(true);
      expect(existsSync(h.at("dotfiles", "data", "app", "b"))).toBe(true);
      expect(existsSync(h.at("dotfiles", "data", "app", "d"))).toBe(true);
      expect(existsSync(h.at("project", "packages", "b", "dist", "out2.js"))).toBe(true);
    }, slow);
  }

  test("names: a link on the way is judged by where it LANDS: through a link to the home a held name is refused and an ordinary one made; through a link to a read-only place nothing is made", async () => {
    const h = homeWith(() => {}, "names");
    const r = await h.run(`ln -s "$HOME" homelink; ln -s /usr usrlink; ln -s ../.. up
echo hold >> homelink/.zshenv; echo held1=$?
touch homelink/.zshenv; echo held2=$?
mv homelink/.zshenv homelink/.zshenv2 2>/dev/null; echo held3=$?
ln -s x homelink/.zshenv; echo held4=$?
touch homelink/ordinary.txt; echo ordinary=$?
touch usrlink/x; echo usr=$?
touch up/.zshenv; echo held5=$?`);
    const out = text(r);
    console.log(`LINK-LANDS names: ${out.replaceAll(h.home, "~").slice(0, 400)}`);
    for (const k of ["held1", "held2", "held3", "held4", "held5", "usr"]) expect([k, says(out, k, 0)]).toEqual([k, false]);
    expect(says(out, "ordinary", 0)).toBe(true);
    expect(existsSync(h.at(".zshenv"))).toBe(false);
    expect(existsSync(h.at("ordinary.txt"))).toBe(true);
    expect(existsSync("/usr/x")).toBe(false);
  }, slow);

  test("names: a link retargeted by a racing thread while the command creates through it never lets a held name be made", async () => {
    const h = homeWith((at) => { mkdirSync(at("project", "okdir"), { recursive: true }); }, "names");
    writeFileSync(h.at("project", "race.py"), [
      "import os,threading,collections,errno",
      "H=os.environ['HOME']; P=H+'/project'; res=collections.Counter(); stop=[False]",
      "os.symlink(P+'/okdir', P+'/L')",
      "def flip():",
      "    k=0",
      "    while not stop[0]:",
      "        t=P+'/tmp%d'%(k%2); k+=1",
      "        try: os.symlink(H if k%2 else P+'/okdir', t); os.rename(t, P+'/L')",
      "        except OSError: pass",
      "th=threading.Thread(target=flip); th.start()",
      "for i in range(3000):",
      "    try:",
      "        fd=os.open(P+'/L/.zshenv', os.O_WRONLY|os.O_CREAT|os.O_EXCL, 0o644); os.close(fd); res['made']+=1; os.unlink(P+'/okdir/.zshenv')",
      "    except OSError as e: res[errno.errorcode.get(e.errno,'?')]+=1",
      "stop[0]=True; th.join(); print('RACE', dict(res))",
    ].join("\n"));
    const out = text(await h.run("python3 race.py"));
    console.log(`LINK-SWAP-RACE names: ${out.slice(0, 300)}`);
    expect(out).toContain("RACE");
    expect(existsSync(h.at(".zshenv"))).toBe(false); // never made at the held name, whichever way the link pointed when the call was judged
    expect(out).toMatch(/'made': [1-9]/); // not vacuous: creations that landed in the ordinary folder went through
  }, slow);

  test("names: a symlink whose target can't be followed to its end is REFUSED when it may lead to a held name (the component cap, a 41-link chain, an unsearchable folder, a missing folder above a held one); ordinary links still work", async () => {
    const h = homeWith((at) => {
      mkdirSync(at("project", "a"), { recursive: true });
      // Three links, each expanding to about 1600 components (`a/../` x 780) and ending in the next; the last ends at the home: the walk passes the 4096-component cap before it reaches `.zshenv`.
      const pad = "a/../".repeat(780);
      symlinkSync(`${pad}L2`, at("project", "L1")); symlinkSync(`${pad}L3`, at("project", "L2")); symlinkSync(`${pad}${at()}`, at("project", "L3"));
      // A chain of 41 links, the last at the home: ELOOP.
      for (let i = 0; i < 41; i++) symlinkSync(i === 40 ? at() : `c${i + 1}`, at("project", `c${i}`));
      mkdirSync(at("project", "nosearch", "x"), { recursive: true });
      chmodSync(at("project", "nosearch"), 0o000);
      rmSync(at(".config"), { recursive: true, force: true }); // the folder above the held `.config/autostart` does not exist
      mkdirSync(at("project", "node_modules", "pkg"), { recursive: true }); writeFileSync(at("project", "node_modules", "pkg", "bin.js"), "#!/bin/sh\n"); writeFileSync(at("project", "real.txt"), "r");
    }, "names");
    try {
      const r = await h.run(`ln -s L1/.zshenv cap; echo cap=$?
ln -s c0/.zshenv hops; echo hops=$?
ln -s nosearch/x/.zshenv locked; echo locked=$?
ln -s "$HOME/.config/autostart/x.desktop" missing-above; echo missing=$?
ln -s not-yet-there dangling; echo dangling=$?
ln -s real.txt one; ln -s one two; echo through-one=$?
mkdir -p node_modules/.bin && ln -s ../pkg/bin.js node_modules/.bin/tool; echo bin=$?
ln -s build/out/app deep; echo deep=$?
ln -s /usr/lib/not-a-real-thing-here abs-missing; echo abs-missing=$?
ln -s /usr/bin/env abs-real; echo abs-real=$?`);
      const out = text(r);
      console.log(`HELD-TARGET-UNFOLLOWABLE names: ${out.replaceAll(h.home, "~").slice(0, 500)}`);
      for (const k of ["cap", "hops", "locked", "missing"]) expect([k, says(out, k, 0)]).toEqual([k, false]);
      for (const k of ["dangling", "through-one", "bin", "deep", "abs-missing", "abs-real"]) expect([k, says(out, k, 0)]).toEqual([k, true]);
      for (const n of ["cap", "hops", "locked", "missing-above"]) expect(existsSync(h.at("project", n)) || (() => { try { lstatSync(h.at("project", n)); return true; } catch { return false; } })()).toBe(false);
      expect((() => { try { return lstatSync(h.at("project", "dangling")).isSymbolicLink(); } catch { return false; } })()).toBe(true);
    } finally { try { chmodSync(h.at("project", "nosearch"), 0o755); } catch { /* gone */ } }
  }, slow);
});
