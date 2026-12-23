// What runs and ran beside a coding session (`session.tasks` and the calls about one task), kept as the session's row and those of the
// sessions it started say they moved. The overview shows the running ones; the tasks panel all of them.
import type { PluginApi, SessionView as Session } from "@waifucave/moss-plugin-sdk";
import { endOfSession } from "@waifucave/moss-plugin-sdk/session-words";
import type { CoreClient } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionAgentStatus, SessionTaskRow, TaskInside, TaskStep } from "./types";

/** `session.tasks`, as the core answers it. */
export interface Task {
  id: string; kind: "command" | "agent" | "session"; title: string; state: "running" | "done" | "failed"; startedAt: number; endedAt?: number;
  failed: number; canStop: boolean; session?: string; steps?: boolean; output?: boolean;
}
export interface Tasks { tasks: Task[]; running: number; finished: number }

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

export const isChildOf = (s: Session, id: string) => s.parent === id && (s.kind === "agent" || s.kind === "side-thread");
const quiet = <T,>(p: Promise<T> | undefined) => (p ? p.catch(() => undefined) : Promise.resolve(undefined));
/** How long the changes of a busy moment gather before a list is read again. */
export const GATHER = { ms: 250 };
const moved = (v: Session) => JSON.stringify([v.status, v.waiting, v.subagents, v.needsYou, v.title]);

/** The session's tasks and the agents it started, kept; and a way to read them again (after a press). `turn` counts the readings. */
export function useTasks(api: PluginApi, core: CoreClient | undefined, id: string | undefined, on: boolean): { tasks?: Tasks; agents: Session[]; turn: number; again: () => Promise<void> } {
  const [tasks, setTasks] = useState<{ of?: string; tasks?: Tasks; turn: number }>({ turn: 0 });
  const [agents, setAgents] = useState<Session[]>([]);
  const reader = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!id) return;
    let live = true;
    let wait: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      if (!on) return;
      const got = await quiet(core?.call("session.tasks", { id }) as Promise<Tasks> | undefined);
      if (live) setTasks((was) => ({ of: id, turn: was.turn + 1, ...(got ? { tasks: got } : {}) }));
    };
    reader.current = read;
    void read();
    setAgents([]);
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
  }, [api, core, id, on]);
  const again = useCallback(() => reader.current(), []);
  return { ...(tasks.of === id && tasks.tasks ? { tasks: tasks.tasks } : {}), agents, turn: tasks.turn, again };
}

const rowOf = (t: Task): SessionTaskRow => ({
  id: t.id, title: t.title, backend: "", command: t.kind === "command", status: t.state === "running" ? "running" : t.state === "failed" ? "failed" : "completed",
  startedAt: t.startedAt, ...(t.endedAt === undefined ? {} : { endedAt: t.endedAt }), failed: t.failed, canStop: t.canStop, opens: t.session !== undefined,
  ...(t.session === undefined ? {} : { session: t.session }), ...(t.steps ? { steps: true } : {}), ...(t.output ? { output: true } : {}),
});

/** The agents and tasks, as rows, the running ones first: a session it started by its own state, the rest as the core lists them. */
export function rowsOf(data: { tasks?: Tasks; agents: Session[] }, nameOf: (backend: string | undefined) => string | undefined): SessionTaskRow[] {
  const tasks = data.tasks?.tasks ?? [];
  // An agent that is over and no longer among the tasks was cleared by the person: it leaves this list too.
  const cleared = (a: Session) => data.tasks !== undefined && a.kind === "agent" && !["running", "needs-you"].includes(agentState(a)) && !tasks.some((t) => t.session === a.id);
  const agents = data.agents.filter((a) => !cleared(a)).map((a): SessionTaskRow => {
    const t = tasks.find((x) => x.session === a.id);
    return { ...(t ? rowOf(t) : {}), id: a.id, ...(t ? { task: t.id } : {}), session: a.id, opens: true, title: a.title ?? nameOf(a.backend) ?? a.id, backend: nameOf(a.backend) ?? "", status: agentState(a) };
  });
  const others = tasks.filter((t) => !data.agents.some((a) => a.id === t.session)).map(rowOf);
  return [...agents, ...others].sort((a, b) => Number(isOver(a)) - Number(isOver(b)));
}

/** It runs no more: its end is known, or its own state says so. */
export const isOver = (t: SessionTaskRow): boolean => t.endedAt !== undefined || !["running", "needs-you"].includes(t.status);

/** What one task holds: its steps, what it started itself, and what it printed; each only where the core says there is any. */
export async function readInside(core: CoreClient, session: string, t: SessionTaskRow): Promise<TaskInside> {
  const task = t.task ?? t.id;
  const [steps, own, output] = await Promise.all([
    t.steps ? quiet(core.call("session.taskSteps", { id: session, task, limit: 200 }) as Promise<{ steps: TaskStep[]; more: number }>) : undefined,
    t.session !== undefined ? quiet(core.call("session.tasks", { id: t.session }) as Promise<Tasks>) : undefined,
    t.output ? quiet(core.call("session.taskOutput", { id: session, task }) as Promise<{ text: string; cut: boolean }>) : undefined,
  ]);
  return { steps: steps?.steps ?? [], more: steps?.more ?? 0, tasks: (own?.tasks ?? []).map(rowOf), ...(output ? { output } : {}) };
}
