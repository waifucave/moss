// An in-process agent's answer given after its turn ended (its background work finished, the runtime took the result up
// by itself) reaches the bot without the bot or the person writing again: its session starts a turn for it, and that
// turn's report carries the answer once. A scripted runtime in place of the model, so it runs on every OS.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import type { query as sdkQuery } from "@waifucave/clover-agent-sdk";
import { IN_PROCESS_BACKEND_ID } from "../../runtime-sdk/turn-loop/subagent-backend";
import { inProcessBackend } from "../index";
import { LATE_RESULT_TASK } from "../driver";
import { waitFor, World } from "./world";
import { closePair, delegate, make } from "./pair";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
  await closePair();
});

/** A runtime that yields what the test pushes, and counts the prompts it was handed. */
function scriptedRuntime(): { query: typeof sdkQuery; push(msg: Record<string, unknown>): void; prompts(): number } {
  const backlog: Record<string, unknown>[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  let prompts = 0;
  const end = () => { ended = true; wake?.(); };
  const query = ((args: { prompt: AsyncIterable<unknown>; options?: { abortController?: AbortController } }) => {
    args.options?.abortController?.signal.addEventListener("abort", end);
    void (async () => { for await (const _ of args.prompt) prompts++; })().catch(() => {});
    const it: AsyncIterableIterator<unknown> = {
      async next() {
        for (;;) {
          const msg = backlog.shift();
          if (msg !== undefined) return { done: false, value: msg };
          if (ended) return { done: true, value: undefined };
          await new Promise<void>((r) => { wake = r; });
        }
      },
      async return() { end(); return { done: true, value: undefined }; },
      [Symbol.asyncIterator]() { return this; },
    };
    return Object.assign(it, { interrupt: async () => {}, setModel: async () => {}, setEffort: async () => {} });
  }) as unknown as typeof sdkQuery;
  return { query, push: (msg) => { backlog.push(msg); wake?.(); }, prompts: () => prompts };
}

const result = (text: string) => ({ type: "result", subtype: "success", result: text, usage: { input_tokens: 1, output_tokens: 1 } });

test("an in-process agent's answer after its turn ended starts a turn of its own session, and that turn's report brings it to the bot once", async () => {
  const runtime = scriptedRuntime();
  const w = new World({
    extraBackends: (_wire, self) => [inProcessBackend({ home: self.mossHome, query: runtime.query, spawn: (() => { throw new Error("not spawned"); }) as never, defaultModel: () => "winter-test/echo" }, { home: self.mossHome, userHome: self.userHome, sandboxReady: () => true })],
  });
  world = w;
  const r = await w.delegate("Start the build in the background.", { backend: IN_PROCESS_BACKEND_ID });
  await waitFor(() => runtime.prompts() === 1, "the first prompt");
  runtime.push(result("Started the build."));
  const reports = () => w.parentInputs("task-notification").map((x) => x.input as { text: string });
  await waitFor(() => reports().length === 1, "the first report");
  expect(reports()[0]!.text).toBe("Started the build.");
  // The build finishes after the turn: the runtime takes its result up by itself, with nobody writing.
  runtime.push(result("The build passed."));
  await waitFor(() => w.host.history(r.sessionId).some((x) => x.type === "input" && x.input.from === "task" && x.input.task === LATE_RESULT_TASK), "a turn started for it");
  await waitFor(() => runtime.prompts() === 2, "that turn's prompt");
  runtime.push(result("Nothing more to add."));
  await waitFor(() => reports().length === 2, "the second report");
  const text = reports()[1]!.text;
  expect(text).toContain("The build passed.");
  expect(text).toContain("Nothing more to add.");
  expect(text.split("The build passed.").length - 1).toBe(1);
  // One turn for it, not one per answer kept.
  await Bun.sleep(300);
  expect(w.host.history(r.sessionId).filter((x) => x.type === "input" && x.input.from === "task")).toHaveLength(1);
  expect(reports()).toHaveLength(2);
});

test("an in-process agent on another computer: its answer after its turn ended reaches the bot on the bot's environment, with that environment's next turn there", async () => {
  const runtime = scriptedRuntime();
  const p = make({
    b: { extraBackends: (_wire, self) => [inProcessBackend({ home: self.mossHome, query: runtime.query, spawn: (() => { throw new Error("not spawned"); }) as never, defaultModel: () => "winter-test/echo" }, { home: self.mossHome, userHome: self.userHome, sandboxReady: () => true })] },
  });
  const r = await delegate(p, { backend: IN_PROCESS_BACKEND_ID });
  await waitFor(() => runtime.prompts() === 1, "the first prompt there");
  runtime.push(result("Started the build."));
  const reports = () => p.a.parentInputs("task-notification").map((x) => x.input as { text: string });
  await waitFor(() => reports().length === 1, "the first report");
  // The build finishes there after the turn, with nobody writing: the session on the bot's computer starts a turn.
  runtime.push(result("The build passed."));
  await waitFor(() => p.a.host.history(r.sessionId).some((x) => x.type === "input" && x.input.from === "task" && x.input.task === LATE_RESULT_TASK), "a turn started for it on the bot's environment");
  await waitFor(() => runtime.prompts() === 2, "that turn's prompt there");
  runtime.push(result("Nothing more to add."));
  await waitFor(() => reports().length === 2, "the second report");
  const text = reports()[1]!.text;
  expect(text).toContain("The build passed.");
  expect(text.split("The build passed.").length - 1).toBe(1);
});
