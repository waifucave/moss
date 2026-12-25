// The in-process coding session supplies its own runtime, the manager its
// token-checked bridge and the host's queue. No external adapter gets this object.
import type { CanUseTool, Options, query } from "@waifucave/clover-agent-sdk";
import { BackgroundChildren, type BackgroundParent } from "../runtime-sdk/turn-loop/background";
import { ContractError } from "../contracts/common";
import type { TaskInfo } from "../sessions/work/tasks";
import { sentOffServer, underSentOff } from "../approvals/sent-off";

interface Active {
  options(model: string): Promise<Options>;
  model: string;
  query: typeof query;
  check: CanUseTool;
  signal: AbortSignal;
}

export class AgentBackground {
  readonly children = new BackgroundChildren();
  #runtime?: Active;

  bind(runtime: Active): void {
    this.#runtime = runtime;
    runtime.signal.addEventListener("abort", () => {
      if (this.#runtime === runtime) {
        this.#runtime = undefined;
        this.children.stopAll();
      }
    }, { once: true });
  }

  constructor(readonly session: Pick<BackgroundParent, "save" | "wake"> & {
    /** The session's id. */
    id: string;
    live(): Promise<void>;
    offered(name: string): boolean;
    model(): string | undefined;
    /** Told of each child, for the session's list of tasks. */
    started?(task: string, info: TaskInfo): void;
    ended?(task: string, failed: boolean): void;
  }) {}

  start(request: unknown, tools: Pick<BackgroundParent, "offered" | "current" | "server" | "namedModel">, bridgeName: (name: string) => string | undefined) {
    const active = this.#runtime;
    if (!active || active.signal.aborted) throw new ContractError("closed", "The calling session ended.");
    const child = this.children.start(request, {
      ...tools, save: this.session.save, query: active.query,
      server: (...of) => sentOffServer(tools.server(...of), this.session.id, () => child.taskId),
      options: async (chosen, signal) => {
        await this.session.live();
        signal.throwIfAborted();
        const model = this.session.model() ?? active.model;
        if (active.signal.aborted || (chosen && chosen !== model)) {
          throw new ContractError("refused", "The calling session's model is unavailable.");
        }
        // Keep the coding session's provider fill, managed rules, pause and
        // sandbox. Its permission request must name the actual bridge tool.
        const { hostToolSearch: _search, ...base } = await active.options(model);
        return { ...base, canUseTool: async (name, input, opts) => {
          const mapped = bridgeName(name);
          if (!mapped) return { behavior: "deny", message: "This tool is unavailable." };
          return underSentOff(this.session.id, child.taskId, () => active.check(mapped, input, opts));
        } };
      },
      wake: (w) => {
        this.session.ended?.(w.task, w.status === "failed");
        return this.session.wake(w);
      },
    });
    const prompt = (request as { prompt: string }).prompt;
    this.session.started?.(child.taskId, { kind: "agent", title: prompt.trim().slice(0, 2_000), stop: () => { this.children.stop(child.taskId); } });
    return child;
  }
}
