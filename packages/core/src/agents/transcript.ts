// An agent's transcript (spec §9.3 "The transcript", §6.5; spike S5 edit 8): `bots/<bot>/agents/<session>/` in the
// tree, which is `<home>/bots/<bot>/agents/<session>/` on the computer running the bot (lane D's bots/paths.ts), so the
// path in a task notification opens with the bot's own file tools.
//
// | File               | What                                                                      |
// | :----------------- | :------------------------------------------------------------------------ |
// | `acp.ndjson`       | the raw ACP wire, both ways, minus replays: `{ ts, dir, msg }` per line   |
// | `calls.ndjson`     | MOSS's own record: each permission answer and each call MOSS closed   |
// | `agent.json`       | who the agent is: backend, the agent's own session id, root, model       |
// | `agent.stderr.log` | the agent's stderr                                                        |
//
// The bridge's token is the one secret handed to an agent (S5 edit 4); it appears in `session/new`'s server entry,
// and this writer replaces it wherever it occurs before a line reaches the disk. A session with no bot (a coding
// session the user started) keeps its transcript under `<home>/agents/<session>/`.
//
// `agent.json` is the bot's copy to read; nothing reads it back. A reattach trusts only the daemon's own record in
// the fenced run folder (records.ts), since this folder is the bot's own (review 1).
//
// Each file has a size cap (`TRANSCRIPT_CAPS`, review 12): past it, one line says so and the file takes no more, so
// a runaway agent can't fill the disk. The session's own log still has the agent's events.
//
// The folder is the bot's: its callers can write there (the fence's `bots/<x>/**`), so a bot can plant a link at any
// step, `agents`, the session's folder or a file's name, to turn the core's next append into a write anywhere the
// core can write. So nothing here follows a link (#213's review). Each folder below the home is made with a plain
// `mkdir`, which never follows one, and must then be a real folder; every write checks them again before it opens its
// file, and opens it `O_NOFOLLOW`. The opened file
// must then be the one that is really at `<dir>/<file>` (same device and inode), with every folder on the way still
// real, and must have one link only, so a hard link to a file elsewhere isn't written either. A step that fails stops
// the transcript, never the agent.
import { close, closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, writeSync } from "node:fs";
import { join } from "node:path";
import { isAnyPluginId, pluginIdToSegment } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { JsonRpcMessage } from "@waifucave/clover-agent-sdk/acp";

/** A bot's id as one path segment: `/` written `--` (`pack--luna`, spec §5.1), as lane D's paths write it. Anything
 *  that isn't a plugin id is refused, so no id can climb out of `bots/`. */
export function botSegment(botId: string): string {
  if (!isAnyPluginId(botId)) throw new ContractError("invalid", `"${botId.slice(0, 80)}" isn't a bot's id`);
  return pluginIdToSegment(botId);
}

/** A session id as a folder name: never `.`, `..` or anything with a separator. */
function sessionSegment(id: string): string {
  if (!/^[A-Za-z0-9_:-][A-Za-z0-9._:-]{0,127}$/.test(id)) throw new ContractError("invalid", `"${id.slice(0, 80)}" isn't a session id`);
  return id;
}

/** A path in the MOSS home of `computer`, as it is named on every environment of the tree. */
export const thereIn = (computer: string, path: string): string => `home/${computer}/.moss/${path}`;

/** The transcript folder's real path and its tree path. */
export function transcriptPaths(home: string, sessionId: string, bot?: string): { dir: string; treeDir: string } {
  const p = transcriptSteps(home, sessionId, bot);
  return { dir: p.dir, treeDir: p.treeDir };
}

function transcriptSteps(home: string, sessionId: string, bot?: string): { dir: string; treeDir: string; steps: string[] } {
  sessionSegment(sessionId);
  if (bot === undefined) return { dir: join(home, "agents", sessionId), treeDir: `agents/${sessionId}`, steps: ["agents", sessionId] };
  const seg = botSegment(bot);
  return { dir: join(home, "bots", seg, "agents", sessionId), treeDir: `bots/${seg}/agents/${sessionId}`, steps: ["bots", seg, "agents", sessionId] };
}

/** `O_NOFOLLOW` where the system has it. Windows has no such flag; there the folder and file checks below still
 *  refuse a link or a junction (lstat reports both). */
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

// On macOS closing a just-written transcript took 15 seconds across a burst of
// a thousand lines. Only the close goes to the pool. Every line still opens and
// verifies its own file and is written in sequence before the next call.
// Bound outstanding descriptors even for a writer that never yields.
let closing = 0;
const CLOSES_IN_FLIGHT = 128;

/** True when `path` is a real folder, not a link to one. */
function realFolder(path: string): boolean {
  try {
    const st = lstatSync(path);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Makes each folder from the home down, never following a link: false when one on the way is a link or a file. */
function makeFolders(home: string, steps: readonly string[]): boolean {
  let at = home;
  for (const step of steps) {
    at = join(at, step);
    try {
      mkdirSync(at, { mode: 0o700 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    if (!realFolder(at)) return false;
  }
  return true;
}

/** Every folder from the home down is still a real folder. */
function foldersStillReal(home: string, steps: readonly string[]): boolean {
  let at = home;
  for (const step of steps) {
    at = join(at, step);
    if (!realFolder(at)) return false;
  }
  return true;
}

export const REDACTED_TOKEN = "<bridge-token>";

/** The three logs another computer may stream into, exactly these names (never a name the object's prototype has). */
const PEER_FILES: ReadonlySet<string> = new Set(["acp.ndjson", "calls.ndjson", "agent.stderr.log"]);

/** Each file's cap in bytes. */
export const TRANSCRIPT_CAPS: Readonly<Record<string, number>> = {
  "acp.ndjson": 256 * 1024 * 1024,
  "calls.ndjson": 16 * 1024 * 1024,
  "agent.stderr.log": 8 * 1024 * 1024,
};

/** Every file the writer makes in a session's folder: `agent.json` and the three logs. */
export const TRANSCRIPT_FILE_NAMES: ReadonlySet<string> = new Set(["agent.json", ...Object.keys(TRANSCRIPT_CAPS)]);

/** Finder's own files (`.DS_Store`, AppleDouble `._*`), which a look at the folder leaves behind. */
export function isFolderNoise(name: string): boolean {
  return name === ".DS_Store" || name.startsWith("._");
}

/** Whether `dir` is a transcript folder this writer made: a real folder holding only its files (no subfolder, no
 *  other name). Migration C's old-layout check leaves these out of `<home>/agents`: a botless agent's transcript
 *  lives there (`transcriptPaths`), and it never is an old-layout agent definition (`agents/*.md`). */
export function isAgentTranscriptFolder(dir: string): boolean {
  if (!realFolder(dir)) return false;
  try {
    // At least one of the writer's files: an empty folder (or one with only Finder's) is nobody's transcript.
    const entries = readdirSync(dir, { withFileTypes: true });
    return entries.some((e) => e.isFile() && TRANSCRIPT_FILE_NAMES.has(e.name)) && entries.every((e) => isFolderNoise(e.name) || (e.isFile() && TRANSCRIPT_FILE_NAMES.has(e.name)));
  } catch {
    return false;
  }
}

/** Every string in a value with each secret replaced, keys too; the value itself is left as it was. */
export function redactDeep<T>(value: T, secrets: Iterable<string>): T {
  const list = [...secrets].filter((x) => x.length >= 8);
  if (list.length === 0) return value;
  const text = (t: string) => {
    for (const x of list) if (t.includes(x)) t = t.split(x).join(REDACTED_TOKEN);
    return t;
  };
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return text(v);
    if (v === null || typeof v !== "object" || depth > 64) return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[text(k)] = walk(x, depth + 1);
    return out;
  };
  return walk(value, 0) as T;
}

/** What `agent.json` says, for the bot to read (S5 §8). */
export interface AgentRecordFile {
  v: 1;
  sessionId: string;
  backend: string;
  /** The agent's own session id, for `session/load` or `session/resume`. */
  agentSessionId?: string;
  bot?: string;
  parent?: string;
  computer: string;
  /** The root's tree path. */
  root: string;
  model?: string;
  effort?: string;
  /** The plugin agent definition it started from, `<plugin>:<id>`. */
  definition?: string;
  startedAt: number;
}

export class AgentTranscript {
  readonly dir: string;
  readonly treeDir: string;
  readonly #home: string;
  readonly #steps: readonly string[];
  readonly #secrets = new Set<string>();
  readonly #written = new Map<string, number>();
  readonly #full = new Set<string>();
  #broken = false;
  #stderrTail = "";

  readonly #caps: Readonly<Record<string, number>>;
  readonly #sink: ((file: string, text: string) => void) | undefined;

  /** `caps`: each file's cap in bytes, `TRANSCRIPT_CAPS` by default. `sink`: an agent this computer runs for another
   *  (K-M3's placement on other computers): nothing is written here; each line, its secrets replaced, goes to the
   *  computer running the bot, which writes it (§6.5: `bots/<bot>/agents/` resolves to that computer). */
  constructor(home: string, sessionId: string, bot?: string, caps: Readonly<Record<string, number>> = TRANSCRIPT_CAPS, opts: { sink?: (file: string, text: string) => void; prepared?: boolean } = {}) {
    this.#caps = caps;
    this.#sink = opts.sink;
    const p = transcriptSteps(home, sessionId, bot);
    this.dir = p.dir;
    this.treeDir = p.treeDir;
    this.#home = home;
    this.#steps = p.steps;
    // The member worker already made the folders. Every open still checks each one.
    if (this.#sink || opts.prepared) return;
    try {
      if (!makeFolders(home, p.steps)) this.#broken = true;
    } catch {
      this.#broken = true;
    }
  }

  /** Opens `<dir>/<file>` for writing without following a link, or undefined (and the transcript stops) when the file
   *  isn't the plain, singly linked file really at that path. `append` false opens for a rewrite. */
  #open(file: string, append: boolean): number | undefined {
    if (this.#broken) return undefined;
    const path = join(this.dir, file);
    let fd: number | undefined;
    try {
      // Before the open, so a link planted on the way never gets an empty file made through it.
      if (!foldersStillReal(this.#home, this.#steps)) throw new Error("a folder on the way is a link");
      fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | NO_FOLLOW | (append ? constants.O_APPEND : 0), 0o600);
      const st = fstatSync(fd);
      const there = lstatSync(path);
      // And after it, so a folder swapped for a link between the check and the open, and back, is still caught: the
      // file the open reached isn't the one at the real path, and nothing is written to it. (Inside that window an
      // empty file by one of the four names can still be made through the link; no byte reaches it.)
      if (!st.isFile() || st.nlink !== 1 || !there.isFile() || there.dev !== st.dev || there.ino !== st.ino || !foldersStillReal(this.#home, this.#steps)) {
        throw new Error("not the transcript's own file");
      }
      return fd;
    } catch {
      if (fd !== undefined) closeSync(fd);
      this.#broken = true;
      return undefined;
    }
  }

  get wirePath(): string {
    return join(this.dir, "acp.ndjson");
  }

  get stderrPath(): string {
    return join(this.dir, "agent.stderr.log");
  }

  /** The tree path a task notification gives (`bots/<bot>/agents/<session>/acp.ndjson`). */
  get treeWirePath(): string {
    return `${this.treeDir}/acp.ndjson`;
  }

  /** A value never written: the bridge's token (a new one on each reattach). */
  redact(secret: string): void {
    if (secret.length >= 8) this.#secrets.add(secret);
  }

  /** A value with every secret replaced, for what leaves the transcript's own files (the session's log, cards). */
  redacted<T>(value: T): T {
    return redactDeep(value, this.#secrets);
  }

  /** The wire tap: replays are dropped (S5 edit 8). */
  wire(dir: "in" | "out", msg: JsonRpcMessage, replay: boolean, ts: number): void {
    if (replay) return;
    this.#append("acp.ndjson", { ts, dir, msg });
  }

  /** The agent's stderr, a line at a time so a token split across chunks is still caught. */
  stderr(chunk: Uint8Array): void {
    const text = this.#stderrTail + new TextDecoder().decode(chunk);
    const cut = text.lastIndexOf("\n");
    // A runaway line is flushed in pieces rather than held forever.
    if (cut < 0 && text.length < 64 * 1024) {
      this.#stderrTail = text;
      return;
    }
    const upto = cut < 0 ? text.length : cut + 1;
    this.#stderrTail = text.slice(upto);
    this.#appendRaw("agent.stderr.log", text.slice(0, upto));
  }

  call(record: Record<string, unknown>): void {
    this.#append("calls.ndjson", record);
  }

  /** Lines another computer streamed for an agent it runs for this one's bot (`sink` there), into one of the three
   *  logs; `agent.json` stays this computer's own. False when the file isn't one of them. */
  appendFromPeer(file: string, text: string): boolean {
    if (!PEER_FILES.has(file)) return false;
    this.#appendRaw(file, text);
    return true;
  }

  writeRecord(rec: AgentRecordFile): void {
    // The bot's computer writes `agent.json` itself for an agent another computer runs.
    if (this.#sink) return;
    const fd = this.#open("agent.json", false);
    if (fd === undefined) return;
    try {
      ftruncateSync(fd, 0);
      writeSync(fd, `${JSON.stringify(rec, null, 2)}\n`, 0);
    } catch {
      this.#broken = true;
    } finally {
      closeSync(fd);
    }
  }

  #append(file: string, record: unknown): void {
    this.#appendRaw(file, `${JSON.stringify(record)}\n`);
  }

  #appendRaw(file: string, text: string): void {
    if (this.#broken || this.#full.has(file)) return;
    for (const s of this.#secrets) text = text.split(s).join(REDACTED_TOKEN);
    if (this.#sink) {
      try {
        this.#sink(file, text);
      } catch {
        // The bot's computer is out of reach: the line is lost, never the agent.
      }
      return;
    }
    const fd = this.#open(file, true);
    if (fd === undefined) return;
    try {
      const size = this.#written.get(file) ?? fstatSync(fd).size;
      const bytes = Buffer.byteLength(text);
      const cap = (Object.hasOwn(this.#caps, file) ? this.#caps[file] : undefined) ?? (Object.hasOwn(TRANSCRIPT_CAPS, file) ? TRANSCRIPT_CAPS[file] : undefined) ?? Number.POSITIVE_INFINITY;
      if (size + bytes > cap) {
        this.#full.add(file);
        const note = file.endsWith(".ndjson") ? `${JSON.stringify({ moss: "truncated", cap })}\n` : `\n[MOSS: this log reached its ${cap}-byte cap; the rest isn't kept]\n`;
        writeSync(fd, note);
        return;
      }
      writeSync(fd, text);
      this.#written.set(file, size + bytes);
    } catch {
      // A full disk loses transcript lines, never the agent; the session's own log still has its events.
      this.#broken = true;
    } finally {
      this.#closeWritten(fd);
    }
  }

  #closeWritten(fd: number): void {
    if (process.platform === "darwin" && closing < CLOSES_IN_FLIGHT) {
      closing++;
      try {
        close(fd, err => { closing--; if (err) this.#broken = true; });
        return;
      } catch { closing--; }
    }
    closeSync(fd);
  }
}
