// What only the user's own settings can add to the persistence list (`autoRunPaths`, contracts/fence.ts): where git's
// templates and hooks are (`init.templateDir`, `core.hooksPath` in the global config), the files the global config
// includes (each one is global config too: `core.hooksPath`, `core.fsmonitor`), `$ZDOTDIR` and
// `$PYTHONSTARTUP`, and on Windows the Documents known folder, which OneDrive moves (and with it the PowerShell
// profiles). Kept per home, and git's files are checked again at each call (`runLaterExtras`): a change to them
// shows at the next run's start.
import { spawnSync } from "node:child_process";
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readSync, statSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { join, posix, win32 } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { autoRunEntries, HOME_PATH_FOLDERS, type RunLaterEntry, type RunLaterExtras } from "../contracts/fence";
import { otherInstallPlaces } from "../other-installs";
import { quoted } from "./quarantine-log";
import { blocking } from "../loop-watch";
import { registryValue } from "../platform/win-registry";

export interface RunLaterSources {
  env: Readonly<Record<string, string | undefined>>;
  /** A file's text, or undefined when it can't be read. */
  read(path: string): string | undefined;
  /** Windows: the `User Shell Folders` value named `Personal` (the Documents folder), unexpanded; undefined if none. */
  documentsValue?(): string | undefined;
}

/** git's directories a global config names: `init.templateDir` and `core.hooksPath` (absolute, or under `~/`). A
 *  relative `hooksPath` is each repository's own and isn't a place under the home. */
export function gitConfiguredDirs(text: string, os: Os, home: string): string[] {
  const p = os === "windows" ? win32 : posix;
  const out: string[] = [];
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)[#;].*$/, "").trim();
    const head = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"[^"]*")?\s*\]$/.exec(line);
    if (head) { section = head[1]!.toLowerCase(); continue; }
    const kv = /^([A-Za-z][A-Za-z0-9-]*)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = `${section}.${kv[1]!.toLowerCase()}`;
    if (key !== "init.templatedir" && key !== "core.hookspath") continue;
    let v = kv[2]!.trim().replace(/^"(.*)"$/, "$1");
    if (v.startsWith("~/") || v.startsWith("~\\")) v = p.join(home, v.slice(2));
    if (v.length > 0 && p.isAbsolute(v)) out.push(p.normalize(v));
  }
  return out;
}

/** The files a git config text includes (`[include] path`, and `[includeIf …] path` whatever its condition: holding
 *  more is the safe side), each absolute: `~/` expands, a relative path is the including file's folder's. */
export function gitIncludedFiles(text: string, os: Os, home: string, baseDir: string): string[] {
  const p = os === "windows" ? win32 : posix;
  const out: string[] = [];
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)[#;].*$/, "").trim();
    const head = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"[^"]*")?\s*\]$/.exec(line);
    if (head) { section = head[1]!.toLowerCase(); continue; }
    if (section !== "include" && section !== "includeif") continue;
    const kv = /^path\s*=\s*(.*)$/i.exec(line);
    if (!kv) continue;
    let v = kv[1]!.trim().replace(/^"(.*)"$/, "$1");
    if (v.startsWith("~/") || v.startsWith("~\\")) v = p.join(home, v.slice(2));
    else if (v.length > 0 && !p.isAbsolute(v)) v = p.join(baseDir, v);
    if (v.length > 0) out.push(p.normalize(v));
  }
  return out;
}

/** The global config followed through its includes (git's own depth limit, 10; each file once): the directories it
 *  names, and every file it includes other than `files` themselves, read or not (one that isn't there yet is global
 *  config the moment it's written). */
export function gitConfigWalk(files: readonly string[], os: Os, home: string, read: (path: string) => string | undefined): { dirs: string[]; includes: string[] } {
  const p = os === "windows" ? win32 : posix;
  const seen = new Set<string>();
  const dirs: string[] = [];
  const includes: string[] = [];
  const visit = (file: string, depth: number) => {
    if (depth > 10 || seen.has(file)) return;
    seen.add(file);
    const text = read(file);
    if (text === undefined) return;
    dirs.push(...gitConfiguredDirs(text, os, home));
    for (const inc of gitIncludedFiles(text, os, home, p.dirname(file))) {
      if (!files.includes(inc)) includes.push(inc);
      visit(inc, depth + 1);
    }
  };
  for (const f of files) visit(f, 0);
  return { dirs: [...new Set(dirs)], includes: [...new Set(includes)] };
}

/** git's directories the global config names, following its includes. */
export function gitConfiguredDirsDeep(files: readonly string[], os: Os, home: string, read: (path: string) => string | undefined): string[] {
  return gitConfigWalk(files, os, home, read).dirs;
}

/** `%NAME%` expanded from `env` (Windows names are case-insensitive); undefined if a name has no value. */
export function expandWindowsEnv(value: string, env: Readonly<Record<string, string | undefined>>): string | undefined {
  let missing = false;
  const out = value.replace(/%([^%]+)%/g, (_, name: string) => {
    const hit = Object.entries(env).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
    if (hit === undefined) missing = true;
    return hit ?? "";
  });
  return missing ? undefined : out;
}

/** The start files whose `source` lines are read (the files that exist), by the shell that reads them. */
export const START_FILES = [".zshenv", ".zprofile", ".zshrc", ".zlogin", ".bash_profile", ".bash_login", ".bashrc", ".profile"] as const;
/** Bounds on the look at the start files and `~/.ssh/config`: files read, and names taken. Past them what was found stays held and one line says so. */
export const SOURCED_FILES_CAP = 12;
export const SOURCED_NAMES_CAP = 200;
const capLogged = new Set<string>();
/** A cap was hit: one line in the daemon log per file and kind (once per process), and the same words kept in the extras' `notes`, which `moss-core doctor` prints. */
const capNote = (notes: string[] | undefined, text: string): void => {
  notes?.push(text);
  if (capLogged.has(text)) return;
  capLogged.add(text);
  console.warn(`moss fence: ${text}: what was found stays held, the rest is not looked for`);
};

/** A literal path out of a shell word: `~/x`, `$HOME/x`, `${HOME}/x`, `$ZDOTDIR/x`, `${ZDOTDIR}/x` (quotes taken off). No evaluation: any other `$`, a backtick,
 *  a glob, a brace, a parenthesis, `;`, `|`, `&` or `<>` and the word is skipped (undefined). */
export function literalPath(word: string, home: string, zdotdir: string | undefined, p: typeof posix = posix): string | undefined {
  let v = word.trim().replace(/^(["'])(.*)\1$/, "$2");
  if (v === "" || /[`*?[\]{}()|;&<>!\n]/.test(v.replace(/^\$\{(HOME|ZDOTDIR)\}/, "").replace(/^\$(HOME|ZDOTDIR)(?![A-Za-z0-9_])/, ""))) return undefined;
  v = v.replace(/^~(?=\/|$)/, home).replace(/^\$\{HOME\}|^\$HOME(?![A-Za-z0-9_])/, home);
  if (/^\$\{ZDOTDIR\}|^\$ZDOTDIR(?![A-Za-z0-9_])/.test(v)) {
    if (zdotdir === undefined) return undefined;
    v = v.replace(/^\$\{ZDOTDIR\}|^\$ZDOTDIR(?![A-Za-z0-9_])/, zdotdir);
  }
  if (v.includes("$") || !p.isAbsolute(v)) return undefined;
  return p.normalize(v);
}

/** The files the existing shell start files `source` (or `.`) by a literal path, one level deep, at the start of a line or after `&&`, `||`, `;` or `then`
 *  (`[ -f ~/.fzf.zsh ] && source ~/.fzf.zsh`). Nothing is evaluated or globbed: a word `literalPath` can't take is skipped. */
export function sourcedFiles(os: Os, home: string, read: (path: string) => string | undefined, env: Readonly<Record<string, string | undefined>>, notes?: string[]): string[] {
  if (os === "windows") return [];
  // `$ZDOTDIR` is this process's (a daemon started from a terminal) and also the literal one `~/.zshenv` sets (a daemon the app started has none).
  const zdotdirs = [...new Set([env.ZDOTDIR && posix.isAbsolute(env.ZDOTDIR) ? posix.normalize(env.ZDOTDIR) : undefined, zshenvZdotdir(home, read)].filter((d): d is string => d !== undefined))];
  const zdotdir = zdotdirs[0];
  const bases = [...new Set([home, ...zdotdirs])];
  const out = new Set<string>();
  let files = 0, unread = 0;
  for (const base of bases) {
    for (const name of START_FILES) {
      const file = posix.join(base, name);
      const text = read(file);
      if (text === undefined) continue;
      if (++files > SOURCED_FILES_CAP) { unread++; continue; }
      let skipped = 0;
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/(^|\s)#.*$/, "");
        for (const m of line.matchAll(/(?:^|&&|\|\||;|\bthen\b)\s*(?:source|\.)\s+("[^"]*"|'[^']*'|[^\s;&|]+)/g)) {
          const path = literalPath(m[1]!, home, zdotdir);
          if (path === undefined || path === home) continue;
          if (out.has(path)) continue;
          if (out.size >= SOURCED_NAMES_CAP) { skipped++; continue; }
          out.add(path);
        }
      }
      if (skipped > 0) capNote(notes, `${file}: ${skipped} sourced name${skipped === 1 ? "" : "s"} not looked for (cap ${SOURCED_NAMES_CAP})`);
    }
  }
  if (unread > 0) capNote(notes, `${unread} start file${unread === 1 ? "" : "s"} not read (cap ${SOURCED_FILES_CAP})`);
  return [...out];
}

/** The folder a literal `export ZDOTDIR=…` / `ZDOTDIR=…` line of `~/.zshenv` names (the last one), under `literalPath`'s rules (`$HOME` and `~` only: no evaluation). The start files
 *  in it are read by `sourcedFiles`, and the folder itself is held whole (`runLaterExtrasFrom`'s `envPaths`). */
export function zshenvZdotdir(home: string, read: (path: string) => string | undefined): string | undefined {
  const text = read(posix.join(home, ".zshenv"));
  if (text === undefined) return undefined;
  let found: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?ZDOTDIR=("[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:;.*)?$/.exec(raw.replace(/(^|\s)#.*$/, ""));
    if (!m) continue;
    const path = literalPath(m[1]!, home, undefined);
    if (path !== undefined && path !== home) found = path;
  }
  return found;
}

/** What `~/.ssh/config`'s `Include` lines name, bounded the same way: a literal file is held as a file; a glob (`config.d/*`) holds the folder it lives in; a relative
 *  path is `~/.ssh`'s. Nothing is evaluated: a word with `$` (but `~`, `$HOME`) or a command is skipped. */
export function sshIncludes(os: Os, home: string, read: (path: string) => string | undefined, notes?: string[]): RunLaterEntry[] {
  if (os === "windows") return [];
  const text = read(posix.join(home, ".ssh", "config"));
  if (text === undefined) return [];
  const out: RunLaterEntry[] = [];
  let skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*Include\s+(.+?)\s*$/i.exec(raw.replace(/(^|\s)#.*$/, ""));
    if (!m) continue;
    for (const word of m[1]!.split(/\s+/)) {
      if (out.length >= SOURCED_NAMES_CAP) { skipped++; continue; }
      const abs = word.startsWith("/") || word.startsWith("~") || word.startsWith("$") ? word : posix.join(home, ".ssh", word);
      const glob = /[*?[]/.test(abs);
      const path = literalPath(glob ? posix.dirname(abs) : abs, home, undefined);
      if (path === undefined) continue;
      out.push({ path, file: !glob });
    }
  }
  if (skipped > 0) capNote(notes, `${posix.join(home, ".ssh", "config")}: ${skipped} Include name${skipped === 1 ? "" : "s"} not looked for (cap ${SOURCED_NAMES_CAP})`);
  return out;
}

/** The extras for `home` on `os`, from `sources`. */
export function runLaterExtrasFrom(os: Os, home: string, sources: RunLaterSources): RunLaterExtras {
  const p = os === "windows" ? win32 : posix;
  const xdg = sources.env.XDG_CONFIG_HOME;
  const gitFiles = [p.join(home, ".gitconfig"), p.join(xdg && p.isAbsolute(xdg) ? xdg : p.join(home, ".config"), "git", "config")];
  const { dirs: gitDirs, includes } = gitConfigWalk(gitFiles, os, home, sources.read);
  const envPaths: string[] = [], envFiles: string[] = [];
  for (const [name, into] of [["ZDOTDIR", envPaths], ["PYTHONSTARTUP", envFiles]] as const) {
    const v = sources.env[name];
    if (v && p.isAbsolute(v) && p.normalize(v) !== p.normalize(home)) into.push(p.normalize(v));
  }
  let documents: string | undefined;
  if (os === "windows") {
    const raw = sources.documentsValue?.();
    const expanded = raw === undefined ? undefined : expandWindowsEnv(raw, sources.env);
    if (expanded !== undefined && win32.isAbsolute(expanded)) documents = win32.normalize(expanded).replace(/\\+$/, "");
  }
  // The other installs' homes and the old app's data folders (ruling 9 of the one-time copy): read-only to every tool
  // runner, so no bot or plugin writes the old install's data or plants what it runs.
  const otherInstalls = otherInstallPlaces(os, home);
  const notes: string[] = [];
  const sourced = sourcedFiles(os, home, sources.read, sources.env, notes);
  const ssh = sshIncludes(os, home, sources.read, notes);
  // The folder `~/.zshenv` points `ZDOTDIR` at is held like the environment's: its start files run at every shell start.
  const zshenvDir = os === "windows" ? undefined : zshenvZdotdir(home, sources.read);
  if (zshenvDir !== undefined && !envPaths.includes(zshenvDir)) envPaths.push(zshenvDir);
  return { gitDirs, ...(includes.length > 0 ? { gitFiles: includes } : {}), envPaths, envFiles, ...(documents === undefined ? {} : { documents }), otherInstalls,
    ...(sourced.length > 0 ? { sourcedFiles: sourced } : {}), ...(ssh.length > 0 ? { sshIncludes: ssh } : {}), ...(notes.length > 0 ? { notes } : {}) };
}

/** Parses `reg query … /v Personal`'s output: the value after its type. */
export function parseRegValue(output: string, name: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    const m = new RegExp(`^\\s*${name}\\s+REG_(?:EXPAND_)?SZ\\s+(.+?)\\s*$`, "i").exec(line);
    if (m) return m[1];
  }
  return undefined;
}

/** The most of a git config file the walk reads: the includes it names are near the top in practice. */
export const GIT_CONFIG_READ_CAP = 1024 * 1024;

/** A git config file's text, read the way git reads it, through a link (a dotfiles manager's `~/.gitconfig` and its
 *  includes: #392's review; only the user makes those links, as the fence denies writing them), and never stalling
 *  (#366's review, the same hole here): opened non-blocking with no controlling terminal taken, required a regular
 *  file by `fstat` on the opened descriptor (a FIFO or a device, a link to `/dev/zero` included, is nothing), and read
 *  up to `GIT_CONFIG_READ_CAP`. */
export function readGitConfigFile(path: string): string | undefined {
  let fd = -1;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOCTTY);
    if (!fstatSync(fd).isFile()) return undefined;
    const buf = Buffer.alloc(GIT_CONFIG_READ_CAP);
    let n = 0;
    while (n < buf.length) {
      const got = readSync(fd, buf, n, buf.length - n, null);
      if (got === 0) break;
      n += got;
    }
    return buf.toString("utf8", 0, n);
  } catch { return undefined; } finally {
    if (fd !== -1) { try { closeSync(fd); } catch { /* best effort */ } }
  }
}

/** `readGitConfigFile` off the event loop (node:fs/promises): the same open flags, the same regular-file check on the
 *  opened descriptor and the same cap, each step waiting on the disk without holding the loop. */
export async function readGitConfigFileAsync(path: string): Promise<string | undefined> {
  let fh: FileHandle | undefined;
  try {
    fh = await open(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOCTTY);
    if (!(await fh.stat()).isFile()) return undefined;
    const buf = Buffer.alloc(GIT_CONFIG_READ_CAP);
    let n = 0;
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, null);
      if (bytesRead === 0) break;
      n += bytesRead;
    }
    return buf.toString("utf8", 0, n);
  } catch { return undefined; } finally {
    if (fh !== undefined) { try { await fh.close(); } catch { /* best effort */ } }
  }
}

/** What a file was when it was read: the path itself (`lstat`: gone, a link, another kind, or a regular file's inode,
 *  size and times) and, for a link, what it leads to (`stat`), so an edit in a dotfiles folder shows at the next look. */
export function stampOf(path: string): string {
  const one = (st: { isFile(): boolean; isSymbolicLink(): boolean; ino: number; size: number; mtimeMs: number; ctimeMs: number }) =>
    st.isSymbolicLink() ? "l" : st.isFile() ? `f:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}` : "x";
  let own: string;
  try { own = one(lstatSync(path)); } catch { return "-"; }
  if (own !== "l") return own;
  try { return `l>${one(statSync(path))}`; } catch { return "l>-"; }
}

interface CachedExtras {
  extras: RunLaterExtras;
  /** Every file the git walk tried to read, and what it was then. */
  stamps: Map<string, string>;
}

const cache = new Map<string, CachedExtras>();
/** The notes of this computer's run-later look (a cap hit while reading the start files or `~/.ssh/config`): which file and how many names were not looked for. `moss-core doctor` prints them. */
export function runLaterNotes(os: Os, home: string): readonly string[] {
  return runLaterExtras(os, home).notes ?? [];
}

/** The Windows Documents folder, read once per process (a registry query): only a sign-in moves it. */
const documentsCache = new Map<string, string | undefined>();

/** This computer's extras for `home` (this process's environment, the real files and registry), kept per home and
 *  checked at every call: each git config file the walk read (or tried to: an include that isn't there yet) is
 *  `lstat`ed again, and if any changed, appeared or went, the list is read again. The fence asks at each run's start,
 *  so an include the user adds later is held from the next run, without a restart. */
export function runLaterExtras(os: Os, home: string): RunLaterExtras {
  const key = `${os}\0${home}`;
  const hit = cache.get(key);
  if (hit && [...hit.stamps].every(([path, stamp]) => stampOf(path) === stamp)) return hit.extras;
  const stamps = new Map<string, string>();
  const extras = runLaterExtrasFrom(os, home, {
    env: process.env,
    // Through a link, as git reads it (a dotfiles manager's `~/.gitconfig`: #392's review); the link itself is
    // fenced, so only the user made it. Never a FIFO or a device, never past the cap (`readGitConfigFile`).
    read: (f) => {
      stamps.set(f, stampOf(f));
      return readGitConfigFile(f);
    },
    documentsValue: () => {
      if (process.platform !== "win32") return undefined;
      if (documentsCache.has(home)) return documentsCache.get(home);
      const known = registryValue("HKCU", "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders", "Personal");
      let value: string | undefined = known ?? undefined;
      if (known === undefined) try {
        const r = blocking("reg query (child process)", () => spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe"),
          ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders", "/v", "Personal"],
          { encoding: "utf8", windowsHide: true, timeout: 5000 }));
        value = r.status === 0 ? parseRegValue(r.stdout, "Personal") : undefined;
      } catch { value = undefined; }
      documentsCache.set(home, value);
      return value;
    },
  });
  cache.set(key, { extras, stamps });
  return extras;
}

/** Test seam: forget what was read. */
export function __resetRunLaterExtrasForTests(): void { cache.clear(); documentsCache.clear(); }



/** The entries this branch added (`added`), kept only while holding them needs nothing MOSS would make in the person's home, on this OS:
 *  - Linux: an added entry is held while it EXISTS (a missing one would take a made folder, a made empty file or a frozen parent; it is not protected until it exists).
 *  - macOS: an added entry is held by its path (Seatbelt refuses a name whether or not it exists), unless a folder on the way below the home is missing: a holder
 *    folder would have to be made for it, and denying the missing folder instead would stop the tool that makes it (`mkdir ~/.julia`). Not protected until that folder exists.
 *  The list before the audit is unchanged. Windows: unchanged. `exists` is an `lstat`, so a link counts. */
export function heldNow(os: Os, home: string, entries: readonly RunLaterEntry[], exists: (path: string) => boolean): RunLaterEntry[] {
  // Windows is unchanged; macOS (mq-18) holds every entry, present or not (its first missing folder above it is denied: `missingAncestorDenies`).
  if (os === "windows" || os === "macos") return [...entries];
  // Linux's older placeholder mode: an added entry is held only while it exists (nothing is made for it). The names mode passes every entry to the supervisor instead.
  return entries.filter((e) => e.added !== true || exists(e.path));
}

/** The first folder MISSING above each held path that lies under `home`, to be denied as a literal (macOS, mq-18): with it denied, nothing below can be made, by `mkdir` or by a
 *  rename of a staged tree into place, and MOSS makes no folder to hold a name. The held path itself when it is its own first missing name. Folders every Mac home has (`Library`,
 *  `Library/Application Support`, `Library/Preferences`) and the three MOSS makes (`.config`, `.local`, `.local/share`) are never denied; a held path whose parents all exist
 *  adds nothing (its own deny holds it). `exists` is an `lstat`, so a link counts as there. */
export function missingAncestorDenies(home: string, held: readonly string[], exists: (path: string) => boolean): string[] {
  const open = new Set(["Library", "Library/Application Support", "Library/Preferences", ".config", ".local", ".local/share"].map((r) => `${home}/${r}`));
  const out = new Set<string>();
  for (const p of held) {
    if (!p.startsWith(`${home}/`) || p.includes("*")) continue;
    const parts = p.slice(home.length + 1).split("/");
    let at = home;
    for (const part of parts) {
      at = `${at}/${part}`;
      if (exists(at)) continue;
      if (open.has(at)) break; // a folder that stays open: nothing to deny at this level (it is made, or every Mac has it)
      out.add(at);
      break;
    }
  }
  return [...out];
}

const lstatExists = (path: string): boolean => { try { lstatSync(path); return true; } catch { return false; } };

/** `autoRunEntries` as the fence holds it NOW on this computer's disk (`heldNow`); another OS's list, which reads no disk, is whole. */
export function autoRunEntriesNow(os: Os, home: string, extras: RunLaterExtras = {}, exists: (path: string) => boolean = lstatExists): RunLaterEntry[] {
  const here: Os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
  const all = autoRunEntries(os, home, extras);
  return os === here ? heldNow(os, home, all, exists) : all;
}

/** What a person is told when a command (or RequestAccess) meets a folder that doesn't exist yet and sits above a place their shells run programs from (macOS, mq-18): in their own
 *  words, with the literal command that makes it. Shared by the command's own note and RequestAccess's answer. */
export function missingFolderSentence(folder: string, kind: "path" | "settings" = "path"): string {
  // A name a pasted command can't carry as it reads (a double quote, a backslash, a newline or any other control or
  // invisible character: `quoted` changes it) gets no command at all: the person is told only that a folder above a
  // protected place is missing, the name shown escaped. Otherwise the name goes in single quotes, a `'` as `'\''`.
  const shown = quoted(folder);
  if (shown !== `"${folder}"`) {
    return `A folder above a protected place is missing (${shown}), so MOSS's commands can't make it. Its name has characters a pasted command can't carry safely, so make it yourself once, in Finder, and the command will then work.`;
  }
  const above = kind === "path"
    ? "it is the folder above a place your shells run programs from"
    : "it is the folder above a file a tool reads its settings or start-up commands from (NuGet's, a version manager's)";
  return `${folder} doesn't exist yet, and ${above}, so MOSS's commands can't make it. Make it yourself once: open Terminal and run  mkdir -p '${folder.replace(/'/g, "'\\''")}'  and the command will then work.`;
}

/** Which of the two a missing folder sits above (lane PW): one of the home's PATH folders, or only a tool's settings or
 *  start file (NuGet's user config, a version manager's start file: `~/.nuget`, `~/.local/share/NuGet`, `~/.nvm`). */
export function missingFolderKind(home: string, folder: string): "path" | "settings" {
  const f = folder.replace(/\/+$/, "");
  return HOME_PATH_FOLDERS.some((rel) => { const p = `${home}/${rel}`; return p === f || p.startsWith(`${f}/`); }) ? "path" : "settings";
}
