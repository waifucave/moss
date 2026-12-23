// The column beside the conversation, on the runtime:
// - `SessionColumn` fills the shell's `panel` keyed `session`, for a coding session or an agent: its agents, where it
//   runs (the computer, its level, the root folder), context, connectors, outputs, and a coding session's changes
//   with the pull requests they became. Clicking an agent opens its live tab in the panel.
// The session, its agents and the computers come through the plugin API. Its changes and pull requests, its tasks, its
// branches, outputs, context use and connectors are the core's own calls (`session.changes` and the rest), each read from
// the computer that runs the session, and read again when its row says something moved. What the person presses (another
// branch, a pull request, a stop) is theirs alone (`sessions.work`).
import type { ComputerView, PluginApi, SessionView as Session } from "@waifucave/moss-plugin-sdk";
import { endOfSession } from "@waifucave/moss-plugin-sdk/session-words";
import { type CoreClient, useBackendNames, useCore, useOpenLink, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { SessionView } from "./SessionView";
import type { SessionAgentStatus, SessionKind, SessionTaskRow, SessionViewProps } from "./types";

/** `session.changes` and `session.tasks`, as the core answers them. */
interface Changes { label: string; repository?: string; added: number; removed: number; files: number; canCreatePr?: boolean; prs: { number: number; repo: string; title: string; url: string; state: "open" | "draft" | "merged" | "closed"; checks?: "running" | "passed" | "failed" }[] }
interface Tasks { tasks: { id: string; kind: "command" | "agent" | "session"; title: string; state: "running" | "done" | "failed"; startedAt: number; endedAt?: number; failed: number; canStop: boolean; session?: string; server?: { url: string; computer: string; inside?: boolean } }[]; running: number; finished: number }

const LEVEL_LABELS: Record<string, string> = {
  "read-only": "Read only",
  ask: "Ask before every action",
  "ask-risky": "Ask before risky actions",
  "accept-edits": "Ask before risky actions, edits allowed",
  automatic: "Fully automatic",
};

function agentState(s: Session): SessionAgentStatus {
  if (s.needsYou && s.needsYou.cards + s.needsYou.questions > 0) return "needs-you";
  switch (endOfSession(s)) {
    case undefined: return "running";
    case "finished": return "completed";
    case "stopped": return "stopped";
    case "stalled": return "stalled";
    case "crashed": return "crashed";
    case "sign-in": return "sign-in";
    default: return "failed";
  }
}

/** The folder a tree path names (`home/Studio/projects/moss` → `moss`), with where it sits. */
function folder(path: string): { name: string; path: string } {
  const parts = path.split("/").filter(Boolean);
  const name = parts.pop() ?? path;
  const at = parts.length > 2 ? `~/${parts.slice(2).join("/")}` : undefined;
  return { name: at ? `${name} · ${at}` : name, path };
}

interface Loaded {
  session?: Session;
  agents: Session[];
  computers: ComputerView[];
  changes?: Changes;
  tasks?: Tasks;
  outputs?: { items: { id: string; name: string; kind: "page" | "file" | "image" }[]; more: number };
  context?: { used: number; tokens?: number; window?: number } | { reported: false } | null;
  connectors?: { total: number; needSignIn: number };
}

/** What of the session's row tells that its changes, or its tasks, moved. */
const workKey = (v: Session) => JSON.stringify([v.branch, v.changes, v.added, v.removed, v.prs]);
const taskKey = (v: Session) => JSON.stringify([v.status, v.waiting, v.subagents, v.needsYou, v.title]);
/** How long the changes of a busy moment gather before the column reads again. */
export const GATHER = { ms: 250 };
/** How often, and for how long, a command that has said no address yet is asked again. */
export const SERVER_WAIT = { everyMs: 2_000, forMs: 90_000 };

function useColumn(api: PluginApi, core: CoreClient | undefined, id: string | undefined, withChanges: boolean): [Loaded, (what: "changes" | "tasks") => Promise<void>] {
  const [loaded, setLoaded] = useState<Loaded>({ agents: [], computers: [] });
  const readers = useRef<Record<"changes" | "tasks", () => Promise<void>>>({ changes: async () => {}, tasks: async () => {} });
  useEffect(() => {
    if (!id) return;
    let live = true;
    const quiet = <T,>(p: Promise<T> | undefined) => (p ? p.catch(() => undefined) : Promise.resolve(undefined));
    const put = (next: Partial<Loaded>) => { if (live) setLoaded((l) => ({ ...l, ...next })); };
    const isChild = (s: Session) => s.parent === id && (s.kind === "agent" || s.kind === "side-thread");
    const changes = async () => { if (withChanges) put({ changes: (await quiet(core?.call("session.changes", { id }))) ?? undefined }); };
    const tasks = async () => { if (withChanges) put({ tasks: (await quiet(core?.call("session.tasks", { id }))) ?? undefined }); };
    readers.current = { changes, tasks };
    void Promise.all([
      quiet(api.sessions?.get?.(id)),
      quiet(api.sessions?.list?.()),
      quiet(api.computers?.list?.()),
      withChanges ? quiet(core?.call("session.changes", { id })) : Promise.resolve(undefined),
      withChanges ? quiet(core?.call("session.tasks", { id })) : Promise.resolve(undefined),
      quiet(core?.call("session.outputs", { id, limit: 4 })),
      quiet(core?.call("session.context", { id })),
      quiet(core?.call("session.connectors", { id })),
    ]).then(([session, sessions, computers, first, running, outputs, context, connectors]) => {
      if (!live) return;
      setLoaded({
        ...(session ? { session } : {}),
        agents: (sessions ?? []).filter(isChild),
        computers: computers ?? [],
        ...(first ? { changes: first } : {}),
        ...(running ? { tasks: running } : {}),
        ...(outputs ? { outputs } : {}),
        ...(context !== undefined ? { context } : {}),
        ...(connectors ? { connectors } : {}),
      });
    });
    // The session's own row, and those of the sessions it started, tell when to read again.
    const was = new Map<string, [work: string, tasks: string]>();
    const waits = new Map<"changes" | "tasks", ReturnType<typeof setTimeout>>();
    const soon = (what: "changes" | "tasks", read: () => Promise<void>) => {
      if (!waits.has(what)) waits.set(what, setTimeout(() => { waits.delete(what); void read(); }, GATHER.ms));
    };
    const stop = api.sessions?.watch?.((v: Session) => {
      const child = isChild(v) || (v.startedBy?.kind === "session" && v.startedBy.session === id);
      if (!live || (v.id !== id && !child)) return;
      const [work, running] = was.get(v.id) ?? [];
      was.set(v.id, [workKey(v), taskKey(v)]);
      if (v.id === id) {
        put({ session: v });
        if (work !== workKey(v)) soon("changes", changes);
      } else if (isChild(v)) setLoaded((l) => ({ ...l, agents: l.agents.some((a) => a.id === v.id) ? l.agents.map((a) => (a.id === v.id ? v : a)) : [...l.agents, v] }));
      if (running !== taskKey(v)) soon("tasks", tasks);
    });
    return () => {
      live = false;
      for (const t of waits.values()) clearTimeout(t);
      stop?.();
    };
  }, [api, core, id, withChanges]);
  const again = useCallback((what: "changes" | "tasks") => readers.current[what](), []);
  // A server says its address a moment after it started, which no row of the session's tells: a young command is asked again.
  const young = loaded.tasks?.tasks.some((t) => t.kind === "command" && t.state === "running" && t.server === undefined && Date.now() - t.startedAt < SERVER_WAIT.forMs) === true;
  useEffect(() => {
    if (!young) return;
    const t = setTimeout(() => void readers.current.tasks(), SERVER_WAIT.everyMs);
    return () => clearTimeout(t);
  }, [young, loaded.tasks]);
  return [loaded, again];
}

/** The agents and tasks, as rows: a session it started by its own state, the rest as the core lists them. */
function rowsOf(data: Loaded, nameOf: (backend: string | undefined) => string | undefined): SessionTaskRow[] {
  const here = data.computers.find((c) => c.link === "self")?.name;
  const tasks = data.tasks?.tasks ?? [];
  // An agent that is over and no longer among the tasks was cleared by the person: it leaves this list too.
  const cleared = (a: Session) => data.tasks !== undefined && a.kind === "agent" && !["running", "needs-you"].includes(agentState(a)) && !tasks.some((t) => t.session === a.id);
  const agents = data.agents.filter((a) => !cleared(a)).map((a): SessionTaskRow => {
    const t = tasks.find((x) => x.session === a.id);
    return { id: a.id, title: a.title ?? nameOf(a.backend) ?? a.id, backend: nameOf(a.backend) ?? "", status: agentState(a), ...(t ? { startedAt: t.startedAt, ...(t.endedAt === undefined ? {} : { endedAt: t.endedAt }), failed: t.failed, canStop: t.canStop } : {}) };
  });
  const others = tasks.filter((t) => !data.agents.some((a) => a.id === t.session)).map((t): SessionTaskRow => ({
    id: t.id, title: t.title, backend: "", command: t.kind === "command", status: t.state === "running" ? "running" : t.state === "failed" ? "failed" : "completed",
    startedAt: t.startedAt, ...(t.endedAt === undefined ? {} : { endedAt: t.endedAt }), failed: t.failed, canStop: t.canStop, opens: t.session !== undefined,
    ...(t.server ? { server: { url: t.server.url, ...(t.server.computer === here ? {} : { elsewhere: t.server.computer }), ...(t.server.inside ? { inside: true } : {}) } } : {}),
  }));
  return [...agents, ...others].sort((a, b) => Number(b.endedAt === undefined) - Number(a.endedAt === undefined));
}

const contextOf = (c: Loaded["context"]): SessionViewProps["context"] =>
  !c ? undefined
    // The agent reports none: said as such, with no meter.
    : "reported" in c ? { notReported: true }
    : { used: c.used, ...(c.tokens && c.window ? { detail: `${c.tokens.toLocaleString("en-US")} of ${c.window.toLocaleString("en-US")} tokens. Older turns are summarized near the limit.` } : {}) };

export interface ColumnProps {
  session?: string;
  sessionKind?: SessionKind;
  /** The agent open in the panel now, and a way to open one there. */
  openAgent?: string;
  onOpenAgent?: (session: string) => void;
  /** Opens another panel of the session's (`diff`: its changes). */
  onOpenPanel?: (key: string) => void;
  /** Opens an address in the panel's browser. */
  onOpenAddress?: (url: string) => void;
  /** Where `main` goes: the shell's (a question for B, as for the sidebar). */
  navigate?: (route: { route: string; params: Record<string, string> }) => void;
}

/** A coding session's or an agent's column: `panel` keyed `session`. */
export function SessionColumn({ props }: { props: ColumnProps }) {
  const api = usePluginApi();
  const core = useCore();
  const nameOf = useBackendNames();
  const kind = props.sessionKind ?? "coding";
  const [data, again] = useColumn(api, core, props.session, kind === "coding");
  const openLink = useOpenLink();
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  useEffect(() => { setCreating(false); setProblem(undefined); }, [props.session, data.changes?.label]);
  const s = data.session;
  if (!s) return null;
  const computer = data.computers.find((c) => c.name === s.computer);
  const environment: SessionViewProps["environment"] = {
    computer: s.computer,
    here: computer?.link === "self",
    // A level change is a sealed card from every layer (§5.5); Change opens Settings' Levels page, where the pick
    // raises it.
    ...(computer
      ? { level: { label: LEVEL_LABELS[computer.level] ?? computer.level, ...(props.navigate ? { onChange: () => props.navigate!({ route: "settings", params: { section: "levels" } }) } : {}) } }
      : {}),
    folders: s.root ? [folder(s.root)] : [],
    ...(s.repository ? { repository: s.repository } : {}),
    ...(s.branch ? { branch: s.branch } : {}),
    ...(s.branch && core && kind === "coding"
      ? {
          branches: {
            read: () => core.call("session.branches", { id: s.id }).then((b: { branches: { name: string; remote?: boolean; elsewhere?: boolean }[] }) => b.branches),
            onSwitch: (branch: string, create: boolean) => core.call("session.switchBranch", { id: s.id, branch, ...(create ? { create } : {}) }),
            onCopy: () => void globalThis.navigator?.clipboard?.writeText(s.branch!).catch(() => undefined),
          },
        }
      : {}),
  };
  const createPr = () => {
    setCreating(true);
    setProblem(undefined);
    core!.call("session.createPr", { id: s.id }).then(() => again("changes"), (err: unknown) => setProblem(err instanceof Error ? err.message : String(err))).finally(() => setCreating(false));
  };
  const stop = (task?: string) => void core?.call("session.stopTask", { id: s.id, ...(task === undefined ? {} : { task }) }).catch(() => undefined).then(() => again("tasks"));
  const rows = rowsOf(data, nameOf);
  const changes = data.changes;
  return (
    <SessionView
      kind={kind}
      agents={rows}
      {...(core ? { onStopTask: stop } : {})}
      {...(props.onOpenAddress ? { onOpenAddress: props.onOpenAddress } : {})}
      {...(core && rows.filter((t) => t.canStop).length > 1 ? { onStopTasks: () => stop() } : {})}
      {...(core && (data.tasks?.finished ?? 0) > 0 ? { onClearTasks: () => void core.call("session.clearTasks", { id: s.id }).catch(() => undefined).then(() => again("tasks")) } : {})}
      {...(props.onOpenAgent ? { onOpenAgent: props.onOpenAgent } : {})}
      environment={environment}
      {...(data.context ? { context: contextOf(data.context)! } : {})}
      {...(data.connectors ? { connectors: data.connectors } : {})}
      {...(data.outputs && data.outputs.items.length > 0 ? { outputs: { items: data.outputs.items, onOpen: () => undefined, ...(data.outputs.more ? { more: data.outputs.more, onShowMore: () => undefined } : {}) } } : {})}
      {...(changes
        ? {
            changes: {
              label: changes.label, added: changes.added, removed: changes.removed, files: changes.files, creating,
              ...(problem === undefined ? {} : { problem }),
              ...(props.onOpenPanel ? { onOpenDiff: () => props.onOpenPanel!("diff") } : {}),
              ...(core && (changes.canCreatePr || creating) ? { onCreatePr: createPr } : {}),
              prs: changes.prs.map((p) => ({ id: p.url, title: p.title, repo: p.repo, number: p.number, state: p.state, ...(p.checks ? { checks: p.checks } : {}) })),
              onOpenPr: (url: string) => void openLink(url).catch(() => false),
            },
          }
        : {})}
    />
  );
}
