// `WrapUp` on the bridge: offered to a session the person started, whatever its agent, and to no other; what the agent is told.
// How the card stands in its session has rows of its own (`sessions/closing-card.ts`).
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mayTellPerson } from "../../notify/core-updates";
import { mayHave } from "../held-tools";
import { World } from "./world";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

const CARD = { recap: "The three rows are in.", ask: "Publish the page?", actions: ["Publish it", "Not yet"] };

test("a session the person started has it from the start; a bot's agent and a session another one started have not", async () => {
  const w = world = new World({ tellPerson: { may: mayTellPerson, say: () => "" } });
  const start = (caller: unknown) => w.manager.start({ caller: caller as never, backend: "fake", prompt: "Go.", root: "home/Studio/project1" });
  const mine = await start({ kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() });
  const bots = await start({ kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" });
  const h = w.manager.bridgeHandlers();
  expect((await h.tools(mine.sessionId)).tools.find((t) => t.name === "WrapUp")?.preload).toBe(true);
  expect((await h.tools(bots.sessionId)).tools.map((t) => t.name)).not.toContain("WrapUp");
  expect((await h.call(bots.sessionId, { callId: "c1", tool: "WrapUp", input: CARD })).isError).toBe(true);
  for (const startedBy of [{ kind: "bot", bot: "alpha" }, { kind: "session", session: "s_1" }, { kind: "routine", routine: "r1" }] as const) expect(mayTellPerson({ kind: "coding", status: "idle", startedBy })).toBe(false);
  // It only speaks: an agent held to a few tools keeps it, as it keeps its other ways to speak.
  expect([mayHave({ only: ["Read"] }, "WrapUp", true), mayHave({ not: ["WrapUp"] }, "WrapUp", true)]).toEqual([true, false]);
});

test("the agent is told to write its closing message, with the question where it asks one; a wrong card says why; a second one isn't taken", async () => {
  const w = world = new World({ tellPerson: { may: mayTellPerson, say: () => "" } });
  const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Go.", root: "home/Studio/project1" });
  const left: unknown[] = [];
  Object.assign(w.host, { leaveClosing: (id: string, card: unknown) => left.length === 0 && left.push([id, card]) > 0 });
  const h = w.manager.bridgeHandlers();
  const call = async (input: unknown) => { const r = await h.call(sessionId, { callId: "c1", tool: "WrapUp", input }); return [(r.content[0] as { text: string }).text, r.isError] as const; };
  expect(await call({ recap: "Done.", actions: ["Yes"] })).toEqual(["Not recorded: `actions` are the answers to a question: give the question in `ask`, or leave them out.", true]);
  const [said, failed] = await call(CARD);
  expect([said, failed]).toEqual([expect.stringContaining("Recorded."), false]);
  expect(said).toContain("End it with your question in one short sentence");
  expect((await call({ recap: "Again." }))[1]).toBe(true);
  expect(left).toEqual([[sessionId, CARD]]);
});
