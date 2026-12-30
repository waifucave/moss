// One pool per engine. The runtime excludes Workflow from children. Their ordinary Agent calls
// never queue, so no child holds a place waiting for another child to get a place in this pool.
export const DEFAULT_HELPERS = 60;
export const MAX_HELPERS = 200;

export class HelperLimit {
  #running = 0;
  // Set keeps insertion order across sessions and lets a cancelled request leave in constant time.
  readonly #queue = new Set<() => void>();
  #refresh?: ReturnType<typeof setInterval>;
  constructor(private readonly limit: () => number = () => DEFAULT_HELPERS) {}

  #drain(): void {
    for (const grant of this.#queue) {
      if (this.#running >= this.limit()) break;
      grant();
    }
    // Releases wake the queue directly. Also notice an increased setting while nothing ends.
    if (!this.#queue.size) {
      clearInterval(this.#refresh);
      this.#refresh = undefined;
    } else if (!this.#refresh) {
      this.#refresh = setInterval(() => this.#drain(), 1000);
      this.#refresh.unref?.();
    }
  }

  session(signal: AbortSignal) {
    // All ids are local to the query. A workflow gives the child's task id before it starts.
    const calls = new Set<string>();
    /** Every call that had a place: an agent a message wakes again is a new task of the same call, and takes one again. */
    const had = new Set<string>();
    const tasks = new Map<string, string>();
    const workflows = new Map<string, string>();
    const pending = new Map<string, { task: string; label: string; since: number; cancel(): void }>();
    let closed = signal.aborted;
    const reserve = (call: string): string | undefined => {
      if (closed) return "This session has ended.";
      if (this.#queue.size) this.#drain();
      const max = this.limit();
      if (this.#running >= max || calls.has(call)) return `The limit of ${max} ${max === 1 ? "helper" : "helpers"} across sessions has been reached. Wait for one to finish.`;
      calls.add(call);
      had.add(call);
      this.#running++;
      return undefined;
    };
    const close = () => {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", close);
      for (const w of pending.values()) w.cancel();
      this.#running -= calls.size + workflows.size;
      calls.clear();
      tasks.clear();
      workflows.clear();
      this.#drain();
    };
    if (!closed) signal.addEventListener("abort", close, { once: true });
    return {
      close,
      reserve,
      waiting: (task: string) => {
        for (const [id, w] of pending) if (w.task === task) return { id, label: w.label, since: w.since };
        return undefined;
      },
      workflow: (task: string, agent: string, label: string, stop: AbortSignal): Promise<"start" | "stop"> => {
        if (closed || stop.aborted) return Promise.resolve("stop");
        return new Promise((resolve) => {
          const finish = (start: boolean) => {
            if (!this.#queue.delete(grant)) return;
            stop.removeEventListener("abort", cancel);
            pending.delete(agent);
            if (start) {
              workflows.set(agent, task);
              this.#running++;
            }
            resolve(start ? "start" : "stop");
          };
          const grant = () => finish(!closed && !stop.aborted);
          const cancel = () => {
            finish(false);
            if (!this.#queue.size) this.#drain();
          };
          pending.set(agent, { task, label, since: Date.now(), cancel });
          stop.addEventListener("abort", cancel, { once: true });
          this.#queue.add(grant);
          this.#drain();
        });
      },
      frame: (raw: unknown) => {
        if (closed || (!had.size && !workflows.size && !pending.size)) return;
        const m = raw as { type?: string; subtype?: string; tool_use_id?: string; task_id?: string; patch?: { status?: string }; message?: { content?: unknown } };
        if (m?.type === "system" && m.task_id) {
          if (m.subtype === "task_started" && m.tool_use_id && had.has(m.tool_use_id)) {
            // It runs already, so it isn't asked whether there is room.
            if (!calls.has(m.tool_use_id)) { calls.add(m.tool_use_id); this.#running++; }
            tasks.set(m.task_id, m.tool_use_id);
          }
          if (m.subtype === "task_notification" || (m.subtype === "task_updated" && ["completed", "failed", "stopped", "killed"].includes(m.patch?.status ?? ""))) {
            const call = tasks.get(m.task_id);
            if (call && calls.delete(call)) this.#running--;
            tasks.delete(m.task_id);
            // Cancel requests of an ending run before giving any of its places back.
            for (const w of pending.values()) if (w.task === m.task_id) w.cancel();
            for (const [agent, parent] of workflows) if (agent === m.task_id || parent === m.task_id) {
              workflows.delete(agent);
              this.#running--;
            }
            this.#drain();
          }
        }
        // A refused start has a result but no task. A background launch also answers at once, and keeps its place.
        if (m?.type === "user" && Array.isArray(m.message?.content)) for (const b of m.message.content) {
          if (b?.type === "tool_result" && calls.has(b.tool_use_id) && ![...tasks.values()].includes(b.tool_use_id)) {
            calls.delete(b.tool_use_id);
            this.#running--;
            this.#drain();
          }
        }
      },
    };
  }
}
