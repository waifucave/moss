// A coding session's folder and its tasks, for the person's clients (`SESSION_WORK_CALLS`): its changes, its branches, its
// pull requests and what runs beside its conversation. Each call is answered by the computer that runs the session: here,
// or over the link by the person's other one (`link.session.work`), which checks everything again with its own view of the
// session. A read of a session whose computer can't be reached answers empty (the changes panel says why); a press is
// refused with the reason.
//
// The acts (switching a branch, making a pull request, stopping or clearing tasks) are the person's own press: `userOnly`,
// never an agent's, a bot's or a plugin's. The folder always comes from the engine's own view of the session, and a branch,
// a base or a file a client names is looked up in what the folder has before git hears it.
import {
  DEVICES_METHODS, MOSS_ERR, SESSION_TASKS_MAX, SESSION_WORK_CALLS, SESSIONS_METHODS, type SessionChanges, type SessionDiff,
  SESSION_SERVERS_MAX, type SessionServer, type TabView, type SessionTask, type SessionTurnChanges, type SessionView, type SessionWork, type SessionWorkCall,
} from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../../contracts/common";
import type { LinkTransport } from "../../contracts/link-transport";
import type { FileDeviceRegistry } from "../../devices/registry";
import { deviceOfComputer, peerComputer, servesNo } from "../../links/bot-relay";
import { handler, MethodError, requireUser, type MethodContext, type MethodHandler } from "../../rpc/handler";
import { readEditLines } from "../../diffs/edit-lines";
import { folderDiff, folderDiffLines } from "../diff";
import { sessionFolder, type PanelAccess } from "../session-folder";
import { couldCreatePr, createPr } from "./create-pr";
import { switchBranch } from "./branches";
import { AwayWork, keptOf } from "./away";
import { WorkFeed, type WorkHost } from "./feed";
import { OlderPlace } from "../../agents/older-place";
import { GuestSessions, type KeptSession } from "./guests";
import type { GhRunner } from "./github";
import { PullRequests } from "./pulls";
import { branchesOf, repoOf, repositoryName } from "./repo";
import { serversIn, type FolderServer } from "./listening";
import type { FolderPoints } from "./points";
import type { SeenChanges } from "./seen";
import { StepReader, type StepLog } from "./steps";
import type { SessionTasks } from "./tasks";

const ACTS: ReadonlySet<SessionWorkCall> = new Set(["session.switchBranch", "session.createPr", "session.markSeen", "session.stopTask", "session.clearTasks", "session.points", "session.pointLook", "session.goBack", "session.openPage"]);
/** The calls that carry the folder's file contents: a plugin's own connection needs `files` for them. */
const FILE_READS: ReadonlySet<SessionWorkCall> = new Set(["session.diff", "session.diffLines", "session.turnChanges"]);
export const DIFF_PLUGIN_CAPABILITY = "files";

/** Keep a reply inside one frame of a link or a phone, including escaped characters and line numbers. */
export function phoneDiff(diff: SessionDiff, notice = "Some changes are too large to show on this phone.", max = 900 * 1024): SessionDiff {
  let left = max;
  const files: SessionDiff["files"] = [];
  let cut = false;
  for (const original of diff.files) {
    let file = original;
    let cost = Buffer.byteLength(JSON.stringify(file)) + 1;
    if (cost > left && file.hunks) {
      const { hunks: _lines, ...details } = file;
      file = { ...details, tooLarge: true };
      cost = Buffer.byteLength(JSON.stringify(file)) + 1;
      cut = true;
    }
    if (cost > left) { cut = true; break; }
    left -= cost;
    files.push(file);
  }
  return cut ? { ...diff, files, notice } : diff;
}

/** What the tasks need of the session host. */
export interface TasksHost extends StepLog {
  list(): SessionView[];
  tasks: SessionTasks;
  tasksClearedAt(id: string): number;
  clearTasks(id: string): void;
  stop(id: string, reason?: string): Promise<void>;
}

/** The session host as the whole of it needs it (`DurableSessionHost`). */
export interface DurableWorkHost extends WorkHost, TasksHost {
  list(): SessionView[];
  /** Whether the session is a copy of one another computer keeps and runs. */
  runsElsewhere(id: string): boolean;
}

export interface SessionWorkDeps {
  view(id: string): SessionView | undefined;
  awaiting?(id: string): boolean;
  access?: PanelAccess;
  /** A tree path as a folder on this computer, or why it isn't one. */
  localFolder(root: string): { path: string } | { reason: string };
  grantsOf?(pluginId: string): readonly string[];
  /** This computer's name; absent, every session is taken to run here. */
  self?(): string;
  /** Asks the computer that runs a session (`askComputer`). */
  elsewhere?(computer: string, id: string, call: SessionWorkCall, params: Record<string, unknown>, phone: boolean, kept?: KeptSession): Promise<unknown>;
  /** What this computer says of a session it keeps itself while its agent runs on another computer; undefined for a copy of
   *  that computer's own session. */
  kept?(view: SessionView): KeptSession | undefined;
  feed?: WorkFeed;
  pulls?: PullRequests;
  gh?: GhRunner;
  host?: TasksHost;
  seen?: SeenChanges;
  /** The folder's files before each message; undefined while no agent runs here. */
  points?(): FolderPoints | undefined;
  /** MOSS's home, where the lines of a session's edits lie (`diffs/edit-lines.ts`). */
  home?: string;
  /** The web servers that run in a folder here (`listening.ts`; tests give their own). */
  serversIn?(folder: string): Promise<readonly FolderServer[]>;
  /** Opens an address in the session's browser here (`BrowserService.openForPerson`); `device`: the person's other computer that asked, which hears of the tab
   *  from then on. Without it this computer has no browser. */
  openPage?(session: string, page: { url: string; tab?: string }, device: string | undefined): Promise<TabView>;
}

/** Whom an answer is for: a phone's reads go through the session's own rules (`sessionFolder`). */
interface For { phone?: { device?: string; client: "ios" | "android" }; /** The person's other computer it came from. */ device?: string }

const PULL_WORDS = "Pull requests aren't available here.";
/** What changes something in the folder or opens something here. */
const CHANGES: ReadonlySet<SessionWorkCall> = new Set(["session.switchBranch", "session.createPr", "session.goBack", "session.openPage"]);
const readOnly = (self: string | undefined): ContractError => new ContractError("refused", `${self ?? "This environment"} is set to read only, so nothing is changed there from another environment.`);
const RUNS = new Set(["starting", "prompting", "cancelling"]);

/** The running ones first, as they began; then the ended, the latest first. */
/** Those of a task of many agents count as that one. */
const countsOf = (tasks: SessionTask[]): { running: number; finished: number } => {
  const own = tasks.filter((t) => t.of === undefined), running = own.filter((t) => t.state === "running").length;
  return { running, finished: own.length - running };
};
const inOrder = (tasks: SessionTask[]): SessionTask[] =>
  tasks.sort((a, b) => Number(b.state === "running") - Number(a.state === "running") || (a.state === "running" ? a.startedAt - b.startedAt : (b.endedAt ?? 0) - (a.endedAt ?? 0)));

/** An address's port, also where it is its scheme's own and not written. */
const portOf = (url: string): number => { const u = new URL(url); return Number(u.port) || (u.protocol === "https:" ? 443 : 80); };

const NO_SESSION = "no coding session";
/** What the door says of a call it can't read. */
const NOT_A_CALL = "not a call about a session's folder";
/** That computer's MOSS doesn't answer this: it has no such door, its door doesn't know this call yet, or it looks for a session of its own and has none. */
const olderThere = (err: unknown): boolean =>
  servesNo(err, DEVICES_METHODS.linkSessionWork.name) || (err instanceof ContractError && ((err.code === "not_found" && err.message.startsWith(NO_SESSION)) || (err.code === "invalid" && err.message === NOT_A_CALL)));

/** An answer that goes over a link. */
const capped = (call: SessionWorkCall, out: unknown): unknown =>
  call === "session.diff" ? phoneDiff(out as SessionDiff, "Some changes are too large to show from another environment.", 8 * 1024 * 1024) : out;

export interface SessionWorkService {
  handlers: Record<string, MethodHandler>;
  /** One call for a session that runs here, its params checked with the method's own schema. */
  serve(id: string, call: SessionWorkCall, params: unknown, who: For): Promise<unknown>;
}

export function sessionWork(deps: SessionWorkDeps): SessionWorkService {
  const M = SESSIONS_METHODS;
  const specs = Object.fromEntries(Object.values(M).map((m) => [m.name, m])) as unknown as Record<SessionWorkCall, (typeof M)["sessionDiff"]>;
  const steps = deps.host === undefined ? undefined : new StepReader(deps.host);
  const making = new Set<string>();

  const viewOf = (id: string): SessionView => {
    const v = deps.view(id);
    if (v === undefined) throw new ContractError("not_found", `no session ${id}`);
    return v;
  };
  const codes = (v: SessionView): boolean => v.kind === "coding" || v.kind === "agent";
  const none = (notice: string): SessionDiff => ({ base: "", target: "working tree", targets: [], files: [], notice });
  const folderOf = (v: SessionView): { path: string } | { reason: string } =>
    v.root === undefined ? { reason: "This session has no folder, so it has no changes to show." } : deps.localFolder(v.root);
  /** The folder for a press: a plain refusal where there is none. */
  const pressFolder = (v: SessionView): string => {
    if (!codes(v)) throw new ContractError("refused", "Only a coding session has a folder of its own.");
    const at = folderOf(v);
    if ("reason" in at) throw new ContractError("refused", at.reason);
    return at.path;
  };
  /** Files would change under an agent's hands: every session that works in this repository's folder counts, in whichever part of it. */
  const busyIn = async (v: SessionView, dir: string): Promise<boolean> => {
    const running = [v, ...(deps.host?.list() ?? [])].filter((o) => codes(o) && RUNS.has(o.status) && o.root !== undefined);
    if (running.some((o) => o.id === v.id || o.root === v.root)) return true;
    const top = running.length === 0 ? undefined : (await repoOf(dir))?.top;
    if (top === undefined) return false;
    return (await Promise.all(running.map(async (o) => { const at = folderOf(o); return !("reason" in at) && (await repoOf(at.path))?.top === top; }))).includes(true);
  };
  const pointsHere = (): FolderPoints => {
    const points = deps.points?.();
    if (points === undefined) throw new ContractError("refused", "Earlier files aren't kept here now.");
    return points;
  };
  const phoneFolder = async (v: SessionView, who: For) => {
    if (who.phone === undefined) return undefined;
    if (!deps.access) throw new ContractError("refused", "This environment has no folder tree");
    const folder = sessionFolder(deps.access, v, { kind: "user", client: who.phone.client, ...(who.phone.device === undefined ? {} : { device: who.phone.device }) });
    if (!await folder.allowed("")) throw new ContractError("refused", "This session cannot read that folder");
    return folder.allowed;
  };

  /** The sessions `id` started, as its tasks. */
  const started = (id: string): SessionView[] =>
    deps.host?.list().filter((v) => v.id !== id && codes(v) && (v.parent === id || (v.startedBy?.kind === "session" && v.startedBy.session === id))) ?? [];

  async function tasksOf(v: SessionView): Promise<SessionTask[]> {
    const host = deps.host;
    if (host === undefined || steps === undefined) return [];
    const cleared = host.tasksClearedAt(v.id);
    const servers = await host.tasks.servers(v.id);
    // An agent in the background is the row its call made, with what stops it.
    const agents = new Map(host.tasks.list(v.id).flatMap((t) => (t.call === undefined ? [] : [[t.call.slice(0, 128), t] as const])));
    const rows = new Set((v.subagents ?? []).map((s) => s.id));
    const out: SessionTask[] = host.tasks.list(v.id).filter((t) => t.call === undefined || !rows.has(t.call.slice(0, 128))).map((t) => ({
      id: t.id.slice(0, 128), kind: t.kind, title: t.title.split("\n")[0]!.slice(0, 300) || "Background command", failed: 0, canStop: t.endedAt === undefined && t.stop !== undefined,
      state: t.endedAt === undefined ? "running" as const : t.failed === true ? "failed" as const : "done" as const,
      startedAt: t.startedAt, ...(t.endedAt === undefined ? {} : { endedAt: t.endedAt }), ...(t.connector === true ? { connector: true as const } : t.kind === "command" ? { output: true } : {}),
      ...noteOf(t), ...(t.step === undefined ? {} : { step: t.step.slice(0, 128) }),
      ...(t.agents === undefined ? {} : { many: { running: t.agents.running, finished: t.agents.finished } }), ...(t.of === undefined ? {} : { of: t.of.slice(0, 128) }),
      ...(t.endedAt === undefined && servers.has(t.id) ? { server: { url: servers.get(t.id)!, computer: v.computer, ...(t.inside === true ? { inside: true } : {}) } } : {}),
    }));
    // A queued agent is only a row inside its workflow. It contributes no extra wake or running count.
    for (const t of host.tasks.list(v.id)) {
      const queued = t.waiting?.();
      if (queued) out.push({
        id: queued.id.slice(0, 128), of: t.id.slice(0, 128), kind: "agent", state: "running",
        title: `Waiting for a place · ${queued.label}`.split("\n")[0]!.slice(0, 300),
        startedAt: queued.since, failed: 0, canStop: false,
      });
    }
    for (const s of v.subagents ?? []) {
      const of = await steps.of(v.id, s.id);
      out.push({ id: s.id, kind: "agent", title: s.name || "Agent", state: s.state, startedAt: s.startedAt, ...(s.endedAt === undefined ? {} : { endedAt: s.endedAt }), failed: of.failed, canStop: s.state === "running" && agents.get(s.id)?.endedAt === undefined && agents.get(s.id)?.stop !== undefined, ...(of.count > 0 ? { steps: true } : {}) });
    }
    for (const c of started(v.id)) {
      const ended = c.status === "failed" || c.failure !== undefined ? "failed" as const : "done" as const;
      const waits = (c.waiting?.tasks ?? 0) + (c.waiting?.children ?? 0) > 0 || (c.needsYou?.cards ?? 0) + (c.needsYou?.questions ?? 0) > 0;
      const running = RUNS.has(c.status) || (c.status !== "stopped" && c.status !== "failed" && waits);
      const of = await steps.of(c.id);
      out.push({
        id: c.id, kind: "session", title: c.title?.trim() || "Agent", state: running ? "running" : ended, startedAt: c.startedAt, ...(running ? {} : { endedAt: Math.max(c.startedAt, c.updatedAt) }),
        failed: of.failed, session: c.id, canStop: running, ...(of.count > 0 ? { steps: true } : {}),
      });
    }
    return inOrder(out.filter((t) => t.state === "running" || (t.endedAt ?? 0) > cleared));
  }

  /** What a running task says of itself. */
  function noteOf(t: { endedAt?: number; note?: () => string | undefined }): { note?: string } {
    const note = t.endedAt === undefined ? t.note?.() : undefined;
    return note === undefined || note === "" ? {} : { note: note.slice(0, 300) };
  }

  /** Stops one task of `v`'s; false when there is none such to stop. */
  async function stopOne(v: SessionView, task: string): Promise<boolean> {
    const host = deps.host!;
    if (started(v.id).some((c) => c.id === task)) {
      await host.stop(task, "stopped by the user");
      return true;
    }
    return host.tasks.stop(v.id, host.tasks.list(v.id).find((t) => t.call?.slice(0, 128) === task && t.endedAt === undefined)?.id ?? task);
  }

  type Params = { id: string; [key: string]: unknown };
  const here: Record<SessionWorkCall, (v: SessionView, p: never, who: For) => Promise<unknown>> = {
    async "session.diff"(v, p: { base?: string; target?: string }, who) {
      const at = folderOf(v);
      if ("reason" in at) return none(at.reason);
      const allowed = await phoneFolder(v, who);
      const read = await folderDiff(at.path, allowed, p);
      const diff = deps.seen?.mark(v.id, read) ?? read;
      return who.phone === undefined ? diff : phoneDiff(diff);
    },
    async "session.diffLines"(v, p: { path: string; base?: string; target?: string; from: number; to: number }, who) {
      const at = folderOf(v);
      if ("reason" in at) throw new ContractError("not_found", at.reason);
      return folderDiffLines(at.path, p, await phoneFolder(v, who));
    },
    async "session.turnChanges"(v, p: { calls: string[] }): Promise<SessionTurnChanges> {
      return deps.home === undefined || !codes(v) ? { edits: [], dropped: false } : readEditLines(deps.home, v.id, p.calls);
    },
    async "session.markSeen"(v, p: { path: string; mark: string; seen: boolean }) {
      if (deps.seen === undefined || !codes(v)) throw new ContractError("refused", "That can't be kept here.");
      deps.seen.set(v.id, p.path, p.mark, p.seen);
      return { ok: true as const };
    },
    async "session.changes"(v): Promise<SessionChanges | null> {
      const at = folderOf(v);
      if (!codes(v) || "reason" in at) return null;
      const state = await deps.feed?.look(v.id);
      if (state?.counts === undefined) return null;
      const { repo, counts } = state;
      const prs = deps.feed!.prsOf(deps.view(v.id) ?? v, repo);
      // One that is open already is the branch's: another can't be made beside it.
      const canCreatePr = deps.pulls !== undefined && !prs.some((p) => p.linked !== true && (p.state === "open" || p.state === "draft")) && await couldCreatePr(at.path, repo) && await deps.pulls.signedIn();
      return {
        label: (repo.branch ?? "HEAD").slice(0, 256), base: counts.base, repository: repositoryName(repo),
        added: counts.added, removed: counts.removed, files: counts.files, uncommitted: counts.uncommitted, prs, canCreatePr,
      };
    },
    async "session.branches"(v) {
      const at = folderOf(v);
      const repo = !codes(v) || "reason" in at ? undefined : await repoOf(at.path);
      return repo === undefined ? { branches: [] } : { ...(repo.branch === undefined ? {} : { current: repo.branch }), branches: branchesOf(repo) };
    },
    async "session.points"(v) {
      const at = folderOf(v);
      const points = !codes(v) || "reason" in at ? undefined : await deps.points?.()?.list(v.id, at.path);
      return { git: points !== undefined, points: points ?? [] };
    },
    async "session.pointLook"(v, p: { point: string }) {
      return pointsHere().look(v.id, pressFolder(v), p.point);
    },
    async "session.goBack"(v, p: { point: string; now: string }) {
      const dir = pressFolder(v);
      if (await busyIn(v, dir)) throw new ContractError("refused", "An agent is working in this folder. Go back when it has finished, or stop it first.");
      try {
        return await pointsHere().back(v.id, dir, p.point, p.now);
      } finally {
        await deps.feed?.look(v.id);
      }
    },
    async "session.switchBranch"(v, p: { branch: string; create?: boolean }) {
      const dir = pressFolder(v);
      if (await busyIn(v, dir)) throw new ContractError("refused", "An agent is working in this folder. Switch when it has finished, or stop it first.");
      try {
        return await switchBranch(dir, p.branch, p.create);
      } finally {
        await deps.feed?.look(v.id);
      }
    },
    async "session.createPr"(v, p: { title?: string; body?: string; base?: string; draft?: boolean }) {
      const dir = pressFolder(v);
      if (deps.pulls === undefined || deps.gh === undefined) throw new ContractError("refused", PULL_WORDS);
      if (making.has(dir)) throw new ContractError("refused", "Its pull request is being made already.");
      making.add(dir);
      try {
        const branch = (await repoOf(dir))?.branch;
        const pr = await createPr(dir, { ...p, ...(v.title === undefined ? {} : { sessionTitle: v.title }) }, { gh: deps.gh, pulls: deps.pulls });
        if (branch !== undefined) deps.feed?.own(v.id, branch);
        await deps.feed?.look(v.id);
        return { pr };
      } finally {
        making.delete(dir);
      }
    },
    async "session.tasks"(v) {
      const all = await tasksOf(v);
      return { tasks: all.slice(0, SESSION_TASKS_MAX), ...countsOf(all) };
    },
    async "session.taskSteps"(v, p: { task: string; limit?: number }) {
      const child = started(v.id).find((c) => c.id === p.task);
      const sub = child === undefined && v.subagents?.some((s) => s.id === p.task);
      const of = steps === undefined || (child === undefined && !sub) ? { count: 0, steps: [] } : await (child === undefined ? steps.of(v.id, p.task) : steps.of(child.id));
      const shown = of.steps.slice(-(p.limit ?? 50));
      return { steps: shown, more: of.count - shown.length };
    },
    async "session.taskOutput"(v, p: { task: string }) {
      return deps.host === undefined ? { text: "", cut: false } : deps.host.tasks.read(v.id, p.task);
    },
    async "session.servers"(v) {
      if (!codes(v)) return { servers: [] };
      const byPort = new Map<number, SessionServer>();
      const said = await deps.host?.tasks.servers(v.id);
      for (const t of deps.host?.tasks.list(v.id) ?? []) {
        const url = said?.get(t.id);
        if (url !== undefined) byPort.set(portOf(url), { url, computer: v.computer, title: t.title.split("\n")[0]!.slice(0, 300), ...(t.inside === true ? { inside: true } : {}) });
      }
      const at = folderOf(v);
      if (!("reason" in at)) {
        for (const s of await (deps.serversIn ?? serversIn)(at.path)) {
          if (!byPort.has(s.port)) byPort.set(s.port, { url: `${s.scheme}://localhost:${s.port}/`, computer: v.computer, title: s.program.slice(0, 300) });
        }
      }
      return { servers: [...byPort].sort(([a], [b]) => a - b).slice(0, SESSION_SERVERS_MAX).map(([, s]) => s) };
    },
    async "session.openPage"(v, p: { url: string; tab?: string }, who) {
      if (!codes(v)) throw new ContractError("refused", "Only a coding session has a browser of its own.");
      if (!/^https?:\/\//i.test(p.url)) throw new ContractError("refused", "Only a web page opens here: its address begins with http:// or https://.");
      if (deps.openPage === undefined) throw new ContractError("refused", `${deps.self?.() ?? "This environment"} has no browser now.`);
      try {
        return { tab: await deps.openPage(v.id, { url: p.url, ...(p.tab === undefined ? {} : { tab: p.tab }) }, who.device) };
      } catch (err) {
        throw err instanceof ContractError ? err : new ContractError("refused", err instanceof Error ? err.message : String(err));
      }
    },
    async "session.stopTask"(v, p: { task?: string }) {
      // A bot's commands are its own to stop; what a connector does for it is the person's to stop too.
      const connector = p.task !== undefined && deps.host?.tasks.ofConnector(v.id, p.task) === true;
      if (deps.host === undefined || (!codes(v) && !connector)) throw new ContractError("refused", "There is nothing to stop.");
      if (p.task !== undefined) {
        if (!await stopOne(v, p.task)) throw new ContractError("refused", "That task has ended, or can't be stopped on its own.");
        return { stopped: 1 };
      }
      let stopped = 0;
      for (const t of await tasksOf(v)) if (t.canStop && await stopOne(v, t.id).catch(() => false)) stopped++;
      return { stopped };
    },
    async "session.clearTasks"(v) {
      if (deps.host === undefined || !codes(v)) throw new ContractError("refused", "There is nothing to clear.");
      deps.host.clearTasks(v.id);
      return { ok: true as const };
    },
  };

  /** What a read answers for a session whose computer can't be asked now. */
  const unreachable = (call: SessionWorkCall, computer: string, err: unknown): unknown => {
    const older = olderThere(err);
    const why = older ? `${computer}'s MOSS is older and can't show this here. Update MOSS there.` : `${computer} can't be reached now, so its changes can't be shown.`;
    switch (call) {
      case "session.diff": return none(why);
      case "session.turnChanges": return { edits: [], dropped: false, notice: why };
      case "session.changes": return null;
      case "session.branches": return { branches: [] };
      case "session.tasks": return { tasks: [], running: 0, finished: 0 };
      case "session.taskSteps": return { steps: [], more: 0 };
      case "session.taskOutput": return { text: "", cut: false };
      case "session.points": return { git: false, points: [] };
      case "session.servers": return { servers: [], notice: older ? why : `${computer} can't be reached now, so its servers can't be looked for.` };
      default: throw new ContractError(older ? "refused" : "computer_offline", older ? `${computer}'s MOSS is older and can't do this from here. Update MOSS there.` : `${computer} can't be reached now. Nothing changed.`);
    }
  };

  /** A session kept here whose agent runs elsewhere: its conversation, its steps and the sessions it started are here, its
   *  folder and its commands there. */
  const both = async (call: SessionWorkCall, v: SessionView, p: Params, who: For, ask: () => Promise<unknown>): Promise<unknown> => {
    switch (call) {
      case "session.tasks": {
        const own = await tasksOf(v);
        const theirs = (await ask() as { tasks: SessionTask[] }).tasks.filter((t) => !own.some((o) => o.id === t.id));
        const all = inOrder([...own, ...theirs]);
        return { tasks: all.slice(0, SESSION_TASKS_MAX), ...countsOf(all) };
      }
      case "session.taskSteps":
      case "session.turnChanges": return here[call](v, p as never, who);
      case "session.stopTask": {
        const task = p["task"] as string | undefined;
        if (task !== undefined) return started(v.id).some((c) => c.id === task) || deps.host?.tasks.ofConnector(v.id, task) === true ? here[call](v, p as never, who) : ask();
        const own = await here[call](v, p as never, who) as { stopped: number };
        return { stopped: own.stopped + (await ask() as { stopped: number }).stopped };
      }
      case "session.clearTasks":
        await ask();
        return here[call](v, p as never, who);
      default: return ask();
    }
  };

  const answer = async (call: SessionWorkCall, p: Params, ctx: MethodContext): Promise<unknown> => {
    const caller = ctx.caller;
    if (ACTS.has(call)) requireUser(ctx, "do that");
    if (caller.kind === "plugin" && FILE_READS.has(call) && !(deps.grantsOf?.(caller.pluginId) ?? []).includes(DIFF_PLUGIN_CAPABILITY)) {
      throw new MethodError(MOSS_ERR.CAPABILITY_REFUSED, `${call} needs the capability ${DIFF_PLUGIN_CAPABILITY} as well, which ${caller.pluginId}'s OK doesn't list`);
    }
    if (deps.view(p.id) === undefined && deps.awaiting?.(p.id) === true) {
      if (call === "session.diff") return none("This conversation's copy is on its way, so it has no changes to show yet.");
      return unreachable(call, "It", undefined);
    }
    const v = viewOf(p.id);
    // Carried here from another of the person's environments: answered here, as that one's own reads were always answered.
    if (ctx.from !== undefined) {
      const { device, phone } = ctx.from;
      return capped(call, await here[call](v, p as never, phone === true ? { phone: { client: caller.kind === "user" && caller.client === "android" ? "android" : "ios", device: (caller.kind === "user" ? caller.device : undefined) ?? device }, device } : { device }));
    }
    const who: For = caller.kind === "user" && (caller.client === "ios" || caller.client === "android") ? { phone: { client: caller.client, ...(caller.device === undefined ? {} : { device: caller.device }) } } : {};
    const self = deps.self?.();
    // A person's read of a session on another computer goes there; anything that came over the link already is answered here.
    if (codes(v) && self !== undefined && v.computer.toLowerCase() !== self.toLowerCase() && caller.kind !== "peer") {
      const { id, ...rest } = p;
      const kept = deps.kept?.(v);
      const ask = async (): Promise<unknown> => {
        if (deps.elsewhere === undefined) return unreachable(call, v.computer, undefined);
        try {
          const spec = specs[call];
          return spec.result.parse(await deps.elsewhere(v.computer, id, call, rest, who.phone !== undefined, kept));
        } catch (err) {
          if (olderThere(err) || (err instanceof ContractError && ["offline", "computer_offline", "timeout", "closed"].includes(err.code))) return unreachable(call, v.computer, err);
          throw err;
        }
      };
      return kept === undefined ? ask() : both(call, v, p, who, ask);
    }
    return here[call](v, p as never, who);
  };

  return {
    handlers: Object.fromEntries(SESSION_WORK_CALLS.map((call) => [call, handler(specs[call], (p, ctx) => answer(call, p as Params, ctx) as never)])),
    async serve(id, call, params, who) {
      const parsed = specs[call].params.safeParse({ ...(params as Record<string, unknown>), id });
      if (!parsed.success) throw new ContractError("invalid", `${call}: bad params`);
      return capped(call, await here[call](viewOf(id), parsed.data as never, who));
    },
  };
}

// -------------------------------------------------------------------------------------------------
// Over the link
// -------------------------------------------------------------------------------------------------

const WORK = DEVICES_METHODS.linkSessionWork;
const CHANGED = DEVICES_METHODS.linkSessionWorkChanged;
/** Longer than a push and GitHub's answer take. */
const ASK_TIMEOUT_MS = 200_000;
const READ_TIMEOUT_MS = 30_000;

/** Asks the computer that runs a session, over the link. */
export function askComputer(o: { transport: Pick<LinkTransport, "connect">; registry: Pick<FileDeviceRegistry, "list">; self: () => string; /** The branches that computer says a kept session's turns ended on. */ branches?(id: string, branches: readonly string[]): void }): NonNullable<SessionWorkDeps["elsewhere"]> {
  return async (computer, id, call, params, phone, kept) => {
    const device = deviceOfComputer(o.registry, computer);
    if (device === undefined) throw new ContractError("computer_offline", `${computer} isn't one of your environments now`);
    const link = await o.transport.connect(device);
    const r = await link.request<{ result: unknown; branches?: unknown }>(WORK.name, { id, computer: o.self(), call, params, ...(phone ? { phone: true } : {}), ...(kept === undefined ? {} : { kept: { ...kept, branches: [...kept.branches] } }) }, { timeoutMs: ACTS.has(call) ? ASK_TIMEOUT_MS : READ_TIMEOUT_MS });
    const branches = kept === undefined ? undefined : WORK.result.safeParse(r).data?.branches;
    if (branches !== undefined && kept !== undefined && branches.join("\n") !== kept.branches.join("\n")) o.branches?.(id, branches);
    return r?.result;
  };
}

/** This computer's door for the person's calls from their other computers, and what it hears of their sessions. */
export function mountSessionWork(o: {
  transport: Pick<LinkTransport, "handle" | "connect" | "links" | "watch">;
  registry: Pick<FileDeviceRegistry, "get" | "list">;
  self: () => string;
  /** This computer's level: nothing is changed here from another computer while it is read only, as with terminals. */
  level: () => string;
  view(id: string): SessionView | undefined;
  setWork(id: string, work: SessionWork): void;
  /** The sessions this computer keeps whose agent runs elsewhere, and those of other computers' whose agent runs here. */
  kept?: { host: WorkHost; of(view: SessionView): KeptSession | undefined; look(view: SessionView): Promise<unknown>; gapMs?: number; settleMs?: number };
  guests?: { sessions: GuestSessions; /** Refuses a folder no agent works in here. */ checkRoot(root: string): Promise<void> };
  /** Every change of a session's view: a copy may arrive after what its computer said of its work. */
  watchViews(fn: (view: SessionView) => void): Unsubscribe;
  service: SessionWorkService;
  feed: WorkFeed;
  isStale?(epoch: number, scope?: string): boolean;
  /** How long changes gather before they are sent. */
  gatherMs?: number;
}): Unsubscribe {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const offs: Unsubscribe[] = [];
  offs.push(o.transport.handle(WORK.name, async (raw, from) => {
    const p = WORK.params.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", NOT_A_CALL);
    peerComputer(o.registry, from, p.data.computer, raw, o.isStale);
    const { id, call, params, phone, kept } = p.data;
    let v = o.view(id);
    if (v === undefined && kept !== undefined && o.guests !== undefined) {
      await o.guests.checkRoot(kept.root);
      v = o.guests.sessions.take(from, id, kept);
    }
    if (v === undefined || (v.kind !== "coding" && v.kind !== "agent")) throw new ContractError("not_found", `${NO_SESSION} ${id} here`);
    if (!same(v.computer, o.self())) throw new ContractError("refused", `${id} runs on ${v.computer}, not ${o.self()}`);
    if (CHANGES.has(call) && o.level() === "read-only") throw readOnly(o.self());
    const result = await o.service.serve(id, call, params, phone === true ? { phone: { client: "ios", device: from }, device: from } : { device: from });
    const keeper = o.guests?.sessions.keeper(id);
    return { result, ...(keeper === undefined ? {} : { branches: [...keeper.branches] }) };
  }));

  // Another computer's sessions, as it says: only of sessions this computer's own copies say run there.
  offs.push(o.transport.handle(CHANGED.name, (raw, from) => {
    const p = CHANGED.params.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", "not a session's work");
    const computer = peerComputer(o.registry, from, p.data.computer, raw, o.isStale);
    for (const s of p.data.sessions) {
      const v = o.view(s.id);
      if (v === undefined) {
        early.set(s.id, { computer, work: s.work });
        if (early.size > 500) early.delete(early.keys().next().value!);
      } else if (same(v.computer, computer)) {
        if (s.branches !== undefined && o.kept?.of(v) !== undefined) o.kept.host.setWorkBranches(s.id, s.branches);
        o.setWork(s.id, s.work);
      }
    }
    return { ok: true as const };
  }));
  const early = new Map<string, { computer: string; work: SessionWork }>();
  offs.push(o.watchViews((v) => {
    const e = early.get(v.id);
    if (e === undefined) return;
    early.delete(v.id);
    if (same(v.computer, e.computer)) o.setWork(v.id, e.work);
  }));

  const send = (device: string, all: { id: string; work: SessionWork }[]): void => {
    if (o.registry.get(device)?.runsCore !== true) return;
    // A session another computer keeps is told to that computer alone, with its branches: it keeps those too.
    const sessions = all.flatMap((s) => {
      const keeper = o.guests?.sessions.keeper(s.id);
      return keeper === undefined ? [s] : keeper.device === device ? [{ ...s, branches: [...keeper.branches] }] : [];
    });
    if (sessions.length === 0) return;
    void (async () => {
      const link = await o.transport.connect(device);
      for (let i = 0; i < sessions.length; i += 100) await link.request(CHANGED.name, { computer: o.self(), sessions: sessions.slice(i, i + 100) }, { timeoutMs: READ_TIMEOUT_MS });
    })().catch(() => { /* an older MOSS, or it went away: it hears all of them when it is back */ });
  };
  let waiting: Map<string, SessionWork> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  offs.push(o.feed.watch(({ id, work }) => {
    (waiting ??= new Map()).set(id, work);
    timer ??= setTimeout(() => {
      timer = undefined;
      const sessions = [...(waiting ?? [])].map(([sid, w]) => ({ id: sid, work: w }));
      waiting = undefined;
      for (const l of o.transport.links()) if (l.up) send(l.peer, sessions);
    }, o.gatherMs ?? 1_000);
    (timer as { unref?: () => void }).unref?.();
  }));
  const kept = o.kept;
  const away = kept === undefined ? undefined : new AwayWork({
    host: kept.host, away: (v) => !same(v.computer, o.self()) && kept.of(v) !== undefined, look: kept.look,
    ...(kept.gapMs === undefined ? {} : { gapMs: kept.gapMs }), ...(kept.settleMs === undefined ? {} : { settleMs: kept.settleMs }),
  });
  if (away !== undefined) offs.push(() => away.close());
  const up = new Set<string>();
  const heard = (l: { peer: string; up: boolean }): void => {
    if (!l.up) { up.delete(l.peer); return; }
    if (up.has(l.peer)) return;
    up.add(l.peer);
    const all = o.feed.all();
    if (all.length > 0) send(l.peer, all);
    const computer = o.registry.get(l.peer)?.computer;
    if (computer !== undefined) void away?.up(computer);
  };
  offs.push(o.transport.watch(heard));
  for (const l of o.transport.links()) heard(l);
  return () => {
    clearTimeout(timer);
    for (const off of offs) off();
  };
}

/** The whole of it over a computer's session host, as the daemon wires it. */
export function wireSessionWork(o: {
  host: DurableWorkHost;
  self(): string;
  /** A tree path as a folder of this computer's, or why it isn't one. */
  localFolder: SessionWorkDeps["localFolder"];
  /** The person's GitHub CLI; absent, no pull requests. */
  github?: GhRunner;
  seen?: SeenChanges;
  more?: Partial<SessionWorkDeps>;
  /** Asks the environment that keeps a session (`KeptThere.act`), the one way there: `link.session.work` is for one whose MOSS is older, and for an agent
   *  that runs there for a session kept here. */
  act?(computer: string, call: SessionWorkCall, params: Record<string, unknown>, phone: boolean): Promise<unknown>;
  link?: Pick<Parameters<typeof mountSessionWork>[0], "transport" | "registry" | "level" | "isStale" | "gatherMs"> & { checkRoot(root: string): Promise<void> };
  /** Tests shorten the waits. */
  waits?: { firstLookMs?: number; gapMs?: number; settleMs?: number };
  log?(line: string): void;
}): { deps: SessionWorkDeps; service: SessionWorkService; feed: WorkFeed; start(): void; close(): void } {
  const guests = new GuestSessions(o.self);
  const pulls = new PullRequests({ gh: o.github ?? (async () => ({ ok: false, out: "", err: "", missing: true })), changed: () => feed.pullsChanged() });
  const feed: WorkFeed = new WorkFeed({
    host: guests.beside(o.host), pulls, ...(o.log === undefined ? {} : { log: o.log }), ...o.waits,
    folderOf: (v) => {
      if (v.root === undefined || (v.kind !== "coding" && v.kind !== "agent") || v.computer.toLowerCase() !== o.self().toLowerCase()) return undefined;
      const at = o.localFolder(v.root);
      return "reason" in at ? undefined : at.path;
    },
  });
  const kept = (v: SessionView): KeptSession | undefined =>
    v.computer.toLowerCase() === o.self().toLowerCase() || o.host.runsElsewhere(v.id) ? undefined : keptOf(v, o.host.workBranches(v.id), o.host.linkedPrs(v.id));
  const older = o.link === undefined ? undefined : askComputer({ transport: o.link.transport, registry: o.link.registry, self: o.self, branches: (id, b) => o.host.setWorkBranches(id, b) });
  const elsewhere: typeof older = older === undefined ? undefined : async (computer, id, call, params, phone, k) => {
    if (k !== undefined || o.act === undefined) return older(computer, id, call, params, phone, k);
    try { return await o.act(computer, call, { ...params, id }, phone); } catch (err) { if (err instanceof OlderPlace) return older(computer, id, call, params, phone); throw err; }
  };
  const deps: SessionWorkDeps = {
    ...o.more, view: (id) => o.host.get(id) ?? guests.view(id), localFolder: o.localFolder, self: o.self, feed, host: o.host, kept,
    ...(o.seen === undefined ? {} : { seen: o.seen }), ...(o.github === undefined ? {} : { pulls, gh: o.github }), ...(elsewhere === undefined ? {} : { elsewhere }),
  };
  const service = sessionWork(deps);
  let off: Unsubscribe | undefined;
  return {
    deps, service, feed,
    start() {
      feed.start();
      if (o.link === undefined) return;
      const { checkRoot, ...link } = o.link;
      off = mountSessionWork({
        ...link, self: o.self, view: (id) => o.host.get(id), setWork: (id, w) => o.host.setWork(id, w), watchViews: (fn) => o.host.watch(fn), service, feed,
        guests: { sessions: guests, checkRoot },
        kept: { host: o.host, of: kept, look: (v) => elsewhere!(v.computer, v.id, "session.changes", {}, false, kept(v)), ...(o.waits?.gapMs === undefined ? {} : { gapMs: o.waits.gapMs }), ...(o.waits?.settleMs === undefined ? {} : { settleMs: o.waits.settleMs }) },
      });
    },
    close() {
      off?.();
      feed.close();
    },
  };
}
