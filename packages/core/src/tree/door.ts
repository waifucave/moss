import { sessionActor, targetLevel } from "./session-level";
// THE DOOR: where a call that goes to another computer is checked and run, whichever session asked and however the call
// came, so a bot (`BotSessionDriver`) and a coding session (`MossCodeBackend`) get the same level, cards, floors, pause,
// holder judgement and read rules. A session hands it a `DoorHost`: who it is, its router, how it is paused, how this
// computer judges what a call does on its own disk. It never waits on a disk, a link or a process on the engine's main
// thread: what it reads is in memory and every wait is a promise.
import { posix } from "node:path";
import { REPLY_FILE_SEND_TOOL_MAX, type Level, type ReplyFile, type SessionKind } from "@waifucave/moss-protocol";
import { fileIdsIn } from "../sessions/file-by-id";
import { isPictureName, writtenPlace, type Keeping, type ReplyFilesDeps, type SentFileOutcome } from "../sessions/reply-files";
import { checkFiles, sendFileTool, showFiles, type Given, type SendFileToolDeps, type Shown } from "../sessions/send-file-tool";
import type { TurnOrigin } from "@waifucave/moss-protocol";
import { strictestLevel } from "../contracts/approval-broker";
import { opensAt } from "../fence/open-level";
import type { BotSessionContext } from "../bots/service";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import type { HookSession, TurnHooks } from "../runtime-sdk/turn-loop/hooks";
import { attachFirst } from "./attach-first";
import { type AttachmentBook, computerTools, environmentsOf, matchEnvironment, runtimeComputerHints, type RuntimeComputerHintsSink, withEnvironmentName } from "./computer-tools";
import type { HereJudge } from "./here-judge";
import { phoneNoShellLine, treeBashFailed, type TreeRoute, type TreeRouteDeps, type TreeRouter } from "./route";
import { ContractError } from "../contracts/common";
import { applyTreePatch, LostPatches } from "./patch";
import type { TreeFiles, TreeToolResult, TreeTools } from "./tools";
import { TOOL_INPUT_CLOSED } from "./tool-input";

/** The tree tools the door uses. */
export type TreeHandOffTools = Pick<TreeTools, "run"> & Partial<Pick<TreeTools, "fetchShownLocally" | "transferFiles" | "checkFolder" | "input" | "files">>;

/** THE CARD HOOK: a holder's card for a call goes `up` (shown to the user) or `down` (answered, refused or dropped, always), with
 *  the call's id and the computer whose card it is, and nothing else: no card text, no file names, no tool input. The
 *  calling computer shows the holder's card itself (R1), so it knows this first-hand and nothing crosses a link. G4's
 *  `exec_card` takes `callId` and `state`; the transcript's "waiting for you on <computer>" takes `computer` too. */
export type CardNoticeHook = (n: { callId: string; state: "up" | "down"; computer: string }) => void;

/** What a session gives the door about the tree (`BotDriverDeps.tree` is this plus the driver's own). */
export type DoorTreeDeps = TreeRouteDeps & {
  /** The node's tree tools: a call on another computer's path runs there, fenced and judged by that computer. */
  tools?: TreeHandOffTools;
  /** This computer's own floor for a call on another computer, before it goes there: why it is refused, or undefined. */
  remoteFloor?: (tool: string, input: unknown, cwd?: string) => string | undefined;
  /** A plugin's ask for a call on another computer: this computer's card; true: the person said yes. */
  askHere?: (q: { ctx: BotSessionContext; tool: string; input: unknown; computer: string; reason: string; plugin?: string; origin: TurnOrigin | undefined; signal: AbortSignal }) => Promise<boolean>;
  attachments?: AttachmentBook;
  deviceOf?(computer: string): string | undefined;
  nameOfDevice?(device: string): string | undefined;
  runtimeHints?: RuntimeComputerHintsSink;
  /** THE CARD HOOK (`CardNoticeHook`): told for every call of the door, a direct one and a hook's. */
  onCard?: CardNoticeHook;
};

/** A script's nested call. A target from a saved call must match the current attachment. */
export interface RoutedCall {
  name: string;
  input: unknown;
  callId: string;
  environment_id?: string;
}

/** What the door answers. */
export type RoutedOutcome =
  | { kind: "answered"; text: string; isError: boolean; /** A command that was started with `run` (`startRoutedCall`): the holder's own answer, `{ stdout, stderr, code, timedOut, aborted }`. */ raw?: unknown }
  | { kind: "denied"; reason: string; held?: true }
  | { kind: "copied"; updatedInput: Record<string, unknown>; path: string; original: string }
  | { kind: "local"; input?: unknown };

/** What a Bash call started to keep its input open and run until it ends (`startRoutedCall`): its output as it comes. */
export interface RoutedRun {
  onOutput(chunk: string, stream: "stdout" | "stderr"): void;
}

/** A command started through the door that keeps running: its output goes to the sink given at the start. */
export interface RoutedStart {
  /** More input for the command, in order (pieces of at most `TOOL_INPUT_MAX_BYTES` go out); `eof` closes its input after them. Refused
   *  with `TOOL_INPUT_CLOSED` once the command has ended or its input was closed. */
  input(data: Uint8Array | string, eof?: boolean, signal?: AbortSignal): Promise<void>;
  /** How it ended: what the door answers for any call. A link that dropped under it is an `answered` error that says so; this never hangs. */
  done: Promise<RoutedOutcome>;
}

/** What `patchFiles` gives `apply_patch` for the computer a session is attached to. */
export type RoutedFiles =
  | { kind: "files"; computer: string; folder: string; files: TreeFiles; resolve(cwd: string, path: string): string; /** The session's patches whose link was lost under them. */ lost?: LostPatches }
  | { kind: "denied"; reason: string }
  /** The path is on this computer: the caller works on its own disk. */
  | { kind: "local" };

/** The session behind the door. */
const READ_TOOLS: ReadonlySet<string> = new Set(["Read", "Glob", "Grep"]);

/** The most bytes of one picture `view_image` carries (an MCP image result is one message). */
export const VIEW_IMAGE_MAX = 12 * 1024 * 1024;
/** The pictures `view_image` shows, by extension. */
export const IMAGE_MIME: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp" };

export interface DoorHost {
  readonly sessionId: string;
  readonly sessionKind: SessionKind;
  readonly bot?: string;
  /** The computer the session runs on. */
  readonly computer: string;
  /** A side thread's or a routine's level, when it has one. */
  readonly level?: Level;
  /** The pause and the lease: why the call may not go on, or undefined. */
  gate(signal: AbortSignal): Promise<string | undefined>;
  /** This computer's judgement of what a call does on its own disk (`here-judge.ts`), or none. */
  here(command: string, signal?: AbortSignal): HereJudge | undefined;
  origin(): TurnOrigin | undefined;
  epoch?(): number;
  log(line: string): void;
  /** The plugins' `tool.before` and `tool.after` for a direct call, and the session they run as. */
  hooks: TurnHooks;
  hookSession: HookSession;
  /** The bot's context for a plugin's card (`askHere`); a session without one can't show it. */
  askContext?(): BotSessionContext;
  /** A Read of a picture or a PDF on another computer, brought here as a copy the runtime's own Read shows (the hook's way). */
  copyForRead?(fetch: NonNullable<TreeHandOffTools["fetchShownLocally"]>, input: unknown, ctx: Parameters<TreeTools["run"]>[2], callId: string): Promise<{ path: string; original: string } | undefined>;
  /** The line for a failed command that names another computer's path. */
  elsewhereHint?(input: unknown, ranOn: string): string | undefined;
  /** A possible spelling on this environment, without checking its disk. */
  hereHint?(path: string): Promise<string | undefined>;
  /** The session attached to another computer (its device id): the host records it. */
  attachedChanged?(device: string): void;
  /** The session's start folder on this computer (its root), for a relative `send_file` path; its home folder when left out. */
  folder?: string;
  /** This session's reply-file checks (`sessions/reply-files.ts`), for `send_file`; without it the tool is not offered. */
  replyFiles?(): ReplyFilesDeps | undefined;
  /** `get_file` for this session (`sessions/get-file-tool.ts`); `elsewhere`: it is attached to another environment now. */
  getFile?(elsewhere: () => boolean): CoreToolDef | undefined;
  /** Records the files one `send_file` call showed, at the call's place in this session's conversation. */
  recordReplyFiles?(entries: readonly ReplyFile[], caption?: string, sent?: { of?: string; replyTo?: string }): boolean | Promise<boolean>;
  /** Every environment it has been attached to (`TreeRouter.visitedRecord`): the host keeps it with the attach record. */
  visitedChanged?(visited: readonly string[]): void;
}

/** How a Bash result of another computer reads to the model; see `treeResultText`. */
export function treeResultText(tool: string, output: unknown): string {
  if (typeof output === "string") return output;
  if (output === null || typeof output !== "object") return String(output ?? "");
  const o = output as Record<string, unknown>;
  // The holder's own word on what the command's folder got (lane XC step 3b: why it ran without access to it).
  const note = typeof o.note === "string" && o.note !== "" ? `(${o.note})` : "";
  if (typeof o.error === "string" && (typeof o.message === "string" || Object.keys(o).length <= 2)) {
    return `Error: ${o.error}${typeof o.message === "string" ? `: ${o.message}` : ""}${note === "" ? "" : `\n${note}`}`;
  }
  if (tool === "Bash") {
    const out = [o.stdout, o.stderr].map((s) => (typeof s === "string" ? s.replace(/\n+$/, "") : "")).filter((s) => s !== "").join("\n");
    const notes = [o.timedOut === true ? "(timed out)" : "", o.aborted === true ? "(stopped)" : "", typeof o.code === "number" && o.code !== 0 ? `Exit code ${o.code}` : "", note].filter((s) => s !== "");
    return [out, ...notes].filter((s) => s !== "").join("\n");
  }
  if (tool === "Glob" && Array.isArray(o.paths)) {
    const paths = o.paths.filter((p): p is string => typeof p === "string");
    return paths.length === 0 ? "No files found" : `${paths.join("\n")}${o.truncated === true ? "\n(more files: narrow the pattern)" : ""}`;
  }
  if (tool === "Grep" && Array.isArray(o.matches)) {
    const lines = o.matches.map((m) => (m !== null && typeof m === "object" ? `${String((m as { path?: unknown }).path)}:${String((m as { line?: unknown }).line)}:${String((m as { text?: unknown }).text)}` : "")).filter((l) => l !== "");
    return lines.length === 0 ? "No matches found" : `${lines.join("\n")}${o.truncated === true ? "\n(more matches: narrow the search)" : ""}`;
  }
  return JSON.stringify(output);
}

export class TreeDoor {
  readonly #h: DoorHost;
  readonly #router: TreeRouter;
  readonly #tree: DoorTreeDeps;

  constructor(host: DoorHost, router: TreeRouter, tree: DoorTreeDeps) {
    this.#h = host;
    this.#router = router;
    this.#tree = tree;
  }

  /** The tree context of a call that goes to (or from) another computer: whose it is, the level the holder judges at, this
   *  computer's judgement of what it does on this disk, and the pause and the lease again after a card's answer. */
  #treeCtxFor(o: { callId: string; judged: string; cwd?: string; attached?: true; level: Level; signal: AbortSignal }) {
    return {
      session: this.#h.sessionId, sessionKind: this.#h.sessionKind, ...(this.#h.bot === undefined ? {} : { bot: this.#h.bot }),
      callId: o.callId, ...(o.cwd === undefined ? {} : { cwd: o.cwd }), ...(o.attached === undefined ? {} : { attached: o.attached }), signal: o.signal, level: o.level,
      // This computer's judgement for what the call does on this disk (lane XC's C), made here, never sent.
      ...((here) => (here === undefined ? {} : { here }))(this.#h.here(o.judged, o.signal)),
      ...(this.#h.origin() === undefined ? {} : { origin: this.#h.origin()! }),
      // A holder's card for this call going up or down on this computer: the one hook, never sent over a link.
      ...(this.#tree.onCard === undefined ? {} : { cardNotice: (n: { state: "up" | "down"; computer: string }) => this.#tree.onCard!({ callId: o.callId, state: n.state, computer: n.computer }) }),
      ...(this.#h.epoch === undefined ? {} : { epoch: this.#h.epoch() }),
      // After the user's answer on the holder's card, before the call goes with it: the pause and the lease again.
      afterAnswer: async () => {
        const stop = await this.#h.gate(o.signal);
        if (stop !== undefined) throw new Error(stop);
      },
    };
  }

  /** The level the holder judges at, never wider than any of (the review's blocker 2, the controller's ruling): the
   *  session's own (a side thread's or a routine's), the bot's level on the computer it runs on, the holder's. */
  #levelFor(computers: readonly string[]): Level {
    const dir = this.#tree.directory;
    const actor = sessionActor(this.#h.sessionKind, this.#h.bot);
    const levels = [this.#h.level, ...[this.#h.computer, ...computers].map(name => {
      const c = dir.get(name);
      return c && targetLevel(c, actor);
    })].filter((l): l is Level => l !== undefined);
    return strictestLevel(levels) ?? "read-only";
  }

  /** This computer's own floor for a file tool's write there (`remoteFloor`). None where the level has no sandbox on that environment: there it judges the
   *  write itself, as it does a command's and as this computer does its own (`tree/peer-open.ts`). */
  #floor(computer: string, tool: string, input: unknown, cwd?: string): string | undefined {
    const os = this.#tree.directory.get(computer)?.os;
    return os !== undefined && opensAt(this.#levelFor([computer]), os) ? undefined : this.#tree.remoteFloor?.(tool, input, cwd);
  }

  /** THE DOOR's body: a call that goes to another computer, whichever way it came (the runtime's hook, `#handOff`, or a
   *  direct call, `dispatchRoutedCall`). One place for this computer's checks before anything runs there (its floor for a
   *  write that runs later, the pause and the lease, a plugin's card), the level, the tree context and the holder's own
   *  judgement, then the run and what the model is told of it. `allowCopy`: a Read of a picture or a PDF may come back as
   *  a copy here (the hook's way, which the runtime's own Read shows). */
  async runOnOther(
    call: { name: string; input: unknown; callId: string },
    route: Extract<TreeRoute, { kind: "other" }>,
    pre: { ask?: string; askBy?: string },
    signal: AbortSignal,
    allowCopy: boolean,
    run?: RoutedRun,
  ): Promise<RoutedOutcome> {
    const { name, callId } = call;
    // The input as it runs there: a path the router read as the attached computer's is its tree path now.
    const input = route.input ?? call.input;
    const tools = this.#tree.tools;
    if (tools === undefined) return { kind: "denied", reason: "the other environments' files can't be reached from here" };
    // An agent knows the computers as environments, in either shell mode.
    if (!route.online) return { kind: "answered", text: `Error: environment offline: ${route.computer} is offline`, isError: true };
    // This computer's own floors for the call, before anything runs there (the review's should-fix 3): a write by a
    // file tool to a place that runs later is refused by name, as bot-check refuses it for a path it can't resolve.
    const floor = this.#floor(route.computer, name, input, route.cwd);
    if (floor !== undefined) return { kind: "denied", reason: floor };
    // The pause and the lease again, right before the call goes (the earlier hooks took time).
    const held = await this.#h.gate(signal);
    if (held !== undefined) return { kind: "denied", reason: held };
    // A plugin's ask (its hook here, on this computer): the card is this computer's, raised here before anything
    // goes, for every tool, reads included (the holder never asks about a read). A no stops the call. The holder's
    // own card, where its rules ask, still follows: two askers, two cards.
    if (pre.ask !== undefined) {
      const askHere = this.#tree.askHere;
      if (askHere === undefined) return { kind: "denied", reason: `a plugin asks before this call, and its card can't be shown here for a call on ${route.computer}` };
      const yes = await askHere({ ctx: this.#h.askContext!(), tool: name, input: input, computer: route.computer, reason: pre.ask, ...(pre.askBy === undefined ? {} : { plugin: pre.askBy }), origin: this.#h.origin(), signal });
      if (!yes) return { kind: "denied", reason: `${name} was refused: the person declined the plugin's card for it` };
      const after = await this.#h.gate(signal);
      if (after !== undefined) return { kind: "denied", reason: after };
    }
    const level = this.#levelFor([route.computer]);
    const before = this.#router.treeCwd;
    const command = typeof (input as { command?: unknown } | null)?.command === "string" ? (input as { command: string }).command : JSON.stringify(input ?? null);
    const treeCtx = this.#treeCtxFor({ callId, judged: command, ...(route.cwd === undefined ? {} : { cwd: route.cwd }), ...(this.#router.shell === "attached" && name === "Bash" ? { attached: true as const } : {}), level, signal });
    // A script's patch: worked out here on that environment's files, made there in one call, all of it or nothing (`patch.ts`).
    if (name === "apply_patch") {
      const patch = (input as { patch?: unknown } | null)?.patch;
      if (tools.files === undefined || typeof patch !== "string") return { kind: "denied", reason: tools.files === undefined ? "this environment can't reach another's files here" : "apply_patch needs the patch text (patch)" };
      const on = this.#filesOn(route, route.cwd ?? `home/${route.computer}`, tools.files(treeCtx));
      const r = await applyTreePatch(patch, on.files, on, { ...(on.lost === undefined ? {} : { lost: on.lost }), oneByOne: false });
      return r.refused === true ? { kind: "denied", reason: `${route.computer}: ${r.text}`, held: true } : { kind: "answered", text: r.isError ? `Error: ${route.computer}: ${r.text}` : r.text, isError: r.isError };
    }
    // A picture or a PDF on another computer: its bytes come here into a copy the engine names, and the runtime's own
    // Read shows that copy (the same code, limits, shrinking and PDF note as a file of this computer's).
    if (allowCopy && name === "Read" && tools.fetchShownLocally !== undefined) {
      let copied: { path: string; original: string } | undefined;
      try {
        copied = this.#h.copyForRead === undefined ? undefined : await this.#h.copyForRead(tools.fetchShownLocally.bind(tools), input, treeCtx, callId);
      } catch (e) {
        return { kind: "answered", text: `Error: ${route.computer}: ${e instanceof Error ? e.message : String(e)}`, isError: true };
      }
      if (copied !== undefined) {
        const updatedInput = { ...(input as Record<string, unknown>), file_path: copied.path };
        return { kind: "copied", updatedInput, path: copied.path, original: copied.original };
      }
    }
    // A command that goes on while the turn does: the engine keeps it, and tells its end (`far-commands.ts`).
    const far = run === undefined && (name === "Monitor" || (name === "Bash" && (input as { run_in_background?: unknown } | null)?.run_in_background === true)) ? this.#tree.far?.() : undefined;
    const device = far === undefined ? undefined : this.#tree.deviceOf?.(route.computer);
    if (far !== undefined && device !== undefined && far.takes(this.#h.sessionId)) {
      const said = await far.start({
        session: this.#h.sessionId, callId, device, computer: route.computer, tool: name as "Bash" | "Monitor", input: input as Record<string, unknown>,
        run: async (i, onOutput, own) => {
          const ctx = this.#treeCtxFor({ callId, judged: command, ...(route.cwd === undefined ? {} : { cwd: route.cwd }), ...(this.#router.shell === "attached" ? { attached: true as const } : {}), level, signal: own });
          const r = await tools.run("Bash", i, { ...ctx, background: true, onOutput });
          return { kind: "answered", text: treeResultText("Bash", r.output), isError: r.isError, raw: r.output };
        },
      }, signal);
      return { kind: "answered", ...said };
    }
    if (name === "Monitor") return { kind: "denied", reason: `Monitor can't watch a command on ${route.computer} now` };
    let r: TreeToolResult;
    try {
      // A command that keeps its input open and has no default time limit (`startRoutedCall`).
      r = await tools.run(name, input, run === undefined ? treeCtx : { ...treeCtx, stdin: true, background: true, onOutput: run.onOutput });
    } catch (e) {
      // The link dropped under a command already running there: its own plain line (the holder stopped it).
      if (run !== undefined && e instanceof ContractError && (e.detail as { lost?: unknown } | undefined)?.lost === true) return { kind: "answered", text: e.message, isError: true };
      return { kind: "answered", text: `Error: ${route.computer}: ${e instanceof Error ? e.message : String(e)}`, isError: true };
    }
    let text = treeResultText(name, r.output);
    if (name === "Bash") {
      this.#router.settled(route, r.cwd);
      const after = this.#router.treeCwd;
      const head: string[] = [];
      if (after !== before) head.push(after !== undefined ? `now on ${r.computer}: ${after} (the commands after this run there; file tools need the full path: ${after}/…)` : `back on ${this.#h.computer}: the commands after this run here`);
      // Only the folder the command started in is kept: a `cd` of its own inside it moved the shell, which is not tracked.
      if (r.movedInside === true && r.cwd !== undefined) head.push(`the command changed folder inside it: only the folder it started in, ${r.cwd}, is kept; the next command starts there`);
      if (head.length > 0) text = `${head.join("\n")}\n${text}`;
      // It failed and names another computer's path: where that path is, and how to use it.
      const hint = r.isError || treeBashFailed(r.output) ? this.#h.elsewhereHint?.(input, r.computer) : undefined;
      if (hint !== undefined) text = `${text}\n${hint}`;
    }
    // A read miss can suggest an attachment, but never probes the session host.
    if (r.isError && READ_TOOLS.has(name) && this.#router.shell === "attached" && this.#h.hereHint !== undefined && typeof r.output === "object" && r.output !== null && (r.output as { error?: unknown }).error === "not_found") {
      const given = (call.input as { file_path?: unknown; path?: unknown } | null)?.file_path ?? (call.input as { path?: unknown } | null)?.path;
      if (typeof given === "string") {
        const there = await this.#h.hereHint(given).catch(() => undefined);
        if (there !== undefined) text = `${text}\nIf you meant ${there}, call attach_environment with ${this.#tree.directory.self()} first.`;
      }
    }
    if (r.isError && typeof r.output === "object" && r.output !== null && (r.output as { error?: unknown }).error === "refused") return { kind: "denied", reason: text, held: true };
    return { kind: "answered", text, isError: r.isError, ...(run === undefined ? {} : { raw: r.output }) };
  }

  /** THE DOOR for a call that is not the runtime's own hook: one entry for a direct call and for a nested one (a script
   *  tool's), with what the hook path gives a call to another computer: the plugins' `tool.before` (a deny refuses, a
   *  rewrite is what runs, an ask raises this computer's card), the router (the attached environment), this computer's floor, the pause and the lease, the level, the holder's own judgement and
   *  cards, the person's read rules (on the holder), and the plugins' `tool.after`.
   *
   *  `answered`: it ran on another computer; `denied`: it was refused before anything ran there (or the holder refused it);
   *  `local`: it runs on THIS computer: the caller runs its own tool, on `input` when the router rewrote a tree path of this
   *  computer to its real path. Only Bash, Read, Write, Edit, Glob and Grep go through the tree. */
  async dispatchRoutedCall(call: RoutedCall, signal: AbortSignal, run?: RoutedRun): Promise<RoutedOutcome> {
    if (this.#tree.tools === undefined) return { kind: "local" };
    const { name, callId } = call;
    const before = await this.#h.hooks.toolBefore(this.#h.hookSession, { name, callId }, call.input, signal);
    if (before.deny !== undefined) return { kind: "denied", reason: before.deny };
    const input = before.input;
    const own = call.environment_id === undefined ? undefined : this.environmentNameOf(call.environment_id);
    if (own !== undefined && "refused" in own) return { kind: "denied", reason: own.refused };
    const route = this.#router.route(name, input, own === undefined ? {} : { computer: own.name });
    if (route.kind === "refused") return { kind: "denied", reason: route.reason };
    if (route.kind === "local") return { kind: "local", input };
    if (route.kind === "here") return { kind: "local", input: route.input };
    const out = await this.runOnOther({ name, input, callId }, route, { ...(before.ask === undefined ? {} : { ask: before.ask }), ...(before.askBy === undefined ? {} : { askBy: before.askBy }) }, signal, false, run);
    if (out.kind !== "answered") return out;
    try {
      const changed = await this.#h.hooks.toolAfter(this.#h.hookSession, { name, callId }, input, out.text, signal);
      if (typeof changed === "string") return { ...out, text: changed };
    } catch { /* a hook never fails the call */ }
    return out;
  }

  /** A Bash call through the door that stays open: it runs with `stdin: true` and no default time limit (the carrier's `tool.run`),
   *  its output comes to `opts.onOutput` as it arrives, and `input` feeds it (`tool.input`). It goes exactly where `dispatchRoutedCall`
   *  sends the same call (the plugins' hooks, the router, this computer's floor, the pause and the lease, the level, the holder's own
   *  judgement and cards, the read rules there), and the card flow is the same: `done` settles after the person's answer. `opts.signal`
   *  aborted cancels it there (`tool.cancel`). Nothing here waits on the engine's main thread. */
  async startRoutedCall(call: RoutedCall, opts: { onOutput(chunk: Uint8Array, stream: "stdout" | "stderr"): void; signal: AbortSignal }): Promise<RoutedStart> {
    const enc = new TextEncoder();
    const done: Promise<RoutedOutcome> = this.dispatchRoutedCall(call, opts.signal, {
      onOutput: (chunk, stream) => { try { opts.onOutput(enc.encode(chunk), stream); } catch { /* a listener never fails the command */ } },
    }).catch((e: unknown): RoutedOutcome => ({ kind: "answered", text: `Error: ${e instanceof Error ? e.message : String(e)}`, isError: true }));
    let settled = false;
    void done.then(() => { settled = true; });
    const tools = this.#tree.tools;
    const session = this.#h.sessionId;
    let closed = false;
    return {
      done,
      input: async (data, eof = false, callSignal) => {
        if (closed || settled) throw new ContractError("refused", TOOL_INPUT_CLOSED);
        if (tools?.input === undefined) throw new ContractError("refused", "this environment can't send input to a command in another environment");
        // The command registers with its link a moment after it starts: the hooks, the connection and, when that computer asks the person first,
        // the person's answer come before. Input sent in that time waits for it, as long as the command is still on its way: until it
        // ends, or the command's own signal or this call's `callSignal` aborts (then it says it is only waiting).
        for (;;) {
          try {
            await tools.input(session, call.callId, data, eof);
            if (eof) closed = true;
            return;
          } catch (e) {
            const notYet = e instanceof ContractError && e.code === "refused" && e.message === TOOL_INPUT_CLOSED && !settled;
            if (!notYet) throw e;
            if (callSignal?.aborted === true || opts.signal.aborted) {
              throw new ContractError("refused", `${call.environment_id ?? this.#router.attachedTo ?? "the other environment"} hasn't started this command yet (it may be waiting for the person's answer); send the input again after it runs`);
            }
            await new Promise<void>((r) => setTimeout(r, 50));
          }
        }
      },
    };
  }

  /** The files of the computer a session is attached to, for `apply_patch`: the tree's own file calls with this call's options
   *  (`TreeTools.files`), after the router's look at that computer and folder, this computer's floor for a write there (per path), the
   *  pause and the lease, and the level. `denied`: why nothing may go there; `local`: that computer is this one. */
  async patchFiles(spec: { callId: string; computer: string; folder: string }, signal: AbortSignal): Promise<RoutedFiles> {
    const tools = this.#tree.tools;
    if (tools?.files === undefined) return { kind: "denied", reason: "this environment can't reach another's files here" };
    const route = this.#router.route("Write", { file_path: `${spec.folder.replace(/\/+$/, "")}/.patch`, content: "" }, { computer: spec.computer });
    if (route.kind === "refused") return { kind: "denied", reason: route.reason };
    if (route.kind === "local" || route.kind === "here") return { kind: "local" };
    if (!route.online) return { kind: "denied", reason: `Error: environment offline: ${route.computer} is offline` };
    const held = await this.#h.gate(signal);
    if (held !== undefined) return { kind: "denied", reason: held };
    const ctx = this.#treeCtxFor({ callId: spec.callId, judged: "apply_patch", cwd: spec.folder, level: this.#levelFor([route.computer]), signal });
    return this.#filesOn(route, spec.folder, tools.files(ctx));
  }

  /** `bare` for a patch on `route`'s environment: each path is on it, and passes this environment's floor for a write there. */
  #filesOn(route: Extract<TreeRoute, { kind: "other" }>, folder: string, bare: TreeFiles): Extract<RoutedFiles, { kind: "files" }> {
    // The patch is for THIS computer: a path (a `..` has been resolved by now) that is on another is refused before anything is written, whatever
    // the holder of that other computer would say, so it never rides this call's level and checks.
    const forThis = (path: string): void => {
      let on: string | undefined;
      try { on = bare.computerOf(path); } catch { on = undefined; }
      if (on !== route.computer) throw new Error(`this patch is for ${route.computer}; ${path} ${on === undefined ? "isn't in the folder tree" : `is on ${on}`}`);
    };
    const floor = (path: string): void => {
      forThis(path);
      const refused = this.#floor(route.computer, "Write", { file_path: path }, route.cwd);
      if (refused !== undefined) throw new Error(`${path}: ${refused}`);
    };
    const files: TreeFiles = {
      ...bare,
      stat: async (p) => { forThis(p); return bare.stat(p); },
      statNoFollow: async (p) => { forThis(p); return bare.statNoFollow(p); },
      readText: async (p) => { forThis(p); return bare.readText(p); },
      writeText: async (p, t) => { floor(p); return bare.writeText(p, t); },
      remove: async (p) => { floor(p); return bare.remove(p); },
      ...(bare.patch === undefined ? {} : { patch: async (changes) => {
        for (const c of changes) { floor(c.path); if (c.from !== undefined) floor(c.from.path); }
        return bare.patch!(changes);
      } }),
    };
    // A patch's path is read as a file tool's is (`TreeRouter.route` on a Write): `/…`, `~` and `C:\\…` are the computer's own (its disk, as
    // `disk/<Computer>/…`, when outside its home), a tree path names itself, and a relative one is the folder's. One answer for both tools.
    const resolve = (cwd: string, path: string): string => {
      const at = this.#router.route("Write", { file_path: path, content: "" }, { computer: route.computer });
      if (at.kind === "refused") throw new Error(at.reason);
      if (at.kind !== "other") throw new Error(attachFirst(this.#tree.directory.self()));
      if (typeof at.input?.file_path === "string") return posix.normalize(at.input.file_path);
      return at.cwd === undefined ? posix.normalize(path) : posix.normalize(posix.join(cwd, path));
    };
    return { kind: "files", computer: route.computer, folder, resolve, files, lost: this.#lost };
  }
  readonly #lost = new LostPatches();

  /** A call's own `environment_id` as the computer's name: one environment it fits (`matchEnvironment`, not strict), refused when
   *  it fits two; one it fits none of goes on as it was given, for the router's own refusal that names the environments. */
  environmentNameOf(id: string): { name: string } | { refused: string } {
    const tree = this.#tree;
    const all = environmentsOf({ directory: tree.directory, names: () => tree.names?.() ?? [tree.directory.self()], ...(tree.phones === undefined ? {} : { phones: tree.phones() }) });
    const m = matchEnvironment(all, id, false);
    if ("found" in m) return { name: m.found.entry.name };
    if ("ambiguous" in m) return { refused: `environment_id ${id} fits ${m.ambiguous.length} environments: ${m.ambiguous.map((e) => `${e.entry.name} (${e.device ?? e.entry.environment_id})`).join(", ")}; name one by its full id` };
    return { name: id };
  }

  /** The one line a command answers when it would run on a phone (`phoneNoShellLine`): the attached one, or the call's own
   *  `environment_id` when that names a phone; undefined otherwise. In memory. */
  phoneLineFor(environmentId?: string): string | undefined {
    if (this.#router.shell !== "attached") return undefined;
    let phone: { name: string } | undefined = this.#router.attachedPhone;
    if (environmentId !== undefined) {
      const own = this.environmentNameOf(environmentId);
      phone = "name" in own ? this.#tree.phones?.().find((p) => p.name === own.name) : undefined;
    }
    return phone === undefined ? undefined : phoneNoShellLine(phone.name, this.#tree.directory.self());
  }

  /** The harness also routes local work before it calls its own shell or patch writer. */
  routeHere(name: "Write" | "Bash", input: Record<string, unknown>) {
    return this.#router.route(name, input);
  }

  /** transfer_files' input with each `home/<environment_id>/…` under that environment's name. */
  #transferByName(input: unknown): unknown {
    if (input === null || typeof input !== "object") return input;
    const tree = this.#tree;
    const all = environmentsOf({ directory: tree.directory, names: () => tree.names?.() ?? [tree.directory.self()], ...(tree.phones === undefined ? {} : { phones: tree.phones() }) });
    const i = input as { from?: unknown; to?: unknown };
    const named = (p: unknown) => (typeof p === "string" ? withEnvironmentName(p, all) : Array.isArray(p) ? p.map((x) => (typeof x === "string" ? withEnvironmentName(x, all) : x)) : p);
    return { ...i, from: named(i.from), to: named(i.to) };
  }

  /** `send_file` for this session (`sessions/send-file-tool.ts`), or undefined where the host gave it no checks
   *  or no way to record: offered in attached and by-folder sessions alike, unlike the environment tools below. */
  sendFileTool(): CoreToolDef | undefined {
    const files = this.#files();
    return files === undefined ? undefined : sendFileTool(files);
  }

  #files(sent?: { of?: string; replyTo?: string }): SendFileToolDeps | undefined {
    const checks = this.#h.replyFiles?.();
    if (checks === undefined || this.#h.recordReplyFiles === undefined || this.#router === undefined) return undefined;
    const host = this.#h;
    return {
      checks,
      record: (entries, caption) => host.recordReplyFiles!(entries, caption, sent),
      resolve: async (given) => this.#resolveSendFile(given),
    };
  }

  readonly #keptAs = new Map<string, string>();
  /** The library's id of a file a bot named by its path in its message. */
  keptAs(path: string): string | undefined { return this.#keptAs.get(path); }

  /** The files a bot named in its message (`bots/file-forms.ts`), or sent with one (`sent`: that message, or the one the files answer), shown as `send_file`
   *  shows them; of one content only one id. An event holds ten: files without words are one message all the same, those after the first ten are said to
   *  belong to it (`first`: the message just recorded). */
  async showFiles(givens: readonly (string | Given)[], caption?: string, sent?: { of?: string; replyTo?: string; first?(): string | undefined }): Promise<Required<Omit<Shown, "unrecorded">>> {
    let { first, ...at } = sent ?? {}, files = this.#files(sent === undefined ? undefined : at);
    const all = { shown: [] as string[], notShown: [] as string[], ids: new Map<string, string>(), names: new Map<string, string>(), notKept: [] as string[] };
    const given = (g: string | Given) => (typeof g === "string" ? g : g.given);
    if (files === undefined) return { ...all, notShown: givens.map((g) => `${given(g)}: files can't be shown in this conversation.`) };
    for (let i = 0; i < givens.length; i += REPLY_FILE_SEND_TOOL_MAX) {
      const some = givens.slice(i, i + REPLY_FILE_SEND_TOOL_MAX);
      const r = await showFiles(files, some, all.shown.length === 0 ? caption : undefined, undefined, { once: true });
      if (r.unrecorded !== undefined) { all.notShown.push(...some.map((g) => `${given(g)}: it could not be shown right now.`)); continue; }
      all.shown.push(...r.shown);
      if (first !== undefined && at.of === undefined && r.shown.length > 0) { const of = first(); if (of !== undefined) { at = { of }; files = this.#files(at) ?? files; } }
      all.notShown.push(...r.notShown);
      all.notKept.push(...(r.notKept ?? []));
      for (const [g, id] of r.ids ?? []) { all.ids.set(g, id); this.#keptAs.set(g, id); }
      for (const [g, name] of r.names ?? []) all.names.set(g, name);
    }
    return all;
  }

  /** Files put into the library, shown to nobody (`bots/messages/upload.ts`). None: files can't go in there from this session. */
  async uploadFiles(paths: readonly string[], keeping: Keeping = { once: true }): Promise<SentFileOutcome[] | undefined> {
    const files = this.#files();
    if (files?.checks.keep === undefined) return undefined;
    const done: SentFileOutcome[] = [];
    for (let i = 0; i < paths.length; i += REPLY_FILE_SEND_TOOL_MAX) done.push(...await checkFiles(files, paths.slice(i, i + REPLY_FILE_SEND_TOOL_MAX), { keeping }));
    for (const o of done) if (o.entry?.file !== undefined) files.checks.madeFrom?.(o.entry.file, o.entry);
    return done;
  }

  /** The ids in `text` that a tool named beside a file it saved: those files go into the library now (`sessions/file-by-id.ts`). */
  async keepNamed(text: string): Promise<void> {
    const ids = fileIdsIn(text).slice(0, 4 * REPLY_FILE_SEND_TOOL_MAX), promised = ids.length === 0 ? undefined : this.#h.replyFiles?.()?.promised;
    if (promised === undefined) return;
    for (const id of ids) {
      const path = await promised(id).catch(() => undefined);
      if (path !== undefined) await this.uploadFiles([path], { as: id });
    }
  }

  /** Whether this session's files can go into the library. */
  get keeps(): boolean { return this.#h.replyFiles?.()?.keep !== undefined; }

  /** One `send_file` path as this session's file tools would read it: routed exactly as a Read is (`route`), then
   *  either a real path here or the folder-tree place on the computer that holds it. */
  async #resolveSendFile(given: string): Promise<{ place: { path: string } | { tree: string }; picture: boolean } | { refused: string }> {
    const router = this.#router;
    if (router === undefined) return { refused: "That isn't a place MOSS can name." };
    let r: TreeRoute;
    try {
      r = router.route("Read", { file_path: given });
    } catch {
      return { refused: "That isn't a place MOSS can name." };
    }
    if (r.kind === "refused") return { refused: r.reason };
    const picture = isPictureName(given.replace(/\\/g, "/").split("/").pop() ?? given);
    if (r.kind === "here") {
      const p = (r.input as { file_path?: unknown } | undefined)?.file_path;
      return { place: { path: typeof p === "string" ? p : given }, picture };
    }
    if (r.kind === "other") {
      const input = r.input as { file_path?: unknown } | undefined;
      let tree = typeof input?.file_path === "string" ? input.file_path : undefined;
      if (tree === undefined) {
        if (/^(home|disk|bots)\//.test(given)) tree = given;
        else if (!given.startsWith("/") && !given.startsWith("~") && !/^[A-Za-z]:[\\/]/.test(given)) {
          tree = posix.normalize(posix.join(r.cwd ?? `home/${r.computer}`, given));
        } else {
          return { refused: `${given} is on ${r.computer}, and MOSS couldn't name its folder there.` };
        }
      }
      return { place: { tree }, picture };
    }
    // local: the attached computer is this one. An absolute path is its own; a relative one starts in the
    // session's folder here.
    if (given.startsWith("/") || given.startsWith("~/") || /^file:/i.test(given) || /^[A-Za-z]:[\\/]/.test(given)) {
      const home = this.#tree.directory.get(this.#tree.directory.self())?.home;
      if (home === undefined && given.startsWith("~/")) return { refused: "That isn't a place MOSS can name." };
      const at = writtenPlace(given, home ?? "");
      return at === undefined ? { refused: "That isn't a place MOSS can name." } : { place: at, picture };
    }
    const folder = this.#h.folder ?? this.#tree.directory.get(this.#tree.directory.self())?.home;
    if (folder === undefined) return { refused: "That isn't a place MOSS can name." };
    return { place: { path: posix.normalize(posix.join(folder.replace(/\\/g, "/"), given)) }, picture };
  }

  /** A snapshot for the opening prompt. Use the same names, IDs and phones as list_environments. */
  openingEnvironments() {
    const tree = this.#tree;
    return environmentsOf({ directory: tree.directory, names: () => tree.names?.() ?? [tree.directory.self()], phones: tree.phones?.() })
      .map(({ entry: e, device }) => ({
        name: e.name, id: device === undefined ? undefined : e.environment_id, os: e.os === "unknown" ? undefined : e.os,
        online: e.status === "online", phone: e.kind === "phone",
      }));
  }

  /** An attached session's own tools (`list_environments`, `attach_environment`, `transfer_files`): none in a by-folder one.
   *  `send_file` rides along in both: showing a file is not an environment act. `sendFile: false`: a bot, which names files in its message. */
  computerTools(o: { sendFile?: false; builtIns?: true; otherToolsOn?: (computer: string) => number } = {}): readonly CoreToolDef[] {
    const router = this.#router;
    const tree = this.#tree;
    const sendFile = o.sendFile === false ? undefined : this.sendFileTool();
    const getFile = this.#h.getFile?.(() => router !== undefined && tree !== undefined && router.shell === "attached" && router.attachedTo !== tree.directory.self());
    const files = [...(sendFile === undefined ? [] : [sendFile]), ...(getFile === undefined ? [] : [getFile])];
    if (router === undefined || tree === undefined || router.shell !== "attached") return files;
    return [...computerTools({
      router, directory: tree.directory, names: () => tree.names?.() ?? [tree.directory.self()],
      ...(tree.phones === undefined ? {} : { phones: () => tree.phones!() }),
      transfer: (input, signal) => this.#transferFiles(input, signal),
      attached: async (computer) => {
        // By device id, so a rename or a restart keeps it; by name only where no device is known.
        const device = router.attachedDevice ?? tree.deviceOf?.(computer);
        tree.attachments?.set(this.#h.sessionId, device ?? computer);
        if (device !== undefined) this.#h.attachedChanged?.(device);
        try { this.#h.visitedChanged?.(router.visitedRecord); } catch { /* recorded at the next attach */ }
        await this.applyRuntimeHints();
      },
      checkFolder: (folder) => this.#checkAttachFolder(folder),
      ...(o.builtIns === true ? { builtIns: true as const } : {}),
      ...(o.otherToolsOn === undefined ? {} : { otherToolsOn: o.otherToolsOn }),
    }), ...files];
  }

  /** `view_image`: a picture as the session's computer holds it: on the attached computer, its bytes come through the door as a Read of
   *  a picture's do (`fetchShownLocally`, judged by that computer, the pause and the lease asked first); a path of this computer's is
   *  `local`, which the caller reads here (after its own judgement). Bounded (`VIEW_IMAGE_MAX`); never blocks the engine. */
  async readPicture(path: string, signal: AbortSignal, computer?: string): Promise<{ kind: "image"; mimeType: string; data: string; computer: string } | { kind: "local"; path: string } | { kind: "error"; text: string }> {
    const input = { file_path: path };
    const dot = path.lastIndexOf(".");
    if (dot <= path.lastIndexOf("/") || IMAGE_MIME[path.slice(dot).toLowerCase()] === undefined) return { kind: "error", text: `${path} isn't a picture view_image can show (${Object.keys(IMAGE_MIME).join(", ")})` };
    const route = this.#router.route("Read", input, computer === undefined ? {} : { computer });
    if (route.kind === "refused") return { kind: "error", text: route.reason };
    if (route.kind === "local") return { kind: "local", path };
    if (route.kind === "here") return { kind: "local", path: String((route.input as { file_path?: unknown }).file_path ?? path) };
    const tools = this.#tree.tools;
    if (tools?.fetchShownLocally === undefined) return { kind: "error", text: `this environment can't bring a picture from ${route.computer}` };
    if (!route.online) return { kind: "error", text: `Error: environment offline: ${route.computer} is offline` };
    const held = await this.#h.gate(signal);
    if (held !== undefined) return { kind: "error", text: held };
    const ctx = this.#treeCtxFor({ callId: crypto.randomUUID(), judged: `view_image ${path}`, ...(route.cwd === undefined ? {} : { cwd: route.cwd }), level: this.#levelFor([route.computer]), signal });
    const chunks: Uint8Array[] = [];
    let ext = "";
    try {
      const got = await tools.fetchShownLocally(route.input ?? input, ctx, VIEW_IMAGE_MAX, { begin: async (e) => { ext = e; }, part: async (b) => { chunks.push(b); } });
      if (got === undefined) return { kind: "error", text: `${path} isn't a picture view_image can show (${Object.keys(IMAGE_MIME).join(", ")})` };
      if (got.kind !== "an image") return { kind: "error", text: `${path} is ${got.kind}, not a picture` };
      const mimeType = IMAGE_MIME[ext.toLowerCase()];
      if (mimeType === undefined) return { kind: "error", text: `${path} isn't a picture view_image can show (${Object.keys(IMAGE_MIME).join(", ")})` };
      return { kind: "image", mimeType, data: Buffer.concat(chunks).toString("base64"), computer: route.computer };
    } catch (e) {
      return { kind: "error", text: `Error: ${route.computer}: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  /** Gives the runtime the session's computer names for its lock key (`BotDriverDeps.tree.runtimeHints`), when the seam is
   *  connected. In memory; never throws. */
  async applyRuntimeHints(): Promise<void> {
    const sink = this.#tree.runtimeHints;
    if (sink === undefined || this.#router === undefined || this.#router.shell !== "attached") return;
    try { await sink.apply(this.#h.sessionId, runtimeComputerHints(this.#h.computer, this.#router.attachedTo)); } catch (e) { this.#h.log(`bot driver ${this.#h.sessionId}: the runtime's environment hints weren't applied: ${e instanceof Error ? e.message : String(e)}`); }
  }

  /** `attach_environment`'s folder: the tree's own look (`TreeTools.checkFolder`), through the same context as any call. */
  async #checkAttachFolder(folder: string): Promise<string | undefined> {
    const tools = this.#tree.tools;
    if (tools?.checkFolder === undefined) return undefined;
    const stop = new AbortController();
    const held = await this.#h.gate(stop.signal);
    if (held !== undefined) return held;
    const computer = this.#tree.directory.get(folder.split("/")[1] ?? "")?.name ?? "";
    return tools.checkFolder(folder, this.#treeCtxFor({ callId: crypto.randomUUID(), judged: `attach_environment ${folder}`, cwd: folder, level: this.#levelFor(computer === "" ? [] : [computer]), signal: stop.signal }));
  }

  /** THE LOCK KEY: the device id of the computer a call runs on, for G4's script tool's lock (one per computer). Pure: the
   *  directory, the attach state and the call's own text, no change to the router and no I/O; the same routing
   *  `dispatchRoutedCall` uses (`TreeRouter.computerOf` asks `route` of a copy). Attached: the current environment; by-folder: the computer the paths or the leading `cd` name. A `cp`/`mv` between
   *  computers and `transfer_files` take the destination's. A paired computer that is off still answers its own id. */
  computerFor(call: { name: string; input: unknown; environment_id?: string }): string {
    const tree = this.#tree;
    const own = call.environment_id === undefined ? undefined : this.environmentNameOf(call.environment_id);
    // transfer_files names an environment by its id as it names it by its name (`withEnvironmentName`, as the tool itself reads it).
    const input = call.name === "transfer_files" ? this.#transferByName(call.input) : call.input;
    const name = this.#router.computerOf(call.name, input, own === undefined || "refused" in own ? {} : { computer: own.name });
    return tree?.deviceOf?.(name) ?? tree?.deviceOf?.(this.#h.computer) ?? name;
  }

  /** `transfer_files` (`tree/computer-tools.ts`): through the same checks as any call to another computer: the pause and the
   *  lease, the level, this computer's judgement of what leaves or lands on its disk, the holders' cards. */
  async #transferFiles(input: { from: string | string[]; to?: string; move?: boolean; delete?: true }, signal: AbortSignal | undefined): Promise<{ text: string; isError: boolean }> {
    const tools = this.#tree.tools;
    if (tools?.transferFiles === undefined) return { text: "files can't be carried between environments from here", isError: true };
    const stop = new AbortController();
    const signals = signal === undefined ? stop.signal : AbortSignal.any([signal, stop.signal]);
    const held = await this.#h.gate(signals);
    if (held !== undefined) return { text: held, isError: true };
    const dir = this.#tree.directory;
    const names = [...(this.#tree.names?.() ?? [])].filter((n) => dir.get(n) !== undefined && n !== this.#h.computer);
    const cwd = this.#router.attachedFolder ?? `home/${this.#h.computer}`;
    const treeCtx = this.#treeCtxFor({ callId: crypto.randomUUID(), judged: `transfer_files ${JSON.stringify(input)}`, cwd, level: this.#levelFor(names), signal: signals });
    try {
      const r = await tools.transferFiles(input, treeCtx);
      return { text: typeof r.output === "string" ? (r.output === "" ? "Done." : r.output) : treeResultText("transfer_files", r.output), isError: r.isError };
    } catch (e) {
      return { text: `Error: ${e instanceof Error ? e.message : String(e)}`, isError: true };
    }
  }

}
