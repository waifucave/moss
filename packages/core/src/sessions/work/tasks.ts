// What runs beside a session's conversation (`session.tasks`): its background commands and the agents its own agent runs
// inside itself, as the backend tells them (what each runs, when it began and ended, how to stop it, where its output is),
// kept in memory by the computer that runs the session: they end with the engine. The sessions it started and an outside
// agent's own subagents are the host's to add (`rpc.ts`); the graph keeps only the count a view shows.
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { ContractError } from "../../contracts/common";

export const FINISHED_MAX = 200;
export const OUTPUT_MAX = 200_000;
/** The most of a command that is kept to be shown. */
export const COMMAND_MAX = 8_000;
/** Sessions whose tasks are kept: past it the ones with nothing running go, the oldest first. */
const SESSIONS_MAX = 500;

/** What a backend says of a task it started. */
export interface TaskInfo {
  title: string;
  kind: "command" | "agent";
  /** Of an agent: the call that sent it off, by which the session's view has its row. */
  call?: string;
  /** Of a command: the step of the conversation that started it, by its call. */
  step?: string;
  /** Of a command: what it runs, as it was written. */
  command?: string;
  /** Stops it; absent, it can't be stopped by itself. */
  stop?: () => Promise<unknown> | unknown;
  /** A command the engine runs itself (Windows): a new runtime of its agent leaves it running. */
  engine?: true;
  /** A command whose network is its session's own (the sandbox on Linux): what it serves is reached from that session's
   *  commands alone, never from the person's browser. */
  inside?: boolean;
  /** Work a connector does for the session (`runtime-sdk/turn-loop/connector-tasks.ts`): the engine's to end, not the agent's, so it goes on
   *  when the agent's process ends. */
  connector?: true;
  /** A command on another environment (`tree/far-commands.ts`): the engine's too, and the person's to stop also for a bot. */
  far?: true;
  /** When it began, for one kept over a restart. */
  startedAt?: number;
  /** A task of many agents at once: the call that began it. */
  many?: string;
  /** A workflow waiting for a shared place. No actual task or running count until the runtime starts it. */
  waiting?: () => { id: string; label: string; since: number } | undefined;
  /** One of those agents: the task it works for. */
  of?: string;
  /** What it says of itself now, on one line. */
  note?: () => string | undefined;
  /** What it printed so far; absent, a file (`output`) or nothing. */
  read?: () => string | undefined;
}

export interface KeptTask extends TaskInfo {
  id: string;
  startedAt: number;
  endedAt?: number;
  failed?: boolean;
  /** The file the runtime writes its output to. */
  output?: string;
  /** Of a task of many agents: how many of them work and have finished, and what they used so far. */
  agents?: { running: number; finished: number; tokens?: number };
  /** The page it serves on this computer, once it said so (`serverIn`). */
  server?: string;
}

export class SessionTasks {
  readonly #sessions = new Map<string, Map<string, KeptTask>>();
  constructor(private readonly now: () => number) {}

  started(session: string, id: string, info?: TaskInfo): void {
    let tasks = this.#sessions.get(session);
    if (tasks === undefined) {
      this.#sessions.set(session, (tasks = new Map()));
      if (this.#sessions.size > SESSIONS_MAX) for (const [id, t] of this.#sessions) if (id !== session && [...t.values()].every((x) => x.endedAt !== undefined)) { this.#sessions.delete(id); break; }
    }
    const old = tasks.get(id);
    if (old !== undefined && old.endedAt === undefined) return;
    tasks.delete(id);
    tasks.set(id, { title: "Background command", kind: "command", ...info, id, startedAt: info?.startedAt ?? this.now() });
    if (info?.many !== undefined) tasks.get(id)!.agents = { running: 0, finished: 0 };
    const run = info?.of === undefined ? undefined : tasks.get(info.of)?.agents;
    if (run !== undefined) run.running++;
    const ended = [...tasks.values()].filter((t) => t.endedAt !== undefined);
    for (const t of ended.slice(0, Math.max(0, ended.length - FINISHED_MAX))) tasks.delete(t.id);
  }

  /** Where the runtime keeps what the task prints. */
  outputAt(session: string, id: string, file: string): void {
    const t = this.#sessions.get(session)?.get(id);
    if (t !== undefined) t.output = file;
  }

  ended(session: string, id: string, failed = false): void {
    const t = this.#sessions.get(session)?.get(id);
    if (t === undefined || t.endedAt !== undefined) return;
    t.endedAt = this.now();
    const run = t.of === undefined ? undefined : this.#sessions.get(session)?.get(t.of)?.agents;
    if (run !== undefined) { run.running--; run.finished++; }
    if (failed) t.failed = true;
    delete t.stop;
    delete t.waiting;
  }

  /** What the agents of a task of many used so far, as its runtime counts it. */
  used(session: string, id: string, tokens: number): void {
    const run = this.#sessions.get(session)?.get(id)?.agents;
    if (run !== undefined) run.tokens = tokens;
  }

  /** The task of many agents that runs in a session now, for its view. */
  manyOf(session: string): { call: string; running: number; finished: number; tokens?: number } | undefined {
    const run = [...(this.#sessions.get(session)?.values() ?? [])].findLast((t) => t.agents !== undefined && t.endedAt === undefined);
    return run === undefined ? undefined : { call: run.many!.slice(0, 128), ...run.agents! };
  }

  /** Whether this is one of the agents of such a task: that task alone wakes the session. */
  ofMany(session: string, id: string): boolean { return this.#sessions.get(session)?.get(id)?.of !== undefined; }

  /** Whether this is work the engine keeps for the session: a connector's, or a command on another environment. */
  ofConnector(session: string, id: string): boolean {
    const t = this.#sessions.get(session)?.get(id);
    return t?.connector === true || t?.far === true;
  }

  /** The agent went away: everything it ran ended with it. What goes on without it, by id, is given back. */
  gone(session: string): string[] {
    const on: string[] = [];
    for (const t of this.#sessions.get(session)?.values() ?? []) {
      if (t.connector !== true && t.far !== true) this.ended(session, t.id);
      else if (t.endedAt === undefined) on.push(t.id);
    }
    return on;
  }

  forget(session: string): void {
    this.#sessions.delete(session);
  }

  list(session: string): readonly KeptTask[] {
    return [...(this.#sessions.get(session)?.values() ?? [])];
  }

  clear(session: string): void {
    const tasks = this.#sessions.get(session);
    for (const t of [...(tasks?.values() ?? [])]) if (t.endedAt !== undefined) tasks!.delete(t.id);
  }

  /** Stops one; false when it isn't one of these, or can't be stopped. */
  async stop(session: string, id: string): Promise<boolean> {
    const t = this.#sessions.get(session)?.get(id);
    if (t?.stop === undefined || t.endedAt !== undefined) return false;
    await t.stop();
    return true;
  }

  /** The pages the running commands said they serve, by task: read from what each printed until it has said one. */
  async servers(session: string): Promise<ReadonlyMap<string, string>> {
    const out = new Map<string, string>();
    for (const t of this.list(session)) {
      if (t.kind !== "command" || t.connector === true || t.endedAt !== undefined) continue;
      t.server ??= serverIn((await this.read(session, t.id).catch(() => ({ text: "" }))).text);
      if (t.server !== undefined) out.set(t.id, t.server);
    }
    return out;
  }

  async read(session: string, id: string): Promise<{ text: string; cut: boolean; command?: string }> {
    const t = this.#sessions.get(session)?.get(id);
    if (t === undefined) throw new ContractError("not_found", "That task isn't in the list any more.");
    const runs = t.command === undefined ? {} : { command: t.command.slice(0, COMMAND_MAX) }, said = t.read?.();
    if (said !== undefined) return { text: said.slice(-OUTPUT_MAX), cut: said.length > OUTPUT_MAX, ...runs };
    return { ...(t.output === undefined ? { text: "", cut: false } : await tailOf(t.output)), ...runs };
  }
}

const HERE = String.raw`(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])`;
const ADDRESS = new RegExp(String.raw`(?:\b(https?)://|(?<![\w.@/:-]))${HERE}:(\d{2,5})(?!\d)(/[\w./~-]*)?`, "i");
const PORT = /\b(?:listening|running|started|serving|ready|available)\b[^\n]{0,80}?\bport:?\s+(\d{2,5})\b/i;

/** The page a command says it serves on its own computer: the first localhost address with a port it printed, else the port
 *  it says it listens on. The address alone, as `localhost`: never another host, and not what follows a `?` (a sign-in token). */
export function serverIn(printed: string): string | undefined {
  const text = printed.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
  const said = ADDRESS.exec(text);
  const [scheme, port, path] = said !== null ? [said[1]?.toLowerCase() ?? "http", said[2], said[3] ?? "/"] : ["http", PORT.exec(text)?.[1], "/"];
  if (port === undefined || Number(port) < 1 || Number(port) > 65_535) return undefined;
  return `${scheme}://localhost:${Number(port)}${path.slice(0, 200).replace(/\.+$/, "")}`;
}

/** The end of a file the runtime writes, as text; empty when it isn't there. */
async function tailOf(path: string): Promise<{ text: string; cut: boolean }> {
  let file: FileHandle | undefined;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = await file.stat();
    if (!st.isFile()) return { text: "", cut: false };
    const from = Math.max(0, st.size - OUTPUT_MAX);
    const buf = Buffer.alloc(st.size - from);
    let read = 0;
    while (read < buf.length) {
      const { bytesRead } = await file.read(buf, read, buf.length - read, from + read);
      if (bytesRead <= 0) break;
      read += bytesRead;
    }
    // A character cut at the start is dropped with the line it is in.
    const text = buf.subarray(0, read).toString("utf8");
    return { text: from === 0 ? text : text.slice(text.indexOf("\n") + 1), cut: from > 0 };
  } catch {
    return { text: "", cut: false };
  } finally {
    await file?.close().catch(() => {});
  }
}
