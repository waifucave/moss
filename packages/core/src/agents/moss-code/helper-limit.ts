// One pool per engine, for helpers across coding sessions and chats. Reserve before the tool runs:
// several sessions can start calls before a single task_started has arrived. Task and call ids are local to a query.
export const DEFAULT_HELPERS = 60;
export const MAX_HELPERS = 200;

export class HelperLimit {
  #running = 0;
  constructor(private readonly limit: () => number = () => DEFAULT_HELPERS) {}

  session(signal: AbortSignal) {
    const calls = new Set<string>();
    const tasks = new Map<string, string>();
    // A workflow asks before each child, with the id of the task that child will become.
    const workflows = new Map<string, string>();
    const release = (call: string) => { if (calls.delete(call)) this.#running--; };
    const reserve = (call: string): string | undefined => {
      if (signal.aborted) return "This session has ended.";
      const max = this.limit();
      if (this.#running >= max || calls.has(call)) return `The limit of ${max} ${max === 1 ? "helper" : "helpers"} across sessions has been reached. Wait for one to finish.`;
      calls.add(call);
      this.#running++;
      return undefined;
    };
    const close = () => {
      this.#running -= calls.size;
      calls.clear();
      tasks.clear();
      workflows.clear();
    };
    signal.addEventListener("abort", close, { once: true });
    return {
      close,
      reserve,
      workflow: (task: string, agent: string): string | undefined => {
        const call = `workflow:${agent}`;
        const why = reserve(call);
        if (!why) {
          workflows.set(agent, task);
          tasks.set(agent, call);
        }
        return why;
      },
      frame: (raw: unknown) => {
        if (!calls.size) return;
        const m = raw as { type?: string; subtype?: string; tool_use_id?: string; task_id?: string; patch?: { status?: string }; message?: { content?: unknown } };
        if (m?.type === "system" && m.task_id) {
          if (m.subtype === "task_started" && m.tool_use_id && calls.has(m.tool_use_id)) tasks.set(m.task_id, m.tool_use_id);
          if (m.subtype === "task_notification" || (m.subtype === "task_updated" && ["completed", "failed", "stopped", "killed"].includes(m.patch?.status ?? ""))) {
            const call = tasks.get(m.task_id);
            if (call) release(call);
            tasks.delete(m.task_id);
            workflows.delete(m.task_id);
            // A stopped workflow may end before a child it was about to launch reports a task.
            for (const [agent, parent] of workflows) if (parent === m.task_id) {
              release(`workflow:${agent}`);
              tasks.delete(agent);
              workflows.delete(agent);
            }
          }
        }
        // A refused start has a result but no task. A background launch also answers at once, and keeps its place.
        if (m?.type === "user" && Array.isArray(m.message?.content)) for (const b of m.message.content) {
          if (b?.type === "tool_result" && calls.has(b.tool_use_id) && ![...tasks.values()].includes(b.tool_use_id)) release(b.tool_use_id);
        }
      },
    };
  }
}
