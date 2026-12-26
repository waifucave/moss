// What runs and ran beside a coding session (`session.tasks` and the calls about one task), kept as the session's row and those of the
// sessions it started say they moved. The overview shows the running ones; the tasks panel all of them.
import type { PluginApi, SessionView as Session } from "@waifucave/moss-plugin-sdk";
import { endOfSession } from "@waifucave/moss-plugin-sdk/session-words";
import type { CoreClient } from "@waifucave/moss-plugin-sdk/ui";
import { tooLong } from "@waifucave/moss-plugin-sdk/work-labels";
import { useCallback, useEffect, useRef, useState } from "react";
import { S } from "./strings";
import type { SessionAgentStatus, SessionTaskRow, TaskInside, TaskStep } from "./types";

/** `session.tasks`, as the core answers it. */
export interface Task {
  id: string; kind: "command" | "agent" | "session"; title: string; state: "running" | "done" | "failed"; startedAt: number; endedAt?: number;
  failed: number; canStop: boolean; session?: string; steps?: boolean; output?: boolean;
  /** Work a connector does, and what a running task says of itself now. */
  connector?: boolean; note?: string;
  /** A task of many agents at once: how they stand; and of one of those, the task it works for. */
  many?: { running: number; finished: number }; of?: string;
  /** The page it serves, and the environment it does so on. */
  server?: { url: string; computer: string; inside?: boolean };
}
export interface Tasks { tasks: Task[]; running: number; finished: number; /** Only what connectors do now: the list says nothing of the agents. */ connectors?: true }

export function agentState(s: Session): SessionAgentStatus {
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

/** (A bot's look for something to do stands on the bot's own page, not among what it runs.) */
export const isChildOf = (s: Session, id: string) => s.parent === id && (s.kind === "agent" || (s.kind === "side-thread" && s.routine?.startsWith("own:") !== true));
const quiet = <T,>(p: Promise<T> | undefined) => (p ? p.catch(() => undefined) : Promise.resolve(undefined));
/** How long the changes of a busy moment gather before a list is read again. */
export const GATHER = { ms: 250 };
/** How often, and for how long, a command that has said no address yet is asked again. */
export const SERVER_WAIT = { everyMs: 2_000, forMs: 90_000 };
/** How often a connector's running work is asked how it stands. */
export const CONNECTOR_WAIT = { ms: 5_000 };
const moved = (v: Session) => JSON.stringify([v.status, v.waiting, v.subagents, v.manyAgents, v.needsYou, v.title]);

const ofConnectors = (all: Tasks): Tasks => {
  const tasks = all.tasks.filter((t) => t.connector && t.state === "running");
  return { tasks, running: tasks.length, finished: 0, connectors: true };
};

/** The session's tasks and the agents it started, kept (`connectors`: of the tasks only what connectors do now, for a bot, whose own commands aren't shown); and a way to read them again (after a press). `turn` counts the readings. */
export function useTasks(api: PluginApi, core: CoreClient | undefined, id: string | undefined, on: boolean, connectors = false): { tasks?: Tasks; agents: Session[]; turn: number; here?: string; again: () => Promise<void> } {
  const [tasks, setTasks] = useState<{ of?: string; tasks?: Tasks; turn: number }>({ turn: 0 });
  const [agents, setAgents] = useState<Session[]>([]);
  const [here, setHere] = useState<string | undefined>(undefined);
  const reader = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!id) return;
    let live = true;
    let wait: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      if (!on) return;
      const all = await quiet(core?.call("session.tasks", { id }) as Promise<Tasks> | undefined);
      const got = all === undefined || !connectors ? all : ofConnectors(all);
      if (live) setTasks((was) => ({ of: id, turn: was.turn + 1, ...(got ? { tasks: got } : {}) }));
    };
    reader.current = read;
    void read();
    setAgents([]);
    void quiet(api.computers?.list?.()).then((all) => { if (live) setHere(all?.find((c) => c.link === "self")?.name); });
    void quiet(api.sessions?.list?.()).then((all) => { if (live) setAgents((was) => [...(all ?? []).filter((s) => isChildOf(s, id) && !was.some((w) => w.id === s.id)), ...was]); });
    const last = new Map<string, string>();
    const stop = api.sessions?.watch?.((v: Session) => {
      const child = isChildOf(v, id);
      if (!live || (v.id !== id && !child && !(v.startedBy?.kind === "session" && v.startedBy.session === id))) return;
      if (child) setAgents((was) => (was.some((a) => a.id === v.id) ? was.map((a) => (a.id === v.id ? v : a)) : [...was, v]));
      if (last.get(v.id) !== moved(v)) wait ??= setTimeout(() => { wait = undefined; void read(); }, GATHER.ms);
      last.set(v.id, moved(v));
    });
    return () => { live = false; clearTimeout(wait); stop?.(); };
  }, [api, core, id, on, connectors]);
  const again = useCallback(() => reader.current(), []);
  // A server says its address a moment after it started, which no row of the session's tells: a young command is asked again.
  const young = tasks.of === id && tasks.tasks?.tasks.some((t) => t.kind === "command" && !t.connector && t.state === "running" && t.server === undefined && Date.now() - t.startedAt < SERVER_WAIT.forMs) === true;
  useEffect(() => {
    if (!young) return;
    const t = setTimeout(() => void reader.current(), SERVER_WAIT.everyMs);
    return () => clearTimeout(t);
  }, [young, tasks]);
  // What a connector's work says of itself moves without the session's row.
  const works = tasks.of === id && tasks.tasks?.tasks.some((t) => t.connector && t.state === "running") === true;
  useEffect(() => {
    if (!works) return;
    const t = setInterval(() => { if (document.visibilityState !== "hidden") void reader.current(); }, CONNECTOR_WAIT.ms);
    return () => clearInterval(t);
  }, [works]);
  return { ...(tasks.of === id && tasks.tasks ? { tasks: tasks.tasks } : {}), agents, turn: tasks.turn, ...(here === undefined ? {} : { here }), again };
}

const rowOf = (t: Task, here?: string): SessionTaskRow => ({
  id: t.id, title: t.title, backend: "", command: t.kind === "command", status: t.state === "running" ? "running" : t.state === "failed" ? "failed" : "completed",
  startedAt: t.startedAt, ...(t.endedAt === undefined ? {} : { endedAt: t.endedAt }), failed: t.failed, canStop: t.canStop, opens: t.session !== undefined,
  ...(t.session === undefined ? {} : { session: t.session }), ...(t.steps ? { steps: true } : {}), ...(t.output ? { output: true } : {}), ...(t.many ? { many: true, note: S.manyAgents(t.many.running + t.many.finished, t.many.finished) } : t.note ? { note: t.note } : {}),
  ...(t.server && here !== undefined ? { server: { url: t.server.url, ...(t.server.computer === here ? {} : { elsewhere: t.server.computer }), ...(t.server.inside ? { inside: true } : {}) } } : {}),
});

/** The agents and tasks, as rows, the running ones first: a session it started by its own state, the rest as the core lists them. */
export function rowsOf(data: { tasks?: Tasks; agents: Session[]; here?: string }, nameOf: (backend: string | undefined) => string | undefined): SessionTaskRow[] {
  const tasks = data.tasks?.tasks ?? [];
  // An agent that is over and no longer among the tasks was cleared by the person: it leaves this list too.
  const cleared = (a: Session) => data.tasks !== undefined && !data.tasks.connectors && a.kind === "agent" && !["running", "needs-you"].includes(agentState(a)) && !tasks.some((t) => t.session === a.id);
  const agents = data.agents.filter((a) => !cleared(a)).map((a): SessionTaskRow => {
    const t = tasks.find((x) => x.session === a.id);
    return { ...(t ? rowOf(t, data.here) : {}), id: a.id, ...(t ? { task: t.id } : {}), session: a.id, opens: true, title: a.title ?? nameOf(a.backend) ?? a.id, backend: nameOf(a.backend) ?? "", status: agentState(a) };
  });
  // Those of a task of many stand inside it.
  const inside = (t: Task) => t.of !== undefined && tasks.some((x) => x.id === t.of);
  const others = tasks.filter((t) => !inside(t) && !data.agents.some((a) => a.id === t.session))
    .map((t) => ({ ...rowOf(t, data.here), ...(t.many ? { agents: tasks.filter((x) => x.of === t.id).map((x) => rowOf(x, data.here)) } : {}) }));
  return [...agents, ...others].sort((a, b) => Number(isOver(a)) - Number(isOver(b)));
}

/** The rows whose title is a raw command or prompt, as `session.labels` names them. (A session it started has a title of its own.) */
export const rawOnes = (rows: readonly SessionTaskRow[]): string[] => rows.filter((r) => r.session === undefined && tooLong(r.title)).map((r) => `task:${r.id}`);

/** The rows with their short labels, where there are any: the whole words go into the tooltip. */
export const withLabels = (rows: SessionTaskRow[], labels: ReadonlyMap<string, string>): SessionTaskRow[] =>
  rows.map((r) => { const label = r.session === undefined ? labels.get(`task:${r.id}`) : undefined; return label === undefined ? r : { ...r, title: label, full: r.title }; });

/** It runs no more: its end is known, or its own state says so. */
export const isOver = (t: SessionTaskRow): boolean => t.endedAt !== undefined || !["running", "needs-you"].includes(t.status);

/** What one task holds: its steps, what it started itself, and what it printed; each only where the core says there is any. */
export async function readInside(core: CoreClient, session: string, t: SessionTaskRow): Promise<TaskInside> {
  const task = t.task ?? t.id;
  const [steps, own, output] = await Promise.all([
    t.steps ? quiet(core.call("session.taskSteps", { id: session, task, limit: 200 }) as Promise<{ steps: TaskStep[]; more: number }>) : undefined,
    t.session !== undefined ? quiet(core.call("session.tasks", { id: t.session }) as Promise<Tasks>) : undefined,
    t.output ? quiet(core.call("session.taskOutput", { id: session, task }) as Promise<NonNullable<TaskInside["output"]>>) : undefined,
  ]);
  return { steps: steps?.steps ?? [], more: steps?.more ?? 0, tasks: t.agents ?? (own?.tasks ?? []).map((x) => rowOf(x)), ...(output ? { output } : {}) };
}
