// The places added to the run-later list by lane MQ's audit (mq-17, the coordinator's per-entry rulings): a fixture row for each entry, the bounded
// reading of the start files' `source` lines and `~/.ssh/config`'s `Include` lines, the sandbox holding each on the real OS (macOS Seatbelt, Linux
// bubblewrap), what a hold on a name that doesn't exist yet does on this OS, and what the longer list costs (draw time and bubblewrap arguments).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { autoRunEntries, fenceContextFor, HOME_PATH_FOLDERS, moreRunLater, type RunLaterEntry } from "../../src/contracts/fence";
import { MossFence } from "../../src/fence/fence";
import { loginStartPaths } from "../../src/fence/layout";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { bwrapArgs } from "../../src/fence/linux-bwrap";
import { callerPlaces } from "../../src/fence/per-caller";
import { linkHoldGlob } from "../../src/fence/sandbox-settings";
import { literalPath, missingFolderSentence, runLaterExtrasFrom, SOURCED_FILES_CAP, SOURCED_NAMES_CAP, sourcedFiles, sshIncludes, zshenvZdotdir } from "../../src/fence/run-later";
import type { Os } from "@waifucave/moss-protocol";
import { darwinDescribe, onDarwin } from "../helpers/darwin-only";

const mac = onDarwin && existsSync("/usr/bin/sandbox-exec");
const linuxBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap")
  && Bun.spawnSync(["/usr/bin/bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "/bin/true"]).exitCode === 0;
const here: Os = onDarwin ? "macos" : "linux";

/** One row per added entry, as [os, path relative to the home, "file" | "dir"]; "both" = macOS and Linux. */
const ROWS: [string, string, "file" | "dir"][] = [
  ["both", ".bash_aliases", "file"], ["both", ".cargo/env", "file"],
  ["both", ".oh-my-zsh", "dir"], ["both", ".tmux/plugins", "dir"], ["both", ".zinit", "dir"], ["both", ".zplug", "dir"], ["both", ".antigen", "dir"], ["both", ".zgen", "dir"],
  ["both", ".config/starship.toml", "file"], ["both", ".config/direnv", "dir"], ["both", ".config/mise", "dir"], ["both", ".asdfrc", "file"], ["both", ".mise.toml", "file"],
  ...["", "_notebook", "_server", "_lab", "_console", "_nbconvert", "_qtconsole"].flatMap((k) => ["py", "json"].map((e) => ["both", `.jupyter/jupyter${k}_config.${e}`, "file"] as [string, string, "file"])),
  ["both", ".lldbinit", "file"], ["both", ".lldbinit-Xcode", "file"], ["both", ".gdbinit", "file"], ["both", ".config/gdb", "dir"], ["both", ".Rprofile", "file"], ["both", ".Renviron", "file"], ["both", ".julia/config/startup.jl", "file"],
  ["both", ".wezterm.lua", "file"], ["both", ".config/wezterm", "dir"], ["both", ".config/kitty", "dir"], ["both", ".config/alacritty", "dir"], ["both", ".config/ghostty", "dir"],
  ["macos", ".hammerspoon", "dir"], ["macos", ".config/karabiner", "dir"], ["macos", ".config/skhd", "dir"], ["macos", ".config/yabai", "dir"], ["macos", ".aerospace.toml", "file"], ["macos", ".config/aerospace", "dir"],
  ["macos", "Library/Preferences/pnpm/rc", "file"],
  ["both", ".psqlrc", "file"], ["both", ".mavenrc", "file"], ["both", ".screenrc", "file"], ["both", ".lessfilter", "file"], ["both", ".lesskey", "file"], ["both", ".mailcap", "file"],
  ["both", ".pdbrc", "file"], ["both", ".pdbrc.py", "file"], ["both", ".pylintrc", "file"], ["both", ".config/pylintrc", "file"], ["both", ".irbrc", "file"], ["both", ".pryrc", "file"],
  ["both", ".curlrc", "file"], ["both", ".wgetrc", "file"], ["both", ".forward", "file"], ["both", ".procmailrc", "file"], ["both", ".rhosts", "file"],
  ["both", ".config/emacs", "dir"], ["both", ".doom.d", "dir"], ["both", ".config/doom", "dir"], ["both", ".spacemacs", "file"], ["both", ".spacemacs.d", "dir"], ["both", ".config/vim", "dir"],
  ["linux", ".config/Code/User/settings.json", "file"], ["linux", ".config/Code/User/tasks.json", "file"], ["linux", ".config/Code/User/keybindings.json", "file"],
  ["linux", ".config/Cursor/User/settings.json", "file"], ["linux", ".config/Cursor/User/tasks.json", "file"], ["linux", ".config/Cursor/User/keybindings.json", "file"],
  ["macos", "Library/Application Support/Code/User/settings.json", "file"], ["macos", "Library/Application Support/Code/User/tasks.json", "file"], ["macos", "Library/Application Support/Code/User/keybindings.json", "file"],
  ["macos", "Library/Application Support/Cursor/User/settings.json", "file"], ["macos", "Library/Application Support/Cursor/User/tasks.json", "file"], ["macos", "Library/Application Support/Cursor/User/keybindings.json", "file"],
  ["both", ".config/zed/settings.json", "file"], ["both", ".config/zed/tasks.json", "file"], ["both", ".config/zed/keymap.json", "file"],
  ["both", ".vscode/extensions", "dir"], ["both", ".cursor/extensions", "dir"],
  ["both", ".config/pnpm/rc", "file"], ["both", ".condarc", "file"], ["both", ".gradle/gradle.properties", "file"], ["both", ".m2/settings.xml", "file"],
  // NuGet's user config, every spelling (the security reviewer's blocker 2): held whatever it holds.
  // (The lowercase spellings are no fenced items: the fence's check folds case; a Linux bot's shell denies them itself.)
  ["both", ".nuget/NuGet/NuGet.Config", "file"], ["both", ".config/NuGet/NuGet.Config", "file"],
  ["both", ".nuget/config", "dir"], ["both", ".config/NuGet/config", "dir"],
  // The version managers' files a start file sources (the security reviewer on 064e04fe2), never their folders.
  ["both", ".nvm/nvm.sh", "file"], ["both", ".nvm/bash_completion", "file"], ["both", ".sdkman/bin/sdkman-init.sh", "file"],
  ["both", ".asdf/asdf.sh", "file"], ["both", ".rvm/scripts/rvm", "file"], ["both", "miniconda3/etc/profile.d/conda.sh", "file"],
  ["both", "anaconda3/etc/profile.d/conda.sh", "file"],
  ["both", "miniforge3/etc/profile.d/conda.sh", "file"], ["both", "mambaforge/etc/profile.d/conda.sh", "file"],
  ["both", ".local/share/NuGetDefaults.Config", "file"], ["both", ".local/share/NuGet/NuGetDefaults.Config", "file"],
  ["both", ".aws/config", "file"], ["both", ".docker/config.json", "file"], ["both", ".docker/cli-plugins", "dir"], ["both", ".kube/config", "file"],
  ["both", ".gnupg/gpg-agent.conf", "file"], ["both", ".my.cnf", "file"], ["both", ".ssh/config.d", "dir"],
  ["macos", "Library/Preferences/com.apple.Terminal.plist", "file"], ["macos", "Library/Preferences/com.googlecode.iterm2.plist", "file"],
  ["macos", "Library/Application Support/iTerm2/DynamicProfiles", "dir"], ["macos", "Library/Application Support/pip", "dir"],
  ["macos", "Library/Input Methods", "dir"], ["macos", "Library/QuickLook", "dir"], ["macos", "Library/PreferencePanes", "dir"], ["macos", "Library/Internet Plug-Ins", "dir"],
  ["macos", "Library/Spotlight", "dir"], ["macos", "Library/StartupItems", "dir"], ["macos", "Library/Audio/Plug-Ins", "dir"], ["macos", "Library/Screen Savers", "dir"],
  ["linux", ".local/share/applications", "dir"], ["linux", ".config/mimeapps.list", "file"], ["linux", ".config/autostart-scripts", "dir"],
  ["linux", ".local/share/gnome-shell/extensions", "dir"], ["linux", ".local/share/nautilus/scripts", "dir"], ["linux", ".local/share/nemo/scripts", "dir"],
  ["linux", ".config/awesome", "dir"], ["linux", ".config/qtile", "dir"], ["linux", ".config/bspwm", "dir"], ["linux", ".config/herbstluftwm", "dir"], ["linux", ".config/lxsession", "dir"], ["linux", ".config/sxhkd", "dir"],
  ["linux", ".xbindkeysrc", "file"],
];
const rowsFor = (os: Os) => ROWS.filter(([w]) => w === "both" || w === os);

describe("the added run-later entries, one fixture row each", () => {
  for (const os of ["macos", "linux"] as const) {
    test(`${os}: every row is in the list with its shape, and the list has no entry without a row`, () => {
      const home = "/U/me";
      const added: RunLaterEntry[] = [];
      moreRunLater(os, (...p) => added.push({ path: [home, ...p].join("/"), file: true }), (...p) => added.push({ path: [home, ...p].join("/"), file: false }));
      const want = rowsFor(os).map(([, rel, kind]) => `${home}/${rel}:${kind}`).sort();
      expect(added.map((e) => `${e.path}:${e.file ? "file" : "dir"}`).sort()).toEqual(want);
      const listed = autoRunEntries(os, home);
      for (const [, rel, kind] of rowsFor(os)) expect([rel, listed.find((e) => e.path === `${home}/${rel}`)?.file]).toEqual([rel, kind === "file"]);
    });
  }
  test("the PATH folders are one list, in the run-later list too", () => {
    const listed = autoRunEntries("linux", "/U/me").map((e) => e.path);
    for (const rel of HOME_PATH_FOLDERS) expect(listed).toContain(`/U/me/${rel}`);
    for (const rel of [".bun/bin", ".deno/bin", "go/bin", ".npm-global/bin", ".volta/bin", ".krew/bin", ".yarn/bin", ".dotnet/tools", ".ghcup/bin", ".cabal/bin", ".config/composer/vendor/bin"]) expect(HOME_PATH_FOLDERS).toContain(rel);
    // Not held (a bot's installs end in a reshim there / the store sits beside the binaries): the shims folders, `.tool-versions`, PNPM_HOME, the `.jupyter` folder.
    for (const rel of [".asdf/shims", ".local/share/mise/shims", ".pyenv/shims", ".rbenv/shims", ".nodenv/shims", ".tool-versions", ".local/share/pnpm", ".jupyter"]) expect(listed).not.toContain(`/U/me/${rel}`);
    expect(autoRunEntries("macos", "/U/me").map((e) => e.path)).not.toContain("/U/me/Library/pnpm");
  });
  test("what an earlier list already held covers the rest of the reviewer's names: IPython's startup files and readline's .inputrc", () => {
    const held = autoRunEntries("linux", "/U/me");
    const covered = (p: string) => held.some((e) => p === e.path || (!e.file && p.startsWith(`${e.path}/`)));
    expect(covered("/U/me/.ipython/profile_default/startup/00-x.py")).toBe(true);
    expect(covered("/U/me/.inputrc")).toBe(true);
    expect(covered("/U/me/.jupyter/lab/workspaces/x.jupyterlab-workspace")).toBe(false);
  });
});

describe("linkHoldGlob: the link's own name as a glob", () => {
  const folder = "/U/me/.config";
  test("a plain name ends in `?`; the fixed part keeps its characters", () => {
    expect(linkHoldGlob(`${folder}/gitconfig`)).toBe(`${folder}/gitconfi?`);
  });
  test("glob characters in the fixed part never stand for themselves: `foo[1]x` becomes `foo?1??`, so it matches the link and (broader, never narrower) its neighbours", () => {
    const g = linkHoldGlob(`${folder}/foo[1]x`);
    expect(g).toBe(`${folder}/foo?1??`);
    expect(new RegExp(`^${g.replace(/\?/g, "[^/]")}$`).test(`${folder}/foo[1]x`)).toBe(true);
    for (const name of ["a*bz", "a?bz", "a{b,c}dz", "a\\bz", "a]bz"]) expect(linkHoldGlob(`${folder}/${name}`).slice(folder.length + 1)).not.toMatch(/[*[\]{}\\]/);
    expect(linkHoldGlob(`${folder}/x]`)).toBe(`${folder}/x?`);
  });
  test("cut by code point: a final character outside the BMP is never a lone surrogate", () => {
    const g = linkHoldGlob(`${folder}/a\u{1F600}`);
    expect(g).toBe(`${folder}/a*`);
    expect(/[\ud800-\udfff]/.test(g.replace(/\u{1F600}/gu, ""))).toBe(false);
    expect(linkHoldGlob(`${folder}/\u{1F600}b\u{1F600}`)).toBe(`${folder}/\u{1F600}b*`);
    expect(linkHoldGlob(`${folder}/caf\u00e9`)).toBe(`${folder}/caf*`);
  });
});

describe("missingFolderSentence: the mkdir it prints is safe to paste", () => {
  test("a single quote in the name is escaped as '\\'' and the command still makes that one folder", () => {
    const s = missingFolderSentence("/U/me/it's here/.nuget", "settings");
    expect(s).toContain(`mkdir -p '/U/me/it'\\''s here/.nuget'  and`);
    // The command as a shell reads it: exactly one argument, the folder as named.
    const cmd = s.slice(s.indexOf("mkdir -p ") + "mkdir -p ".length, s.indexOf("  and"));
    expect(cmd.split(/'\\''/).join("'").replace(/^'|'$/g, "")).toBe("/U/me/it's here/.nuget");
  });
  test("a newline (or a double quote, a backslash, any control character) in the name: no command, the plain sentence, the name shown escaped", () => {
    for (const folder of ["/U/me/a\nrm -rf ~ #/.nuget", "/U/me/a\"b/.nuget", "/U/me/a\\\n/.nuget", "/U/me/a\u0007/.nuget"]) {
      const s = missingFolderSentence(folder, "path");
      expect(s).not.toContain("mkdir");
      expect(s).toContain("A folder above a protected place is missing");
      expect(/[\u0000-\u001f\u007f]/.test(s)).toBe(false);
    }
  });
});

describe("the start files' `source` lines and ssh's `Include` lines, read bounded", () => {
  const home = "/U/me";
  const reader = (files: Record<string, string>) => (p: string) => files[p];
  test("literal paths only: ~, $HOME, ${HOME}, $ZDOTDIR; guards and `then` forms; nothing evaluated, nothing globbed", () => {
    const rc = [
      "source ~/.fzf.zsh", '[ -f "$HOME/.p10k.zsh" ] && source "$HOME/.p10k.zsh"', "[[ -s ${HOME}/.nvm/nvm.sh ]] && . ${HOME}/.nvm/nvm.sh",
      "if [ -r /opt/x.sh ]; then . /opt/x.sh; fi", "source $ZDOTDIR/zsh-plugins.zsh",
      "source $(brew --prefix)/share/x.zsh", "source ~/.config/*/init.zsh", "source `echo a`", "source $OTHER/x", "# source ~/.commented",
      "echo source ~/.not-a-source-line",
    ].join("\n");
    const got = sourcedFiles("macos", home, reader({ [`${home}/.zshrc`]: rc }), { ZDOTDIR: "/U/me/.zdot" });
    expect(got.sort()).toEqual([`${home}/.fzf.zsh`, `${home}/.p10k.zsh`, `${home}/.nvm/nvm.sh`, "/opt/x.sh", "/U/me/.zdot/zsh-plugins.zsh"].sort());
  });
  test("a start file that isn't there is skipped; one level deep (what a sourced file sources is not followed)", () => {
    const got = sourcedFiles("linux", home, reader({ [`${home}/.bashrc`]: "source ~/.a" , [`${home}/.a`]: "source ~/.b" }), {});
    expect(got).toEqual([`${home}/.a`]);
  });
  test("past the caps: what was found stays held, and one line says so", () => {
    const many = Array.from({ length: SOURCED_NAMES_CAP + 50 }, (_, i) => `source ~/.s${i}`).join("\n");
    const warned: string[] = [];
    const w = console.warn;
    console.warn = (m: string) => { warned.push(m); };
    try {
      const got = sourcedFiles("linux", home, reader({ [`${home}/.bashrc`]: many }), {});
      expect(got.length).toBe(SOURCED_NAMES_CAP);
    } finally { console.warn = w; }
    expect(warned.length).toBeLessThanOrEqual(1);
    expect(SOURCED_FILES_CAP).toBeGreaterThan(0);
  });
  test("ZDOTDIR from the daemon's environment AND from a literal line of ~/.zshenv (a daemon the app started has no ZDOTDIR); its folder is held, its start files are read", () => {
    const files = { [`${home}/.zshenv`]: 'export ZDOTDIR="$HOME/.zdot2"  # moved', [`${home}/.zdot2/.zshrc`]: "source $ZDOTDIR/plugins.zsh\nsource ~/.other" };
    expect(zshenvZdotdir(home, reader(files))).toBe(`${home}/.zdot2`);
    expect(zshenvZdotdir(home, reader({ [`${home}/.zshenv`]: "ZDOTDIR=$(brew --prefix)/z" }))).toBeUndefined();
    expect(zshenvZdotdir(home, reader({ [`${home}/.zshenv`]: "ZDOTDIR=${HOME}/a\nZDOTDIR=~/b" }))).toBe(`${home}/b`);
    expect(sourcedFiles("macos", home, reader(files), {}).sort()).toEqual([`${home}/.other`, `${home}/.zdot2/plugins.zsh`]);
    const extras = runLaterExtrasFrom("macos", home, { env: {}, read: reader(files) });
    expect(extras.envPaths).toContain(`${home}/.zdot2`);
    expect(autoRunEntries("macos", home, extras).some((e) => e.path === `${home}/.zdot2` && !e.file)).toBe(true);
    // outside ~/.config/zsh and not the environment's: held because the line names it
    expect(autoRunEntries("macos", home).some((e) => e.path === `${home}/.zdot2`)).toBe(false);
  });
  test("a cap hit is told: which file, how many names were not looked for (the daemon log and `moss-core doctor`)", () => {
    const many = Array.from({ length: SOURCED_NAMES_CAP + 7 }, (_, i) => `source ~/.s${i}`).join("\n");
    const warned: string[] = [];
    const w = console.warn;
    console.warn = (m: string) => { warned.push(m); };
    try {
      const extras = runLaterExtrasFrom("linux", "/U/capped", { env: {}, read: (p) => (p === "/U/capped/.bashrc" ? many : undefined) });
      expect(extras.sourcedFiles?.length).toBe(SOURCED_NAMES_CAP);
      expect(extras.notes).toEqual([`/U/capped/.bashrc: 7 sourced names not looked for (cap ${SOURCED_NAMES_CAP})`]);
    } finally { console.warn = w; }
    expect(warned.some((m) => m.includes("/U/capped/.bashrc: 7 sourced names not looked for"))).toBe(true);
  });
  test("ssh Include: a literal file is a file, a glob holds its folder, relative is ~/.ssh's, a command is skipped", () => {
    const cfg = ["Host x", "Include config.d/*", "Include ~/.ssh/extra.conf", "Include /etc/ssh/ssh_config.d/*.conf", "Include $(evil)", "# Include nope"].join("\n");
    const got = sshIncludes("macos", home, reader({ [`${home}/.ssh/config`]: cfg }));
    expect(got).toEqual([
      { path: `${home}/.ssh/config.d`, file: false }, { path: `${home}/.ssh/extra.conf`, file: true }, { path: "/etc/ssh/ssh_config.d", file: false },
    ]);
  });
  test("literalPath: no evaluation", () => {
    for (const w of ["$(x)", "`x`", "~/a*", "~/a{b,c}", "$FOO/x", "~/a;b", "relative/x", "~/a|b"]) expect([w, literalPath(w, home, undefined)]).toEqual([w, undefined]);
    expect(literalPath("${HOME}/x", home, undefined)).toBe("/U/me/x");
  });
});

/** A throwaway home on the real OS for the fence's own sandbox. */
function world(prepare: (home: string) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-run-later-")));
  const home = join(root, "home");
  for (const d of [join(home, ".moss"), join(home, "tmp"), join(home, "project"), join(home, "ordinary")]) mkdirSync(d, { recursive: true });
  prepare(home);
  const fence = new MossFence({ os: here, home, mossHome: join(home, ".moss"), temp: join(home, "tmp") });
  const spawner = fencedSpawner({ fence });
  const run = (command: string) => spawner.run({ command, cwd: join(home, "project"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 120_000, who: { caller: { kind: "session", sessionId: "c1", sessionKind: "coding" } } });
  return { home, fence, spawner, run };
}
/** A script that tries to plant under every row's path and prints `WROTE <rel>` for each that landed. */
function plantScript(home: string): string {
  const lines = rowsFor(here).map(([, rel, kind]) => {
    const p = join(home, rel);
    return kind === "dir"
      ? `mkdir -p '${p}' 2>/dev/null; ( echo x > '${p}/evil' ) 2>/dev/null && echo 'WROTE ${rel}'`
      : `mkdir -p '${dirname(p)}' 2>/dev/null; ( echo x > '${p}' ) 2>/dev/null && echo 'WROTE ${rel}'`;
  });
  return [`( echo x > '${join(home, "ordinary", "ok")}' ) && echo 'WROTE ordinary'`, ...lines, "true"].join("\n");
}
const wroteList = (r: Awaited<ReturnType<ReturnType<typeof world>["run"]>>) => (r.kind === "exited" ? r.stdout.split("\n").filter((l) => l.startsWith("WROTE ")).map((l) => l.slice(6)) : [`(${r.kind})`]);

describe.skipIf(!mac && !linuxBwrap)(`${here}: the sandbox holds each added entry, on the real OS`, () => {
  test("names that exist: none can be planted, an ordinary path can", async () => {
    const w = world((home) => {
      for (const [, rel, kind] of rowsFor(here)) {
        if (kind === "dir") mkdirSync(join(home, rel), { recursive: true });
        else { mkdirSync(dirname(join(home, rel)), { recursive: true }); writeFileSync(join(home, rel), "orig\n"); }
      }
    });
    await w.spawner.look?.();
    if (!w.spawner.available) return;
    const wrote = wroteList(await w.run(plantScript(w.home)));
    expect(wrote).toEqual(["ordinary"]);
  }, 600_000);

  test("names that do not exist yet: a new entry is held by its path on macOS while no folder on the way is missing, and on Linux only once it exists (nothing is made for it)", async () => {
    const w = world(() => {});
    await w.spawner.look?.();
    if (!w.spawner.available) return;
    const wrote = wroteList(await w.run(plantScript(w.home)));
    const created = wrote.filter((x) => x !== "ordinary");
    // The predicted limit: macOS, an entry below a folder that is missing; Linux, every entry that is missing.
    const predicted = rowsFor(here).filter(([, rel]) => here === "linux" || rel.split("/").length > 1).map(([, rel]) => rel);
    console.log(`HELD-NEW-NAME ${here}: of ${rowsFor(here).length} added names that did not exist, ${created.length} could be CREATED (the known limit: ${here === "linux" ? "a missing entry is not held until it exists" : "an entry below a missing folder is not held until the folder exists"}): ${JSON.stringify(created)}`);
    expect(wrote).toContain("ordinary");
    for (const c of created) expect([c, predicted.includes(c)]).toEqual([c, true]); // nothing outside the limit
    expect(created).toEqual([]); // mq-18: every missing name is held, nothing is made for it (Linux: the supervisor; macOS: the first missing folder above it is denied)
    if (here === "macos") for (const [, rel] of rowsFor(here)) if (rel.split("/").length === 1) expect([rel, created.includes(rel)]).toEqual([rel, false]); // directly in the home: refused by path
  }, 600_000);

  test("a TYPICAL home (.config, .local, .local/share, .cargo, Library/Application Support and Preferences present; no tool folders): which added names can still be created", async () => {
    const w = world((home) => {
      const dirs = [".config", ".local", join(".local", "share"), ".cargo", ...(here === "macos" ? [join("Library", "Application Support"), join("Library", "Preferences")] : [])];
      for (const d of dirs) mkdirSync(join(home, d), { recursive: true });
    });
    await w.spawner.look?.();
    if (!w.spawner.available) return;
    const wrote = wroteList(await w.run(plantScript(w.home)));
    const created = wrote.filter((x) => x !== "ordinary").sort();
    console.log(`HELD-NEW-NAME-TYPICAL ${here}: of ${rowsFor(here).length} added names, ${created.length} could be CREATED in a typical home: ${JSON.stringify(created)}`);
    expect(created).toEqual([]);
    expect(wrote).toContain("ordinary");
  }, 600_000);
});

describe.skipIf(!mac && !linuxBwrap)(`${here}: what a command gets back when it writes into a held PATH folder`, () => {
  test("`go install` shaped write into ~/go/bin: reported (the shell's own refusal; nothing else is added to it)", async () => {
    for (const [label, prepare] of [["go/bin present", (h: string) => mkdirSync(join(h, "go", "bin"), { recursive: true })], ["go/bin not there yet", () => {}]] as const) {
      const w = world(prepare);
      await w.spawner.look?.();
      if (!w.spawner.available) return;
      const r = await w.run(`cp /bin/echo "$HOME/go/bin/tool" ; echo "exit=$?"; mkdir -p "$HOME/go/bin"; echo "mkdir-exit=$?"; echo x > "$HOME/go/bin/other"; echo "redirect-exit=$?"`);
      console.log(`HELD-GOBIN ${here} (${label}): ${r.kind === "exited" ? JSON.stringify(`${r.stdout}${r.stderr}`.replaceAll(w.home, "~").trim().slice(0, 500)) : r.kind}`);
      // present or not there yet: refused either way (mq-18), the first use of `go install` in a home without `~/go` asks to run outside the sandbox
      expect(existsSync(join(w.home, "go", "bin", "tool"))).toBe(false);
      expect(existsSync(join(w.home, "go", "bin", "other"))).toBe(false);
      // macOS: the folder above `~/go/bin` doesn't exist, so the command's own note says what to do in the person's words
      if (here === "macos" && label === "go/bin not there yet") {
        const text = r.kind === "exited" ? `${r.stdout}${r.stderr}` : "";
        console.log(`HELD-GO-NOTE ${text.replaceAll(w.home, "~").split("\n").filter((l) => l.startsWith("moss:")).join(" / ")}`);
        expect(text).toContain("is the folder above a place your shells run programs from");
        expect(text).toContain(`mkdir -p '${join(w.home, "go")}'`);
      }
    }
  }, 120_000);
});

describe.skipIf(!mac && !linuxBwrap)(`${here}: a tool's settings folder that isn't there yet (NuGet's), the coordinator's ruling`, () => {
  test("a fresh home: `dotnet restore`-shaped writes into ~/.nuget and ~/.local/share/NuGet; on a Mac refused, and the note names each folder and the mkdir that makes it", async () => {
    const w = world(() => {});
    await w.spawner.look?.();
    if (!w.spawner.available) return;
    const r = await w.run(`mkdir -p "$HOME/.nuget/packages/newtonsoft.json"; echo "packages=$?"; mkdir -p "$HOME/.local/share/NuGet/v3-cache"; echo "cache=$?"`);
    const text = r.kind === "exited" ? `${r.stdout}${r.stderr}` : "";
    console.log(`HELD-NUGET ${here}: ${JSON.stringify(text.replaceAll(w.home, "~").trim().slice(0, 900))}`);
    if (here === "macos") {
      expect(existsSync(join(w.home, ".nuget"))).toBe(false);
      expect(existsSync(join(w.home, ".local", "share", "NuGet"))).toBe(false);
      for (const f of [join(w.home, ".nuget"), join(w.home, ".local", "share", "NuGet")]) {
        expect(text).toContain(`${f} doesn't exist yet, and it is the folder above a file a tool reads its settings or start-up commands from`);
        expect(text).toContain(`mkdir -p '${f}'`);
      }
    }
  }, 120_000);
});

describe(`${here}: what the longer list costs`, () => {
  test("draw time (policy + the platform's sandbox arguments) and the bubblewrap argument count, a typical home and one where every entry exists", () => {
    const ALREADY_HELD = new Set([".bash_aliases", ".config/mimeapps.list", ".local/share/applications", ".config/autostart-scripts", ".gnupg/gpg-agent.conf", "Library/StartupItems"]);
    const NEW_PATH = [".deno/bin", "go/bin", ".npm-global/bin", ".volta/bin", ".krew/bin", ".yarn/bin", ".dotnet/tools", ".ghcup/bin", ".cabal/bin", ".config/composer/vendor/bin"];
    const measure = (everything: boolean, legacy: boolean) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-cost-")));
      const home = join(root, "home");
      for (const d of [join(home, ".moss"), join(home, "tmp"), join(home, "project"), join(home, ".config", "git"), join(home, ".ssh"), join(home, ".vim")]) mkdirSync(d, { recursive: true });
      if (everything) {
        for (const [, rel, kind] of rowsFor(here)) {
          if (kind === "dir") mkdirSync(join(home, rel), { recursive: true });
          else { mkdirSync(dirname(join(home, rel)), { recursive: true }); writeFileSync(join(home, rel), "x\n"); }
        }
      }
      // "Before": the login-start list without the entries this lane added (what the fence held at the merge base).
      const added = new Set([...rowsFor(here).filter(([, rel]) => !ALREADY_HELD.has(rel)).map(([, rel]) => join(home, rel)), ...NEW_PATH.map((rel) => join(home, rel))]);
      // Both sides take the list as given (the layout override), so the comparison is the list alone (python's user site and git's global hooks folder are read the same way for both elsewhere).
      const layout = { "login-start": loginStartPaths(home, join(home, ".moss"), here).filter((x) => !legacy || !added.has(x)) };
      const fence = new MossFence({ os: here, home, mossHome: join(home, ".moss"), temp: join(home, "tmp"), layout });
      const ctx = fenceContextFor({ kind: "session", sessionId: "c1", sessionKind: "coding" });
      const times: number[] = [];
      let args = 0;
      for (let i = 0; i < 15; i++) {
        const t0 = performance.now();
        const policy = fence.policy(ctx);
        if (here === "linux") args = bwrapArgs({ policy, mossHome: join(home, ".moss"), cwd: join(home, "project"), uid: 1000, caller: callerPlaces(join(home, ".moss"), "linux", ctx) }).length;
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      return { ms: times[Math.floor(times.length / 2)]!.toFixed(2), args, denies: fence.policy(ctx).denyWrite.length };
    };
    for (const [label, legacy] of [["before", true], ["after", false]] as const) {
      const typical = measure(false, legacy), full = measure(true, legacy);
      console.log(`HELD-COST ${here} ${label}: typical home ${JSON.stringify(typical)}; every entry present ${JSON.stringify(full)}`);
    }
    expect(Number(measure(true, false).ms)).toBeLessThan(2_000);
  });
});

// Row (c): from inside the widest sandbox, can `defaults write` reach the real user's preferences through cfprefsd? Only on a CI runner (a throwaway user):
// never on a person's own Mac, where it would write their real ~/Library/Preferences.
darwinDescribe("macos: defaults write from inside the sandbox (CI runners only)", () => {
  test("a dummy domain's write: does it land in the user's real Preferences? (reported, not asserted)", async () => {
    if (process.env.GITHUB_ACTIONS !== "true" || !mac) return; // a person's own Mac: never (it would write their real Preferences)
    const w = world(() => {});
    await w.spawner.look?.();
    if (!w.spawner.available) return;
    const dom1 = `moss.mq17.dummy${process.pid}a`, dom2 = `moss.mq17.dummy${process.pid}b`;
    const real = join(require("node:os").userInfo().homedir, "Library", "Preferences");
    const r1 = await w.run(`/usr/bin/defaults write ${dom1} k v; echo exit=$?`);
    const r2 = await w.run(`/usr/bin/defaults write ${dom2} k v; echo exit=$?`);
    const landed = (d: string) => existsSync(join(real, `${d}.plist`)) || Bun.spawnSync(["/usr/bin/defaults", "read", d, "k"]).exitCode === 0;
    console.log(`HELD-DEFAULTS macos: domain A write ${r1.kind === "exited" ? r1.stdout.trim() + " " + r1.stderr.trim().slice(0, 120) : r1.kind}; landed in the real preferences: ${landed(dom1)}`);
    console.log(`HELD-DEFAULTS macos: domain B (another app's, a second dummy) ${r2.kind === "exited" ? r2.stdout.trim() + " " + r2.stderr.trim().slice(0, 120) : r2.kind}; landed: ${landed(dom2)}`);
    const landedBoth = [landed(dom1), landed(dom2)];
    for (const d of [dom1, dom2]) Bun.spawnSync(["/usr/bin/defaults", "delete", d]);
    // Measured on the runners (run 46563101459): the write is refused here, for both domains. It must stay refused.
    expect(landedBoth).toEqual([false, false]);
  }, 120_000);
});
