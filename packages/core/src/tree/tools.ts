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
import { fenceParam, type ActFence } from "./fencing";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { HereJudge } from "./here-judge";
import { secretReadPlaces } from "../contracts/fence";
import { pathWithin } from "../fence/fold";
import type { Caller, Level, SessionKind, SignedCardAnswer } from "@waifucave/moss-protocol";
import { strictestLevel } from "../contracts/approval-broker";
import { ContractError, isContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import { splitTreePath, type TreeData } from "../contracts/tree";
import { strictText, type LocalHolder } from "./holder";
import { offlineAs } from "./remote";
import { runKey, type ToolExecutor } from "./service";
import { withAnswer, type AnswerAsker } from "./judge";
import type { TurnOrigin } from "@waifucave/moss-protocol";
import type { CoreTree, TreeDirectory } from "./tree";

/** The tools this layer runs on tree paths. */
export const TREE_TOOLS = ["Read", "Write", "Edit", "Glob", "Grep", "Bash"] as const;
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
  /** The lease epoch the call was made under (§6.4). */
  epoch?: number;
  /** What started the session's turn, for a card shown here when another computer needs the user's answer; left
   *  out, the card is taken as unattended (it expires). */
  origin?: TurnOrigin;
  signal?: AbortSignal;
  /** A running Bash call's output, as it comes. */
  onOutput?(chunk: string, stream: "stdout" | "stderr"): void;
  /** In-process only: this computer's own bot check for the call (`here-judge.ts`, the driver's). Without it nothing
   *  of a session's call touches this computer's files. */
  here?: HereJudge;
}

export interface TreeToolResult {
  output: unknown;
  isError: boolean;
  /** Where it ran. */
  computer: string;
  /** Bash only: the working folder after the call, when a leading `cd` moved it. */
  cwd?: string;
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
  fence?: ActFence;
  ask?: AnswerAsker;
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
const FETCH_PART = 8 * 1024 * 1024;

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

/** A Bash command's folder: a leading `cd <folder>` followed by `&&` or `;` moves it, and the rest runs there. */
export function bashTarget(command: string, cwd: string | undefined): { cwd: string; command: string | null } {
  const m = /^\s*cd\s+("([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:(&&|;)\s*([\s\S]*))?$/.exec(command);
  if (!m) {
    if (cwd === undefined) throw new ContractError("invalid", "Bash on the folder tree needs a working folder");
    return { cwd, command };
  }
  const folder = treePathFor(m[2] ?? m[3] ?? m[4]!, cwd);
  const rest = m[6]?.trim();
  return { cwd: folder, command: rest ? rest : null };
}

/** A plain `mv A B` or `cp [-r] A B` between tree paths: no globs, no variables, no options but -r, -R, -a, -f. */
export function transferCommand(command: string, cwd: string): { move: boolean; recursive: boolean; from: string; to: string } | null {
  const tok = '("([^"$`\\\\]+)"|\'([^\']+)\'|([^\\s;&|<>()"\'$`\\\\*?[\\]{}~]+))';
  const m = new RegExp(`^\\s*(mv|cp)((?:\\s+-[rRaf]+)*)\\s+${tok}\\s+${tok}\\s*$`).exec(command);
  if (!m) return null;
  const move = m[1] === "mv";
  const flags = m[2]!.replace(/[\s-]/g, "");
  if (move && /[rRa]/.test(flags)) return null;
  try {
    const from = treePathFor(m[4] ?? m[5] ?? m[6]!, cwd);
    const to = treePathFor(m[8] ?? m[9] ?? m[10]!, cwd);
    return { move, recursive: /[rRa]/.test(flags), from, to };
  } catch {
    return null;
  }
}

export class TreeTools {
  readonly #o: TreeToolsOptions;
  /** Output listeners for remote calls, by `runKey(device, session, callId)`. */
  readonly #outputs = new Map<string, (chunk: string, stream: "stdout" | "stderr") => void>();
  readonly #offOutput: Unsubscribe;

  constructor(opts: TreeToolsOptions) {
    this.#o = opts;
    this.#offOutput = opts.transport.onNotify("tool_output", (params, from) => {
      const p = params as { session?: string; callId?: string; chunk?: string; stream?: "stdout" | "stderr" };
      if (typeof p.session !== "string" || typeof p.callId !== "string" || typeof p.chunk !== "string") return;
      this.#outputs.get(runKey(from, p.session, p.callId))?.(p.chunk, p.stream === "stderr" ? "stderr" : "stdout");
    });
  }

  close(): void {
    this.#offOutput();
  }

  /** Whether this layer runs the call: a tree tool whose path (or, for Bash, folder) is in the tree. */
  owns(tool: string, input: unknown, cwd?: string): boolean {
    if (!(TREE_TOOLS as readonly string[]).includes(tool)) return false;
    const i = (input ?? {}) as Record<string, unknown>;
    const path = i.file_path ?? i.path ?? (tool === "Bash" ? undefined : cwd);
    if (tool === "Bash") {
      try {
        return isTreePath(bashTarget(String(i.command ?? ""), cwd).cwd);
      } catch {
        return false;
      }
    }
    return isTreePath(path) || (typeof path === "string" && cwd !== undefined && isTreePath(cwd) && !path.startsWith("/"));
  }

  async run(tool: string, input: unknown, ctx: TreeToolContext): Promise<TreeToolResult> {
    const i = (input ?? {}) as Record<string, unknown>;
    const as: Caller = { kind: "session", sessionId: ctx.session, sessionKind: ctx.sessionKind, ...(ctx.bot === undefined ? {} : { bot: ctx.bot }) };
    const opts = {
      as, ...(ctx.level === undefined ? {} : { level: ctx.level }), ...(ctx.answer === undefined ? {} : { answer: ctx.answer }),
      // In-process only (the card askUser raises on this computer for a holder's ask, and what runs after its answer).
      ...(ctx.origin === undefined ? {} : { origin: ctx.origin }), ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      ...(ctx.afterAnswer === undefined ? {} : { afterAnswer: ctx.afterAnswer }),
      // In-process only: this computer's judgement for what the call does on this disk (never sent to a holder elsewhere).
      ...(ctx.here === undefined ? {} : { here: ctx.here }),
    };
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
            throw new ContractError("invalid", `${path} is ${kind} (${st.size} bytes) on ${where(path)}; Read shows ${kind === "a PDF" ? "a PDF" : "a picture"} only from this computer's own disk for now. Copy it here with Bash: cp ${path} home/${self}/… and Read the copy.`, { reason: "shown_locally", bytes: st.size });
          }
          const data = await tree.readPart(path, { ...opts, encoding: "utf8" }).catch((e: unknown) => {
            // Not text (the holder checks the bytes before decoding): said with the way that does copy it.
            if (isContractError(e) && /is not a text file \(\d+ bytes\)$/.test(e.message)) {
              throw new ContractError("invalid", `${e.message}. To copy it to another computer use Bash: cp ${path} home/<Computer>/…`, e.detail);
            }
            throw e;
          });
          const body = text(data);
          const shown = numbered(body, path, num(i.offset), num(i.limit));
          // Decoded as the runtime's own Read decodes (a byte that isn't UTF-8 shown as U+FFFD); when any was, the result
          // says so on its last line. A U+FFFD in the text may also be the file's own: the bytes tell them apart.
          const replaced = shown.isError || !body.includes("\uFFFD") ? 0 : await this.#replacedCount(path, body, opts);
          const note = replaced > 0 ? `\n[not valid UTF-8: ${replaced} byte${replaced === 1 ? "" : "s"} shown as U+FFFD; an Edit of this file is refused]` : "";
          return { output: shown.text + note, isError: shown.isError, computer: where(path) };
        }
        case "Write": {
          const path = treePathFor(str(i.file_path, "file_path"), ctx.cwd);
          const content = str(i.content, "content", true);
          this.#fitsOneMessage(path, content);
          await tree.write(path, { encoding: "utf8", text: content }, opts);
          return { output: `Wrote ${path}`, isError: false, computer: where(path) };
        }
        case "Edit": {
          const path = treePathFor(str(i.file_path, "file_path"), ctx.cwd);
          const oldS = str(i.old_string, "old_string", true);
          const newS = str(i.new_string, "new_string", true);
          if (oldS === newS) throw new ContractError("invalid", "old_string and new_string are the same");
          // The bytes, checked strictly here: an Edit never rewrites bytes it couldn't decode (a NUL, or not UTF-8), and a
          // leading BOM is kept as U+FEFF, so the write puts it back.
          const raw = await tree.readPart(path, { ...opts, encoding: "base64" });
          const before = editableText(raw, path);
          const count = oldS === "" ? 0 : before.split(oldS).length - 1;
          if (count === 0) throw new ContractError("invalid", `old_string isn't in ${path}`);
          if (count > 1 && i.replace_all !== true) throw new ContractError("invalid", `old_string is in ${path} ${count} times; give more of it, or replace_all`);
          const after = i.replace_all === true ? before.split(oldS).join(newS) : before.replace(oldS, () => newS);
          // A read, then a separate write (lane XC's review): the file is read once more right before the write, and a
          // change made meanwhile refuses the edit rather than being lost. A change in the instant between that read
          // and the write is still possible (the holder has no conditional write yet): said here, not hidden.
          if (base64Of(await tree.readPart(path, { ...opts, encoding: "base64" })) !== base64Of(raw)) {
            throw new ContractError("conflict", `${path} changed since it was read; read it again and redo the edit`);
          }
          this.#fitsOneMessage(path, after);
          await tree.write(path, { encoding: "utf8", text: after }, opts);
          return { output: `Edited ${path} (${i.replace_all === true ? count : 1} replacement${count > 1 && i.replace_all === true ? "s" : ""})`, isError: false, computer: where(path) };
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
      if (isContractError(e)) return { output: { error: e.code, message: e.message, ...(e.detail ? { detail: e.detail } : {}) }, isError: true, computer: safeWhere(where, i, ctx) };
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
      ...(ctx.afterAnswer === undefined ? {} : { afterAnswer: ctx.afterAnswer }),
    };
    const tree = this.#o.tree;
    const computer = tree.computersFor([path])[0]!;
    const st = await tree.stat(path, opts);
    if (!st) throw new ContractError("not_found", `${path} doesn't exist`);
    if (st.type !== "file") throw new ContractError("invalid", `${path} isn't a file`);
    if (st.size > max) {
      throw new ContractError("invalid", `${path} is ${kind} (${st.size} bytes) on ${computer}, past the ${max} bytes Read brings from another computer. Copy it here with Bash: cp ${path} home/${this.#o.directory.self()}/… and Read the copy.`, { reason: "too_large", bytes: st.size, max });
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

  /** How many characters of a Read's text are U+FFFD standing for bytes that aren't UTF-8 (not the file's own U+FFFD):
   *  the bytes read again and counted. Past one link message's worth, the count is the text's own (an upper bound). */
  async #replacedCount(path: string, body: string, opts: Parameters<CoreTree["readPart"]>[1]): Promise<number> {
    const shown = body.split("\uFFFD").length - 1;
    try {
      const raw = Buffer.from(base64Of(await this.#o.tree.readPart(path, { ...opts, encoding: "base64" })), "base64");
      let own = 0;
      for (let k = 0; k + 2 < raw.length; k++) if (raw[k] === 0xef && raw[k + 1] === 0xbf && raw[k + 2] === 0xbd) own++;
      return Math.max(0, shown - own);
    } catch {
      return shown;
    }
  }

  /** A write to another computer goes in one link message: past what one carries it is refused here, before anything
   *  is sent, in the holder's own words for its limit and with the way that carries big files (cp). */
  #fitsOneMessage(path: string, text: string): void {
    if (this.#o.tree.computersFor([path])[0] === this.#o.directory.self()) return;
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > REMOTE_WRITE_MAX) {
      throw new ContractError("invalid", `${path}: a write carries at most ${REMOTE_WRITE_MAX} bytes to another computer (this one is ${bytes}). To carry a big file there, write it on this computer and use Bash: cp <that file> ${path}`, { reason: "too_large", max: REMOTE_WRITE_MAX, bytes });
    }
  }

  async #bash(i: Record<string, unknown>, ctx: TreeToolContext, as: Caller): Promise<TreeToolResult> {
    const { cwd, command } = bashTarget(str(i.command, "command"), ctx.cwd);
    const loc = { computer: this.#o.tree.computersFor([cwd])[0]! };
    const c = this.#o.directory.get(loc.computer);
    if (!c?.online) throw new ContractError("computer_offline", `${loc.computer} is offline`, { computer: loc.computer });
    if (command === null) {
      // Only a `cd`: check the folder is there, and move the session's folder.
      await this.#o.tree.list(cwd, { as, ...(ctx.level === undefined ? {} : { level: ctx.level }) });
      return { output: "", isError: false, computer: loc.computer, cwd };
    }
    const direct = transferCommand(command, cwd);
    if (direct) {
      const ends = [direct.from, direct.to].map((p) => this.#o.tree.computersFor([p])[0]!);
      if (ends[0] !== ends[1] || ends[0] !== loc.computer) return this.#transfer(direct, ctx, as, loc.computer, cwd);
    }
    const timeoutMs = num(i.timeout);
    const input = { command, cwd, ...(timeoutMs === undefined ? {} : { timeoutMs }) };
    const output = ctx.onOutput ?? (() => {});
    // A command in this computer's folders is never run here for a session: it runs in the session's own shell, under
    // the runtime's sandbox and the approval check (tree/route.ts routes it there). The node's executor serves only
    // another computer's judged calls (tree/service.ts); reaching it here would skip the level and the secret places.
    if (loc.computer === this.#o.directory.self()) {
      throw new ContractError("refused", `a command in this computer's folders (${cwd}) runs in the session's own shell, not through the folder tree; run it again`);
    }
    // Another computer: `tool.run` over the link, at the calling computer's level for it.
    const device = this.#o.deviceOf(loc.computer);
    if (!device) throw new ContractError("computer_offline", `${loc.computer} can't be reached`, { computer: loc.computer });
    // A level the caller passes only ever tightens it (lane XC).
    const level = strictestLevel([c.level, ...(ctx.level === undefined ? [] : [ctx.level])])!;
    const key = runKey(device, ctx.session, ctx.callId);
    this.#outputs.set(key, output);
    let link: Awaited<ReturnType<LinkTransport["connect"]>>;
    try {
      link = await this.#o.transport.connect(device);
    } catch (e) {
      this.#outputs.delete(key);
      throw offlineAs(loc.computer, e);
    }
    const off = ctx.signal ? onAbort(ctx.signal, () => { void link.request("tool.cancel", { session: ctx.session, callId: ctx.callId, ...fenceParam(this.#o.fence) }).catch(() => {}); }) : () => {};
    try {
      const askCtx = { as, ...(ctx.origin === undefined ? {} : { origin: ctx.origin }), ...(ctx.signal === undefined ? {} : { signal: ctx.signal }), ...(ctx.afterAnswer === undefined ? {} : { afterAnswer: ctx.afterAnswer }) };
      const r = await withAnswer(ctx.answer === undefined ? this.#o.ask : undefined, askCtx, (answer) => link.request<{ output: unknown; isError: boolean }>("tool.run", {
        session: ctx.session, callId: ctx.callId, epoch: ctx.epoch ?? 0, tool: "Bash", input, level, ...fenceParam(this.#o.fence),
        ...((answer ?? ctx.answer) === undefined ? {} : { answer: answer ?? ctx.answer }),
      }, { priority: "control" }));
      return { ...r, computer: loc.computer, cwd };
    } catch (e) {
      throw offlineAs(loc.computer, e);
    } finally {
      off();
      this.#outputs.delete(key);
    }
  }
  /** `mv` or `cp` between computers by the direct path, answering the way the shell would. */
  async #transfer(d: { move: boolean; recursive: boolean; from: string; to: string }, ctx: TreeToolContext, as: Caller, computer: string, cwd: string): Promise<TreeToolResult> {
    const tree = this.#o.tree;
    const opts = {
      as, ...(ctx.level === undefined ? {} : { level: ctx.level }), ...(ctx.answer === undefined ? {} : { answer: ctx.answer }),
      // In-process only (the card askUser raises on this computer for a holder's ask, and what runs after its answer).
      ...(ctx.origin === undefined ? {} : { origin: ctx.origin }), ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      ...(ctx.afterAnswer === undefined ? {} : { afterAnswer: ctx.afterAnswer }),
      ...(ctx.here === undefined ? {} : { here: ctx.here }),
    };
    const verb = d.move ? "mv" : "cp";
    const self = this.#o.directory.self();
    const hereFrom = tree.computersFor([d.from])[0] === self, hereTo = tree.computersFor([d.to])[0] === self;
    // Both ends on this computer: the session's own shell runs it (tree/route.ts), under its sandbox and level; never here.
    if (hereFrom && hereTo && as.kind === "session") {
      return { output: `${verb}: both ends are on this computer; it runs in the session's own shell, not through the folder tree. Run it again`, isError: true, computer, cwd };
    }
    const local = this.#o.local;
    // A session's source here (the security review's ruling): every path that leaves is judged as the bot's own Read of
    // it, and for a move its removal as the bot's Write of it (the command's one judgement, with its card). The peer
    // judgement the source then meets as the destination's stream stays too: the stricter wins.
    if (hereFrom && as.kind === "session") {
      if (ctx.here === undefined || local === undefined) return { output: `${verb}: this computer can't judge a read here for this call`, isError: true, computer, cwd };
      const leaving = pathsUnder(local.holder.realPathOf(d.from, as));
      if (leaving === undefined) return { output: `${verb}: ${d.from} holds more than ${TRANSFER_WALK_MAX} entries; move or copy its folders one by one`, isError: true, computer, cwd };
      // A FIFO, a socket or a device: never opened (opening a FIFO blocks), never judged as a file; the transfer's own
      // walk refuses it too.
      if ("special" in leaving) return { output: `${verb}: ${leaving.special} isn't a file, folder or link (nothing was sent)`, isError: true, computer, cwd };
      await ctx.here.judge({ effect: "read", paths: leaving.paths, top: false });
      if (d.move) await ctx.here.judge({ effect: "delete", paths: leaving.paths, top: true });
    }
    // This computer's secret places (keys, cloud credentials, sign-ins): never read or changed by a bot's transfer, as
    // its own shell and file tools can't (the sandbox's secret reads, the file fence); the holder judges only a peer.
    if (local !== undefined) {
      const places = secretReadPlaces(local.holder.os, local.holder.home).map((p) => p.path);
      for (const end of [d.from, d.to]) {
        if (tree.computersFor([end])[0] !== this.#o.directory.self()) continue;
        // A path the holder can't name throws its own refusal here: never a skipped check.
        const real = local.holder.realPathOf(end, as);
        // Through any link on the way, as the holder's read would follow it (a path not there yet: its nearest folder
        // that is, with the rest joined on).
        const resolved = realNearest(real);
        const os = local.holder.os;
        const inside = places.find((p) => pathWithin(real, p, os) || pathWithin(resolved, p, os) || pathWithin(resolved, realOr(p), os));
        if (inside !== undefined) return { output: `${verb}: ${end} is in a place no bot reads or changes on this computer (${inside})`, isError: true, computer, cwd };
        // A source folder that holds one (`cp -r home/<This> …`) would carry it away whole.
        const holds = end === d.from ? places.find((p) => existsSync(p) && (pathWithin(p, real, os) || pathWithin(realOr(p), resolved, os))) : undefined;
        if (holds !== undefined) return { output: `${verb}: ${end} holds a place no bot reads on this computer (${holds}); copy the folders inside it you need instead`, isError: true, computer, cwd };
      }
    }
    const src = await tree.stat(d.from, opts);
    if (!src) return { output: `${verb}: ${d.from}: No such file or directory`, isError: true, computer, cwd };
    if (!d.move && src.type === "dir" && !d.recursive) return { output: `cp: ${d.from} is a directory (not copied)`, isError: true, computer, cwd };
    // Into a folder that's there, under the same name, as the shell does.
    let to = d.to;
    const there = await tree.stat(to, opts);
    if (there?.type === "dir") to = `${to}/${d.from.slice(d.from.lastIndexOf("/") + 1)}`;
    else if (there) return { output: `${verb}: ${d.to} already exists; the direct path between computers doesn't replace files`, isError: true, computer, cwd };
    // A session's write here (lane XC's C): judged as its own Write of the path is, once for the command (the level and
    // its one card); each entry is judged again as it lands (`transfer.ts`'s `landingsAllowed`).
    if (hereTo && as.kind === "session") {
      if (ctx.here === undefined || local === undefined) return { output: `${verb}: this computer can't judge a write here for this call`, isError: true, computer, cwd };
      await ctx.here.judge({ effect: "write", paths: [local.holder.realPathOf(to, as)], top: true });
    }
    if (d.move) await tree.move(d.from, to, opts);
    else await tree.copy(d.from, to, opts);
    return { output: "", isError: false, computer, cwd };
  }
}

/** The most entries a transfer's source here is judged by, path by path. */
export const TRANSFER_WALK_MAX = 100_000;

/** `root` and everything under it, links not followed (a link is one entry, as it travels), by lstat only (nothing is
 *  opened); undefined past `TRANSFER_WALK_MAX`; the first FIFO, socket or device as `special`. A root that isn't there
 *  is itself. */
function pathsUnder(root: string): { paths: string[] } | { special: string } | undefined {
  const out: string[] = [];
  let special: string | undefined;
  const visit = (p: string): boolean => {
    if (out.length >= TRANSFER_WALK_MAX) return false;
    out.push(p);
    let st;
    try { st = lstatSync(p); } catch { return true; }
    if (!st.isDirectory() && !st.isFile() && !st.isSymbolicLink()) { special = p; return false; }
    if (!st.isDirectory()) return true;
    let names: string[] = [];
    try { names = readdirSync(p); } catch { return true; }
    for (const n of names.sort()) if (!visit(join(p, n))) return false;
    return true;
  };
  const whole = visit(root);
  if (special !== undefined) return { special };
  return whole ? { paths: out } : undefined;
}

/** A path's real path, or the path when it isn't there. */
function realOr(p: string): string {
  try { return realpathSync.native(p); } catch { return p; }
}

/** A path's real path; when it isn't there, its nearest existing folder's real path with the rest joined on. */
function realNearest(p: string): string {
  const rest: string[] = [];
  for (let at = p; ;) {
    try { return join(realpathSync.native(at), ...rest.reverse()); } catch {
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
function numbered(body: string, path: string, offset?: number, limit?: number): { text: string; isError: boolean } {
  const lines = body.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const total = lines.length;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const start = Math.max(1, offset ?? 1);
  // Just past the last line is an empty read, as the runtime's own Read gives it; further is an error in its words.
  if (start === total + 1) return { text: "", isError: false };
  if (start > total + 1) {
    return { text: `Error: offset ${start} is beyond ${name}'s ${total} line${total === 1 ? "" : "s"}`, isError: true };
  }
  const end = Math.min(total, start - 1 + (limit ?? READ_LIMIT));
  const out: string[] = [];
  let size = 0, shownEnd = end, cutLine = false;
  for (let n = start; n <= end; n++) {
    const line = lines[n - 1]!;
    const long = line.length > LINE_MAX;
    const row = `${String(n).padStart(6)}\t${long ? `${line.slice(0, LINE_MAX)}…[line truncated]` : line}`;
    if (size + row.length + 1 > READ_CHARS_MAX) {
      if (limit !== undefined) {
        return { text: `Error: the requested range (offset ${start}, limit ${limit}) is more than ${READ_CHARS_MAX} characters, exceeding the ${READ_CHARS_MAX}-character limit per read -- reduce limit and retry`, isError: true };
      }
      shownEnd = n - 1;
      break;
    }
    cutLine ||= long;
    out.push(row);
    size += row.length + 1;
  }
  let text = out.join("\n");
  if (limit === undefined && shownEnd < total) {
    text += `\n\n[PARTIAL: showing lines ${start}-${shownEnd} of ${total} total lines in ${name}. Call again with offset=${shownEnd + 1} to continue.]`;
  }
  if (cutLine) text += `\n[one or more lines exceeded ${LINE_MAX} characters and were truncated]`;
  return { text, isError: false };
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

function onAbort(signal: AbortSignal, fn: () => void): Unsubscribe {
  if (signal.aborted) {
    fn();
    return () => {};
  }
  signal.addEventListener("abort", fn, { once: true });
  return () => signal.removeEventListener("abort", fn);
}

function safeWhere(where: (p: string) => string, i: Record<string, unknown>, ctx: TreeToolContext): string {
  for (const p of [i.file_path, i.path, ctx.cwd]) {
    if (typeof p !== "string") continue;
    try {
      return where(treePathFor(p, ctx.cwd));
    } catch {
      // not a tree path
    }
  }
  return "";
}
