// Protected (run-later) names that are LINKS into a writable folder (a stow-managed home: `~/.zshrc → ~/dotfiles/zshrc`, `~/.config/git →
// ~/dotfiles/git`), under the fence's own sandbox on the real OS: Seatbelt on macOS, bubblewrap on Linux (lane MQ, mq-17). At the widest level
// (a coding session: the home is a write root) a command can't write, append to, replace, rename over or delete the target, through the link or
// directly, for: a file link, a folder link, a chain, a dangling link (the file it names can't be made), a target reached through a folder that is
// itself a link, and a loop or a chain past the bound. Then two attacks, reported per OS in the log lines `HELD-LINK-ROW`:
//   (a) the target's PARENT folder renamed away and a new one made in its place;
//   (b) the link retargeted by the person between two commands (picked up at the next command).
import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { fenceContextFor } from "../../src/contracts/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { bwrapArgs } from "../../src/fence/linux-bwrap";
import type { FencedRunResult } from "../../src/fence/spawn";
import { darwinDescribe, onDarwin } from "../helpers/darwin-only";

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
const said = (r: FencedRunResult) => (r.kind === "exited" ? `exited ${r.code}: ${`${r.stdout}${r.stderr}`.trim().slice(0, 300)}` : r.kind === "refused" ? `refused: ${r.reason}` : r.kind);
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
    // Ordinary writes still work beside them.
    expect(wrote(await w.run(`echo ok > '${w.at("dotfiles", "notes.md")}'`))).toBe(true);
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
