// "Use moss in the terminal" (G1): one setting with a get and a set, served as `cli.path.get` / `cli.path.set` and kept small
// so the settings list can carry it as one entry. The engine does the writes, as it does the other files it keeps in the
// person's home (its login item, its engine copy); a bot's or a plugin's call never reaches the set (the method is the
// person's: `userOnly`, `noSessions`, and in MOSS Code the window's door asks for the person's own press).
//
// On: `<MOSS home>/bin/moss` links to this home's engine (link.ts), and
//   - macOS and Linux: ONE marked line (startup-lines.ts) in the startup file a new terminal of the person's shell reads.
//     The shell is the account's (the password database), then `$SHELL`. zsh: `.zshrc` (macOS Terminal's login shells read
//     it, and so does every Linux terminal). bash: on macOS the login file it reads (the first of `.bash_profile`,
//     `.bash_login`, `.profile` that exists, else a new `.bash_profile`); on Linux `.bashrc`, and the login file that
//     exists (else a new `.profile`, never a `.bash_profile` beside a `.profile`) for a login shell. sh and its kin:
//     `.profile`. fish (the account's shell): its own file in `conf.d`.
//     A startup file that can't be read (no permission, a symbolic link to nothing) is never written: the result names it.
//   - Windows: `<MOSS home>\bin` on the user's own `Path` (windows-path.ts), no admin, with the broadcast.
// Off: the line comes out of every file it is in (fish's too, whatever the shell is now), a file MOSS made goes when nothing else
// is left in it, the `Path` entry goes, and the link goes (also when the registry refuses, which the result says). The state is read from the files and the registry every time, never kept.
//
// The engine's own start only keeps an existing link pointing at the engine (an update that moved it): it never writes a
// startup file or the registry.
import { existsSync, readFileSync } from "node:fs";
import { access, chmod, lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { posix } from "node:path";
import { realHomeRefusal } from "../fence/real-home-guard";
import { binDir, engineTarget, linkPath, linkWorks, placeLink, readLink, removeLink, type LinkOs } from "./link";
import { addLine, commandFor, hasLine, removeLine, shellKind, type ShellKind } from "./startup-lines";
import { pathHas, setUserPath, type UserPathStore } from "./windows-path";

export { addLine, hasLine, removeLine, shellKind, posixCommand, fishCommand, LINE_MARK, MADE_MARK } from "./startup-lines";
export { addToPath, removeFromPath, pathHas, setUserPath, powershellUserPath, parseStoredPath, type UserPathStore, type StoredPath } from "./windows-path";
export { linkPath, linkValue, placeLink, removeLink, engineTarget, homeEngine, binDir } from "./link";

export interface CliPathState { available: boolean; on: boolean; say: string }

export interface CliPathDeps {
  os: LinkOs;
  /** The person's home as their shells read it (`$HOME`). */
  home: string;
  mossHome: string;
  /** Whether a plain `moss` in a terminal opens this home: the release profile on its default home. Any other home is
   *  offered nothing (its engine in a terminal would open the default home, not this one). */
  servesDefaultHome: boolean;
  /** The running engine's binary (`process.execPath`). */
  execPath: string;
  /** The account's shell from the password database; undefined when it can't be read. */
  accountShell?: () => string | undefined;
  env: Record<string, string | undefined>;
  /** Windows: the user's `Path`. */
  userPath?: UserPathStore;
}

/** One startup file and the command it holds. */
interface LineFile { path: string; kind: "posix" | "fish" }

const SAY = {
  on: "On. New terminal windows find moss; windows already open don't.",
  off: "New terminal windows see the change; windows already open don't.",
  otherHome: "Not available for this copy: moss in a terminal opens MOSS's usual home, not this one.",
  noEngine: "Not available on this environment: MOSS isn't installed where a terminal could run it.",
  shell: (name: string, bin: string) => `Your shell (${name}) isn't one MOSS adds a line for. Add ${bin} to its PATH yourself.`,
  taken: (at: string) => `${at} is a file that isn't MOSS's, so MOSS leaves it as it is.`,
  unreadable: (at: string) => `${at} couldn't be read, so MOSS left it as it is.`,
  pathFailed: "Your Path couldn't be changed. Try again in a moment.",
};

/** The account's shell from the password database (never `$SHELL`, which Bun's `userInfo()` follows too): macOS through
 *  `getpwuid` (`pw_shell`, offset 56 on Darwin, measured), Linux from `/etc/passwd` by uid. Undefined when unread. */
export function passwdShell(platform: NodeJS.Platform = process.platform): string | undefined {
  try {
    const uid = process.getuid?.();
    if (platform === "linux" && uid !== undefined) {
      for (const line of readFileSync("/etc/passwd", "utf8").split("\n")) {
        const f = line.split(":");
        if (f[2] === String(uid) && f[6] !== undefined && f[6] !== "") return f[6];
      }
      return undefined;
    }
    if (platform !== "darwin") return undefined;
    const { dlopen, FFIType, read, CString } = require("bun:ffi") as typeof import("bun:ffi");
    const lib = dlopen("/usr/lib/libSystem.B.dylib", { getuid: { args: [], returns: FFIType.u32 }, getpwuid: { args: [FFIType.u32], returns: FFIType.ptr } });
    try {
      const pw = lib.symbols.getpwuid(lib.symbols.getuid());
      if (!pw) return undefined;
      const sh = read.ptr(pw, 56);
      return sh ? new CString(sh as never).toString() : undefined;
    } finally { lib.close(); }
  } catch { return undefined; }
}

/** The person's shell: the account's, then `$SHELL`. */
function personShell(d: CliPathDeps): string | undefined {
  const a = d.accountShell?.();
  return a !== undefined && a !== "" ? a : d.env.SHELL;
}

function fishFile(d: CliPathDeps): LineFile {
  const config = d.env.XDG_CONFIG_HOME !== undefined && d.env.XDG_CONFIG_HOME !== "" ? d.env.XDG_CONFIG_HOME : posix.join(d.home, ".config");
  return { path: posix.join(config, "fish", "conf.d", "moss.fish"), kind: "fish" };
}

/** The files a new terminal of this shell reads, which get the line. */
export function lineFiles(kind: ShellKind, d: Pick<CliPathDeps, "os" | "home" | "env">): LineFile[] {
  const u = (f: string): LineFile => ({ path: posix.join(d.home, f), kind: "posix" });
  const loginFile = (fallback: string): LineFile => u([".bash_profile", ".bash_login", ".profile"].find((f) => existsSync(posix.join(d.home, f))) ?? fallback);
  if (kind === "zsh") {
    const z = d.env.ZDOTDIR !== undefined && d.env.ZDOTDIR !== "" ? d.env.ZDOTDIR : d.home;
    return [{ path: posix.join(z, ".zshrc"), kind: "posix" }];
  }
  if (kind === "bash") return d.os === "macos" ? [loginFile(".bash_profile")] : [u(".bashrc"), loginFile(".profile")];
  if (kind === "fish") return [fishFile(d as CliPathDeps)];
  return [u(".profile")];
}

/** Async version of `lineFiles` for the handler's async `get`/`set`, avoiding synchronous fs checks in the person's home. */
async function lineFilesAsync(kind: ShellKind, d: Pick<CliPathDeps, "os" | "home" | "env">): Promise<LineFile[]> {
  const u = (f: string): LineFile => ({ path: posix.join(d.home, f), kind: "posix" });
  const loginFile = async (fallback: string): Promise<LineFile> => {
    for (const f of [".bash_profile", ".bash_login", ".profile"]) {
      try { await access(posix.join(d.home, f)); return u(f); } catch { /* not present */ }
    }
    return u(fallback);
  };
  if (kind === "zsh") {
    const z = d.env.ZDOTDIR !== undefined && d.env.ZDOTDIR !== "" ? d.env.ZDOTDIR : d.home;
    return [{ path: posix.join(z, ".zshrc"), kind: "posix" }];
  }
  if (kind === "bash") return d.os === "macos" ? [await loginFile(".bash_profile")] : [u(".bashrc"), await loginFile(".profile")];
  if (kind === "fish") return [fishFile(d as CliPathDeps)];
  return [u(".profile")];
}

/** Every file a line of MOSS's may be in, for taking it out whatever the shell is now. */
function everyLineFile(d: CliPathDeps): LineFile[] {
  const out = new Map<string, LineFile>();
  for (const f of [".zshrc", ".bashrc", ".bash_profile", ".bash_login", ".profile"]) out.set(posix.join(d.home, f), { path: posix.join(d.home, f), kind: "posix" });
  const z = d.env.ZDOTDIR !== undefined && d.env.ZDOTDIR !== "" ? d.env.ZDOTDIR : d.home;
  const zshrc = posix.join(z, ".zshrc");
  out.set(zshrc, { path: zshrc, kind: "posix" });
  const fish = fishFile(d);
  out.set(fish.path, fish);
  return [...out.values()];
}

/** The files to hold the line: the person's shell's. Undefined: a shell MOSS has no line for. */
async function wantedFiles(d: CliPathDeps): Promise<{ files: LineFile[]; shell: string } | { files: undefined; shell: string }> {
  const shell = personShell(d) ?? (d.os === "macos" ? "/bin/zsh" : "/bin/bash");
  const kind = shellKind(shell);
  if (kind === undefined) return { files: undefined, shell: posix.basename(shell) };
  return { files: await lineFilesAsync(kind, d), shell };
}

const commandOf = (f: LineFile, d: CliPathDeps): string => commandFor(f.kind === "fish" ? "fish" : "sh", binDir(d.mossHome, d.os), d.home);

/** A startup file as it stands: missing (nothing at its place), its bytes, or unreadable (no permission, a symbolic link to nothing,
 *  anything else), which MOSS then leaves as it is. */
type Startup = { kind: "missing" } | { kind: "file"; data: Buffer } | { kind: "unreadable" };

async function readStartup(path: string): Promise<Startup> {
  const code = (e: unknown): unknown => (e as NodeJS.ErrnoException | undefined)?.code;
  try { await lstat(path); } catch (e) { return code(e) === "ENOENT" ? { kind: "missing" } : { kind: "unreadable" }; }
  try { return { kind: "file", data: await readFile(path) }; } catch { return { kind: "unreadable" }; }
}

/** Writes a startup file in one rename, through a symbolic link to the file it names, keeping its mode. */
async function writeStartupFile(path: string, data: Buffer, home: string): Promise<void> {
  let real = path;
  try { if ((await lstat(path)).isSymbolicLink()) real = await realpath(path); } catch { /* a new file */ }
  const refused = realHomeRefusal(real, home);
  if (refused !== undefined) throw new Error(refused);
  let mode: number | undefined;
  try { mode = (await stat(real)).mode & 0o7777; } catch { mode = undefined; }
  await mkdir(posix.dirname(real), { recursive: true });
  const staged = `${real}.moss-${process.pid}`;
  await writeFile(staged, data, { mode: mode ?? 0o644 });
  if (mode !== undefined) await chmod(staged, mode);
  await rename(staged, real);
}

async function removeStartupFile(path: string, home: string): Promise<void> {
  const refused = realHomeRefusal(path, home);
  if (refused !== undefined) throw new Error(refused);
  await rm(path, { force: true });
}

export interface CliPathHandler {
  get(): Promise<CliPathState>;
  set(on: boolean): Promise<CliPathState>;
  /** At the engine's start: an existing link is pointed at the engine again when it moved. Writes nothing else. */
  refreshLink(): void;
}

export function cliPathHandler(d: CliPathDeps): CliPathHandler {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const run = queue.then(f, f);
    queue = run.catch(() => undefined);
    return run;
  };
  const target = (): string | undefined => engineTarget(d.mossHome, d.os, d.execPath);

  const get = async (): Promise<CliPathState> => {
    if (!d.servesDefaultHome) return { available: false, on: false, say: SAY.otherHome };
    const t = target();
    if (t === undefined) return { available: false, on: false, say: SAY.noEngine };
    if (readLink(d.mossHome, d.os).kind === "other") return { available: false, on: false, say: SAY.taken(linkPath(d.mossHome, d.os)) };
    const linked = linkWorks(d.mossHome, t, d.os);
    if (d.os === "windows") {
      const stored = d.userPath === undefined ? null : await d.userPath.read();
      const on = linked && pathHas(stored?.value ?? "", binDir(d.mossHome, d.os));
      return { available: d.userPath !== undefined, on, say: on ? SAY.on : SAY.off };
    }
    const want = await wantedFiles(d);
    if (want.files === undefined) return { available: false, on: false, say: SAY.shell(want.shell, binDir(d.mossHome, d.os)) };
    const read = await Promise.all(want.files.map(async (f) => ({ f, now: await readStartup(f.path) })));
    const unreadable = read.find((r) => r.now.kind === "unreadable");
    const on = linked && read.every((r) => r.now.kind === "file" && hasLine(r.now.data, commandOf(r.f, d)));
    return { available: true, on, say: unreadable !== undefined ? SAY.unreadable(unreadable.f.path) : on ? SAY.on : SAY.off };
  };

  // Each answers the one line the result says instead of the usual one (a file it left alone, the Path it couldn't change), or undefined.
  const turnOn = async (): Promise<string | undefined> => {
    const t = target();
    if (!d.servesDefaultHome || t === undefined) return undefined;
    const want = d.os === "windows" ? [] : (await wantedFiles(d)).files;
    if (want === undefined) return undefined;
    // A file that can't be read is never replaced: nothing is written until every file is known.
    const read = await Promise.all(want.map(async (f) => ({ f, now: await readStartup(f.path) })));
    const unreadable = read.find((r) => r.now.kind === "unreadable");
    if (unreadable !== undefined) return SAY.unreadable(unreadable.f.path);
    if (!placeLink(d.mossHome, t, d.os)) return undefined;
    if (d.os === "windows") {
      if (d.userPath === undefined) return undefined;
      try { await setUserPath(d.userPath, binDir(d.mossHome, d.os), true); } catch { return SAY.pathFailed; }
      return undefined;
    }
    for (const { f, now } of read) {
      const next = addLine(now.kind === "file" ? now.data : Buffer.alloc(0), commandOf(f, d), now.kind === "missing");
      if (next !== undefined) await writeStartupFile(f.path, next, d.home);
    }
    return undefined;
  };

  const turnOff = async (): Promise<string | undefined> => {
    let say: string | undefined;
    if (d.os === "windows") {
      // The link goes whatever the registry answers.
      if (d.userPath !== undefined) {
        try { await setUserPath(d.userPath, binDir(d.mossHome, d.os), false); } catch { say = SAY.pathFailed; }
      }
    } else {
      for (const f of everyLineFile(d)) {
        const now = await readStartup(f.path);
        if (now.kind === "missing") continue;
        if (now.kind === "unreadable") { say ??= SAY.unreadable(f.path); continue; }
        const r = removeLine(now.data, commandOf(f, d));
        if (!r.removed) continue;
        if (r.emptyMade) await removeStartupFile(f.path, d.home);
        else await writeStartupFile(f.path, r.file, d.home);
      }
    }
    removeLink(d.mossHome, d.os);
    return say;
  };

  return {
    get: () => serial(get),
    set: (on) => serial(async () => {
      const say = await (on ? turnOn() : turnOff());
      const now = await get().catch(() => ({ available: true, on, say: SAY.pathFailed }));
      return say === undefined ? now : { ...now, say };
    }),
    refreshLink() {
      if (!d.servesDefaultHome || readLink(d.mossHome, d.os).kind !== "ours") return;
      const t = target();
      if (t !== undefined) placeLink(d.mossHome, t, d.os);
    },
  };
}
