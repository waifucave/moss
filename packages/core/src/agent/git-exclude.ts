// WS-21 (spec §4.3, F21): keep a project's personal `.moss/settings.local.json` out of git, the way
// claude keeps `.claude/settings.local.json` out of it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { gitProgram } from "../platform/git-program";
import { programAnswer, programAnswerLater, type ProgramAnswer } from "../platform/program-answer";

/** The pattern appended to the global excludes (claude's own, with MOSS's project dir). */
export const LOCAL_SETTINGS_EXCLUDE = "**/.moss/settings.local.json";

/** `git -C <dir> <args>`, inheriting the process env (HOME, XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL). */
const asked = (dir: string, args: readonly string[]) => [gitProgram(), ["-C", dir, ...args], { env: process.env, limitMs: 10_000 }] as const;
/** Steps that ask git and go on with its answer: written once, and run blocking or not. */
type Asks<T> = Generator<readonly [dir: string, args: readonly string[]], T, ProgramAnswer>;
function here<T>(steps: Asks<T>): T {
  let s = steps.next();
  while (s.done !== true) s = steps.next(programAnswer(...asked(...s.value)));
  return s.value;
}
async function later<T>(steps: Asks<T>): Promise<T> {
  let s = steps.next();
  while (s.done !== true) s = steps.next(await programAnswerLater(...asked(...s.value)));
  return s.value;
}

/** The home directory as GIT sees it: `$HOME` (git's own rule), else the OS answer. Read live on every
 *  call — Bun's `os.homedir()` is fixed at process start, and the global excludes file must be the one
 *  the `git` this module spawns will read. */
function gitHome(): string {
  const h = process.env.HOME;
  return h !== undefined && h !== "" ? h : homedir();
}

/** `~` / `~/x` → the home directory (git's own expansion of `core.excludesfile`). */
function expandTilde(p: string): string {
  if (p === "~") return gitHome();
  if (p.startsWith("~/")) return join(gitHome(), p.slice(2));
  return p;
}

/**
 * The global excludes file git reads, resolved as git and claude do: `git config --global
 * core.excludesfile` when set, else `$XDG_CONFIG_HOME/git/ignore` (a non-empty `XDG_CONFIG_HOME`), else
 * `~/.config/git/ignore`.
 */
export function globalGitExcludesFile(cwd: string): string {
  return here(excludesFile(cwd));
}

function* excludesFile(cwd: string): Asks<string> {
  const configured = yield [cwd, ["config", "--global", "--get", "core.excludesfile"]];
  const value = configured.code === 0 ? configured.stdout.trim() : "";
  if (value !== "") {
    const expanded = expandTilde(value);
    return isAbsolute(expanded) ? expanded : resolve(gitHome(), expanded);
  }
  const xdg = process.env.XDG_CONFIG_HOME;
  return join(xdg !== undefined && xdg !== "" ? xdg : join(gitHome(), ".config"), "git", "ignore");
}

/**
 * claude parity: inside a git repo, when `git check-ignore` says the file is not ignored,
 * append `**\/.moss/settings.local.json` to `git config --global core.excludesfile`, else
 * `$XDG_CONFIG_HOME/git/ignore`, else `~/.config/git/ignore`. Idempotent.
 *
 * Best-effort, never throws: a global excludes file that cannot be written is a cosmetic loss (git
 * shows the file as untracked), never a reason to fail the save that triggered it. Only ever APPENDS —
 * existing lines are never rewritten, and a pattern already present (by hand) is not duplicated.
 *
 * It asks git three times and waits for each: the command line's. The engine takes `ensureGlobalGitExcludeLater`.
 */
export function ensureGlobalGitExclude(gitRoot: string): void {
  here(exclude(gitRoot));
}

let last: Promise<void> = Promise.resolve();
/** `ensureGlobalGitExclude` without blocking the engine's thread; one after the other, so that two saves in a row never add the line twice. Never rejects. */
export function ensureGlobalGitExcludeLater(gitRoot: string): Promise<void> {
  return (last = last.then(() => later(exclude(gitRoot))).catch((err: unknown) => {
    console.error(`git-exclude: ${err instanceof Error ? err.message : String(err)} — .moss/settings.local.json may show as untracked`);
  }));
}

function* exclude(gitRoot: string): Asks<void> {
  const inside = yield [gitRoot, ["rev-parse", "--is-inside-work-tree"]];
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return;
  // Exit 0 = ignored already (the repo's own .gitignore, info/exclude, or the global file).
  if ((yield [gitRoot, ["check-ignore", "-q", join(".moss", "settings.local.json")]]).code === 0) return;
  const path = yield* excludesFile(gitRoot);
  try {
    const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (existing.split(/\r?\n/).some((l) => l.trim() === LOCAL_SETTINGS_EXCLUDE)) return;
    if (!existsSync(path)) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${LOCAL_SETTINGS_EXCLUDE}\n`);
      return;
    }
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    appendFileSync(path, `${prefix}${LOCAL_SETTINGS_EXCLUDE}\n`);
  } catch (err) {
    console.error(`git-exclude: could not update ${path} (${(err as NodeJS.ErrnoException)?.code ?? "error"}) — .moss/settings.local.json may show as untracked`);
  }
}
