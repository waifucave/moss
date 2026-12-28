// A coding session attached to a computer (`tree/route.ts` `ShellMode`): the same door a bot's calls go through
// (`tree/door.ts`), given to MOSS's coding agent as two `PreToolUse` hooks and a few tools.
//
// * `hooks.route` (before the fence's): a tree path of this computer becomes its real path (the fence then judges the real
//   path, as it judges any), a refused one is denied, a call that goes to another computer is marked.
// * `hooks.handOff` (the last hook): a marked call that still goes to another computer runs there through the door and is
//   ANSWERED (`toolResult`): the runtime's own tool never runs, so nothing of it touches this disk. `answered(id)` tells the
//   backend's permission check to let that call through once, as the bots' driver does (`#gatedCanUseTool`).
// * `tools`: `list_environments`, `attach_environment`, `transfer_files` (`tree/computer-tools.ts`).
//
// Only a session recorded as `attached` gets any of it: a coding session in by-folder mode is what it was, with no routing
// and none of these tools. Never anything that waits on a disk, a link or a process on the engine's main thread.
import type { HookCallbackMatcher } from "@waifucave/clover-agent-sdk";
import type { Level, ReplyFile } from "@waifucave/moss-protocol";
import type { ReplyFilesDeps } from "../../sessions/reply-files";
import { otherComputersLine } from "../../bots/prompt";
import { sessionScratchDir } from "../../bots/paths";
import { insideEnginePlace } from "../../tree/engine-places";
import type { Os } from "@waifucave/moss-protocol";
import { NO_HOOKS, type TurnHooks } from "../../runtime-sdk/turn-loop/hooks";
import type { BotMcpServer, CoreToolDef } from "../../runtime-sdk/turn-loop/servers";
import { otherToolsOf } from "../../tree/run-tool";
import { TreeDoor, type DoorTreeDeps } from "../../tree/door";
import type { HereJudge } from "../../tree/here-judge";
import { isAbsolute, join } from "node:path";
import { stat as statAsync } from "node:fs/promises";
import { secretPlaceOf } from "../../fence/secret-reads";
import { TreeRouter, shellModeOf } from "../../tree/route";
import type { AgentPauseGate } from "../manager";

/** The tools whose calls go through the tree. */
const TREE_CALLS: ReadonlySet<string> = new Set(["Bash", "PowerShell", "Monitor", "Read", "Write", "Edit", "Glob", "Grep"]);
/** The longest answer a hook-answered call gives (the runtime's own bound for a tool's answer). */
const ANSWER_MAX = 100_000;
const HOOK_TIMEOUT_S = 86_400;

export interface AgentRoutingSession {
  sessionId: string;
  kind: "coding" | "agent";
  bot?: string;
  /** The computer the session runs on (its name). */
  computer: string;
  /** How its calls pick their computer, as recorded (`SessionView.shellMode`). */
  shellMode?: string;
  /** The device it acts on, as recorded (`SessionView.attachedComputer`): a delegation's, its parent's current one. */
  attachedComputer?: string;
  level?: Level;
  /** The pause the session answers to. */
  gate: AgentPauseGate;
  /** Waits while the pause holds; true when the call may go on (the backend's `holdWhilePaused`). */
  hold(signal: AbortSignal): Promise<boolean>;
  attachedChanged?(device: string): void;
  /** Every environment it has been attached to, as its attach record keeps them, and where a change is recorded (`TreeRouter.visitedRecord`). */
  attachedVisited?: readonly string[];
  visitedChanged?(visited: readonly string[]): void;
  /** The session is a coding harness's (Codex, Claude Code, …): its attach and detach results add a clause about its built-in tools. */
  harness?: true;
  /** This computer's judgement of what a call does on its own disk (`tree/here-judge.ts`), for a transfer that reads or writes it. Without
   *  one, such a transfer is refused (the door's guard). */
  here?(command: string, signal?: AbortSignal): HereJudge | undefined;
  /** The session's root folder on this computer, for a relative `send_file` path. */
  folder?: string;
}

export interface AgentRouting {
  /** Where the session acts when that is another computer: its name and the folder a command starts in (a tree path); undefined: here. */
  attached(): { computer: string; folder: string } | undefined;
  /** The person (or the model) moves the session to `computer`, recorded as `attach_environment` records it: ONE state, whoever sets it. */
  attach(computer: string, folder?: string): void;
  hooks: { route: HookCallbackMatcher[]; handOff: HookCallbackMatcher[] };
  /** MOSS's own tools of an attached session, served beside the runtime's. */
  tools: readonly CoreToolDef[];
  /** A call the hand-off answered: the permission check lets it through once. */
  answered(callId: string): boolean;
  /** One of this session's own tools (`list_environments`…): no card of its own (what it carries is judged where it lands). */
  ownTool(name: string): boolean;
  /** What the agent is told: how its computers work, and where it starts when that isn't where it was. */
  instructions: string;
  door: TreeDoor;
}

/** A path (absolute or `~`) this computer holds, as its tree path (`home/<This>/…`), or undefined: only inside the user's home, never
 *  one of the secret places, looked at without blocking (`fs/promises`). For the hint a READ that missed on the attached computer gets. */
export async function hereHintOf(path: string, tree: Pick<DoorTreeDeps, "directory" | "toTreePath">, os: Os): Promise<string | undefined> {
  if (tree.toTreePath === undefined) return undefined;
  const self = tree.directory.self();
  const home = tree.directory.get(self)?.home;
  if (home === undefined) return undefined;
  let real = path;
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) real = path === "~" ? home : join(home, path.slice(2));
  if (!isAbsolute(real)) return undefined;
  if (secretPlaceOf(real, { userHome: home, os, cwd: home }) !== undefined) return undefined;
  try { await statAsync(real); } catch { return undefined; }
  return tree.toTreePath(self, real) ?? undefined;
}

export interface AgentRoutingDeps {
  tree: DoorTreeDeps;
  /** A session's reply-file checks for its `send_file` tool (`sessions/reply-files.ts`); without it the tool is not offered. */
  replyFiles?(s: Pick<AgentRoutingSession, "sessionId" | "kind" | "bot">): ReplyFilesDeps | undefined;
  /** `get_file` for a session (`sessions/get-file-tool.ts`). */
  getFile?(s: Pick<AgentRoutingSession, "sessionId" | "bot">, elsewhere: () => boolean): CoreToolDef;
  /** Records the files one `send_file` call showed, in that session's conversation. */
  recordReplyFiles?(sessionId: string, files: readonly ReplyFile[], caption?: string): boolean | Promise<boolean>;
  /** The MOSS home and this computer's OS: the places MOSS named to a session open here (`tree/engine-places.ts`). */
  home: string;
  os: Os;
  /** The plugins' folders on this computer, read each time. */
  pluginFolders?(): readonly string[];
  /** The plugins' hooks for a direct call through the door; none without them. */
  hooks?: TurnHooks;
  /** The tools only other computers have (`PluginMcp.remoteOnly`): an attach answer says how many the environment has. */
  otherTools?(kind: "agent" | "coding", bot?: string): readonly BotMcpServer[];
  log?(line: string): void;
}

export type AgentRoutingFactory = (s: AgentRoutingSession) => AgentRouting | undefined;

const PAUSED = "Stopped: the user paused bots and their agents.";

export function agentRouting(d: AgentRoutingDeps): AgentRoutingFactory {
  return (s) => {
    if (shellModeOf(s.shellMode) !== "attached") return undefined;
    const places = { home: d.home, os: d.os, sessionId: s.sessionId, scratch: sessionScratchDir(d.home, { id: s.sessionId, ...(s.bot === undefined ? {} : { bot: s.bot }) }), ...(d.pluginFolders === undefined ? {} : { pluginFolders: d.pluginFolders }) };
    const tree: DoorTreeDeps = { ...d.tree, here: (p: string) => d.tree.here?.(p) === true || insideEnginePlace(p, places) };
    // Where it starts: the device recorded for it, looked up again by device. One no computer here has (unpaired) is not
    // followed: it starts on its own computer, and is told so.
    // By device id, live too (`TreeRouter`); a record of an older build that holds a NAME is resolved by that name once.
    let attached: string | undefined;
    let attachedDevice: string | undefined;
    let lost = false;
    // A phone the session was attached to (its device recorded): it starts there again, in the files of its MOSS folder.
    const onPhone = s.attachedComputer === undefined ? undefined : tree.phones?.().find((p) => p.device === s.attachedComputer);
    const phone = onPhone === undefined ? undefined : { device: onPhone.device, name: onPhone.name };
    if (phone === undefined && s.attachedComputer !== undefined && tree.nameOfDevice !== undefined) {
      attached = tree.nameOfDevice(s.attachedComputer);
      if (attached !== undefined) attachedDevice = s.attachedComputer;
      else {
        const byName = tree.directory.get(s.attachedComputer);
        attached = byName?.name;
        attachedDevice = byName?.device ?? (byName === undefined ? undefined : tree.deviceOf?.(byName.name));
        lost = attached === undefined;
        const device = attachedDevice;
        if (device !== undefined && s.attachedChanged !== undefined) queueMicrotask(() => { try { s.attachedChanged!(device); } catch { /* recorded at the next attach */ } });
      }
    }
    const caller = { kind: "session" as const, sessionId: s.sessionId, sessionKind: s.kind, ...(s.bot === undefined ? {} : { bot: s.bot }) };
    const router = new TreeRouter(tree, caller, { shell: "attached", ...(attached === undefined ? {} : { attached }), ...(attachedDevice === undefined ? {} : { attachedDevice }), ...(phone === undefined ? {} : { phone }), ...(s.attachedVisited === undefined ? {} : { visited: s.attachedVisited }) });
    // The book says where the session is from its start (the built-in browser opens its tabs there), not only after its first attach, and
    // every environment its record says it was attached to before (a restart keeps what its tool search finds).
    for (const v of router.visitedRecord) tree.attachments?.saw(s.sessionId, v);
    const startsOn = phone?.device ?? attachedDevice ?? attached;
    if (startsOn !== undefined) tree.attachments?.set(s.sessionId, startsOn);
    else tree.attachments?.markAttached(s.sessionId);
    const door = new TreeDoor({
      sessionId: s.sessionId, sessionKind: s.kind, ...(s.bot === undefined ? {} : { bot: s.bot }), computer: s.computer, ...(s.level === undefined ? {} : { level: s.level }),
      gate: async (signal) => ((await s.hold(signal)) ? undefined : PAUSED),
      // This computer's judgement of what a call does on its own disk (the session's own, `AgentRoutingSession.here`): a transfer that reads or
      // writes this disk is judged by it; a session given none has such a transfer refused, one between other computers goes.
      here: (command, signal) => s.here?.(command, signal),
      origin: () => undefined,
      log: (line) => d.log?.(line),
      hooks: d.hooks ?? NO_HOOKS,
      hookSession: { id: s.sessionId, kind: s.kind, caller, ...(s.bot === undefined ? {} : { bot: s.bot }), computer: s.computer },
      ...(s.attachedChanged === undefined ? {} : { attachedChanged: s.attachedChanged }),
      ...(s.visitedChanged === undefined ? {} : { visitedChanged: s.visitedChanged }),
      // A READ that missed on the attached computer: where this computer holds that path (the hint a bot's session gets too).
      hereHint: (path) => hereHintOf(path, tree, d.os),
      ...(s.folder === undefined ? {} : { folder: s.folder }),
      replyFiles: () => d.replyFiles?.(s),
      ...(d.getFile === undefined ? {} : { getFile: (elsewhere) => d.getFile!(s, elsewhere) }),
      recordReplyFiles: (entries, caption) => d.recordReplyFiles?.(s.sessionId, entries, caption) ?? false,
    }, router, tree);
    const marked = new Set<string>();
    // Calls whose path this hook already made this computer's own real path: the trailing pass (`mergedHooks`' `last`) runs this
    // hook again on that real path, which an attached session would judge as the attached computer's and refuse.
    const routedHere = new Set<string>();
    const done = new Set<string>();
    const deny = (why: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } });
    type Call = { tool_name?: unknown; tool_input?: unknown; tool_use_id?: unknown };

    const route: HookCallbackMatcher[] = [{
      failClosed: true,
      hooks: [async (raw) => {
        const c = raw as Call;
        const name = typeof c.tool_name === "string" ? c.tool_name : "";
        if (!TREE_CALLS.has(name)) return {};
        const id = typeof c.tool_use_id === "string" ? c.tool_use_id : "";
        if (id !== "" && routedHere.has(id)) return {};
        let r;
        try { r = router.route(name, c.tool_input); } catch (e) { return deny(`MOSS couldn't tell which environment this call runs on: ${e instanceof Error ? e.message : String(e)}`); }
        if (r.kind === "refused") return deny(r.reason);
        if (r.kind === "other") {
          if (id === "") return deny(`${r.computer} holds that path, and this call has no id to run it there by; try it again`);
          marked.add(id);
          // A path the router read as the attached computer's (`/…`, `~`) goes on as the tree path it means, so the hooks after this one
          // (the fence's) judge that and not a string of this computer's own disk.
          return r.input === undefined ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: r.input } };
        }
        if (r.kind === "here") {
          if (id !== "") { routedHere.add(id); if (routedHere.size > 256) routedHere.delete(routedHere.values().next().value as string); }
          return { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: r.input } };
        }
        return {};
      }],
    }];

    const handOff: HookCallbackMatcher[] = [{
      failClosed: true,
      timeout: HOOK_TIMEOUT_S,
      hooks: [async (raw, toolUseId, { signal }) => {
        const c = raw as Call;
        const name = typeof c.tool_name === "string" ? c.tool_name : "";
        if (!TREE_CALLS.has(name)) return {};
        const id = typeof c.tool_use_id === "string" ? c.tool_use_id : (toolUseId ?? "");
        let r;
        try { r = router.route(name, c.tool_input); } catch (e) { return deny(`MOSS couldn't tell which environment this call runs on: ${e instanceof Error ? e.message : String(e)}`); }
        // Not marked, yet on another computer's path (a path a later hook made): never left to the runtime's own tool.
        if (!marked.has(id)) return r.kind === "other" ? deny(`${r.computer} holds that path, and this call wasn't set to run there; try it again`) : {};
        marked.delete(id);
        if (r.kind !== "other") return deny("this call no longer names another environment's path; run it again");
        const out = await door.runOnOther({ name, input: c.tool_input, callId: id }, r, {}, signal, false);
        if (out.kind === "answered") {
          done.add(id);
          const content = out.text.length > ANSWER_MAX ? `${out.text.slice(0, ANSWER_MAX - 40)}\n… (cut at ${ANSWER_MAX} characters)` : out.text;
          return { hookSpecificOutput: { hookEventName: "PreToolUse", toolResult: { content, isError: out.isError } } };
        }
        return deny(out.kind === "denied" ? out.reason : "this call no longer names another environment's path; run it again");
      }],
    }];

    // An attach answer says in one line how many tools that environment has that this one lacks (`tree/run-tool.ts`).
    const otherToolsOn = d.otherTools === undefined ? undefined : (computer: string): number => otherToolsOf(d.otherTools!(s.kind, s.bot)).filter((t) => t.home !== true && t.computers.includes(computer)).length;
    const tools = door.computerTools({ ...(s.harness === true ? { builtIns: true as const } : {}), ...(otherToolsOn === undefined ? {} : { otherToolsOn }) });
    const names = new Set(tools.map((t) => t.name));
    const note = lost ? ` The environment you were attached to is no longer one of the user's, so you are attached to ${s.computer}, where this session runs.` : "";
    return {
      attached: () => (router.attachedFolder === undefined ? undefined : { computer: router.attachedTo, folder: router.attachedFolder }),
      attach: (computer, folder) => {
        router.attach(computer, folder);
        // Recorded by device id, as attach_environment records it: a rename or a restart keeps it.
        const device = router.attachedDevice ?? tree.deviceOf?.(computer);
        tree.attachments?.set(s.sessionId, device ?? computer);
        if (device !== undefined) s.attachedChanged?.(device);
        try { s.visitedChanged?.(router.visitedRecord); } catch { /* recorded at the next attach */ }
      },
      hooks: { route, handOff },
      tools,
      answered: (id) => done.delete(id),
      ownTool: (name) => names.has(name),
      instructions: `${otherComputersLine({ computer: s.computer, scratch: "", shell: "attached" })}${note}`,
      door,
    };
  };
}
