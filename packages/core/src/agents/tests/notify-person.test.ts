// `NotifyPerson` on the bridge: offered to a session the person started, not to a bot's agent; what the agent is told is
// what the notices answer (`notify/core-updates.ts` `say`, whose limits have rows of their own).
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mayTellPerson } from "../../notify/core-updates";
import { GET_FILE_TOOL } from "../../sessions/get-file-tool";
import { World } from "./world";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

test("a session the person started has it and its words go on; a bot's agent has not and is refused", async () => {
  const said: [string, string][] = [];
  const w = world = new World({ tellPerson: { may: mayTellPerson, say: (id, text) => (said.push([id, text]), "Sent to the user's phone.") } });
  const mine = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" });
  const bots = await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake", prompt: "Go.", root: "home/Studio/project1" });
  const h = w.manager.bridgeHandlers();
  const names = async (id: string) => (await h.tools(id)).tools.map((t) => t.name);
  expect(await names(mine.sessionId)).toContain("NotifyPerson");
  expect(await names(bots.sessionId)).not.toContain("NotifyPerson");
  const call = (id: string, input: unknown) => h.call(id, { callId: "c1", tool: "NotifyPerson", input });
  expect(await call(mine.sessionId, { message: "The build is green." })).toMatchObject({ content: [{ type: "text", text: "Sent to the user's phone." }], isError: false });
  expect((await call(mine.sessionId, {})).isError).toBe(true);
  expect((await call(bots.sessionId, { message: "hello" })).isError).toBe(true);
  expect(said).toEqual([[mine.sessionId, "The build is green."]]);
});

test("the same sessions have Suggest, loaded when it is looked for, and its answer comes back; a bot's agent has it from its bot", async () => {
  const asked: [string, unknown][] = [];
  const w = world = new World({ tellPerson: { may: mayTellPerson, say: () => "" }, suggest: async (id, input) => (asked.push([id, input]), { text: "MOSS's own list", isError: false }) });
  const mine = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" });
  const bots = await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake", prompt: "Go.", root: "home/Studio/project1" });
  const h = w.manager.bridgeHandlers();
  const tool = async (id: string) => (await h.tools(id)).tools.find((t) => t.name === "Suggest");
  expect(await tool(mine.sessionId)).toBeDefined();
  expect((await tool(mine.sessionId))!.preload).toBeUndefined();
  expect(await tool(bots.sessionId)).toBeUndefined();
  expect(await h.call(mine.sessionId, { callId: "c1", tool: "Suggest", input: { words: "notion" } })).toMatchObject({ content: [{ type: "text", text: "MOSS's own list" }], isError: false });
  expect((await h.call(bots.sessionId, { callId: "c2", tool: "Suggest", input: { words: "notion" } })).isError).toBe(true);
  expect(asked).toEqual([[mine.sessionId, { words: "notion" }]]);
});

test("an agent of another make has get_file too, the person's and a bot's, so what a message names by its library id reaches it", async () => {
  const got: unknown[] = [];
  const w = world = new World({ getFile: (s) => ({ name: GET_FILE_TOOL, description: "Brings a file here.", inputSchema: { type: "object" }, run: async (input) => (got.push([s, input]), { text: "/tmp/plan.pdf", isError: false }) }) });
  const mine = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" });
  const bots = await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake", prompt: "Go.", root: "home/Studio/project1" });
  const h = w.manager.bridgeHandlers(), id = `file_${"a".repeat(32)}`;
  for (const { sessionId } of [mine, bots]) {
    expect((await h.tools(sessionId)).tools.map((t) => t.name)).toContain("get_file");
    expect(await h.call(sessionId, { callId: "c1", tool: "get_file", input: { id } })).toEqual({ content: [{ type: "text", text: "/tmp/plan.pdf" }], isError: false });
  }
  expect(got).toEqual([[{ sessionId: mine.sessionId }, { id }], [{ sessionId: bots.sessionId, bot: "alpha" }, { id }]]);
});
