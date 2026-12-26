// What the person says while a coding agent works, beyond Codex's steering (persistent-turns.test.ts): an agent that says itself that it
// takes a message mid-turn, a message the person lets wait for the turn's end, one taken back, one sent now after all; and what the agent
// says it takes after a `/`.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { SESSIONS_METHODS } from "@waifucave/moss-protocol";
import { flush } from "../../contracts/fakes/clock";
import { INPUTS_DROPPED_EVENT, type DurableSessionHost } from "../../sessions/durable-host";
import { readCommands } from "../acp/session";
import { waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});

const TWO_TURNS: WorldOptions["script"] = [[{ say: "Working." }, { wait: true }, { say: "Done." }], [{ say: "Checked." }]];

async function working(o: WorldOptions) {
  const w = (world = new World({ durableHost: true, script: TWO_TURNS, ...o }));
  const host = w.host as unknown as DurableSessionHost;
  const { sessionId: id } = await w.delegate();
  await waitFor(() => (w.report("blocked").length > 0 ? true : undefined), "the turn to be running");
  const say = (text: string, wait?: true) => host.sendUser(id, { text, device: "dev-desk", sentAt: w.clock.now(), clientMessageId: `c-${text}`, ...(wait ? { wait } : {}) });
  const wake = () => process.kill(Number(w.report("started")[0]!["pid"]), "SIGUSR2");
  const idle = () => waitFor(() => (host.get(id)?.status === "idle" && host.waitingMessages(id).length === 0 ? true : undefined), "idle");
  const prompts = (text: string) => w.report("prompt").filter((p) => String(p["text"]).includes(text)).length;
  return { w, host, id, say, wake, idle, prompts };
}

/** The agent is a bot's: the person's first message there tells it that they are there now. */
const HERE = "\n\n[The person has written in this session themselves: they are here now, and you may ask them.]";

test("an agent that says it takes a message mid-turn gets it in the running turn", async () => {
  const { w, say, wake, idle, prompts } = await working({ says: { steering: true } });
  expect((await say("the staging logs too")).disposition).toBe("folded");
  expect(await waitFor(() => w.report("steer")[0], "the steer")).toMatchObject({ text: `the staging logs too${HERE}`, turn: true });
  wake();
  await idle();
  expect(prompts("staging logs")).toBe(0);
});

test("a message told to wait goes as the next turn, though the agent would take it now", async () => {
  const { w, host, id, say, wake, idle, prompts } = await working({ says: { steering: true } });
  const { disposition, seq } = await say("then the changelog", true);
  expect(disposition).toBe("queued");
  expect(host.waitingMessages(id)).toEqual([{ seq, text: "then the changelog", images: 0, files: 0 }]);
  wake();
  await waitFor(() => (prompts("changelog") === 1 ? true : undefined), "the next turn's prompt");
  await idle();
  expect(w.report("steer")).toHaveLength(0);
});

test("a waiting message taken back never runs, and its words come back", async () => {
  const { w, host, id, say, wake, idle, prompts } = await working({});
  const { seq } = await say("delete the old branch", true);
  expect(await host.takeBack(id, seq)).toEqual({ text: "delete the old branch" });
  expect(host.waitingMessages(id)).toEqual([]);
  await expect(host.takeBack(id, seq)).rejects.toThrow("isn't waiting any more");
  wake();
  await idle();
  await flush();
  expect(prompts("old branch")).toBe(0);
  const dropped = host.history(id).flatMap((r) => (r.type === "driver" && r.event.type === INPUTS_DROPPED_EVENT ? [r.event] : []));
  expect(dropped).toMatchObject([{ orders: [seq], takenBack: true }]);
});

test("a waiting message sent now joins the running turn where the agent takes it", async () => {
  const { w, host, id, say, wake, idle, prompts } = await working({ says: { steering: true } });
  const { seq } = await say("use the new key", true);
  await host.sendWaiting(id, seq);
  expect(await waitFor(() => w.report("steer")[0], "the steer")).toMatchObject({ text: `use the new key${HERE}` });
  wake();
  await idle();
  expect(prompts("new key")).toBe(0);
});

test("sent now to an agent that takes none mid-turn, it stops the step and is the next turn, before what else waits", async () => {
  const { w, host, id, say, idle, prompts } = await working({ script: [[{ say: "Working." }, { wait: true }], [{ say: "One." }], [{ say: "Two." }]] });
  await say("later", true);
  const { seq } = await say("first", true);
  await host.sendWaiting(id, seq);
  await waitFor(() => (prompts("later") === 1 ? true : undefined), "both turns");
  await idle();
  const order = w.report("prompt").map((p) => String(p["text"]).replace(HERE, "")).filter((t) => t === "later" || t === "first");
  expect(order).toEqual(["first", "later"]);
});

test("the agent's commands are told as it says them, without those no menu could show", async () => {
  const { w, id } = await working({ says: { steering: true, commands: [{ name: "compact", description: "Make the conversation short", input: { hint: "what to keep" } }, { name: "my command", description: "x" }] } });
  await waitFor(async () => ((await w.manager.offers(id)).commands.length > 0 ? true : undefined), "the commands");
  expect(await w.manager.offers(id)).toEqual({ joins: true, compacts: false, commands: [{ name: "compact", description: "Make the conversation short", hint: "what to keep", kind: "command" }] });
  expect(readCommands([{ name: "/a", description: "one\n two" }, { name: "a", description: "twice" }, { description: "no name" }, 7])).toEqual([{ name: "a", description: "one two" }]);
});

test("a stopped session that can go on still has its agent's commands, told as a running one's", async () => {
  const { w, host, id, wake, idle } = await working({ says: { commands: [{ name: "compact", description: "Make the conversation short" }] } });
  await waitFor(async () => ((await w.manager.offers(id)).commands.length > 0 ? true : undefined), "the commands");
  const { commands } = await w.manager.offers(id);
  wake();
  await idle();
  await host.stop(id, "stopped");
  expect(w.manager.canResume(id)).toBe(true);
  const rest = await w.manager.offers(id);
  expect(rest.commands).toEqual(commands);
  expect(SESSIONS_METHODS.sessionOffers.result.safeParse({ ...rest, waiting: [] }).success).toBe(true);
});
