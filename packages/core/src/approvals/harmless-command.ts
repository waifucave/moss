// Which shell commands run without waiting for the reviewer where a level judges risk and there is no sandbox (`fence/open-level.ts`): what plainly only looks,
// and the ordinary work of a project. Looking and searching anywhere, git's reading commands, a project's builds, tests and linters, installs into it, writing
// in the folders the session works in, a local server. A chain or a pipe is harmless when every part is.
//
// It answers true only for what it can read whole: a word it doesn't know, a construct it doesn't read, a name made at run time where the name decides, a key
// file or a place outside the session's folders is not harmless, and goes to the reviewer. It is a shortcut for speed, never a refusal.
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative } from "node:path";
import { isReadOnlyShellCommand } from "@waifucave/clover-agent-runtime";
import type { Os } from "@waifucave/moss-protocol";
import { livePlaceOf } from "../fence/live-mounts";
import { runLaterByName } from "../fence/sandbox-settings";
import { secretPlaceOf, secretPlacesUnder } from "../fence/secret-reads";
import { personReadDenied, personReadDeniedForGrant, type PersonReadRules } from "../fence/person-reads";
import { namesNetworkPath } from "./bot-check";
import { plainOpenUrls } from "../agent/reviewer";
import { harmlessPowerShell } from "./harmless-powershell";

export interface HarmlessScope {
  /** Where the command starts; unknown: only what looks, and full paths, can be harmless. */
  cwd?: string;
  /** The folders the session works in (its project and added folders, the bot's own, its temp): what is written there is its own work. */
  roots: readonly string[];
  home?: string;
  /** Windows: the paths of Git Bash (`/c/Users/…`, `/tmp`) stand for Windows' own; any other from `/` is nowhere this knows. */
  os?: Os;
  /** Whether a path holds a key or a sign-in (`fence/secret-reads.ts`), or the person's own read rules name it. */
  secret?: (path: string) => boolean;
  /** Whether a file at the path is run by itself later (`runLaterByName`). */
  runsLater?: (path: string) => boolean;
  /** The project a folder belongs to: a command that works there (it started there, or its `cd` led there) works in its own project. */
  project?: (folder: string) => string | undefined;
}

/** One word: its text as the shell would have it, and whether a part of it is only known when it runs. */
interface Word { text: string; dynamic: boolean; glob: boolean }
interface Simple { words: Word[]; redirects: { op: string; to: Word }[] }

/** The simple commands of a line, in order, a loop's and a condition's among them with their word in front (`do ls`); undefined for anything it doesn't read (a group,
 *  an unfinished quote, a here-document whose text would run something). */
export function simpleCommands(line: string): Simple[] | undefined {
  const out: Simple[] = [], inner: Simple[] = [];
  let cur: Simple = { words: [], redirects: [] }, word: Word | undefined, redirect: string | undefined, i = 0;
  /** Here-documents named on this line: their text starts behind its end. */
  const heres: { end: string; literal: boolean; tabs: boolean }[] = [];
  const skipHeres = (): boolean => {
    for (const h of heres.splice(0)) {
      for (;;) {
        if (i >= line.length) return false;
        const nl = line.indexOf("\n", i), text = line.slice(i, nl === -1 ? line.length : nl);
        i = nl === -1 ? line.length : nl + 1;
        if ((h.tabs ? text.replace(/^\t+/, "") : text) === h.end) break;
        if (!h.literal && /`|\$\(/.test(text)) return false;
      }
    }
    return true;
  };
  const open = (): Word => (word ??= { text: "", dynamic: false, glob: false });
  const endWord = (): void => {
    if (word === undefined) return;
    if (redirect !== undefined) { cur.redirects.push({ op: redirect, to: word }); redirect = undefined; } else cur.words.push(word);
    word = undefined;
  };
  const endCommand = (): boolean => {
    endWord();
    if (redirect !== undefined) return false;
    if (cur.words.length > 0 || cur.redirects.length > 0) out.push(cur);
    cur = { words: [], redirects: [] };
    return true;
  };
  /** `$name`, `${name}`, `$(…)`: at `i`, the `$`. False when it isn't read. */
  const dollar = (): boolean => {
    const next = line[i + 1];
    if (next === "(") {
      if (line[i + 2] === "(") return false;
      let depth = 1, j = i + 2, quote = "";
      for (; j < line.length && depth > 0; j++) {
        const c = line[j]!;
        if (quote !== "") { if (c === "\\" && quote === '"') j++; else if (c === quote) quote = ""; continue; }
        if (c === "'" || c === '"') quote = c; else if (c === "\\") j++; else if (c === "(") depth++; else if (c === ")") depth--;
      }
      if (depth !== 0) return false;
      const sub = simpleCommands(line.slice(i + 2, j - 1));
      if (sub === undefined) return false;
      inner.push(...sub);
      open().dynamic = true;
      i = j;
      return true;
    }
    const m = /^\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*|[?#$!0-9@*])/.exec(line.slice(i));
    if (m === null) { if (next === undefined || /[\s"']/.test(next)) { open().text += "$"; i++; return true; } return false; }
    const w = open();
    if (/^\$\{?HOME\}?$/.test(m[0])) w.text += "~HOME~"; else w.dynamic = true;
    i += m[0].length;
    return true;
  };
  while (i < line.length) {
    const c = line[i]!;
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      if (end === -1) return undefined;
      open().text += line.slice(i + 1, end); i = end + 1;
    } else if (c === '"') {
      open(); i++;
      while (i < line.length && line[i] !== '"') {
        const q = line[i]!;
        if (q === "\\" && i + 1 < line.length) { if (/["\\$`]/.test(line[i + 1]!)) word!.text += line[i + 1]; else if (line[i + 1] !== "\n") word!.text += `\\${line[i + 1]}`; i += 2; }
        else if (q === "`") return undefined;
        else if (q === "$") { if (!dollar()) return undefined; }
        else { word!.text += q; i++; }
      }
      if (line[i] !== '"') return undefined;
      i++;
    } else if (c === "\\") {
      if (i + 1 >= line.length) return undefined;
      if (line[i + 1] !== "\n") open().text += line[i + 1]; i += 2;
    } else if (c === "$") {
      if (!dollar()) return undefined;
    } else if (c === "`" || c === "(" || c === ")" || c === "{" || c === "}") {
      // `{a,b}` and `{}` inside a word are read as they stand where nothing expands; a group is not read.
      if (c === "{" && line[i + 1] === "}") { open().text += "{}"; i += 2; continue; }
      if (c === "{" && word !== undefined) { open().glob = true; const end = line.indexOf("}", i); if (end === -1 || /\s/.test(line.slice(i, end))) return undefined; open().text += line.slice(i, end + 1); i = end + 1; continue; }
      return undefined;
    } else if (c === "#" && word === undefined) {
      const end = line.indexOf("\n", i);
      i = end === -1 ? line.length : end;
    } else if (c === " " || c === "\t") { endWord(); i++; }
    else if (c === "\n" || c === ";") { if (c === ";" && line[i + 1] === ";") return undefined; if (!endCommand()) return undefined; i++; if (c === "\n" && !skipHeres()) return undefined; }
    else if (c === "&") {
      if (line[i + 1] === ">") { endWord(); const op = line[i + 2] === ">" ? "&>>" : "&>"; redirect = op; i += op.length; }
      else { if (!endCommand()) return undefined; i += line[i + 1] === "&" ? 2 : 1; }
    } else if (c === "|") { if (!endCommand()) return undefined; i += line[i + 1] === "|" || line[i + 1] === "&" ? 2 : 1; }
    else if (c === ">" || c === "<") {
      const here = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n$`\\]+)"|([A-Za-z0-9_.]+))(?=[\s;|&<>)]|$)/.exec(line.slice(i));
      if (here !== null && line[i + 2] !== "<") {
        endWord();
        if (redirect !== undefined) return undefined;
        heres.push({ end: (here[2] ?? here[3] ?? here[4])!, literal: here[4] === undefined, tabs: here[1] === "-" });
        i += here[0].length;
        continue;
      }
      const m = /^(?:>\||>>|>&|>|<<<|<<|<&|<\(|<>|<)/.exec(line.slice(i))![0];
      if (m === "<<" || m === "<(" || m === "<>" || (c === ">" && line[i + 1] === "(")) return undefined;
      // `2>`: the number before it belongs to it.
      if (word !== undefined && /^\d$/.test(word.text) && !word.dynamic) word = undefined; else endWord();
      if (redirect !== undefined) return undefined;
      redirect = m; i += m.length;
    } else {
      if (c === "*" || c === "?" || c === "[") open().glob = true;
      open().text += c; i++;
    }
  }
  if (!endCommand() || heres.length > 0) return undefined;
  return [...inner, ...out];
}

const words = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean));
/** Shell words that begin or shape what is not read here. */
const SHAPES = words("case esac function select [[ ]] coproc eval exec source . trap alias unalias");
/** Words a command of a loop or a condition stands behind. */
const AHEAD = words("if then else elif while until do !");
/** Only look, whatever they are given. */
const LOOKS = words(`ls cat head tail less more wc nl tac rev cut paste tr uniq comm join column fold expand diff cmp stat file du df tree pwd echo printf true false : test [ basename dirname
  realpath readlink which whereis type hash date cal uptime uname hostname whoami id groups ps lsof sw_vers arch nproc sleep seq md5 md5sum shasum sha1sum sha256sum cksum strings od xxd hexdump
  grep egrep fgrep zgrep rg ag ack jq bat eza exa cloc tokei scc man tldr nslookup dig host wait jobs tput clear set shopt shellcheck actionlint hadolint`);
/** Tools that check, test or build a project, whatever they are given (never one that ships it). */
const TOOLS = words(`tsc tsgo eslint oxlint stylelint biome prettier vitest jest mocha ava playwright cypress vite rollup esbuild webpack parcel tsup swc turbo nx knip depcheck svelte-check vue-tsc
  pytest mypy pyright ruff black flake8 isort pylint bandit tox nox coverage rspec rubocop phpunit phpstan golangci-lint staticcheck gofmt goimports rustfmt cargo-clippy swiftlint swiftformat swift-format ktlint detekt
  clang-format clang-tidy cmake ctest ninja meson xcodegen storybook astro nuxt`);
/** Words in a script's or a target's name, or a tool's subcommand, that ship something or reach beyond the project. */
const SHIPS = /(?:^|[^a-z])(?:deploy|publish|release|ship|upload|push|promote|rollback|prod|production|migrate|migration|drop|seed|destroy|nuke|login|logout|token|notarize|sign|submit|install-global|uninstall)(?:$|[^a-z])/i;
const ENV_OK = /^(?:NODE_ENV|CI|DEBUG|FORCE_COLOR|NO_COLOR|CLICOLOR|LANG|LC_[A-Z]+|TZ|PORT|HOST|TERM|COLUMNS|RUST_BACKTRACE|RUST_LOG|CGO_ENABLED|GOOS|GOARCH|GOFLAGS|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|(?:VITE|NEXT_PUBLIC|REACT_APP|EXPO_PUBLIC)_[A-Z0-9_]+|[A-Z]+_TEST|TEST_[A-Z0-9_]+)$/;
/** Files that hold a key by their name, wherever they are. */
export const KEY_NAME = /(?:^|\/)(?:\.env(?:\.(?!example|sample|template|dist)[^/]*)?|[^/]*\.(?:pem|p12|pfx|key|keystore|jks|kdbx|mobileprovision)|id_(?:rsa|dsa|ecdsa|ed25519)[^/]*|credentials(?:\.[a-z]+)?|\.netrc|\.npmrc|\.pypirc|\.pgpass|secrets?\.(?:json|ya?ml|toml|enc))$/i;

const GIT_READS = words("status log diff show rev-parse describe blame ls-files ls-tree cat-file shortlog grep merge-base rev-list for-each-ref name-rev check-ignore diff-tree show-ref count-objects whatchanged range-diff cherry version help annotate diff-index diff-files var");
const GIT_WRITES = words("add commit fetch init mv stash switch");
/** An option that makes git run or write something else. */
const GIT_OPTION = /^(?:--output(?:=|$)|--ext-diff|--textconv|-O|--open-files-in-pager|--upload-pack|--receive-pack|--exec|--template)/;
/** And one that makes a writing command drop something or skip the project's own checks. */
const GIT_FORCE = /^(?:--force|-f$|--amend|--no-verify|-n$)/;

const PACKAGE_DO = words("test t run build lint format typecheck check start dev install i ci add ls list outdated view info why explain audit dedupe exec x root prefix bin help version");
const PACKAGE_ADD = words("install i ci add");
const CARGO = words("build b test t check c clippy fmt run r doc bench tree metadata add update fetch nextest version search");
const GO = words("build test vet fmt list version env doc mod work generate");
const DOTNET = words("build test restore format list --info --version");
const GH: Readonly<Record<string, ReadonlySet<string>>> = {
  pr: words("view list diff checks status"), issue: words("view list status"), run: words("list view watch"), release: words("list view"), repo: words("view list"), workflow: words("list view"),
  search: words("repos issues prs code commits"), auth: words("status"), label: words("list"), gist: words("list view"),
};

/** macOS's own programs that only look, whatever they are given. */
const MAC_LOOKS = words("ioreg system_profiler mdfind mdls vm_stat afinfo");
/** And those that look in one mode and change something in another: whether these words are the looking one. */
const MAC_MODES: Readonly<Record<string, (t: readonly string[]) => boolean>> = {
  pmset: (t) => t[0] === "-g" && t.length <= 2 && (t[1] === undefined || /^(?:batt|ps|therm|custom|log|adapter|assertions|sched|cap|stats|systemstate|live|everything)$/.test(t[1])),
  sysctl: (t) => t.length > 0 && t.every((x) => /^-[nah]+$/.test(x) || /^[a-z][A-Za-z0-9_.]*$/.test(x)),
  log: (t) => t[0] === "show" || t[0] === "stats",
  plutil: (t) => t[0] === "-p" || t[0] === "-lint",
  fdesetup: (t) => t.length === 1 && (t[0] === "status" || t[0] === "isactive"),
  csrutil: (t) => t.length === 1 && t[0] === "status",
  top: (t) => t.includes("-l"),
  diskutil: (t) => t[0] === "list" || t[0] === "info",
  networksetup: (t) => /^-(?:list|get)/.test(t[0] ?? ""),
  tmutil: (t) => t.length === 1 && /^(?:status|latestbackup|listbackups|destinationinfo)$/.test(t[0]!),
  sips: (t) => /^(?:-g|--getProperty)$/.test(t[0] ?? "") && !t.some((x) => /^(?:-[szrcpeidxXEMo]|--(?!getProperty))/.test(x)),
};
/** ffmpeg's options that take no word behind them, and those that take one; any other isn't read here. */
const FF_ALONE = words("-y -n -hide_banner -nostdin -an -vn -sn -dn -shortest -stats -nostats");
const FF_VALUE = /^-(?:loglevel|v|ss|t|to|vf|af|filter:[va]|filter_complex|lavfi|(?:frames|q|b|c|codec|r|crf|qscale)(?::[va](?::\d+)?)?|vframes|pix_fmt|s|ar|ac|preset|map|update|start_number|vsync|fps_mode|threads|movflags|f)$/;
const FF_FORMAT = /^(?:image2|mp4|mov|matroska|webm|gif|mp3|wav|flac|ogg|null)$/;

/** Whether git's subcommand with these words only looks. */
export function gitReads(sub: string, t: readonly string[]): boolean {
  if (t.some((x) => GIT_OPTION.test(x))) return false;
  if (GIT_READS.has(sub)) return true;
  switch (sub) {
    case "branch": return t.every((x) => /^(?:-a|-r|-v|-vv|--all|--remotes|--list|-l|--show-current|--merged|--no-merged|--contains|--sort=.*|--format=.*)$/.test(x)) || (t.some((x) => /^(?:-l|--list|--merged|--no-merged|--contains)$/.test(x)) && !t.some((x) => /^-[dDmMcCu]|^--(?:delete|move|copy|set-upstream|unset|edit)/.test(x)));
    case "tag": return t.length === 0 || /^(?:-l|--list|--sort=.*|--points-at|--contains|-n\d*)$/.test(t[0]!);
    case "remote": return t.length === 0 || /^(?:-v|--verbose|show|get-url)$/.test(t[0]!);
    case "stash": return t[0] === "list" || t[0] === "show";
    case "reflog": return t.length === 0 || t[0] === "show" || t[0]!.startsWith("-");
    case "worktree": case "submodule": return t[0] === "list" || t[0] === "status";
    case "config": return /^(?:--get|--get-all|--get-regexp)$/.test(t[0] ?? "") && !/token|password|header|credential/i.test(t.join(" "));
  }
  return false;
}
/** Whether a `gh` command with these words only looks. */
export function ghReads(t: readonly string[]): boolean {
  if (t[0] === "api") return !t.some((x) => /^(?:-X|--method|-f|-F|--field|--raw-field|--input|-H|--header)/.test(x)) && !/graphql|secrets|keys/.test(t[1] ?? "");
  return GH[t[0] ?? ""]?.has(t[1] ?? "") === true && !t.some((x) => /^(?:--web|-w|--show-token|-t)$/.test(x));
}

class Judge {
  #cwd: string | undefined;
  readonly #home: string;
  constructor(readonly o: Omit<HarmlessScope, "cwd"> & { cwd?: string | undefined }) { this.#cwd = o.cwd; this.#home = o.home ?? homedir(); }

  /** A word as a full path; undefined when the place isn't known. */
  #path(w: Word): string | undefined {
    if (w.dynamic) return undefined;
    const t = w.text === "~" ? this.#home : w.text.startsWith("~/") ? join(this.#home, w.text.slice(2)) : w.text.replaceAll("~HOME~", this.#home);
    if (t.startsWith("~")) return undefined;
    if (this.o.os === "windows" && t.startsWith("/")) {
      const drive = /^\/([A-Za-z])(\/.*|$)/.exec(t);
      if (drive !== null) return normalize(`${drive[1]!.toUpperCase()}:${drive[2] === "" ? "/" : drive[2]!}`);
      return /^\/tmp(?:\/|$)/.test(t) ? normalize(join(tmpdir(), t.slice(4))) : undefined;
    }
    return isAbsolute(t) ? normalize(t) : this.#cwd === undefined ? undefined : normalize(join(this.#cwd, t));
  }
  #inside(p: string, o: { self?: boolean } = {}): boolean {
    const project = this.#cwd === undefined ? undefined : this.o.project?.(this.#cwd);
    return (project === undefined ? this.o.roots : [...this.o.roots, project]).some((r) => { const rel = relative(normalize(r), p); return (rel === "" ? o.self === true : !rel.startsWith("..") && !isAbsolute(rel)); });
  }
  #key(w: Word): boolean {
    const p = this.#path(w);
    // (On Windows a place this doesn't know may be anywhere, so it is read with care.)
    if (this.o.os === "windows" && p === undefined && !w.dynamic && w.text.startsWith("/") && w.text !== "/dev/null") return true;
    return KEY_NAME.test(w.text.replaceAll("\\", "/")) || (p !== undefined && this.o.secret?.(p) === true);
  }
  /** A place this session may write without a second look: inside its folders, not git's own, not a file that runs by itself later. */
  #writes(w: Word): boolean {
    const p = this.#path(w);
    if (p === undefined || w.glob || !this.#inside(p)) return false;
    return !p.split(/[\\/]/).includes(".git") && !this.#key(w) && this.o.runsLater?.(p) !== true;
  }
  #working(): boolean { return this.#cwd !== undefined && this.#inside(this.#cwd, { self: true }); }

  harmless(c: Simple): boolean {
    for (const r of c.redirects) {
      if (r.op.endsWith("&") && /^(?:\d|-)$/.test(r.to.text) && !r.to.dynamic) continue;
      if (r.op.startsWith("<")) { if (r.op !== "<<<" && this.#key(r.to)) return false; continue; }
      if (r.to.text === "/dev/null" && !r.to.dynamic) continue;
      if (!this.#writes(r.to)) return false;
    }
    let ws = c.words;
    while (ws.length > 0 && AHEAD.has(ws[0]!.text)) ws = ws.slice(1);
    // The names a loop goes over are only words; what is done with them is judged where it is done.
    if (ws[0]?.text === "for") return ws.length > 2 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(ws[1]!.text) && ws[2]!.text === "in";
    if (ws.length === 1 && (ws[0]!.text === "done" || ws[0]!.text === "fi")) return true;
    while (ws.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[0]!.text)) {
      // A variable for the line itself is only a name; one a program reads can change what it does.
      if (ws.length > 1 && !(ws[0]!.text.startsWith("IFS=") && ws[1]!.text === "read") && !ENV_OK.test(ws[0]!.text.slice(0, ws[0]!.text.indexOf("=")))) return false;
      ws = ws.slice(1);
    }
    return ws.length === 0 || this.#command(ws);
  }

  #command(ws: Word[]): boolean {
    const first = ws[0]!;
    if (first.dynamic || (first.glob && first.text !== "[")) return false;
    const args = ws.slice(1), texts = args.map((a) => a.text);
    if (args.some((a) => this.#key(a))) return false;
    let name = first.text;
    if (SHAPES.has(name)) return (name === "source" || name === ".") && args.length === 1 && /\/bin\/activate$/.test(args[0]!.text) && this.#path(args[0]!) !== undefined && this.#inside(this.#path(args[0]!)!);
    if (name.includes("/")) {
      const p = this.#path(first);
      if (p === undefined) return false;
      // A tool of the project's own (`node_modules/.bin`, a virtual environment) or of the system goes by its name; any other file is a script.
      if (/^\/(?:usr\/|opt\/homebrew\/)?(?:local\/)?s?bin\//.test(p) || (this.#inside(p) && /\/(?:node_modules\/\.bin|\.?venv\/bin)\/[^/]+$/.test(p)) || /^(?:gradlew|mvnw)$/.test(basename(p)) && this.#inside(p)) name = basename(p); else return false;
    }
    if (args.length === 1 && /^(?:--version|-v|-V|--help|-h|version)$/.test(texts[0]!) && !args[0]!.dynamic) return true;
    const sub = args.find((a) => !a.text.startsWith("-"));
    switch (name) {
      case "cd": case "pushd": {
        if (args.length > 1 || args[0]?.text === "-") { this.#cwd = undefined; return true; }
        this.#cwd = args.length === 0 ? this.#home : args[0]!.glob ? undefined : this.#path(args[0]!);
        return true;
      }
      case "popd": this.#cwd = undefined; return true;
      // It fills a name, as a loop does; one a program reads can change what it does.
      case "read": return texts.every((t) => t === "" || !/^[A-Z][A-Z0-9_]*$/.test(t));
      case "export": return args.every((a) => ENV_OK.test(a.text.split("=")[0]!));
      case "time": case "nohup": case "command": case "nice": return args.length > 0 && (name === "command" && /^-[vV]$/.test(texts[0]!) || !texts[0]!.startsWith("-") && this.#command(args));
      case "timeout": return args.length > 1 && /^\d+[smh]?$/.test(texts[0]!) && this.#command(args.slice(1));
      case "env": {
        const rest = args.findIndex((a) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(a.text));
        return rest !== -1 && !texts[rest]!.startsWith("-") && args.slice(0, rest).every((a) => ENV_OK.test(a.text.split("=")[0]!)) && this.#command(args.slice(rest));
      }
      case "xargs": {
        const at = args.findIndex((a, i) => !a.text.startsWith("-") && !/^-(?:n|P|I|L|d|s)$/.test(texts[i - 1] ?? ""));
        return at === -1 || (!args[at]!.dynamic && LOOKS.has(texts[at]!));
      }
      case "find": return !texts.some((t) => /^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(t));
      case "fd": case "fdfind": return !texts.some((t) => /^(?:-x|-X|--exec|--exec-batch)/.test(t));
      case "sort": return !texts.some((t) => /^(?:-o|--output|--compress-program)/.test(t));
      case "awk": case "gawk": case "mawk": return !args.some((a) => a.dynamic) && !texts.some((t) => /system|getline|[|>]|^-f|^--file|^-i|@load/.test(t));
      case "sed": return this.#sed(args);
      case "git": return this.#git(args);
      case "gh": return this.#gh(args);
      case "curl": return this.#curl(args);
      case "mkdir": return args.filter((a) => !a.text.startsWith("-")).every((a) => this.#writes(a) || this.#plainFolder(a));
      case "touch": return args.filter((a) => !a.text.startsWith("-")).every((a) => this.#writes(a));
      case "tee": return args.filter((a) => a.text !== "-a").every((a) => this.#writes(a));
      case "cp": { const to = args.filter((a) => !a.text.startsWith("-")); return to.length > 1 && !texts.some((t) => /^(?:-t|--target)/.test(t)) && (this.#writes(to.at(-1)!) || this.#root(to.at(-1)!)); }
      case "mv": { const all = args.filter((a) => !a.text.startsWith("-")); return all.length > 1 && !texts.some((t) => /^(?:-t|--target)/.test(t)) && all.slice(0, -1).every((a) => this.#writes(a)) && (this.#writes(all.at(-1)!) || this.#root(all.at(-1)!)); }
      case "rm": case "rmdir": return this.#remove(args);
      case "chmod": return /^(?:[ugoa]*[+-][rwx]+|[0-7]{3})$/.test(sub?.text ?? "") && args.filter((a) => !a.text.startsWith("-") && a !== sub).every((a) => this.#writes(a));
      case "npm": case "pnpm": case "yarn": case "bun": return this.#packages(name, args);
      case "npx": case "bunx": { const at = args.findIndex((a) => !a.text.startsWith("-")); return at !== -1 && !texts.slice(0, at).some((t) => /^(?:-c|--call|-p|--package)/.test(t)) && !args[at]!.dynamic && TOOLS.has(texts[at]!) && this.#tool(args.slice(at + 1)); }
      case "node": return this.#working() && /^--(?:test|check)$/.test(texts[0] ?? "");
      case "python": case "python3": return this.#working() && texts[0] === "-m" && !args[1]?.dynamic && (/^(?:http\.server|venv|unittest|compileall|json\.tool)$/.test(texts[1] ?? "") || TOOLS.has(texts[1] ?? "")) && (texts[1] !== "venv" || args.slice(2).every((a) => a.text.startsWith("-") || this.#writes(a)));
      case "uv": return this.#working() && (["sync", "lock", "add", "tree"].includes(texts[0] ?? "") ? !texts.some(remote) : texts[0] === "run" && args.length > 1 && !texts[1]!.startsWith("-") && this.#command(args.slice(1)));
      case "poetry": case "bundle": return this.#working() && (["install", "check", "show", "list", "lock"].includes(texts[0] ?? "") || (/^(?:run|exec)$/.test(texts[0] ?? "") && args.length > 1 && this.#command(args.slice(1))));
      case "cargo": return this.#working() && CARGO.has(texts[0] ?? "") && this.#tool(args.slice(1));
      case "go": return this.#working() && GO.has(texts[0] ?? "") && !texts.some((t) => /^-(?:exec|toolexec|w$|u$)/.test(t));
      case "swift": return this.#working() && /^(?:build|test|package)$/.test(texts[0] ?? "") && !texts.some((t) => SHIPS.test(t) || t === "--disable-sandbox");
      case "xcodebuild": return this.#working() && !texts.some((t) => /export|archive|-allowProvisioning/i.test(t));
      case "dotnet": return this.#working() && DOTNET.has(texts[0] ?? "");
      case "mvn": case "mvnw": return this.#working() && args.every((a) => a.text.startsWith("-") || /^(?:clean|compile|test|test-compile|package|verify|validate|dependency:tree)$/.test(a.text));
      case "gradle": case "gradlew": case "make": case "gmake": case "just": case "rake": return this.#working() && args.every((a) => !a.dynamic && !SHIPS.test(a.text) && !/(?:^|:)install/i.test(a.text)) && !texts.some((t) => /^(?:-f|-C|--file|--directory|-I|--init-script|SHELL=)/.test(t));
      case "pgrep": return this.o.os !== "windows";
      case "getconf": return this.o.os !== "windows";
      case "brew": return /^(?:list|ls|info|search|outdated|deps|uses|leaves|config|--prefix)$/.test(texts[0] ?? "") && !args[0]!.dynamic;
      case "ffprobe": return !texts.some((t) => /^(?:-o|-report)$/.test(t) || /^[a-z][a-z0-9+.-]*:/i.test(t));
      case "ffmpeg": return this.#ffmpeg(args);
      case "next": case "nuxt": case "astro": return this.#working() && /^(?:dev|build|lint|start|info|check|preview)$/.test(texts[0] ?? "");
    }
    if (this.o.os === "macos") {
      if (MAC_LOOKS.has(name)) return true;
      // (A word made at run time may be the one that changes something.)
      if (Object.hasOwn(MAC_MODES, name)) return !args.some((a) => a.dynamic || a.glob) && MAC_MODES[name]!(texts);
      // An app brought to the front or started, as the person would: with no file, no address and no setting of its own.
      if (name === "open") return !args.some((a) => a.dynamic || a.glob || /'|~HOME~/.test(a.text)) && plainOpenUrls(["open", ...texts.map((t) => `'${t}'`)].join(" "))?.length === 0;
    }
    if (TOOLS.has(name)) return this.#working() && this.#tool(args);
    if (LOOKS.has(name)) return true;
    // The runtime's own rule for what only reads knows more commands than are listed here.
    return !ws.some((w) => w.dynamic) && isReadOnlyShellCommand(ws.map((w) => `'${w.text.replaceAll("~HOME~", this.#home).replaceAll("'", `'\\''`)}'`).join(" "));
  }

  /** A new folder among the person's ordinary ones: it changes nothing that is there. */
  #plainFolder(w: Word): boolean {
    const p = this.#path(w), rel = p === undefined || w.glob ? ".." : relative(this.#home, p);
    return rel !== "" && !isAbsolute(rel) && !/^Library(?:$|[\\/])/.test(rel) && !rel.split(/[\\/]/).some((x) => x.startsWith("."));
  }
  /** Pictures and sound made from files, written into the session's folders: each word that is neither an option nor an option's is a file it writes. */
  #ffmpeg(args: Word[]): boolean {
    let made = 0;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (!a.text.startsWith("-")) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(a.text) || !this.#writes(a)) return false;
        made++;
        continue;
      }
      if (a.dynamic) return false;
      if (FF_ALONE.has(a.text)) continue;
      const value = args[++i];
      if (value === undefined) return false;
      // (Several files for one input: the second would be one it writes over.)
      if (a.text === "-i") { if (/^[a-z][a-z0-9+.-]*:/i.test(value.text) || value.text === "-") return false; continue; }
      if (!FF_VALUE.test(a.text) || a.text === "-f" && !FF_FORMAT.test(value.text)) return false;
      // A filter can read and write files of its own.
      if (/^-(?:vf|af|filter|lavfi)/.test(a.text) && (value.dynamic || /file|movie|cmd|zmq|ladspa|lv2|frei0r|model/i.test(value.text))) return false;
    }
    return made > 0;
  }

  /** The folder a session works in itself, as where something is put. */
  #root(w: Word): boolean { const p = this.#path(w); return p !== undefined && this.#inside(p, { self: true }) && !p.split(/[\\/]/).includes(".git"); }
  #tool(args: Word[]): boolean { return args.every((a) => !SHIPS.test(a.text.split("/").length > 1 ? "" : a.text) && !remote(a.text) && !/^--(?:config|plugin|require|rulesdir|global-setup)=?\//.test(a.text)); }

  #remove(args: Word[]): boolean {
    const names = args.filter((a) => !a.text.startsWith("-")), deep = args.some((a) => /^-[a-zA-Z]*[rR]|^--recursive$/.test(a.text));
    return names.length > 0 && names.every((a) => this.#writes(a) && (!deep || /^(?:dist|build|out|output|target|coverage|node_modules|\.next|\.nuxt|\.turbo|\.cache|\.parcel-cache|\.pytest_cache|\.mypy_cache|\.ruff_cache|__pycache__|tmp|temp|\.build|DerivedData)$/.test(basename(this.#path(a)!))));
  }

  #sed(args: Word[]): boolean {
    const inPlace = args.some((a) => /^(?:-[nErs]*i|--in-place)/.test(a.text));
    let rest = args.filter((a) => !a.text.startsWith("-") && a.text !== "");
    if (args.some((a) => /^(?:-f|--file|-e|--expression)/.test(a.text)) || rest.length === 0) return false;
    const script = rest[0]!;
    rest = rest.slice(1);
    if (script.dynamic || !script.text.split(";").every((s) => /^\s*(?:[0-9$,\s]*|\/[^/]*\/(?:,(?:\/[^/]*\/|\+?\d+))?)?(?:[pdq=]|s([/|#,])(?:(?!\1).)*\1(?:(?!\1).)*\1[gpI0-9]*)\s*$/.test(s))) return false;
    return !inPlace || (rest.length > 0 && rest.every((a) => this.#writes(a)));
  }

  #git(args: Word[]): boolean {
    let at = 0, cwd = this.#cwd;
    while (args[at]?.text === "-C" || args[at]?.text === "--no-pager" || args[at]?.text === "-P") {
      if (args[at]!.text === "-C") { cwd = args[at + 1] === undefined ? undefined : this.#path(args[at + 1]!); at += 2; } else at++;
    }
    const sub = args[at], rest = args.slice(at + 1), t = rest.map((a) => a.text);
    if (sub === undefined || sub.dynamic || rest.some((a) => GIT_OPTION.test(a.text))) return false;
    if (gitReads(sub.text, t)) return true;
    if (sub.text === "checkout") return cwd !== undefined && this.#inside(cwd, { self: true }) && t[0] === "-b" && t.length <= 3;
    if (!GIT_WRITES.has(sub.text) || rest.some((a) => GIT_FORCE.test(a.text)) || cwd === undefined || !this.#inside(cwd, { self: true })) return false;
    if (sub.text === "fetch") return !t.some((x) => /[:/\\]/.test(x));
    if (sub.text === "stash") return t.length === 0 || t[0] === "push" || t[0] === "-u" || t[0] === "save";
    if (sub.text === "switch") return !t.some((x) => /^(?:-C|--discard-changes|--force-create)$/.test(x));
    return true;
  }

  #gh(args: Word[]): boolean {
    return !args[0]?.dynamic && !args[1]?.dynamic && ghReads(args.map((a) => a.text));
  }

  #curl(args: Word[]): boolean {
    let urls = 0;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!, t = a.text;
      if (a.dynamic) return false;
      if (/^-[fsSLIvki#]+$/.test(t) || /^--(?:fail|silent|show-error|location|head|verbose|compressed|include|insecure)$/.test(t)) continue;
      if (/^(?:-m|--max-time|--connect-timeout|--retry|-w|--write-out)$/.test(t)) { i++; continue; }
      if (t === "-o" || t === "--output") { const to = args[++i]; if (to === undefined || (to.text !== "/dev/null" && !this.#writes(to))) return false; continue; }
      if (t.startsWith("-")) {
        // Anything may be sent to a server on this very computer.
        if (/^(?:-X|--request|-H|--header|-d|--data|--data-raw|--json)$/.test(t) && !args[i + 1]?.text.startsWith("@") && args.some((x) => LOCAL.test(x.text)) && args.every((x) => !/^https?:/.test(x.text) || LOCAL.test(x.text))) { i++; continue; }
        return false;
      }
      if (!(LOCAL.test(t) || /^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[^?#@\s]*)?$/.test(t))) return false;
      urls++;
    }
    return urls > 0;
  }

  #packages(name: string, args: Word[]): boolean {
    const t = args.map((a) => a.text);
    if (!this.#working() || t.some((x) => /^(?:-g|--global|--location|--prefix|--registry|--userconfig|-C|--dir|--cwd|--script-shell)(?:=|$)/.test(x))) return false;
    const at = args.findIndex((a) => !a.text.startsWith("-"));
    if (at === -1) return name !== "bun";
    const verb = args[at]!, rest = args.slice(at + 1);
    if (verb.dynamic) return false;
    if (PACKAGE_ADD.has(verb.text)) return !rest.some((a) => a.dynamic || remote(a.text));
    if (verb.text === "exec" || verb.text === "x" || verb.text === "dlx") return verb.text !== "dlx" && rest.length > 0 && !rest[0]!.dynamic && TOOLS.has(rest[0]!.text) && this.#tool(rest.slice(1));
    if (verb.text === "audit") return !rest.some((a) => a.text === "fix" || a.text === "--fix");
    // `yarn lint`, `pnpm typecheck`: a script by its name; `bun file.ts` runs a file.
    const script = verb.text === "run" || verb.text === "run-script" ? rest.find((a) => !a.text.startsWith("-")) : verb;
    if (script === undefined) return true;
    if (script.dynamic || SHIPS.test(script.text) || /[/\\]|\.[cm]?[jt]sx?$/.test(script.text) && script === verb) return false;
    if (verb.text === "run") return !(name === "bun" && /[/\\]|\.[cm]?[jt]sx?$/.test(script.text));
    return PACKAGE_DO.has(verb.text) || (name !== "npm" && name !== "bun" && /^[a-z][a-z0-9:_-]*$/.test(verb.text) && /^(?:test|lint|build|type|check|format|dev|start|coverage|storybook)/.test(verb.text));
  }
}
const LOCAL = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/;
/** An install source that is an address and no package's name. */
function remote(t: string): boolean { return /^(?:https?:|git[+:@]|ssh:|file:|github:|gitlab:)/i.test(t); }

/** Whether the command plainly only looks, or is the ordinary work of the session's own folders. False is no verdict: the reviewer reads it. */
export function harmlessCommand(command: string, scope: HarmlessScope): boolean {
  if (command.trim() === "" || command.length > 20_000 || /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/.test(command)) return false;
  let parts: Simple[] | undefined;
  try { parts = simpleCommands(command); } catch { return false; }
  if (parts === undefined || parts.length === 0 || parts.length > 64) return false;
  // A loop whose body moves elsewhere starts its next round there: from where is not followed.
  const heads = parts.flatMap((p) => p.words.slice(0, 2).map((w) => w.text));
  const wanders = heads.some((w) => w === "for" || w === "while" || w === "until") && heads.some((w) => w === "cd" || w === "pushd" || w === "popd");
  const judge = new Judge(wanders ? { ...scope, cwd: undefined } : scope);
  return parts.every((p) => judge.harmless(p));
}

const PROJECT_KEPT_MS = 30_000;
const projects = new Map<string, { at: number; root: string | undefined }>();
/** The git repository a folder of the person's home lies in, as the project a command there works on. None for the home itself, a hidden folder's (a tool's own
 *  checkout) or a place outside the home. */
export function projectOf(folder: string, home: string, now = Date.now()): string | undefined {
  const at = normalize(folder), rel = relative(home, at);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || rel.split(/[\\/]/).some((s) => s.startsWith("."))) return undefined;
  const kept = projects.get(at);
  if (kept !== undefined && now - kept.at < PROJECT_KEPT_MS) return kept.root;
  let root: string | undefined;
  for (let d = at; d !== home && d !== dirname(d); d = dirname(d)) if (existsSync(join(d, ".git"))) { root = d; break; }
  if (projects.size > 500) projects.clear();
  projects.set(at, { at: now, root });
  return root;
}

const real = (p: string): string => { try { return realpathSync(p); } catch { return p; } };
/** `unknown`: a program's agent on Windows doesn't say which of the two its command is for. */
export type CommandShell = "bash" | "powershell" | "unknown";

/** `harmlessCommand` on this computer: `roots` are the session's own folders (its scratch or project, the ones added to it); the temp folder and the git repository
 *  a command works in count too. */
export function harmlessHere(command: string, o: { /** The shell it is for; absent: bash. */ shell?: CommandShell | undefined; cwd: string | undefined; roots: readonly string[]; userHome: string; mossHome: string; os: Os; /** What the person's own read rules keep from bots: a place they name is the reviewer's to read, as one that keeps keys is. */ reads?: (() => PersonReadRules | undefined) | undefined; /** Default: the system's. */ temps?: readonly string[] }): boolean {
  const roots = [...new Set([...o.roots, ...(o.temps ?? [tmpdir(), "/tmp"])].flatMap((r) => [r, real(r)]))];
  // (Another environment's live folder goes by its name alone: its real path would have the engine wait for that environment, which judges what is opened there.)
  const live = (p: string): boolean => livePlaceOf(p, o.mossHome, o.os) !== undefined;
  let rules: PersonReadRules | undefined;
  try { rules = o.reads?.(); } catch { return false; }
  const ruled = (p: string): boolean => rules !== undefined && personReadDenied(p, rules, { userHome: o.userHome, os: o.os }) !== undefined;
  // (Started in such a folder, a command needn't name it.)
  if (o.cwd !== undefined && !live(o.cwd) && ruled(o.cwd)) return false;
  const secret = (p: string): boolean => !live(p) && (secretPlaceOf(p, { userHome: o.userHome, os: o.os, cwd: o.cwd ?? o.userHome }) !== undefined || ruled(p));
  const bash = (): boolean => harmlessCommand(command, {
    ...(o.cwd === undefined ? {} : { cwd: o.cwd }), roots, home: o.userHome, os: o.os,
    secret,
    runsLater: (p) => runLaterByName(p, { userHome: o.userHome, mossHome: o.mossHome, os: o.os }),
    project: (f) => projectOf(f, o.userHome),
  });
  if (o.shell === undefined || o.shell === "bash") return bash();
  if (o.cwd === undefined || o.os !== "windows" || namesNetworkPath(command)) return false;
  const powershell = harmlessPowerShell(command, {
    cwd: o.cwd, home: o.userHome, secret,
    // (A rule for a name, wherever a file by it lies, may hold anywhere below.)
    holds: (p) => live(p) || rules?.held.some((h) => h.pattern) === true || secretPlacesUnder(p, { userHome: o.userHome, os: o.os, cwd: p }) || personReadDeniedForGrant(p, rules, { userHome: o.userHome, os: o.os }) !== undefined,
  });
  // Where the shell isn't said, both must know it, and it must mean the same in the Command Prompt.
  return powershell && (o.shell === "powershell" || (!/['^%]/.test(command) && bash()));
}
