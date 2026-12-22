import { expect, test } from "bun:test";
import type { Options } from "@waifucave/clover-agent-sdk";
import { BackgroundChildren } from "../../../src/runtime-sdk/turn-loop/background";
import type { TaskWake } from "../../../src/runtime-sdk/turn-loop/driver";

const request = { prompt: "compare", tools: ["mcp__charts__Lookup"] };

function recorded(answer: string, calls = 0) {
  const tasks = new BackgroundChildren();
  const selected: string[] = [];
  const saved: string[] = [];
  let done!: (w: TaskWake) => void;
  const notification = new Promise<TaskWake>((resolve) => { done = resolve; });
  type Parent = Parameters<BackgroundChildren["start"]>[1];
  const offered = [{ server: "charts", plugin: "charts", tools: ["Lookup", "Other"].map((name) => ({ name, inputSchema: { type: "object" as const } })) }];
  let options: Options | undefined;
  const parent: Parent = {
    offered, current: () => offered,
    options: async () => ({ model: "fixture" }),
    server: (server) => {
      selected.push(...server.tools.map((t) => t.name));
      return { type: "sdk", name: server.server } as never;
    },
    query: ((args: { options: Options }) => {
      options = args.options;
      const signal = options.abortController!.signal;
      return (async function* () {
        if (answer === "hold") await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        if (answer === "fail") throw new Error("private provider error");
        for (let n = 0; n < calls; n++) {
          await args.options.hooks!.PreToolUse![0]!.hooks[0]!({ tool_name: request.tools[0] } as never, String(n), { signal });
        }
        yield { type: "result", result: answer };
      })();
    }) as unknown as Parent["query"],
    save: async (id, report) => { saved.push(report); return id + ".md"; },
    wake: async (w) => done(w),
  };
  return { tasks, parent, selected, saved, notification, options: () => options };
}

test("only the requested session tools are offered, and unavailable tools and unrequested models are refused", async () => {
  const f = recorded("## Summary");
  expect(() => f.tasks.start({ ...request, tools: ["mcp__charts__Missing"] }, f.parent)).toThrow("unavailable");
  expect(() => f.tasks.start(request, { ...f.parent, current: () => [] })).toThrow("unavailable");
  expect(() => f.tasks.start({ ...request, model: "elsewhere" }, f.parent)).toThrow("model");
  expect(() => f.tasks.start({ ...request, maxCalls: 61 }, f.parent)).toThrow("60");
  const { taskId } = f.tasks.start(request, f.parent);
  expect(await f.notification).toEqual({ task: taskId, status: "completed", text: "## Summary\nReport: " + taskId + ".md" });
  expect(f.options()?.tools).toEqual([]);
  expect(f.selected).toEqual(["Lookup"]);
  expect(f.saved).toEqual(["## Summary"]);
});

for (const [answer, limits, why] of [
  ["hold", { timeoutMs: 20 }, "time limit"],
  ["too many", { maxCalls: 1 }, "tool call limit"],
  ["éé", { maxBytes: 3 }, "report size limit"],
  ["fail", {}, "child failed"],
] as const) {
  test("a report and notification on " + why, async () => {
    const f = recorded(answer, answer === "too many" ? 2 : 0);
    const { taskId } = f.tasks.start({ ...request, ...limits }, f.parent);
    const w = await f.notification;
    expect(w.status).toBe("failed");
    expect(w.text).toContain(why);
    expect(w.text).toContain(taskId + ".md");
    expect(f.saved[0]).toContain(why);
    expect(w.text).not.toContain("private provider error");
  });
}

for (const by of ["TaskStop", "parent"]) {
  test("cancel by " + by, async () => {
    const f = recorded("hold");
    const { taskId } = f.tasks.start(request, f.parent);
    await Promise.resolve();
    expect(f.tasks.stop("unknown")).toBe(false);
    if (by === "TaskStop") expect(f.tasks.stop(taskId)).toBe(true);
    else f.tasks.stopAll();
    const w = await f.notification;
    expect(w.status).toBe("stopped");
    expect(w.text).toContain(by);
    expect(f.options()?.abortController?.signal.aborted).toBe(true);
    expect(f.tasks.stop(taskId)).toBe(false);
  });
}
