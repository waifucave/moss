import { actorField, targetLevel } from "./session-level";
// The core's tool layer for the folder tree (spec §9.1 [D]: `Read`, `Write`, `Edit`, `Glob` and `Grep` work on any
// path in the tree, each run on the computer that holds the files; `Bash` runs on the computer that holds its working
// folder; the owner's item 89: builds and git run where the files are). The runtime (lane A) hands a tool call whose
// path is a tree path (`home/<Computer>/…`, `bots/<bot>/…`) to `TreeTools.run`; this computer's own paths outside the
// tree stay with the runtime's own tools.
//
// * File tools go through the Tree, as the session: the holder fences them, and a peer's change is judged there.
// * Bash goes to the holder of its folder: here, to this computer's executor; elsewhere, as `tool.run` over the link,
//   with its output streaming back as `tool_output`. A leading `cd <folder> &&` picks the folder (`cd home/Desktop1/
//   project1 && git status` runs git on Desktop1).
// * A plain `mv A B` or `cp -r A B` whose ends are on different computers (no shell sees both: nothing is mounted)
//   takes the tree's direct path instead (the owner's item 89): the files go holder to holder.
// * A computer that is off answers `computer_offline` at once.
import { createHash } from "node:crypto";
import { fenceParam, type ActFence } from "./fencing";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { HereJudge } from "./here-judge";
import { secretReadPlaces } from "../contracts/fence";
import { pathWithin } from "../fence/fold";
import { backgroundTimeoutMs } from "../fence/command-timeout";
import { LINK_FEATURE_KEPT_COMMANDS, TOOL_INPUT_MAX_BYTES, type Caller, type Level, type SessionKind, type SignedCardAnswer, type TreePatchChange, type TreeWas } from "@waifucave/moss-protocol";
import { TOOL_INPUT_CLOSED } from "./tool-input";
import { strictestLevel } from "../contracts/approval-broker";
import { ContractError, isContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import { splitTreePath, type TreeData } from "../contracts/tree";
import { changedSinceRead, notText, strictText, type LocalHolder } from "./holder";
import { editNotebook } from "./notebook";
import { askedParam, type AskedOf, offlineAs } from "./remote";
import { incompleteCdMessage, movesFolder, parseLeadingCd, withWorkdir } from "./leading-cd";
import { runKey, type ToolExecutor } from "./service";
import { bytesText } from "../computers/copy-room";
import { withAnswer, type AnswerAsker, type CardNotice } from "./judge";
import type { TurnOrigin } from "@waifucave/moss-protocol";
import type { CoreTree, TreeDirectory } from "./tree";
import { blocking } from "../loop-watch";

/** The tools this layer runs on tree paths. */
export const TREE_TOOLS = ["Read", "Write", "Edit", "NotebookEdit", "Glob", "Grep", "Bash"] as const;
export type TreeToolName = (typeof TREE_TOOLS)[number];

/** Whom a call is for and how it reaches the holder. */
export interface TreeToolContext {
  session: string;
  sessionKind: SessionKind;
  bot?: string;
  callId: string;
  /** The session's working folder, a tree path, for relative paths and Bash. */
  cwd?: string;
  /** The level the calling computer judged the call at, the stricter of the computers it touches (§9.1); the tree's
   *  directory gives it when left out. */
  level?: Level;
  /** The user's signed answer bound to this call, where the holder's level asks (review N2). */
  answer?: SignedCardAnswer;
  /** Run after the user answered a holder's card, before the call goes again with the answer; it throws to stop it. */
  afterAnswer?: () => Promise<void>;
  /** Told when a holder's card for this call goes up and comes down on this computer (`tree/judge.ts` `CardNotice`): the state and the computer whose card it is, nothing else. */
  cardNotice?: CardNotice;
  /** The lease epoch the call was made under (§6.4). */
  epoch?: number;
  /** What started the session's turn, for a card shown here when another computer needs the user's answer; left
   *  out, the card is taken as unattended (it expires). */
  origin?: TurnOrigin;
  signal?: AbortSignal;
  /** A running Bash call's output, as it comes, in arrival order. THIS SINK IS WHERE THE OUTPUT LIVES: the carrier keeps no
   *  copy of what it hands over (the consumer writes it to the session's task output file); the call's result carries only
   *  what the holder's own capped copy holds. */
  onOutput?(chunk: string, stream: "stdout" | "stderr", next?: number): void;
  /** Bash on another computer: keep the command's stdin open for `input` (`tool.run`'s `stdin: true`). An older holder
   *  ignores it, and its `tool.input` is then answered with the one-line update message. */
  stdin?: boolean;
  /** Bash on another computer: no default timeout (`tool.run`'s `background: true`); it runs until it ends, is cancelled,
   *  its session ends, or the link drops; where that computer keeps such commands (`LINK_FEATURE_KEPT_COMMANDS`) a lost link doesn't end
   *  it, and the call goes on until it hears the end (`TreeTools.follow`). An older holder runs it under its default timeout, and when that ends it the
   *  result says so (`TIMED_OUT_OLDER_HOLDER`). */
  background?: boolean;
  /** In-process only: this computer's own bot check for the call (`here-judge.ts`, the driver's). Without it nothing
   *  of a session's call touches this computer's files. */
  here?: HereJudge;
  /** Bash in an attached session (`route.ts`, `ShellMode`): `cwd` is the attached computer's folder and the command is its
   *  own text, whatever it starts with: no leading `cd` picks a computer or folder, and no `cp` or `mv` in it is a direct
   *  transfer (`transferFiles` is the way). */
  attached?: true;
}

export interface TreeToolResult {
  output: unknown;
  isError: boolean;
  /** Where it ran. */
  computer: string;
  /** Bash only: the working folder after the call, when a leading `cd` moved it. */
  cwd?: string;
  /** Bash only: the command itself changed folder after it started (a `cd` of its own after the leading one), so `cwd`,
   *  the folder it started in, is not where its shell ended. Only `cwd` is kept for the next command. */
  movedInside?: true;
}

export interface TreeToolsOptions {
  tree: CoreTree;
  directory: TreeDirectory;
  transport: LinkTransport;
  /** The device of a computer, to reach it over the link. */
  deviceOf(computer: string): string | undefined;
  /** Bash on this computer: its holder (for the folder) and its executor (lanes A and C). */
  local?: { holder: LocalHolder; executor: ToolExecutor };
  /** Shows the user the holder's card when its level needs their answer, and gives back the signed answer (R1). */
  /** This computer's fencing token, on every call it asks of another (`fencing.ts`). */
  /** What a session's running turn was asked, for the reviewer of the environment a call goes to. */
  asked?: AskedOf;
  fence?: ActFence;
  ask?: AnswerAsker;
  /** Tests shorten how long a kept command's environment may be away (`FOLLOW_AWAY_MS`). */
  followAwayMs?: number;
}

/** What a caller says when the other computer's MOSS is too old to open a path outside its home (`disk/<Computer>/…`). */
export const OLDER_HOLDER_DISK = (computer: string): string => `${computer} needs a newer MOSS to open files outside its home: update MOSS on ${computer}, or read it with a command in your shell, which runs on ${computer}.`;

/** Whether a Bash call's folder (its `cd`, its `workdir` or the start folder) is a `disk/<Computer>/…` one. */
function bashRunsInDisk(tool: string, i: Record<string, unknown>, cwd: string | undefined): boolean {
  if (tool !== "Bash" || typeof i.command !== "string") return false;
  try { return bashTarget(i.command, cwd).cwd.startsWith("disk/"); } catch { return false; }
}

/** What an older holder's link service says when the path's shape isn't one it knows: its parameter check naming the call and the old
 *  pattern (`home` and `bots` only). Nothing a current holder or this computer's own checks say matches it. */
const OLD_HOLDER_PATH_REFUSAL = /^(tree|tool)\.\w+: .*\(home\|bots\)/;

/** What a caller says when an older holder's default timeout ended a command that asked to run in the background. */
export const TIMED_OUT_OLDER_HOLDER = "this command was ended by the other environment's default time limit: its MOSS is older and runs a background command under it";

/** What a kept background command ends with when its environment has it no more, or never came back (`TreeTools.follow`). */
export const lostForGood = (computer: string): string => `${computer} was away and no longer has this command: MOSS was started again there, or the command was stopped. How it ended can't be said`;
export const neverBack = (computer: string, hours: number): string => `${computer} has been out of reach for ${hours} hour${hours === 1 ? "" : "s"}. The command may still run there; how it ended can't be said`;
/** The lines a command's end reads when its link was lost under it, for whoever words that end (`exec-tools`). */
export const LOST_COMMAND = /was lost; its command was stopped there$|how it ended can't be said$/i;

/** How long a kept command's environment may be out of reach before its end is given up. */
export const FOLLOW_AWAY_MS = 12 * 3_600_000;
/** One `tool.follow`'s time: more than its holder waits for news. */
const FOLLOW_ANSWER_MS = 45_000;
/** The waits between tries to reach it: the link coming back ends one early. */
const FOLLOW_RETRY_MS = 1_000, FOLLOW_RETRY_MAX_MS = 60_000;
/** How often a holder is asked again for a command it doesn't know: it may still be judging it. */
const FOLLOW_UNKNOWN_TRIES = 3;

/** A kept command to read on in (`TreeTools.follow`): `next`, the first piece of its output that hasn't come. */
export interface FollowedCommand {
  session: string;
  callId: string;
  device: string;
  /** What that environment was called when the command began. */
  computer: string;
  next: number;
  onOutput(chunk: string, stream: "stdout" | "stderr", next: number): void;
  signal?: AbortSignal;
}

/** A call's files (`TreeTools.files`): the tree's own file calls, bound to the call's options. Every method may throw a `ContractError`. */
export interface TreeFiles {
  /** The computer a tree path is on. */
  computerOf(path: string): string;
  stat(path: string): Promise<import("@waifucave/moss-protocol").FileStat | null>;
  /** `stat` without following a link at the end of the path. */
  statNoFollow(path: string): Promise<import("@waifucave/moss-protocol").FileStat | null>;
  /** The whole file as UTF-8 text, a leading byte-order mark kept as U+FEFF; a file that is not text is refused. */
  readText(path: string): Promise<string>;
  /** The whole file replaced (made, with its folders, when missing). */
  writeText(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** All of a patch's files together, or none (`CoreTree.patch`); a set without it takes them one by one. */
  patch?(changes: readonly TreePatchChange[]): Promise<{ already: boolean }>;
}

/** A call running on another computer, for `TreeTools.input`. */
interface RemoteCall {
  link: Awaited<ReturnType<LinkTransport["connect"]>>;
  computer: string;
  /** Pieces of one call's input go out one after another, in the order they were asked. */
  chain: Promise<void>;
}

const READ_LIMIT = 2000;
const LINE_MAX = 2000;
/** The most characters one Read shows, under the 100,000 a tool's answer carries (driver.ts `TREE_ANSWER_MAX`), so the
 *  line that says the read was cut is never cut itself. */
const READ_CHARS_MAX = 99_000;
/** The most one write to another computer carries: one link message (`links/frames.ts` MAX_FRAME, 16 MiB) less room for
 *  the call around the text (its path, session, level and a signed answer are well under 64 KiB). */
export const REMOTE_WRITE_MAX = 16 * 1024 * 1024 - 64 * 1024;
/** One part of a picture's or a PDF's bytes fetched for Read: its base64 (a third larger) well inside one link message. */
export const FETCH_PART = 8 * 1024 * 1024;
/** The largest file a Read decodes here from its bytes (their base64, a third larger, inside one link message). */
export const READ_BYTES_DECODED_HERE = 12 * 1024 * 1024;

/** Bytes as the runtime's Read decodes them (UTF-8, a byte that isn't shown as U+FFFD, a BOM kept), and in the same
 *  pass how many U+FFFD stand for bytes that weren't UTF-8 (the file's own U+FFFD, EF BF BD, not counted). */
export function decodeCounting(raw: Uint8Array): { text: string; replaced: number } {
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(raw);
  let shown = 0;
  for (let k = 0; k < text.length; k++) if (text.charCodeAt(k) === 0xfffd) shown++;
  if (shown === 0) return { text, replaced: 0 };
  let own = 0;
  for (let k = 0; k + 2 < raw.length; k++) if (raw[k] === 0xef && raw[k + 1] === 0xbf && raw[k + 2] === 0xbd) own++;
  return { text, replaced: Math.max(0, shown - own) };
}

/** Whether a tool call's path is a tree path, which this layer runs. */
export function isTreePath(path: unknown): path is string {
  return typeof path === "string" && splitTreePath(path) !== null;
}

/** A path as the call gave it, against the session's folder: a tree path stays, a relative one joins `cwd`. */
export function treePathFor(path: string, cwd?: string): string {
  if (splitTreePath(path)) return path.replace(/\/+$/, "");
  if (cwd === undefined || path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path)) throw new ContractError("invalid", `${path} isn't in the folder tree`);
  const out = cwd.replace(/\/+$/, "").split("/");
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length <= 2) throw new ContractError("invalid", `${path} leads out of ${cwd}`);
      out.pop();
    } else out.push(seg);
  }
  const joined = out.join("/");
  if (!splitTreePath(joined)) throw new ContractError("invalid", `${path} isn't in the folder tree`);
  return joined;
}

/** A Bash command's folder: a leading `cd <folder>` followed by `&&`, `;` or a new line moves it, and the rest runs there.
 *  The leading `cd` is read by `parseLeadingCd`, the same reading the router chose the computer by (`route.ts`).
 *  (`bashPlan` also says whether the command began with one: that folder is the command's own, to be checked before
 *  anything runs.) */
export function bashTarget(command: string, cwd: string | undefined): { cwd: string; command: string | null } {
  const { cwd: folder, command: rest } = bashPlan(command, cwd);
  return { cwd: folder, command: rest };
}

/** The shell a Bash call names for the computer it runs on: its own `shell` ("powershell" on a Windows environment; the holder
 *  refuses it elsewhere). With none, an attached session's command on a Windows environment runs in Windows PowerShell, as its attach
 *  answer says (MOSS installs no Git Bash, and `shell: "bash"` asks for it by name); a by-folder command, and one on a Mac or Linux
 *  environment, names none and runs in that holder's own default. */
export function callShell(named: unknown, attached: boolean, os: string | undefined): "bash" | "powershell" | undefined {
  if (named === "bash" || named === "powershell") return named;
  return attached && os === "windows" ? "powershell" : undefined;
}

/** An attached session's Bash: the attached computer's folder, the command as written. */
function attachedPlan(command: string, cwd: string | undefined): { cwd: string; command: string | null; leadingCd: boolean } {
  if (cwd === undefined) throw new ContractError("invalid", "Bash on the folder tree needs a working folder");
  return { cwd, command, leadingCd: false };
}

function bashPlan(command: string, cwd: string | undefined): { cwd: string; command: string | null; leadingCd: boolean } {
  const m = parseLeadingCd(command);
  if (m === null) {
    if (cwd === undefined) throw new ContractError("invalid", "Bash on the folder tree needs a working folder");
    return { cwd, command, leadingCd: false };
  }
  if (m.incomplete) throw new ContractError("invalid", incompleteCdMessage(command));
  return { cwd: treePathFor(m.folder, cwd), command: m.rest ? m.rest : null, leadingCd: true };
}

/** A `cp` or `mv` between tree paths, as one simple command: its flags and its paths. */
export interface Transfer {
  move: boolean;
  recursive: boolean;
  /** `-f`: an existing file at the destination is replaced. */
  force: boolean;
  /** `-n` (and `-i`, which nobody is there to answer): an existing file at the destination is left as it is. */
  noClobber: boolean;
  /** `-v`: each file said as it goes. */
  verbose: boolean;
  /** The flags as given, all of them ones it takes (for the same command on this computer's real paths). */
  flags: string;
  /** The sources as tree paths; `glob`: the last part has `*`, `?` or `[…]`, expanded on the computer that holds it. */
  sources: { path: string; glob: boolean }[];
  to: string;
}

/** The flags a transfer between computers takes, each with what it does there. */
const TRANSFER_FLAGS = new Set(["r", "R", "a", "f", "p", "n", "i", "v"]);

/** A command as words, when it is ONE simple command: quoted words ('…', or "…" without $, ` or \) kept whole, and
 *  whether each unquoted word has glob characters. A trailing `# comment` is not part of the words. Undefined when it
 *  has anything a shell would read as more than a list of words (a pipe, a redirect, `;`, `&`, a subshell, a
 *  substitution, a backslash). */
export function simpleWords(command: string): { text: string; quoted: boolean }[] | undefined {
  const words: { text: string; quoted: boolean }[] = [];
  const re = /\s*(?:"([^"$`\\]*)"|'([^']*)'|([^\s"';&|<>()`\\]+))(?=\s|$)/y;
  let at = 0;
  const rest = command.trimEnd();
  // A newline (or any control character but a tab) ends a shell command: never one simple command, even inside quotes
  // (the review's should-fix 5: `cp a b⏎rm -rf c` is two commands, not one cp with three sources).
  if (/[\u0000-\u0008\u000a-\u001f\u007f\u2028\u2029]/.test(rest)) return undefined;
  while (at < rest.length && /\s/.test(rest[at]!)) at++;
  while (at < rest.length) {
    // An unquoted `#` at the start of a word begins a comment: it and the rest of the line are not words of the command.
    if (rest[at] === "#") break;
    re.lastIndex = at;
    const m = re.exec(rest);
    if (m === null) return undefined;
    words.push(m[3] !== undefined ? { text: m[3], quoted: false } : { text: m[1] ?? m[2]!, quoted: true });
    at = re.lastIndex;
    while (at < rest.length && /\s/.test(rest[at]!)) at++;
  }
  return words;
}

/** A `cp` or `mv` naming the tree, as one simple command: what it moves, or why it can't go between computers (a flag
 *  it doesn't take, `~` or `$`, too few paths), or null when it isn't one (another command, a shell construct, no
 *  tree path in it: then it runs as any command does). Relative paths are `cwd`'s. */
export function transferParse(command: string, cwd: string): Transfer | { refused: string } | null {
  const words = simpleWords(command);
  if (words === undefined || words.length === 0 || words[0]!.quoted || (words[0]!.text !== "cp" && words[0]!.text !== "mv")) return null;
  const verb = words[0]!.text;
  const flags = new Set<string>();
  const operands: { text: string; quoted: boolean }[] = [];
  let ended = false;
  for (const w of words.slice(1)) {
    if (!ended && !w.quoted && w.text === "--") ended = true;
    else if (!ended && !w.quoted && w.text.startsWith("-") && w.text.length > 1) for (const f of w.text.slice(1)) flags.add(f);
    else operands.push(w);
  }
  const tree = (t: string) => { try { treePathFor(t, cwd); return true; } catch { return false; } };
  // Only a command whose every path is a tree path is a transfer (as before: an end written otherwise, `..` in it, a
  // path of this computer's own, is the shell's); `~` and `$` are refused by name below, as no tree path has them.
  const plain = (o: { text: string; quoted: boolean }) => !o.quoted && (o.text.startsWith("~") || o.text.includes("$") || /[{}]/.test(o.text));
  if (operands.length === 0 || !operands.some((o) => !plain(o) && tree(o.text.replace(/[*?[].*$/, "x")))) return null;
  if (!operands.every((o) => plain(o) || tree(o.text.replace(/[*?[].*$/, "x")))) return null;
  const unknown = [...flags].filter((f) => !TRANSFER_FLAGS.has(f));
  if (unknown.length > 0) return { refused: `${verb} between environments takes -r, -a, -f, -p, -n, -i and -v; not ${unknown.map((f) => `-${f}`).join(", ")}` };
  if (verb === "mv" && ["r", "R", "a"].some((f) => flags.has(f))) return { refused: "mv takes no -r: it moves a folder as it is" };
  for (const o of operands) {
    if (!o.quoted && o.text.startsWith("~")) return { refused: `${verb} between environments doesn't expand ~: write the path out (home/<Environment>/…)` };
    if (!o.quoted && o.text.includes("$")) return { refused: `${verb} between environments doesn't expand $ variables: write the path out` };
    if (!o.quoted && /[{}]/.test(o.text)) return { refused: `${verb} between environments doesn't expand {…}: name each path` };
  }
  if (operands.length < 2) return { refused: `${verb}: a source and a destination, as tree paths (home/<Environment>/…)` };
  const to = operands.at(-1)!;
  if (!to.quoted && /[*?[]/.test(to.text)) return { refused: `${verb}: the destination can't be a pattern` };
  try {
    const sources = operands.slice(0, -1).map((o) => {
      const glob = !o.quoted && /[*?[]/.test(o.text);
      if (glob && /[*?[]/.test(o.text.slice(0, o.text.lastIndexOf("/") + 1))) throw new ContractError("invalid", "only the last part of a source may be a pattern");
      const slash = o.text.lastIndexOf("/");
      return { path: glob ? `${treePathFor(slash < 0 ? "." : o.text.slice(0, slash), cwd)}/${o.text.slice(slash + 1)}` : treePathFor(o.text, cwd), glob };
    });
    return {
      move: verb === "mv", recursive: ["r", "R", "a"].some((f) => flags.has(f)), force: flags.has("f"),
      noClobber: flags.has("n") || flags.has("i"), verbose: flags.has("v"), flags: [...flags].join(""), sources, to: treePathFor(to.text, cwd),
    };
  } catch (e) {
    return { refused: `${verb} between environments: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** A plain `mv A B` or `cp [-r] A B` between tree paths (`transferParse` with one source and no pattern). */
export function transferCommand(command: string, cwd: string): { move: boolean; recursive: boolean; from: string; to: string } | null {
  const t = transferParse(command, cwd);
  if (t === null || "refused" in t || t.sources.length !== 1 || t.sources[0]!.glob) return null;
  return { move: t.move, recursive: t.recursive, from: t.sources[0]!.path, to: t.to };
}

/** The most files one pattern in a cp or mv between computers brings. */
export const TRANSFER_GLOB_MAX = 1000;

export class TreeTools {
  readonly #o: TreeToolsOptions;
  /** Output listeners for remote calls, by `runKey(device, session, callId)`. */
  readonly #outputs = new Map<string, (chunk: string, stream: "stdout" | "stderr", n?: number) => void>();
  readonly #offOutput: Unsubscribe;
  /** Calls running on another computer, by session and call id. */
  readonly #calls = new Map<string, RemoteCall>();

  constructor(opts: TreeToolsOptions) {
    this.#o = opts;
    this.#offOutput = opts.transport.onNotify("tool_output", (params, from) => {
      const p = params as { session?: string; callId?: string; chunk?: string; stream?: "stdout" | "stderr"; n?: number };
      if (typeof p.session !== "string" || typeof p.callId !== "string" || typeof p.chunk !== "string") return;
      this.#outputs.get(runKey(from, p.session, p.callId))?.(p.chunk, p.stream === "stderr" ? "stderr" : "stdout", p.n);
    });
  }

  close(): void {
    this.#closed = true;
    this.#offOutput();
    for (const wake of [...this.#wakes]) wake();
  }

  #closed = false;
  readonly #wakes = new Set<() => void>();

  /** Until the link to `device` comes up, `ms` pass, or `signal` aborts. */
  #untilBack(device: string, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((done) => {
      let off: Unsubscribe | undefined;
      const fin = () => { clearTimeout(timer); off?.(); this.#wakes.delete(fin); signal?.removeEventListener("abort", fin); done(); };
      const timer = setTimeout(fin, ms);
      (timer as { unref?: () => void }).unref?.();
      this.#wakes.add(fin);
      signal?.addEventListener("abort", fin, { once: true });
      off = this.#o.transport.watch((v) => { if (v.peer === device && v.up) fin(); });
      if (signal?.aborted) fin();
    });
  }

  /** Stops a command on `device`, once that can be reached. True when it was told now. */
  async #cancel(device: string, session: string, callId: string): Promise<boolean> {
    const tell = async () => { await (await this.#o.transport.connect(device)).request("tool.cancel", { session, callId, ...fenceParam(this.#o.fence) }, { timeoutMs: FOLLOW_ANSWER_MS }); };
    try { await tell(); return true; } catch { /* later */ }
    void (async () => {
      const until = Date.now() + (this.#o.followAwayMs ?? FOLLOW_AWAY_MS);
      while (!this.#closed && Date.now() < until) {
        await this.#untilBack(device, FOLLOW_RETRY_MAX_MS);
        if (this.#closed) return;
        try { return await tell(); } catch (e) { if (e instanceof ContractError && e.code === "refused") return; }
      }
    })();
    return false;
  }

  /** Reads on in a command that `device` keeps (`kept-commands.ts`), until it ends: through lost links, for as long as that environment is away no
   *  longer than `FOLLOW_AWAY_MS`. Aborted, it is stopped there, at once or when the link is back. Rejects when how it ended can't be known. */
  async follow(c: FollowedCommand): Promise<{ output: unknown; isError: boolean }> {
    const awayMs = this.#o.followAwayMs ?? FOLLOW_AWAY_MS;
    const name = () => this.#o.directory.byDevice?.(c.device)?.name ?? c.computer;
    const stoppedLater = () => ({ output: { stdout: "", stderr: "", code: null, aborted: true, note: `${name()} is out of reach now: the command is stopped there as soon as it is back` }, isError: true });
    let next = c.next, last = Date.now(), wait = FOLLOW_RETRY_MS, unknown = 0, stopped = false;
    for (;;) {
      if (this.#closed) throw new ContractError("closed", "MOSS is stopping");
      if (c.signal?.aborted && !stopped) {
        stopped = true;
        if (!(await this.#cancel(c.device, c.session, c.callId))) return stoppedLater();
      }
      try {
        const link = await this.#o.transport.connect(c.device);
        // Its MOSS was put back to one that keeps no command.
        if (link.view().features?.includes(LINK_FEATURE_KEPT_COMMANDS) !== true) throw new ContractError("computer_offline", lostForGood(name()), { computer: name(), lost: true });
        const call = this.#calls.get(`${c.session}\0${c.callId}`);
        if (call !== undefined) call.link = link;
        const asked = link.request<{ known: boolean; pieces?: { chunk: string; stream: "stdout" | "stderr" }[]; next?: number; dropped?: number; end?: { output: unknown; isError: boolean } }>(
          "tool.follow", { session: c.session, callId: c.callId, next, ...fenceParam(this.#o.fence) }, { priority: "control", timeoutMs: FOLLOW_ANSWER_MS });
        // A stop doesn't wait for news of the command: the next round tells it, and reads its end.
        const r = await Promise.race([asked, ...(c.signal === undefined || stopped ? [] : [aborted(c.signal)])]);
        if (r === undefined) { void asked.catch(() => {}); continue; }
        last = Date.now();
        wait = FOLLOW_RETRY_MS;
        if (!r.known) {
          if (stopped) return { output: { stdout: "", stderr: "", code: null, aborted: true }, isError: true };
          if (++unknown >= FOLLOW_UNKNOWN_TRIES) throw new ContractError("computer_offline", lostForGood(name()), { computer: name(), lost: true });
          await new Promise<void>((done) => setTimeout(done, wait));
          continue;
        }
        if (r.dropped !== undefined) c.onOutput(`\n[MOSS: ${r.dropped} characters printed while the link was lost were not kept]\n`, "stderr", next);
        const from = (r.next ?? next) - (r.pieces?.length ?? 0);
        r.pieces?.forEach((p, i) => c.onOutput(p.chunk, p.stream, from + i + 1));
        next = r.next ?? next;
        if (r.end !== undefined) return r.end;
      } catch (e) {
        // A caller that isn't one of the person's any more, or a holder that takes no such call: nothing to wait for.
        if (!(e instanceof ContractError) || (e.detail as { lost?: unknown } | undefined)?.lost === true || e.code === "refused" || e.code === "invalid" || e.code === "closed" && this.#closed) throw e;
        if (stopped) {
          void this.#cancel(c.device, c.session, c.callId);
          return stoppedLater();
        }
        if (Date.now() - last >= awayMs) throw new ContractError("computer_offline", neverBack(name(), Math.max(1, Math.round(awayMs / 3_600_000))), { computer: name(), lost: true });
        await this.#untilBack(c.device, Math.min(wait, Math.max(1, last + awayMs - Date.now())), c.signal);
        wait = Math.min(wait * 2, FOLLOW_RETRY_MAX_MS);
      }
    }
  }

  /** Gives a command still running on another computer (started with `stdin: true`) input, in order, in pieces of at most
   *  `TOOL_INPUT_MAX_BYTES`; `eof` closes its stdin after them. Refused in one line when no such call is running here, and
   *  when the other computer's MOSS is too old to take input. */
  async input(session: string, callId: string, data: Uint8Array | string, eof = false): Promise<void> {
    const call = this.#calls.get(`${session}\0${callId}`);
    if (call === undefined) throw new ContractError("refused", TOOL_INPUT_CLOSED);
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    const pieces: Uint8Array[] = [];
    for (let at = 0; at < bytes.length; at += TOOL_INPUT_MAX_BYTES) pieces.push(bytes.subarray(at, at + TOOL_INPUT_MAX_BYTES));
    if (pieces.length === 0 && eof) pieces.push(new Uint8Array(0));
    const send = async () => {
      for (let i = 0; i < pieces.length; i++) {
        try {
          await call.link.request("tool.input", { session, callId, data: Buffer.from(pieces[i]!).toString("base64"), ...(eof && i === pieces.length - 1 ? { eof: true } : {}), ...fenceParam(this.#o.fence) }, { priority: "control" });
        } catch (e) {
          if (e instanceof ContractError && e.code === "not_found" && e.message.includes("`tool.input`")) {
            throw new ContractError("not_installed", `${call.computer}'s MOSS needs an update for input to a running command`, { computer: call.computer });
          }
          throw offlineAs(call.computer, e);
        }
      }
    };
    const mine = call.chain.then(send);
    call.chain = mine.catch(() => {});
    return mine;
  }

  /** Whether this layer runs the call: a tree tool whose path (or, for Bash, folder) is in the tree. */
  owns(tool: string, input: unknown, cwd?: string): boolean {
    if (!(TREE_TOOLS as readonly string[]).includes(tool)) return false;
    const i = (input ?? {}) as Record<string, unknown>;
    const path = i.file_path ?? i.notebook_path ?? i.path ?? (tool === "Bash" ? undefined : cwd);
    if (tool === "Bash") {
      try {
        return isTreePath(bashTarget(String(i.command ?? ""), cwd).cwd);
      } catch {
        return false;
      }
    }
    return isTreePath(path) || (typeof path === "string" && cwd !== undefined && isTreePath(cwd) && !path.startsWith("/"));
  }

  /** The call options every tree call of `ctx` carries (as, level, the signed answer, origin, signal, `afterAnswer`, `here`). */
  #callOpts(ctx: TreeToolContext) {
    const as: Caller = { kind: "session", sessionId: ctx.session, sessionKind: ctx.sessionKind, ...(ctx.bot === undefined ? {} : { bot: ctx.bot }) };
    const opts = {
      as, ...(ctx.level === undefined ? {} : { level: ctx.level }), ...(ctx.answer === undefined ? {} : { answer: ctx.answer }),
      // In-process only (the card askUser raises on this computer for a holder's ask, and what runs after its answer).
      ...(ctx.origin === undefined ? {} : { origin: ctx.origin }), ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      ...(ctx.afterAnswer === undefined ? {} : { afterAnswer: ctx.afterAnswer }), ...(ctx.cardNotice === undefined ? {} : { cardNotice: ctx.cardNotice }),
      // In-process only: this computer's judgement for what the call does on this disk (never sent to a holder elsewhere).
      ...(ctx.here === undefined ? {} : { here: ctx.here }),
    };
    return { as, opts };
  }

  /** The files of one call, for a tool that changes several (`apply_patch`, `exec-tools/patch-io.ts`): the same tree calls and
   *  the same options a `Read`, `Write` or `Edit` of that call makes, so the holder's own fence, level and cards apply. A file
   *  is read as strict UTF-8 text with its byte-order mark kept (`editableText`), and written whole (the holder makes the
   *  folders above it). Nothing is judged here. */
  files(ctx: TreeToolContext): TreeFiles {
    const { opts } = this.#callOpts(ctx);
    const tree = this.#o.tree;
    return {
      computerOf: (path) => tree.computersFor([path])[0]!,
      stat: (path) => tree.stat(path, opts),
      statNoFollow: (path) => tree.stat(path, { ...opts, noFollow: true }),
      readText: async (path) => editableText(await tree.readPart(path, { ...opts, encoding: "base64" }), path),
      writeText: async (path, body) => {
        this.#fitsOneMessage(path, body);
        await tree.write(path, { encoding: "utf8", text: body }, opts);
      },
      remove: (path) => tree.remove(path, opts),
      patch: (changes) => tree.patch(changes, opts),
    };
  }

  /** A file read, changed and written back whole (an Edit's, a NotebookEdit's): `change` gives its new text, or throws. */
  async #rewrite(path: string, opts: NonNullable<Parameters<CoreTree["write"]>[2]>, change: (before: string) => { after: string; said: string }): Promise<string> {
    const tree = this.#o.tree;
    // The bytes, checked strictly here: an edit never rewrites bytes it couldn't decode (a NUL, or not UTF-8), and a
    // leading BOM is kept as U+FEFF, so the write puts it back.
    const raw = await tree.readPart(path, { ...opts, encoding: "base64" });
    const { after, said } = change(editableText(raw, path));
    // A read, then a separate write (lane XC's review), with a card for the person maybe in between: the holder looks again right at the write
    // (`was`), and what changed meanwhile refuses the edit rather than being lost. One whose MOSS is from before that writes without a look, so
    // the file is read once more here first; what changes there while its card waits is then still written over.
    if (base64Of(await tree.readPart(path, { ...opts, encoding: "base64" })) !== base64Of(raw)) {
      throw changedSinceRead(path);
    }
    this.#fitsOneMessage(path, after);
    await tree.write(path, { encoding: "utf8", text: after }, { ...opts, was: { sha256: createHash("sha256").update(Buffer.from(base64Of(raw), "base64")).digest("hex") } });
    return said;
  }

  async run(tool: string, input: unknown, ctx: TreeToolContext): Promise<TreeToolResult> {
    const i = (input ?? {}) as Record<string, unknown>;
    const { as, opts } = this.#callOpts(ctx);
    const tree = this.#o.tree;
    const where = (p: string) => tree.computersFor([p])[0]!;
    try {
      switch (tool as TreeToolName) {
        case "Read": {
          const path = treePathFor(str(i.file_path, "file_path"), ctx.cwd);
          // A picture or a PDF: the runtime's own Read shows these from this computer's disk (an image as an image, a PDF
          // as its note), by the file's extension; that code isn't reachable for another computer's bytes yet, so the
          // bot is told how to bring the file here, where Read shows it as it shows its own.
          const kind = shownLocallyAs(path);
          if (kind !== undefined) {
            const st = await tree.stat(path, opts);
            if (!st) throw new ContractError("not_found", `${path} doesn't exist`);
            const self = this.#o.directory.self();
            throw new ContractError("invalid", `${path} is ${kind} (${st.size} bytes) on ${where(path)}; Read shows ${kind === "a PDF" ? "a PDF" : "a picture"} only from this environment's own disk for now. Copy it here with Bash: cp ${path} home/${self}/… and Read the copy.`, { reason: "shown_locally", bytes: st.size });
          }
          // Not text (a NUL byte): said with the way that does copy it.
          const notTextHere = (e: unknown): never => {
            if (isContractError(e) && /is not a text file \(\d+ bytes\)$/.test(e.message)) {
              throw new ContractError("invalid", `${e.message}. To copy it to another environment, use Bash: cp ${path} home/<Environment>/…`, e.detail);
            }
            throw e;
          };
          // One read of the file. Up to `READ_BYTES_DECODED_HERE` its bytes come and are decoded here, as the holder and
          // the runtime's own Read decode (Node's utf8, a BOM kept), counting in that one decode the bytes shown as U+FFFD
          // (the review's nit: no second read). A bigger file comes as the holder's text, and the count is the text's own
          // (an upper bound: the file's own U+FFFD counted too).
          const st = await tree.stat(path, opts);
          let body: string;
          let raw: Buffer | undefined;
          if (st && st.type === "file" && st.size <= READ_BYTES_DECODED_HERE) {
            raw = Buffer.from(base64Of(await tree.readPart(path, { ...opts, encoding: "base64" })), "base64");
            body = decodeCounting(raw).text;
          } else {
            body = text(await tree.readPart(path, { ...opts, encoding: "utf8" }).catch(notTextHere));
          }
          const shown = numbered(body, path, num(i.offset), num(i.limit));
          if (shown.isError) return { output: shown.text, isError: true, computer: where(path) };
          // As the runtime's own Read (agent SDK 0.0.93) judges a file of this computer's: on the bytes of the lines
          // shown, a NUL byte refuses the file in its words; bytes not valid UTF-8 are shown decoded leniently, and one
          // closing line in its words counts them (only within the text shown).
          let unshown = 0;
          if (raw !== undefined) {
            const [from, to] = lineByteRange(raw, shown.start - 1, shown.end);
            if (raw.subarray(from, to).includes(0)) notTextHere(notText(path, raw.length));
            unshown = invalidBytesShown(raw, from, shown.start - 1, shown.end, body.split("\n"));
          } else {
            // The holder's text (a file past what one message carries as bytes): the shown text's own U+FFFD, an upper bound.
            for (const ch of shown.text) if (ch === "\uFFFD") unshown++;
          }
          const note = unshown > 0 ? `\n[${unshown} byte${unshown === 1 ? "" : "s"} of ${path.slice(path.lastIndexOf("/") + 1)} could not be shown as text]` : "";
          return { output: shown.text + note, isError: false, computer: where(path) };
        }
        case "Write": {
          const path = treePathFor(str(i.file_path, "file_path"), ctx.cwd);
          const content = str(i.content, "content", true);
          this.#fitsOneMessage(path, content);
          // What stands there now, so that a change made while the write waits for its card isn't written over. A place that only takes writes
          // says nothing of it.
          const st = await tree.stat(path, opts).catch(() => undefined);
          const was: TreeWas | undefined = st === null ? { absent: true } : st?.type === "file" ? { size: st.size, modifiedAt: st.modifiedAt } : undefined;
          await tree.write(path, { encoding: "utf8", text: content }, was === undefined ? opts : { ...opts, was });
          return { output: `Wrote ${path}`, isError: false, computer: where(path) };
        }
        case "Edit": {
          const path = treePathFor(str(i.file_path, "file_path"), ctx.cwd);
          const oldS = str(i.old_string, "old_string", true);
          const newS = str(i.new_string, "new_string", true);
          if (oldS === newS) throw new ContractError("invalid", "old_string and new_string are the same");
          const said = await this.#rewrite(path, opts, (before) => {
            const count = oldS === "" ? 0 : before.split(oldS).length - 1;
            if (count === 0) throw new ContractError("invalid", `old_string isn't in ${path}`);
            if (count > 1 && i.replace_all !== true) throw new ContractError("invalid", `old_string is in ${path} ${count} times; give more of it, or replace_all`);
            const after = i.replace_all === true ? before.split(oldS).join(newS) : before.replace(oldS, () => newS);
            return { after, said: `${i.replace_all === true ? count : 1} replacement${count > 1 && i.replace_all === true ? "s" : ""}` };
          });
          return { output: `Edited ${path} (${said})`, isError: false, computer: where(path) };
        }
        case "NotebookEdit": {
          const path = treePathFor(str(i.notebook_path, "notebook_path"), ctx.cwd);
          const said = await this.#rewrite(path, opts, (before) => editNotebook(before, i, path));
          return { output: `Edited ${path} (${said})`, isError: false, computer: where(path) };
        }
        case "Glob": {
          const cwd = treePathFor(typeof i.path === "string" ? i.path : (ctx.cwd ?? ""), ctx.cwd);
          const res = await tree.globAll(str(i.pattern, "pattern"), { ...opts, cwd });
          return { output: res, isError: false, computer: where(cwd) };
        }
        case "Grep": {
          const cwd = treePathFor(typeof i.path === "string" ? i.path : (ctx.cwd ?? ""), ctx.cwd);
          const res = await tree.grepAll(str(i.pattern, "pattern"), {
            ...opts, cwd,
            ...(typeof i.glob === "string" ? { glob: i.glob } : {}),
            ...(i["-i"] === true || i.ignoreCase === true ? { ignoreCase: true } : {}),
            ...(num(i.head_limit) !== undefined ? { limit: num(i.head_limit)! } : {}),
          });
          return { output: res, isError: false, computer: where(cwd) };
        }
        case "Bash":
          return await this.#bash(i, ctx, as);
        default:
          throw new ContractError("not_installed", `${tool} doesn't run on the folder tree`);
      }
    } catch (e) {
      if (isContractError(e)) {
        const computer = safeWhere(where, i, ctx, tool);
        // An older holder doesn't know `disk/…` paths: its link service's parameter check refuses the path's shape, in its own words
        // (`tree.<call>: …must match pattern /^(home|bots)…/`, no detail). Only that refusal, from the other computer, for a call that
        // named a disk path, says "update"; every other `invalid` (an Edit that found no old_string, a folder read as a file, a write
        // over the cap…) keeps its own message and detail.
        if (e.code === "invalid" && e.detail === undefined && OLD_HOLDER_PATH_REFUSAL.test(e.message) && computer !== this.#o.directory.self()
          && ([i.file_path, i.notebook_path, i.path, i.pattern, i.glob, i.workdir, ctx.cwd].some((p) => typeof p === "string" && p.startsWith("disk/")) || bashRunsInDisk(tool, i, ctx.cwd))) {
          return { output: { error: e.code, message: OLDER_HOLDER_DISK(computer), detail: { computer, reason: "older_holder" } }, isError: true, computer };
        }
        return { output: { error: e.code, message: e.message, ...(e.detail ? { detail: e.detail } : {}) }, isError: true, computer };
      }
      throw e;
    }
  }

  /** A Read of a picture or a PDF on another computer (the extensions the runtime's own Read shows as something other
   *  than text, `shownLocallyAs`): its bytes, fetched from the holder in parts and handed to `sink` part by part, for
   *  the runtime's own Read to show from a copy here (runtime-sdk/turn-loop/driver.ts `#treeHandOff`). Undefined for
   *  any other Read. `begin` gets the file's extension once its size is known, before any byte. The holder says the size first: past `max` nothing is fetched and the refusal names cp. The holder
   *  is trusted for nothing but bytes of the file asked for: never more than it said, never past `max`, never more
   *  than a part asked for. The call is the same tree read a Read makes (fenced and judged there as a Read). */
  async fetchShownLocally(input: unknown, ctx: TreeToolContext, max: number, sink: { begin(ext: string): Promise<void>; part(bytes: Uint8Array): Promise<void> }): Promise<{ path: string; ext: string; kind: "an image" | "a PDF"; bytes: number } | undefined> {
    const i = (input ?? {}) as Record<string, unknown>;
    const path = treePathFor(str(i.file_path, "file_path"), ctx.cwd);
    const kind = shownLocallyAs(path);
    if (kind === undefined) return undefined;
    const as: Caller = { kind: "session", sessionId: ctx.session, sessionKind: ctx.sessionKind, ...(ctx.bot === undefined ? {} : { bot: ctx.bot }) };
    const opts = {
      as, ...(ctx.level === undefined ? {} : { level: ctx.level }), ...(ctx.answer === undefined ? {} : { answer: ctx.answer }),
      ...(ctx.origin === undefined ? {} : { origin: ctx.origin }), ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      ...(ctx.afterAnswer === undefined ? {} : { afterAnswer: ctx.afterAnswer }), ...(ctx.cardNotice === undefined ? {} : { cardNotice: ctx.cardNotice }),
    };
    const tree = this.#o.tree;
    const computer = tree.computersFor([path])[0]!;
    const st = await tree.stat(path, opts);
    if (!st) throw new ContractError("not_found", `${path} doesn't exist`);
    if (st.type !== "file") throw new ContractError("invalid", `${path} isn't a file`);
    if (st.size > max) {
      throw new ContractError("invalid", `${path} is ${kind} (${st.size} bytes) on ${computer}, past the ${max} bytes Read brings from another environment. Copy it here with Bash: cp ${path} home/${this.#o.directory.self()}/… and Read the copy.`, { reason: "too_large", bytes: st.size, max });
    }
    const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
    await sink.begin(ext);
    let got = 0;
    while (got < st.size) {
      if (ctx.signal?.aborted) throw new ContractError("cancelled", "the read was cancelled");
      const want = Math.min(FETCH_PART, st.size - got);
      const d = await tree.readPart(path, { ...opts, encoding: "base64", offset: got, length: want });
      const part = Buffer.from(base64Of(d), "base64");
      if (part.length > want) throw new ContractError("invalid", `${computer} sent more of ${path} than was asked for`);
      if (part.length === 0) break; // the file got shorter since its size was said: what came is what there is
      await sink.part(part);
      got += part.length;
    }
    return { path, ext, kind, bytes: got };
  }


  /** A write to another computer goes in one link message: past what one carries it is refused here, before anything
   *  is sent, in the holder's own words for its limit and with the way that carries big files (cp). */
  #fitsOneMessage(path: string, text: string): void {
    if (this.#o.tree.computersFor([path])[0] === this.#o.directory.self()) return;
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > REMOTE_WRITE_MAX) {
      throw new ContractError("invalid", `${path}: a write carries at most ${REMOTE_WRITE_MAX} bytes to another environment (this one is ${bytes}). To carry a big file there, write it in this environment and use Bash: cp <that file> ${path}`, { reason: "too_large", max: REMOTE_WRITE_MAX, bytes });
    }
  }

  async #bash(i: Record<string, unknown>, ctx: TreeToolContext, as: Caller): Promise<TreeToolResult> {
    const written = str(i.command, "command");
    const target = ctx.attached === true
      ? attachedPlan(written, ctx.cwd)
      : bashPlan(withWorkdir(written, i.workdir), ctx.cwd);
    const { cwd, command } = target;
    const loc = { computer: this.#o.tree.computersFor([cwd])[0]! };
    const c = this.#o.directory.get(loc.computer);
    // (A phone is asked itself; only a `cp` or `mv` comes this far for one.)
    if (c !== undefined && !c.online) throw new ContractError("computer_offline", `${loc.computer} is offline`, { computer: loc.computer });
    // A call's `workdir` that is not a folder there: the runtime's own words, so the model reads the same on either computer.
    const workdir = typeof i.workdir === "string" && i.workdir !== "" && (ctx.attached === true || withWorkdir(written, i.workdir) !== written) ? i.workdir : undefined;
    if (workdir !== undefined) {
      try {
        await this.#folderIsThere(cwd, ctx, as);
      } catch (e) {
        if (!isContractError(e)) throw e;
        return { output: e.code === "not_found" || e.code === "invalid" ? `cd to '${workdir}' failed: no such folder` : `cd to '${workdir}' was refused: ${e.message}`, isError: true, computer: this.#o.tree.computersFor([cwd])[0]!, cwd: cwd };
      }
    }
    if (command === null) {
      // Only a `cd`: check the folder is there, and move the session's folder.
      await this.#o.tree.list(cwd, { as, ...(ctx.level === undefined ? {} : { level: ctx.level }) });
      return { output: "", isError: false, computer: loc.computer, cwd };
    }
    const direct = ctx.attached === true ? null : transferParse(command, cwd);
    // A `cd <folder> && cp|mv …` takes the direct path with no shell to fail the `cd`: the folder is checked first, so a
    // folder that isn't there ends the call before a file moves, and it never becomes the session's folder (the refusal
    // of a transfer below carries `cwd` too: a folder the `cd` reached).
    if (direct !== null && target.leadingCd) await this.#folderIsThere(cwd, ctx, as);
    if (direct !== null && "refused" in direct) return { output: direct.refused, isError: true, computer: loc.computer, cwd };
    if (direct !== null) {
      const ends = [...direct.sources.map((x) => x.path), direct.to].map((p) => this.#o.tree.computersFor([p])[0]!);
      if (ends.some((e) => e !== loc.computer)) return this.#transfer(direct, ctx, as, loc.computer, cwd);
    }
    // The existing peer protocol spells no deadline as background with the timeout omitted.
    const timeoutMs = ctx.background === true ? backgroundTimeoutMs(i.timeout) || undefined : num(i.timeout);
    const shell = callShell(i.shell, ctx.attached === true, c?.os);
    const input = { command, cwd, ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(shell === undefined ? {} : { shell }), ...(ctx.stdin === true ? { stdin: true } : {}), ...(ctx.background === true ? { background: true } : {}) };
    const output = ctx.onOutput ?? (() => {});
    /** The first piece of a kept command's output that hasn't come (`tool_output`'s `n`). */
    let next = 0;
    // A command in this computer's folders is never run here for a session: it runs in the session's own shell, under
    // the runtime's sandbox and the approval check (tree/route.ts routes it there). The node's executor serves only
    // another computer's judged calls (tree/service.ts); reaching it here would skip the level and the secret places.
    if (loc.computer === this.#o.directory.self()) {
      throw new ContractError("refused", `a command in this environment's folders (${cwd}) runs in the session's own shell, not through the folder tree; run it again`);
    }
    // Another computer: `tool.run` over the link, at the calling computer's level for it.
    const device = this.#o.deviceOf(loc.computer);
    if (!device) throw new ContractError("computer_offline", `${loc.computer} can't be reached`, { computer: loc.computer });
    // A level the caller passes only ever tightens it (lane XC).
    const actor = actorField(as);
    const level = strictestLevel([...(c === undefined ? [] : [targetLevel(c, actor.actor)]), ...(ctx.level === undefined ? [] : [ctx.level])])!;
    const key = runKey(device, ctx.session, ctx.callId);
    this.#outputs.set(key, (chunk, stream, n) => {
      if (n !== undefined) next = n + 1;
      output(chunk, stream, next);
    });
    let link: Awaited<ReturnType<LinkTransport["connect"]>>;
    try {
      link = await this.#o.transport.connect(device);
    } catch (e) {
      this.#outputs.delete(key);
      throw offlineAs(loc.computer, e);
    }
    // A background command goes on there while the link is down, where that environment's MOSS keeps such commands.
    const keep = ctx.background === true && link.view().features?.includes(LINK_FEATURE_KEPT_COMMANDS) === true;
    const off = ctx.signal ? onAbort(ctx.signal, () => { void link.request("tool.cancel", { session: ctx.session, callId: ctx.callId, ...fenceParam(this.#o.fence) }).catch(() => {}); }) : () => {};
    const callKey = `${ctx.session}\0${ctx.callId}`;
    this.#calls.set(callKey, { link, computer: loc.computer, chain: Promise.resolve() });
    try {
      const askCtx = { as, ...(ctx.origin === undefined ? {} : { origin: ctx.origin }), ...(ctx.signal === undefined ? {} : { signal: ctx.signal }), ...(ctx.afterAnswer === undefined ? {} : { afterAnswer: ctx.afterAnswer }), ...(ctx.cardNotice === undefined ? {} : { cardNotice: ctx.cardNotice }) };
      const r = await withAnswer(ctx.answer === undefined ? this.#o.ask : undefined, askCtx, (answer) => link.request<{ output: unknown; isError: boolean }>("tool.run", {
        session: ctx.session, callId: ctx.callId, epoch: ctx.epoch ?? 0, tool: "Bash", input: keep ? { ...input, keep: true } : input, level, ...actor, ...askedParam(this.#o.asked, as), ...fenceParam(this.#o.fence),
        ...((answer ?? ctx.answer) === undefined ? {} : { answer: answer ?? ctx.answer }),
      }, { priority: "control" }));
      const older = ctx.background === true && timeoutMs === undefined && (r.output as { timedOut?: unknown } | null)?.timedOut === true;
      return { ...r, computer: loc.computer, cwd, ...(older ? { output: { ...(r.output as object), note: TIMED_OUT_OLDER_HOLDER } } : {}), ...(movesFolder(command) ? { movedInside: true as const } : {}) };
    } catch (e) {
      if (keep && e instanceof ContractError && (e.code === "offline" || e.code === "closed" || e.code === "computer_offline") && e.detail?.notSent !== true) {
        this.#outputs.delete(key);
        off();
        output(`\n[MOSS: the link to ${loc.computer} was lost; the command goes on there]\n`, "stderr", next);
        return { ...(await this.follow({ session: ctx.session, callId: ctx.callId, device, computer: loc.computer, next, onOutput: output, ...(ctx.signal === undefined ? {} : { signal: ctx.signal }) })), computer: loc.computer, cwd, ...(movesFolder(command) ? { movedInside: true as const } : {}) };
      }
      // Only a link going down stops the holder's open commands (service.ts). A connection can end
      // while the link stays up on another one, in which case there is no such assurance.
      if (isContractError(e, "offline") && (e.detail?.notSent === true || (e.detail?.lostInFlight === true && link.view().up))) {
        throw offlineAs(loc.computer, e);
      }
      if ((ctx.stdin === true || ctx.background === true) && e instanceof ContractError && (e.code === "offline" || e.code === "closed" || e.code === "computer_offline")) {
        throw new ContractError("computer_offline", `the link to ${loc.computer} was lost; its command was stopped there`, { computer: loc.computer, lost: true });
      }
      throw offlineAs(loc.computer, e);
    } finally {
      off();
      this.#calls.delete(callKey);
      this.#outputs.delete(key);
    }
  }
  /** Throws `not_found` unless `cwd` is a folder that is there: on another computer by a listing there, on this one by
   *  looking at the folder's real path (no judgement: only whether it is a folder, before a transfer from it starts). */
  async #folderIsThere(cwd: string, ctx: TreeToolContext, as: Caller): Promise<void> {
    const local = this.#o.local;
    if (this.#o.tree.computersFor([cwd])[0] === this.#o.directory.self() && local !== undefined) {
      let folder = false;
      // Off the main thread: the folder may be anywhere under this computer's tree, a live folder among them (never a
      // synchronous call that can wait on one).
      try { folder = (await stat(local.holder.realPathOf(cwd, as))).isDirectory(); } catch { /* not there */ }
      if (!folder) throw new ContractError("not_found", `${cwd} isn't a folder`);
      return;
    }
    await this.#o.tree.list(cwd, {
      as, ...(ctx.level === undefined ? {} : { level: ctx.level }), ...(ctx.answer === undefined ? {} : { answer: ctx.answer }),
      ...(ctx.origin === undefined ? {} : { origin: ctx.origin }), ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      ...(ctx.afterAnswer === undefined ? {} : { afterAnswer: ctx.afterAnswer }), ...(ctx.cardNotice === undefined ? {} : { cardNotice: ctx.cardNotice }), ...(ctx.here === undefined ? {} : { here: ctx.here }),
    });
  }

  /** Why `folder` (a tree path) isn't a folder this session can reach, or undefined when it is: the same asynchronous look a
   *  `cd … && cp` is given before it moves anything. */
  async checkFolder(folder: string, ctx: TreeToolContext): Promise<string | undefined> {
    const as: Caller = { kind: "session", sessionId: ctx.session, sessionKind: ctx.sessionKind, ...(ctx.bot === undefined ? {} : { bot: ctx.bot }) };
    try {
      if (this.#o.directory.get(this.#o.tree.computersFor([folder])[0]!)?.online !== true) return `${folder} is in an environment that is offline.`;
      await this.#folderIsThere(folder, ctx, as);
      return undefined;
    } catch (e) {
      if (isContractError(e)) return `${folder}: ${e.message}.`;
      throw e;
    }
  }

  /** `transfer_files`: copies (or moves) `from` to `to` by the direct path (`#transfer`: the destination stages the data and
   *  publishes it after receipt, nothing there is overwritten, a move removes only what still matches), as the same
   *  holders' judgement and cards as a `cp` or `mv` between computers. Paths are tree paths (`home/<Computer>/…`);
   *  a relative one is the attached folder's (`ctx.cwd`). A folder travels whole. Never a shell command and never a
   *  pattern: each name is one path. */
  async transferFiles(input: { from: string | readonly string[]; to?: string; move?: boolean; /** On a phone only, which has no shell for it: `from` is deleted. */ delete?: true }, ctx: TreeToolContext): Promise<TreeToolResult> {
    const as: Caller = { kind: "session", sessionId: ctx.session, sessionKind: ctx.sessionKind, ...(ctx.bot === undefined ? {} : { bot: ctx.bot }) };
    try {
      const froms = typeof input.from === "string" ? [input.from] : [...input.from];
      if (froms.length === 0 || froms.some((f) => typeof f !== "string" || f === "")) throw new ContractError("invalid", "from names the files to copy or move: one path, or a list of them");
      const resolve = (p: string) => treePathFor(p, ctx.cwd);
      const onAPhone = (computer: string) => this.#o.directory.get(computer) === undefined;
      if (input.delete === true) return await this.#deleteOnPhone(froms.map(resolve), ctx, onAPhone);
      if (typeof input.to !== "string" || input.to === "") throw new ContractError("invalid", "to is the destination path");
      const d: Transfer = {
        move: input.move === true, recursive: true, force: false, noClobber: false, verbose: false, flags: "",
        sources: froms.map((f) => ({ path: resolve(f), glob: false })), to: resolve(input.to),
      };
      const computer = this.#o.tree.computersFor([d.to])[0]!;
      if (!onAPhone(computer) && d.sources.every((x) => this.#o.tree.computersFor([x.path])[0] === computer)) {
        return { output: `${d.sources.map((x) => x.path).join(", ")} and ${d.to} are all on ${computer}: this is not a transfer between environments; copy or move them with cp or mv in a shell on ${computer}${computer === this.#o.directory.self() ? ", on their real paths" : " (attach to it)"}.`, isError: true, computer };
      }
      return await this.#transfer(d, ctx, as, computer, d.to, true);
    } catch (e) {
      if (isContractError(e)) return { output: `${e.message}`, isError: true, computer: "" };
      throw e;
    }
  }

  /** Each path deleted on its phone, a folder with what is in it, judged there as a delete. */
  async #deleteOnPhone(paths: readonly string[], ctx: TreeToolContext, onAPhone: (computer: string) => boolean): Promise<TreeToolResult> {
    const { opts } = this.#callOpts(ctx), tree = this.#o.tree, where = paths.map((p) => tree.computersFor([p])[0]!);
    const other = where.findIndex((c) => !onAPhone(c));
    if (other >= 0) return { output: `${paths[other]} is on ${where[other]}: delete it in your shell there. delete is for a phone, which has none.`, isError: true, computer: where[other]! };
    const done: string[] = [];
    for (const p of paths) {
      try { await tree.remove(p, { ...opts, recursive: true }); } catch (e) {
        if (!isContractError(e)) throw e;
        return { output: `${done.length === 0 ? "" : `Deleted: ${done.join(", ")}. `}${e.message}`, isError: true, computer: where[0]! };
      }
      done.push(p);
    }
    return { output: ["Deleted:", ...done].join("\n"), isError: false, computer: where[0]! };
  }

  /** `mv` or `cp` between computers by the direct path, answering the way the shell would: a pattern expanded on the
   *  computer that holds it, several sources into a folder, an existing file kept unless `-f` (skipped with `-n`). */
  async #transfer(d: Transfer, ctx: TreeToolContext, as: Caller, computer: string, cwd: string, tellPlaces = false): Promise<TreeToolResult> {
    const tree = this.#o.tree;
    const opts = {
      as, ...(ctx.level === undefined ? {} : { level: ctx.level }), ...(ctx.answer === undefined ? {} : { answer: ctx.answer }),
      // In-process only (the card askUser raises on this computer for a holder's ask, and what runs after its answer).
      ...(ctx.origin === undefined ? {} : { origin: ctx.origin }), ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      ...(ctx.afterAnswer === undefined ? {} : { afterAnswer: ctx.afterAnswer }), ...(ctx.cardNotice === undefined ? {} : { cardNotice: ctx.cardNotice }),
      ...(ctx.here === undefined ? {} : { here: ctx.here }),
    };
    const verb = d.move ? "mv" : "cp";
    const fail = (output: string): TreeToolResult => ({ output, isError: true, computer, cwd });
    const self = this.#o.directory.self();
    const onSelf = (p: string) => tree.computersFor([p])[0] === self;
    const hereTo = onSelf(d.to);
    const local = this.#o.local;
    // The sources, each pattern expanded where its files are.
    const from: string[] = [];
    for (const s of d.sources) {
      if (!s.glob) { from.push(s.path); continue; }
      const dir = s.path.slice(0, s.path.lastIndexOf("/"));
      const found = await tree.globAll(s.path.slice(dir.length + 1), { ...opts, cwd: dir, limit: TRANSFER_GLOB_MAX + 1 });
      if (found.paths.length === 0) return fail(`${verb}: ${s.path}: No such file or directory (the pattern matched nothing)`);
      if (found.paths.length > TRANSFER_GLOB_MAX || found.truncated) return fail(`${verb}: ${s.path} matches more than ${TRANSFER_GLOB_MAX} files; copy their folder with -r, or narrow the pattern`);
      from.push(...[...found.paths].sort());
    }
    // Both ends on this computer: the session's own shell runs it (tree/route.ts), under its sandbox and level; never here.
    if (as.kind === "session" && hereTo && from.length > 0 && from.every(onSelf)) {
      return fail(`${verb}: both ends are in this environment; it runs in the session's own shell, not through the folder tree. Run it again`);
    }
    // Some sources here and some away, into this computer: the ones here go in the session's own shell, so in a command
    // of their own (the route sends this whole command back here otherwise).
    if (as.kind === "session" && hereTo && from.some(onSelf)) {
      return fail(`${verb}: some sources are in this environment and the destination is too: copy this environment's sources in a separate command (nothing was copied)`);
    }
    // A session's sources here (the security review's ruling): every path that leaves is judged as the bot's own Read of
    // it, and for a move its removal as the bot's Write of it (the command's one judgement, with its card). The peer
    // judgement each source then meets as the destination's stream stays too: the stricter wins.
    const fromHere = from.filter(onSelf);
    if (fromHere.length > 0 && as.kind === "session") {
      if (ctx.here === undefined || local === undefined) return fail(`${verb}: this environment can't judge a read here for this call`);
      const leaving: string[] = [];
      for (const f of fromHere) {
        const under = await pathsUnder(local.holder.realPathOf(f, as));
        if (under === undefined) return fail(`${verb}: ${f} holds more than ${TRANSFER_WALK_MAX} entries; move or copy its folders one by one`);
        // A FIFO, a socket or a device: never opened (opening a FIFO blocks), never judged as a file; the transfer's own
        // walk refuses it too.
        if ("special" in under) return fail(`${verb}: ${under.special} isn't a file, folder or link (nothing was sent)`);
        leaving.push(...under.paths);
        if (leaving.length > TRANSFER_WALK_MAX) return fail(`${verb}: the sources hold more than ${TRANSFER_WALK_MAX} entries; move or copy them in parts`);
      }
      // The person's read rules, before anything is asked or sent: a source they rule out is never copied or moved away
      // (the engine reads it outside any sandbox; the holder's own walk refuses it again).
      for (const p of leaving) {
        const why = local.holder.personDenied(p, { as });
        if (why !== undefined) return fail(`${verb}: ${why}`);
      }
      await ctx.here.judge({ effect: "read", paths: leaving, top: false });
      if (d.move) await ctx.here.judge({ effect: "delete", paths: leaving, top: true });
    }
    // This computer's secret places (keys, cloud credentials, sign-ins): never read or changed by a bot's transfer, as
    // its own shell and file tools can't (the sandbox's secret reads, the file fence); the holder judges only a peer.
    if (local !== undefined) {
      const places = secretReadPlaces(local.holder.os, local.holder.home).map((p) => p.path);
      for (const end of [...from, d.to]) {
        if (!onSelf(end)) continue;
        // A path the holder can't name throws its own refusal here: never a skipped check.
        const real = local.holder.realPathOf(end, as);
        // Through any link on the way, as the holder's read would follow it (a path not there yet: its nearest folder
        // that is, with the rest joined on).
        const resolved = await realNearest(real);
        const os = local.holder.os;
        let inside: string | undefined;
        for (const p of places) {
          if (pathWithin(real, p, os) || pathWithin(resolved, p, os) || pathWithin(resolved, await realOr(p), os)) { inside = p; break; }
        }
        if (inside !== undefined) return fail(`${verb}: ${end} is in a place no bot reads or changes in this environment (${inside})`);
        // A source folder that holds one (`cp -r home/<This> …`) would carry it away whole.
        let holds: string | undefined;
        if (end !== d.to) {
          for (const p of places) {
            if (await lstat(p).then(() => true, () => false) && (pathWithin(p, real, os) || pathWithin(await realOr(p), resolved, os))) { holds = p; break; }
          }
        }
        if (holds !== undefined) return fail(`${verb}: ${end} holds a place no bot reads in this environment (${holds}); copy the folders inside it you need instead`);
      }
    }
    const there = await tree.stat(d.to, opts);
    if (from.length > 1 && there?.type !== "dir") return fail(`${verb}: target ${d.to} is not a directory (several sources go into a folder that's there)`);
    // The plan first: each source's place there, as the shell would answer, before anything moves.
    const plan: { from: string; to: string }[] = [];
    for (const f of from) {
      const src = await tree.stat(f, opts);
      if (!src) return fail(`${verb}: ${f}: No such file or directory`);
      if (!d.move && src.type === "dir" && !d.recursive) return fail(`cp: ${f} is a directory (not copied; add -r)`);
      // Into a folder that's there, under the same name, as the shell does.
      const to = there?.type === "dir" ? `${d.to}/${f.slice(f.lastIndexOf("/") + 1)}` : d.to;
      const existing = to === d.to ? there : await tree.stat(to, opts);
      if (existing) {
        if (d.noClobber) continue;
        // Never remove-then-copy between computers (the review's should-fix 3): a failure between the two would lose
        // the file there. -f doesn't replace a file across computers.
        if (d.force) return fail(`${verb}: ${to} already exists; -f doesn't replace a file between environments: remove it there first`);
        return fail(`${verb}: ${to} already exists; remove it there first`);
      }
      plan.push({ from: f, to });
    }
    // A session's writes here (lane XC's C): judged as its own Write of each path, once for the command (the level and
    // its one card); each entry is judged again as it lands (`transfer.ts`'s `landingsAllowed`).
    if (hereTo && as.kind === "session" && plan.length > 0) {
      if (ctx.here === undefined || local === undefined) return fail(`${verb}: this environment can't judge a write here for this call`);
      await ctx.here.judge({ effect: "write", paths: plan.map((x) => local.holder.realPathOf(x.to, as)), top: true });
    }
    const said: string[] = [];
    const done: string[] = [];
    // A remote holder can ask after the local checks. Leave time spent answering out of the rate.
    let bytes = 0;
    const transferOpts = tellPlaces ? { ...opts, transferred: (count: number) => { bytes += count; } } : opts;
    for (const x of plan) {
      try {
        if (d.move) await tree.move(x.from, x.to, transferOpts);
        else await tree.copy(x.from, x.to, transferOpts);
      } catch (e) {
        // Part-way through several sources (the review's should-fix 4): what was done, and where it stopped and why.
        const why = e instanceof Error ? e.message : String(e);
        if (done.length === 0) throw e;
        return fail(`${verb}: done: ${done.join(", ")}; stopped at ${x.from}: ${why}`);
      }
      done.push(x.from);
      if (d.verbose) said.push(`${x.from} -> ${x.to}`);
    }
    if (tellPlaces) {
      // Where each one is now: into a folder that was there, it keeps its own name.
      // (Within one phone a move only renames: no bytes are carried, so none are named.)
      const renamed = d.move && plan.every((x) => tree.computersFor([x.from, x.to]).length === 1);
      said.push(renamed ? "Moved:" : `${d.move ? "Moved" : "Copied"} (${bytesText(bytes)}):`, ...plan.map((x) => x.to));
    }
    return { output: said.join("\n"), isError: false, computer, cwd };
  }
}

/** The most entries a transfer's source here is judged by, path by path. */
export const TRANSFER_WALK_MAX = 100_000;

/** `root` and everything under it, links not followed (a link is one entry, as it travels), by lstat only (nothing is
 *  opened); undefined past `TRANSFER_WALK_MAX`; the first FIFO, socket or device as `special`. A root that isn't there
 *  is itself. Asynchronous: a folder under this computer's tree may be a live one, and the engine's main thread never
 *  waits on it. */
async function pathsUnder(root: string): Promise<{ paths: string[] } | { special: string } | undefined> {
  const out: string[] = [];
  let special: string | undefined;
  const visit = async (p: string): Promise<boolean> => {
    if (out.length >= TRANSFER_WALK_MAX) return false;
    out.push(p);
    let st;
    try { st = await lstat(p); } catch { return true; }
    if (!st.isDirectory() && !st.isFile() && !st.isSymbolicLink()) { special = p; return false; }
    if (!st.isDirectory()) return true;
    let names: string[] = [];
    try { names = await readdir(p); } catch { return true; }
    for (const n of names.sort()) if (!(await visit(join(p, n)))) return false;
    return true;
  };
  const whole = await visit(root);
  if (special !== undefined) return { special };
  return whole ? { paths: out } : undefined;
}

/** A path's real path, or the path when it isn't there. */
async function realOr(p: string): Promise<string> {
  try { return await realpath(p); } catch { return p; }
}

/** A path's real path; when it isn't there, its nearest existing folder's real path with the rest joined on. */
async function realNearest(p: string): Promise<string> {
  const rest: string[] = [];
  for (let at = p; ;) {
    try { return join(await realpath(at), ...[...rest].reverse()); } catch {
      const up = dirname(at);
      if (up === at) return p;
      rest.push(basename(at));
      at = up;
    }
  }
}

function str(v: unknown, name: string, allowEmpty = false): string {
  if (typeof v !== "string" || (!allowEmpty && v === "")) throw new ContractError("invalid", `${name} is a string`);
  return v;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
}

function base64Of(d: TreeData): string {
  return d.encoding === "base64" ? d.data : Buffer.from(d.text, "utf8").toString("base64");
}

/** A file's bytes as text an Edit may write back, or the refusal that says why not. */
function editableText(d: TreeData, path: string): string {
  const bytes = Buffer.from(base64Of(d), "base64");
  try {
    return strictText(bytes, path, bytes.length, { keepBom: true });
  } catch {
    throw new ContractError("invalid", `${path} isn't valid UTF-8 text (${bytes.includes(0) ? "it has a NUL byte" : "some of its bytes aren't UTF-8"}); an Edit would rewrite bytes it couldn't decode, so it is refused`, { reason: "not_text" });
  }
}

function text(d: TreeData): string {
  return d.encoding === "utf8" ? d.text : Buffer.from(d.data, "base64").toString("utf8");
}

/** A file's lines numbered from 1 (`cat -n`): `offset` is the first line. A Read that shows fewer lines than the file
 *  has says so on its last line, in the runtime's own Read's words (agent runtime `read.ts`, `readPlainText`): the
 *  2,000-line window and the character limit alike; a line past 2,000 characters is cut and that is said too. An
 *  explicit `limit` whose lines pass the character limit is refused, as there. */
function numbered(body: string, path: string, offset?: number, limit?: number): { text: string; isError: boolean; start: number; end: number } {
  const lines = body.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const total = lines.length;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const start = Math.max(1, offset ?? 1);
  // Just past the last line is an empty read, as the runtime's own Read gives it; further is an error in its words.
  if (start === total + 1) return { text: "", isError: false, start, end: start - 1 };
  if (start > total + 1) {
    return { text: `Error: offset ${start} is beyond ${name}'s ${total} line${total === 1 ? "" : "s"}`, isError: true, start, end: start - 1 };
  }
  const end = Math.min(total, start - 1 + (limit ?? READ_LIMIT));
  const out: string[] = [];
  let size = 0, shownEnd = end, leftOut = 0;
  for (let n = start; n <= end; n++) {
    const line = lines[n - 1]!;
    const long = line.length > LINE_MAX;
    const row = `${String(n).padStart(6)}\t${long ? `${line.slice(0, LINE_MAX)} [line truncated]` : line}`;
    if (size + row.length + 1 > READ_CHARS_MAX) {
      if (limit !== undefined) {
        return { text: `Error: the requested range (offset ${start}, limit ${limit}) is more than ${READ_CHARS_MAX} characters, exceeding the ${READ_CHARS_MAX}-character limit per read -- reduce limit and retry`, isError: true, start, end: start - 1 };
      }
      shownEnd = n - 1;
      break;
    }
    if (long) leftOut += line.length - LINE_MAX;
    out.push(row);
    size += row.length + 1;
  }
  let text = out.join("\n");
  if (limit === undefined && shownEnd < total) {
    text += `\n\n[PARTIAL: showing lines ${start}-${shownEnd} of ${total} total lines in ${name}. Call again with offset=${shownEnd + 1} to continue.]`;
  }
  if (leftOut) text += `\n[${leftOut} characters omitted beyond column ${LINE_MAX}. Split long lines in a copy before reading it.]`;
  return { text, isError: false, start, end: shownEnd };
}

/** The extensions the runtime's own Read shows as something other than text (agent runtime `read.ts`: `IMAGE_MIME`,
 *  and `.pdf`), and what it shows them as. */
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tiff", ".tif", ".heic"]);
export function shownLocallyAs(path: string): "an image" | "a PDF" | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  const ext = dot <= 0 ? "" : name.slice(dot);
  return IMAGE_EXTS.has(ext) ? "an image" : ext === ".pdf" ? "a PDF" : undefined;
}

/** Settles, with nothing, once `signal` aborts. */
function aborted(signal: AbortSignal): Promise<undefined> {
  return new Promise((done) => { if (signal.aborted) done(undefined); else signal.addEventListener("abort", () => done(undefined), { once: true }); });
}

export function onAbort(signal: AbortSignal, fn: () => void): Unsubscribe {
  if (signal.aborted) {
    fn();
    return () => {};
  }
  signal.addEventListener("abort", fn, { once: true });
  return () => signal.removeEventListener("abort", fn);
}

function safeWhere(where: (p: string) => string, i: Record<string, unknown>, ctx: TreeToolContext, tool?: string): string {
  // A Bash call's computer is its own folder's (a leading `cd` names it), never the session's earlier folder.
  const own: string[] = [];
  if (tool === "Bash" && typeof i.command === "string") {
    try { own.push(bashTarget(i.command, ctx.cwd).cwd); } catch { /* no folder to name */ }
  }
  for (const p of [...own, i.file_path, i.notebook_path, i.path, ctx.cwd]) {
    if (typeof p !== "string") continue;
    try {
      return where(treePathFor(p, ctx.cwd));
    } catch {
      // not a tree path
    }
  }
  return "";
}

/** The byte range of lines [startLine, endLine) (0-based) in `raw`, cut at "\n" as the text is (agent runtime 0.0.93
 *  read.ts `lineByteRange`: 0x0A is never inside a longer UTF-8 sequence). */
function lineByteRange(raw: Uint8Array, startLine: number, endLine: number): [number, number] {
  let pos = 0;
  for (let line = 0; line < startLine && pos < raw.length; line++) {
    const nl = raw.indexOf(0x0a, pos);
    pos = nl === -1 ? raw.length : nl + 1;
  }
  const from = pos;
  for (let line = startLine; line < endLine; line++) {
    const nl = raw.indexOf(0x0a, pos);
    if (nl === -1) return [from, raw.length];
    if (line === endLine - 1) return [from, nl];
    pos = nl + 1;
  }
  return [from, from];
}

/** How many bytes of the lines shown are not valid UTF-8, each ill-formed sequence counting the bytes the decoder drops
 *  for it ("maximal subpart"), within what is shown of each line (its first `LINE_MAX` characters), as the runtime's
 *  own Read counts them (0.0.93 read.ts `invalidUtf8BytesWithin`). */
function invalidBytesShown(raw: Uint8Array, from: number, startLine: number, endLine: number, lines: readonly string[]): number {
  let total = 0;
  let pos = from;
  for (let k = startLine; k < endLine; k++) {
    const nl = raw.indexOf(0x0a, pos);
    const lineEnd = nl === -1 ? raw.length : nl;
    const line = lines[k] ?? "";
    const shownUnits = Math.min(line.length, LINE_MAX);
    if (line.slice(0, shownUnits).includes("\uFFFD")) total += invalidUtf8BytesWithin(raw.subarray(pos, lineEnd), shownUnits);
    pos = lineEnd + 1;
  }
  return total;
}

function invalidUtf8BytesWithin(bytes: Uint8Array, shownUnits: number): number {
  let bad = 0;
  let i = 0;
  let unit = 0;
  while (i < bytes.length && unit < shownUnits) {
    const b = bytes[i]!;
    if (b < 0x80) { i++; unit++; continue; }
    let need = 0;
    let lo = 0x80;
    let hi = 0xbf;
    if (b >= 0xc2 && b <= 0xdf) need = 1;
    else if (b >= 0xe0 && b <= 0xef) { need = 2; if (b === 0xe0) lo = 0xa0; else if (b === 0xed) hi = 0x9f; }
    else if (b >= 0xf0 && b <= 0xf4) { need = 3; if (b === 0xf0) lo = 0x90; else if (b === 0xf4) hi = 0x8f; }
    else { bad++; i++; unit++; continue; }
    let k = 1;
    for (; k <= need; k++) {
      const c = bytes[i + k];
      if (c === undefined || c < lo || c > hi) break;
      lo = 0x80;
      hi = 0xbf;
    }
    if (k > need) { i += need + 1; unit += need === 3 ? 2 : 1; }
    else { bad += k; i += k; unit++; }
  }
  return bad;
}
