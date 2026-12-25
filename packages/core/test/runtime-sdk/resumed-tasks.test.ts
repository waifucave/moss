// A coding session with open tasks, after the engine was stopped and started, and after it moved to another environment: its task list is the one it
// had (agent SDK 0.0.127). Whole engines, against a stand-in for Anthropic that answers as the row says.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { anthropic, ended, environment, fresh, pairUp, say, stands, stopAll, type Asked, type Block, type Engine } from "./whole-engines";

setDefaultTimeout(60_000);
afterEach(stopAll);

/** A session on `e` that made two tasks, and its list as its agent was told it. */
async function withTasks(e: Engine, api: ReturnType<typeof anthropic>): Promise<{ session: string; before: string }> {
  api.answer("make-the-tasks", { call: "TaskCreate", input: { subject: "Build", description: "Build it" } }, { call: "TaskCreate", input: { subject: "Ship", description: "Ship it" } }, { call: "TaskList", input: {} });
  const session = (await e.app.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "make-the-tasks", clientMessageId: crypto.randomUUID() })).session as string;
  await ended(e, session, 1);
  const before = lastResult(api);
  expect(before).toContain("Build");
  expect(before).toContain("Ship");
  return { session, before };
}
/** What the session's last call was answered. */
function lastResult(api: { asked: Asked[] }): string {
  const blocks = api.asked.filter((a) => a.text.includes("tool_result")).at(-1)!.body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result");
  const c = blocks.at(-1)!.content;
  return typeof c === "string" ? c : (c as Block[]).map((b) => b.text ?? "").join("");
}
test("a coding session with open tasks has its list again after the engine was stopped and started", async () => {
  const { api, net } = fresh();
  const boot = await environment("Studio", net, api);
  const first = await boot();
  const { session, before } = await withTasks(first, api);
  await first.stop();
  const again = await boot();
  api.answer("what-is-open", { call: "TaskList", input: {} });
  await say(again, session, "what-is-open");
  await ended(again, session, 2);
  expect(lastResult(api)).toBe(before);
});

test("moved to another environment it has its list there, with the engine it came from stopped", async () => {
  const { api, net } = fresh();
  const studio = await (await environment("Studio", net, api))(), laptop = await (await environment("Laptop", net, api))();
  await pairUp(studio, laptop);
  const { session, before } = await withTasks(studio, api);
  await studio.app.request("session.move", { id: session, computer: "Laptop", ask: false });
  await stands(studio, session, "ready");
  await studio.app.request("session.moveGo", { id: session, take: [] });
  await stands(studio, session, "done");
  await studio.stop();
  // (Its agent looks around there first.)
  await ended(laptop, session, 2);
  api.answer("what-is-open", { call: "TaskList", input: {} });
  await say(laptop, session, "what-is-open");
  await ended(laptop, session, 3);
  expect(lastResult(api)).toBe(before);
});
