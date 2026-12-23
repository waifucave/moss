// `NotifyPerson` on the bridge: offered to a session the person started, not to a bot's agent; what the agent is told is
// what the notices answer (`notify/core-updates.ts` `say`, whose limits have rows of their own).
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mayTellPerson } from "../../notify/core-updates";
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
