// Where each fenced item lives under a MOSS home (spec §9.1 "The fence, precisely"; B's `FENCED_KINDS`). Lane C
// owns the layout; the lanes that write these items take their paths from here, or the fence names theirs
// (D's `userLayersDir`). Every item is a folder except the files named with an extension, and the node (lane J)
// makes the folders at start, so a folder swapped for a link is found as one.
//
//   settings               settings.json, settings/, sdk/settings.json (the saved allow rules' inherited home too)
//   levels                 levels/ (levels/computer.json, J)
//   saved-rules            rules/
//   connector-permissions  connectors/
//   trust                  trust/ (trust/agent-oks.json, K), trust.json (the inherited directory trust)
//   device-list            devices/
//   user-layers            user-layers/ (D)
//   credential-store       credentials/
//   plugin-oks             plugins-state/oks/; installed-plugins plugins-state/installed.json;
//                          adult-confirmation plugins-state/adult.json (B's registry records)
//   plugin-data            plugin-data/
//   plugins                plugins/ (a bot's plugin comes in only through `plugin.install`'s OK card; once in, the
//                          bot that built it writes inside its folder from its own sessions: the workshop,
//                          `FenceContext.workshop`, §5.6)
//   transcripts            sessions/ (sessions' records) and transcripts/ (every session's event log)
//   usage                  usage/ (the usage ledger)
//   sessions-runtime       sessions-runtime/ (the bot driver's state per session)
//   run-folder             run/ and remote-reads/ (read-denied)
//   secrets-file, key-file secrets.enc, secrets.key and (headless Linux's systemd-creds-sealed key)
//                          secrets.key.cred, on Windows and Linux only (read-denied); macOS's Keychain holds them
//   dev-folders            wherever the user keeps them
//
// The login-start places (under the user's home), the browser profiles (under userData), the OK'd agent installs and
// the bot-memory items (per bot) are laid out in fence.ts, which holds the home, userData and options. The login-start
// list names every folder and file a planted write could run later, outside the sandbox (spec item 1116, the
// controller's ruling): MOSS's own login item first, then the shells and their logout scripts, SSH and git config,
// the folders that come ahead on PATH, and the desktop's autostart, systemd and session-script folders.
// Kinds the fence enforces ahead of B's contract naming them live in `pendingFenced` below.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { haveEntryRecords, isPlainFolder, recordedNames } from "../mount/entry-records";
import { isAbsolute, join, posix, win32 } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { agentConfigEntries, type FencedKind, type RunLaterEntry, type RunLaterExtras } from "../contracts/fence";
import { linkedRouterSupportsRunHome } from "../runtime-sdk/run-home-linked";
import { pathKey, pathWithin } from "./fold";
import { parseGitConfigWatched } from "./git-config";
import { SECRETS_FILE_NAME, SECRETS_KEY_FILE_NAME, SECRETS_SEALED_KEY_FILE_NAME } from "../secrets/secret-files";
import { autoRunEntriesNow, runLaterExtras } from "./run-later";

export type LaidOutKind = Exclude<FencedKind, "dev-folders" | "bot-memory" | "login-start" | "browser-profiles" | "agent-installs">;

/** Windows joins with backslashes, except under a home written POSIX-style (`/Users/me/.moss`, as B's conformance
 *  suite writes every OS's paths), so the items come back in the form the home was given. */
const pathFor = (os: Os, home?: string) => (os === "windows" && !(home?.startsWith("/") && !home.includes("\\")) ? win32 : posix);

/** Each kind's paths under `mossHome` on `os`. `login-start`, `browser-profiles`, `agent-installs`
 *  and `bot-memory` are not here: they need the home, userData, options and bot list, so
 *  `MossFence.fencedSet` lays them out. */
export function fenceLayout(mossHome: string, os: Os): Record<LaidOutKind, string[]> {
  const p = pathFor(os, mossHome);
  const h = (...parts: string[]) => p.join(mossHome, ...parts);
  const offMac = (...paths: string[]) => (os === "macos" ? [] : paths);
  return {
    settings: [h("settings.json"), h("settings"), h("sdk", "settings.json")],
    levels: [h("levels")],
    "saved-rules": [h("rules")],
    "connector-permissions": [h("connectors")],
    trust: [h("trust"), h("trust.json")],
    "device-list": [h("devices")],
    "user-layers": [h("user-layers")], // `userLayersDir(home)`, joined in this OS's form
    "credential-store": [h("credentials")],
    "plugin-oks": [h("plugins-state", "oks")],
    "installed-plugins": [h("plugins-state", "installed.json")],
    "adult-confirmation": [h("plugins-state", "adult.json")],
    "plugin-data": [h("plugin-data")],
    plugins: [h("plugins")],
    transcripts: [h("sessions"), h("transcripts")],
    usage: [h("usage")],
    "sessions-runtime": [h("sessions-runtime")],
    // The engine's copies of other computers' pictures and PDFs (lane XC): engine state like run/, never a bot's to read
    // or write through the fence; a session's runtime reads its own copies by its sandbox settings alone.
    "run-folder": [h("run"), h("remote-reads")],
    "secrets-file": offMac(h(SECRETS_FILE_NAME)),
    "key-file": offMac(h(SECRETS_KEY_FILE_NAME), h(SECRETS_SEALED_KEY_FILE_NAME)),
  };
}

/** The items of the fenced set whose kinds B's contract doesn't have yet (spec §9.1), by the kind asked for. */
export function pendingFenced(o: {
  home: string; mossHome: string; os: Os;
}): Record<string, string[]> {
  // `session-transcripts`: the runtime's transcript store (`storeProjectsDir`: `<home>/projects`, and
  // `<home>/sdk/projects` on a build whose router applies run homes). A bot's prompt carries its `MEMORY.md`, so its
  // transcript holds the memory: read- and write-denied to every tool runner, bots' own sessions included. The home
  // default-deny covers the store too; this names it for its refusal.
  // Windows: the per-user Git for Windows, whose bash runs hooks: a fenced caller can't plant one there.
  const p = pathFor(o.os, o.mossHome);
  const u = (...parts: string[]) => p.join(o.home, ...parts);
  return {
    // The store's two spellings: `<home>/sdk/projects` is the store on a run-home build, and on a migrated home
    // `<home>/projects` is its compatibility link; on router 0.0.11 `<home>/projects` is the store itself.
    "session-transcripts": [p.join(o.mossHome, "projects"), ...(linkedRouterSupportsRunHome() ? [p.join(o.mossHome, "sdk", "projects")] : [])],
    // Windows: the per-user Git for Windows, whose bash runs hooks (#205's S4): a fenced caller can't plant one there.
    "hook-shell": o.os === "windows" ? [u("AppData", "Local", "Programs", "Git")] : [],
    // Lane M's self-update files: lane M's `<home>` is the MOSS home, not the user's. Writing any of them
    // would let a runner swap in an unsandboxed daemon (#198 review B1). Never owned by any caller, read-only.
    // `selfUpdateDirs`/`selfUpdateFiles` name the folders and files; `~/bin` stays in login-start as before.
    "self-update": [...selfUpdateDirs(o.mossHome, o.os), ...selfUpdateFiles(o.mossHome, o.os)],
  };
}

/** The login-start places (B's contract `login-start`): every folder and file a planted write could run later,
 *  outside the sandbox (spec item 1116, the controller's ruling) — MOSS's own login item first, then the shells
 *  and their logout scripts, SSH and git config, the folders that come ahead on PATH, editors, package managers,
 *  and the desktop's autostart, systemd, application and session-script folders. The gnupg entries are only its
 *  config files (gpg writes its trustdb and random seed in normal use), and `.git/config` stays writable (git
 *  writes it in normal use; setting risky keys through it is the reviewer's call) — only `.git/hooks` is fenced,
 *  as a pattern (any repo under the home), enforced by the fence, the macOS regex and the Linux cwd-repo bind.
 *  macOS also fences the loginwindow plist and `~/Library/Scripts`. */
export function loginStartPaths(home: string, mossHome: string, os: Os): string[] {
  // The fence's own list, and the shared persistence list (`autoRunEntries`, #308): an entry inside a folder already
  // listed is that folder's.
  const own = ownLoginStartPaths(home, mossHome, os);
  const mine = new Set(own);
  return [...own, ...withoutNested(autoRunEntriesNow(os, home, extrasHere(os, home)).map((e) => e.path).filter((x) => !mine.has(x)), os, loginStartFolderSet(home, mossHome, os))];
}

/** The user's own additions to the persistence list (git's dirs, ZDOTDIR, PYTHONSTARTUP, a moved Documents), read
 *  only for this computer's OS: a layout for another OS has none. */
function extrasHere(os: Os, home: string): RunLaterExtras {
  const here: Os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
  return os === here ? runLaterExtras(os, home) : {};
}

/** The login-start entries that are folders: the fence's own (everything but its listed files) and the shared list's. */
function loginStartFolderSet(home: string, mossHome: string, os: Os): Set<string> {
  const files = new Set([...loginStartSafeFilesOwn(home, os), ...loginStartUnsafeFilesOwn(home, os),
    pathFor(os, home).join(home, "Library", "LaunchAgents", "com.waifucave.moss.core.plist"), pathFor(os, mossHome).join(mossHome, "login")]);
  const out = new Set(ownLoginStartPaths(home, mossHome, os).filter((x) => !files.has(x)));
  for (const e of autoRunEntriesNow(os, home, extrasHere(os, home))) if (!e.file) out.add(e.path);
  return out;
}

/** `paths` without duplicates and without any inside one of `folders` (other than itself). */
function withoutNested(paths: readonly string[], os: Os, folders: ReadonlySet<string>): string[] {
  // By fold.ts's one comparison (lane WS8): a `/` spelling on Windows is inside too. Each key is made once and the ancestors of a path are looked up in a set
  // (the list grew past the point where comparing every path with every folder cost milliseconds at each draw).
  const folderKeys = new Set([...folders].map((f) => pathKey(f, os)));
  const out: string[] = [];
  for (const x of new Set(paths)) {
    const k = pathKey(x, os);
    let nested = false;
    for (let i = k.lastIndexOf("/"); i > 0 && !nested; i = k.lastIndexOf("/", i - 1)) nested = folderKeys.has(k.slice(0, i));
    if (!nested) out.push(x);
  }
  return out;
}

/** The shared list's single files that aren't the fence's own safe files (never created empty: the Linux supervisor
 *  refuses a plant, macOS's static deny refuses a write). */
function sharedUnsafeFiles(home: string, os: Os): string[] {
  const own = new Set([...loginStartSafeFilesOwn(home, os), ...loginStartUnsafeFilesOwn(home, os)]);
  const folders = loginStartFolderSet(home, "/nonexistent-moss-home", os);
  return withoutNested(autoRunEntriesNow(os, home, extrasHere(os, home)).filter((e: RunLaterEntry) => e.file && !own.has(e.path)).map((e) => e.path), os, folders);
}

/** The coding agents' settings (#308's `agentConfigEntries`) as the Linux sandbox meets them: folders made empty and
 *  bound read-only at setup, files supervised (never created), so a missing one never holds the home. */
export function agentConfigDirs(home: string, os: Os): string[] {
  return agentConfigEntries(os, home).filter((e) => !e.file).map((e) => e.path);
}
export function agentConfigFiles(home: string, os: Os): string[] {
  return agentConfigEntries(os, home).filter((e) => e.file).map((e) => e.path);
}

function ownLoginStartPaths(home: string, mossHome: string, os: Os): string[] {
  const p = pathFor(os, home);
  const u = (...parts: string[]) => p.join(home, ...parts);
  const shell = [".zshrc", ".zprofile", ".zshenv", ".zlogin", ".bashrc", ".bash_profile", ".profile", ".bash_login",
    ".bash_logout", ".zlogout", ".logout"];
  // Places a planted file runs later, outside the sandbox (spec item 1116, the controller's ruling): shells and
  // their logout scripts, SSH and git config, the folders that come ahead on PATH, editors and package managers.
  // The gnupg entries are only its config files: gpg writes its trustdb and random seed in normal use.
  const shells = [...shell.map((f) => u(f)), u(".config", "fish")];
  const pathAhead = [u(".local", "bin"), u("bin")];
  const sshGit = [u(".ssh"), u(".gitconfig"), u(".config", "git")];
  const editors = [u(".vimrc"), u(".vim"), u(".config", "nvim"), u(".emacs"), u(".emacs.d")];
  const packageManagers = [u(".bunfig.toml"), u(".bun", "bin"), u(".npmrc"), u(".cargo", "bin"),
    u(".cargo", "config.toml"), u(".cargo", "config"), u(".config", "pip"), u(".pip")];
  if (os === "macos") {
    return [
      u("Library", "LaunchAgents", "com.waifucave.moss.core.plist"), p.join(mossHome, "login"),
      u("Library", "LaunchAgents"), u("Library", "LaunchDaemons"), u("Library", "StartupItems"),
      u("Library", "Application Support", "com.apple.backgroundtaskmanagementagent"),
      u("Library", "Preferences", "com.apple.loginwindow.plist"), u("Library", "Scripts"),
      ...shells, ...pathAhead, ...sshGit, ...editors, ...packageManagers,
      u("Library", "Python"),
      u(".bash_aliases"), u(".oh-my-zsh", "custom"),
      u(".gnupg", "gpg.conf"), u(".gnupg", "gpg-agent.conf"), u(".gnupg", "dirmngr.conf"),
      u(".config", "environment.d"),
    ];
  }
  if (os === "linux") {
    return [
      u(".config", "systemd"), u(".local", "share", "systemd", "user"),
      u(".config", "autostart"), u(".local", "share", "applications"), u(".config", "mimeapps.list"),
      u(".config", "environment.d"), u(".pam_environment"), u(".xprofile"), u(".xsessionrc"), u(".xinitrc"),
      u(".config", "autostart-scripts"), u(".config", "plasma-workspace", "env"), u(".config", "plasma-workspace", "shutdown"),
      ...shells, ...pathAhead, ...sshGit, ...editors, ...packageManagers,
      u("Library", "Python"),
      u(".bash_aliases"), u(".oh-my-zsh", "custom"),
      u(".gnupg", "gpg.conf"), u(".gnupg", "gpg-agent.conf"), u(".gnupg", "dirmngr.conf"),
    ];
  }
  return [
    u("AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup"),
    u("Documents", "PowerShell"), u("Documents", "WindowsPowerShell"),
    u(".bashrc"), u(".bash_profile"), u(".profile"), u(".minttyrc"),
  ];
}

/** The fenced login-start FOLDERS, made empty and read-only at sandbox setup (ruling 1). Derived, not listed:
 *  every login-start path that is neither a safe nor an unsafe file and not one of MOSS's own files. */
export function loginStartDirs(home: string, mossHome: string, os: Os): string[] {
  if (os === "windows") return [];
  const all = new Set(loginStartPaths(home, mossHome, os));
  for (const f of [...loginStartSafeFiles(home, os), ...loginStartUnsafeFiles(home, os)]) all.delete(f);
  // MOSS's own files are created and owned by the core.
  const p = pathFor(os, home);
  all.delete(p.join(home, "Library", "LaunchAgents", "com.waifucave.moss.core.plist"));
  all.delete(pathFor(os, mossHome).join(mossHome, "login"));
  return [...all];
}

/** The fenced login-start FILES that are safe to create empty (0600) at sandbox setup: sourcing an empty shell
 *  file, logout script or X session script is a no-op, and an empty config means the program's defaults (npm, git,
 *  bun, cargo, gnupg, pip's ini style, mimeapps). `.gitconfig` and the shells belong here; their hooks and the
 *  folders around them stay fenced. */
export function loginStartSafeFiles(home: string, os: Os): string[] {
  return loginStartSafeFilesOwn(home, os);
}

function loginStartSafeFilesOwn(home: string, os: Os): string[] {
  const u = (...parts: string[]) => pathFor(os, home).join(home, ...parts);
  const shells = [".zprofile", ".zshenv", ".zlogin", ".bashrc", ".profile", ".bash_aliases", ".zlogout", ".logout"];
  const configs = [".npmrc", ".bunfig.toml", ".cargo/config.toml",
    ".gnupg/gpg.conf", ".gnupg/gpg-agent.conf", ".gnupg/dirmngr.conf"];
  if (os === "macos") return [...shells, ...configs].map((f) => u(f));
  if (os === "linux") return [...shells, ".pam_environment", ".xprofile", ".xsessionrc", ...configs, ".config/mimeapps.list"].map((f) => u(f));
  return [];
}

/** The fenced login-start FILES that are never created empty: an empty one still changes behavior — `.bash_profile`
 *  and `.bash_login` shadow the user's `.profile`, an empty `.xinitrc` replaces the default X startup, an empty
 *  `.vimrc`/`.emacs` replaces the editor's defaults, and an empty loginwindow plist is not a plist the login
 *  window wrote; lane MQ's audit (mq-17) added three more the tip made empty: `.zshrc` (an empty one suppresses zsh's first-run
 *  setup), `.gitconfig` (`git config --global` then writes there instead of `~/.config/git/config`) and `.cargo/config` (cargo
 *  uses the file WITHOUT the extension and ignores a person's later `config.toml`). The Linux supervisor refuses them (spec item 1116); macOS refuses them by static deny. */
export function loginStartUnsafeFiles(home: string, os: Os): string[] {
  return os === "windows" ? [] : [...loginStartUnsafeFilesOwn(home, os), ...sharedUnsafeFiles(home, os)];
}

function loginStartUnsafeFilesOwn(home: string, os: Os): string[] {
  const u = (...parts: string[]) => pathFor(os, home).join(home, ...parts);
  if (os === "macos") return [".bash_profile", ".bash_login", ".vimrc", ".emacs", ".zshrc", ".gitconfig", ".cargo/config", "Library/Preferences/com.apple.loginwindow.plist"].map((f) => u(...f.split("/")));
  if (os === "linux") return [".bash_profile", ".bash_login", ".xinitrc", ".vimrc", ".emacs", ".zshrc", ".gitconfig", ".cargo/config"].map((f) => u(...f.split("/")));
  return [];
}

/** Lane M's self-update folders under the MOSS home (`update/`, holding `boot.json`, `rolled-back.json` and
 *  whatever the updater stages): never owned by any caller, read-only. The MOSS home's default-deny already
 *  covers them, so they never hold anything; inside the default-deny view nothing is created for them. */
export function selfUpdateDirs(mossHome: string, os: Os): string[] {
  if (os === "windows") return [];
  const p = pathFor(os, mossHome);
  // The engine install's bundled tree and its swap copies (`placeEngine`, update/engine-copy.ts): a runner that planted a
  // plugin file there would run it as the engine's own.
  return [p.join(mossHome, "update"), p.join(mossHome, "bin", "plugins"), p.join(mossHome, "bin", "plugins.new"), p.join(mossHome, "bin", "plugins.old")];
}

/** Lane M's self-update files under the MOSS home: the engine at `bin/daemon/moss-core` (and the earlier `bin/moss-core`),
 *  its `.new`/`.old` swap copies, the marker and lock the engine install writes, and the install record. Never owned by any caller, read-only. None is ever created by the sandbox (an install
 *  record is the installer's to write); the Linux supervisor refuses plants, with the post-command belt behind
 *  it. */
export function selfUpdateFiles(mossHome: string, os: Os): string[] {
  if (os === "windows") return [];
  const p = pathFor(os, mossHome);
  return [
    // What `placeEngine` and the install lock write (update/engine-copy.ts, release-home.ts): the engine at its one place,
    // its swap copies, the marker, the lock, and the daemon folder beside the engine (plain Bun for plugins).
    p.join(mossHome, "bin", "daemon", "moss-core"),
    p.join(mossHome, "bin", "daemon", "moss-core.new"),
    p.join(mossHome, "bin", "daemon", "moss-core.old"),
    p.join(mossHome, "bin", "engine.json"),
    p.join(mossHome, "bin", ".install.lock"),
    p.join(mossHome, "bin", ".restarted-into.json"),
    // The record of the placed copy's code checks that passed (update/code-check-cache.ts): a check is skipped on its word.
    p.join(mossHome, "bin", ".code-checks.json"),
    // The files a stopped install finished (update/staging.ts): the next one goes on from them.
    p.join(mossHome, "bin", ".staging.jsonl"),
    // The earlier layout's files (`<home>/bin/moss-core`), which a dev or test server still runs and a migration copies from.
    p.join(mossHome, "bin", "moss-core"),
    p.join(mossHome, "bin", "moss-core.new"),
    p.join(mossHome, "bin", "moss-core.old"),
    p.join(mossHome, "bin", ".new"),
    p.join(mossHome, "bin", ".old"),
    p.join(mossHome, "install.json"),
  ];
}

/** The folder names under `<home>/bots/` on this computer, read each time a command's policy is built. */
export function botFolders(mossHome: string): string[] {
  // Where the engine draws from its records (`mount/entry-records.ts`): `bots/` is a folder a bot can fill, and this runs for
  // every command's policy, so the recorded bots' folders (those there as folders), never a listing.
  if (haveEntryRecords()) return recordedNames().bots.filter((b) => isPlainFolder(join(mossHome, "bots", b)));
  try { return readdirSync(join(mossHome, "bots"), { withFileTypes: true }).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name); }
  catch { return []; }
}

/** MOSS's empty git template for the sandboxed Bash (`GIT_TEMPLATE_DIR`): read-only to the runner, created by the
 *  core when a sandboxed command starts, outside every runner-writable place (directly under the MOSS home, which
 *  the home default-deny keeps from runners). `git init` and `git clone` install no hooks from it. A user's own
 *  `init.templateDir` in their git config is overridden by the env var inside the sandbox only. */
export function gitTemplateDir(mossHome: string): string {
  const p = mossHome.startsWith("/") && !mossHome.includes("\\") ? posix : win32;
  return p.join(mossHome, "git-template");
}

/** The user's configured global `core.hooksPath` folders (spec item 1116, ruling 5): read from the global git
 *  configs without following links. A hook planted in one runs later, outside the sandbox, so each is fenced
 *  with the login-start set. Relative values resolve against the home; `~` expands. `/dev/null` (hooks off)
 *  and empty values are skipped. */
export function globalHooksPathDirs(home: string): string[] {
  const readNoFollow = (p: string): string | null => {
    try {
      const st = lstatSync(p);
      if (!st.isFile() || st.isSymbolicLink()) return null;
      return readFileSync(p, "utf8");
    } catch { return null; }
  };
  const out = new Set<string>();
  for (const cfg of [join(home, ".gitconfig"), join(home, ".config", "git", "config")]) {
    const text = readNoFollow(cfg);
    if (text === null) continue;
    for (const k of parseGitConfigWatched(text)) {
      if (k.dotted.toLowerCase() !== "core.hookspath") continue;
      const v = k.value.trim();
      if (v === "" || v === "/dev/null") continue;
      const expanded = v.startsWith("~/") ? join(home, v.slice(2)) : v;
      out.add(isAbsolute(expanded) ? expanded : join(home, expanded));
    }
  }
  return [...out];
}
