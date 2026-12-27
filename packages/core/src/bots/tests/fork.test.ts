// A task a bot gives to a copy of itself (`BotService.fork`, spec §6.4): beside the conversation, on the model it began with, and its end heard there once, however it
// ended. What the copy itself reads is `test/runtime-sdk/turn-loop/fork.e2e.test.ts`.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { FORK_BACKEND, isForkedTask, SessionView } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import type { DeliveredInput } from "../../contracts/session-host";
import { projectRecords } from "../../sessions/wire";
import { formatTurnInput } from "../../runtime-sdk/turn-loop/input";
import { FORK_REPORT_MAX, FORKS_MOST } from "../service";
import { botToolDefs } from "../tools";
import { AGENT_REPORT_LABEL, placedAgentReport } from "../wiring";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);
const MAIN = "b_alpha";
const alpha = async () => (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs;
const user = (text: string) => ({ text, device: "studio0000000000000", sentAt: 1, clientMessageId: `m-${text}` });
type Up = Awaited<ReturnType<typeof boot>>;
/** What the conversation was told of its tasks, in order. */
const heard = (b: Up) => b.host.history(MAIN).flatMap((r) => (r.type === "input" && r.requeues === undefined && r.input.from === "task-notification" ? [r.input] : []));
const task = async (b: Up, title: string, text = `Do ${title}.`) => {
  const { session } = await b.bots.fork(MAIN, { title, text });
  await flush();
  return { session, driver: b.drivers.for(session), ctx: b.drivers.made.find((m) => m.ctx.sessionId === session)!.ctx };
};
async function talking(home = tempDir(), clock = new FakeClock()) {
  const b = await boot({ home, clock, plugins: await alpha() });
  await b.host.sendUser(MAIN, user("Compare the insurers"));
  await flush();
  return b;
}

describe("a task given to a copy", () => {
  test("two at once beside the conversation, which goes on: each is heard of once, by its title and id, with how it ended, how long and what it used", async () => {
    const b = await talking();
    const one = await task(b, "Compare the insurers"), two = await task(b, "Read the contracts");
    const view = SessionView.parse(b.host.get(one.session));
    expect(view).toMatchObject({ kind: "side-thread", bot: "alpha", parent: MAIN, title: "Compare the insurers", status: "prompting", startedBy: { kind: "bot", bot: "alpha", session: MAIN } });
    expect([isForkedTask(view), view.routine, isForkedTask(b.host.get(MAIN)!)]).toEqual([true, undefined, false]);
    expect(one.driver.turns).toMatchObject([{ origin: "bot", input: { from: "bot", bot: "alpha", session: MAIN, text: "Do Compare the insurers." } }]);
    expect(one.ctx).toMatchObject({ copyOf: MAIN, task: { title: "Compare the insurers" } });
    // The bot's own turn ends, and the person goes on talking.
    b.drivers.for(MAIN).end({ text: "On it." });
    await b.host.sendUser(MAIN, user("And the weather?"));
    await flush();
    b.drivers.for(MAIN).end({ text: "Sunny." });
    await flush();
    expect(heard(b)).toEqual([]);
    b.clock.advance(90_000);
    two.driver.end({ text: "REPORT: Both run for a year.", usage: { inputTokens: 900, outputTokens: 40 } });
    await flush();
    expect(b.host.get(two.session)?.status).toBe("stopped");
    expect(two.driver.stopped).toBe(true);
    expect(b.host.get(one.session)?.status).toBe("prompting");
    expect(b.drivers.for(MAIN).turns.at(-1)).toMatchObject({ origin: "task-notification", input: { from: "task-notification", agent: two.session } });
    one.driver.end({ text: "REPORT: The second is the cheapest." });
    await flush();
    b.drivers.for(MAIN).end({ text: "Told." });
    await flush();
    expect(heard(b)).toMatchObject([
      { agent: two.session, backend: FORK_BACKEND, stopReason: "end_turn", text: "Both run for a year.", tookMs: 90_000, usage: { inputTokens: 900, outputTokens: 40 } },
      { agent: one.session, backend: FORK_BACKEND, stopReason: "end_turn", text: "The second is the cheapest." },
    ]);
    const read = formatTurnInput(heard(b)[0]!, "bot", undefined, (id) => ({ title: b.host.get(id)?.title }));
    for (const part of [two.session, "Read the contracts", "completed", "900", "Both run for a year."]) expect(read).toContain(part);
    expect(read).not.toContain("transcript");
    await b.shutdown();
  });

  test("the person's app is told that it runs, by its title, and of its end only the bot", async () => {
    const b = await talking();
    const one = await task(b, "Compare the insurers");
    one.driver.end({ text: "REPORT: Done." });
    await flush();
    const events = projectRecords(b.host.history(MAIN), { kind: "bot" });
    expect(events.filter((e) => e.type === "agent_opened")).toMatchObject([{ agent: one.session, backend: FORK_BACKEND, computer: "Studio", title: "Compare the insurers" }]);
    expect(events.some((e) => JSON.stringify(e).includes("REPORT"))).toBe(false);
    await b.shutdown();
  });

  test(`${FORKS_MOST} at once and no more; another begins once one is over; only the conversation starts one, never a copy`, async () => {
    const b = await talking();
    const all = [];
    for (let i = 0; i < FORKS_MOST; i++) all.push(await task(b, `Row ${i}`));
    await expect(b.bots.fork(MAIN, { title: "One more", text: "Do it." })).rejects.toThrow("the most at once");
    await expect(b.bots.fork(all[0]!.session, { title: "One more", text: "Do it." })).rejects.toThrow("only a bot's own conversation");
    all[0]!.driver.end({ text: "REPORT: Done." });
    await flush();
    await task(b, "One more");
    expect(b.bots.forks("alpha")).toHaveLength(FORKS_MOST);
    await b.shutdown();
  });

  test("stopped, it is heard of once as stopped; one that isn't the bot's own task is left to whoever has it", async () => {
    const b = await talking();
    const one = await task(b, "Compare the insurers");
    expect(await b.bots.stopFork(MAIN, "t_other")).toBe(false);
    expect(await b.bots.stopFork(MAIN, one.session)).toBe(true);
    expect(await b.bots.stopFork(MAIN, one.session)).toBe(true);
    await flush();
    expect(heard(b)).toMatchObject([{ agent: one.session, stopReason: "stopped" }]);
    await b.shutdown();
  });

  test("the bot sees it in its list, and can tell it something more; the copy asks the conversation what only the person knows", async () => {
    const b = await talking();
    const one = await task(b, "Compare the insurers");
    const [send, list] = botToolDefs({ host: b.host, bots: b.bots }, MAIN);
    const line = (await list!.run({})).text.split("\n").find((l) => l.includes(one.session))!;
    for (const part of ["prompting", "a task given to Fork", "Compare the insurers"]) expect(line).toContain(part);
    expect(await send!.run({ to: one.session, message: "Leave out the third." })).toMatchObject({ isError: false });
    expect(one.driver.turns[0]!.folded).toMatchObject([{ from: "bot", session: MAIN, text: "Leave out the third." }]);
    const back = await botToolDefs({ host: b.host, bots: b.bots }, one.session)[0]!.run({ to: "alpha", message: "Which of the two is theirs?" });
    expect(back).toMatchObject({ isError: false });
    await flush();
    expect(b.host.history(MAIN).flatMap((r) => (r.type === "input" && r.input.from === "bot" ? [r.input] : []))).toMatchObject([{ session: one.session, text: "Which of the two is theirs?" }]);
    one.driver.end({ text: "REPORT: Two are left." });
    await flush();
    expect((await list!.run({})).text).not.toContain(one.session);
    await b.shutdown();
  });

  test("a turn that ends while something it started still runs isn't its end; one that says REPORT is", async () => {
    const b = await talking();
    const one = await task(b, "Watch the build"), two = await task(b, "Read the log");
    for (const t of [one, two]) (t.driver as unknown as { goesOn: () => boolean }).goesOn = () => true;
    one.driver.end({ text: "The build runs; I wait for it." });
    two.driver.end({ text: "REPORT: It is all there." });
    await flush();
    expect(b.host.get(one.session)?.status).toBe("idle");
    expect(heard(b)).toMatchObject([{ agent: two.session, text: "It is all there." }]);
    await one.ctx.wake!({ task: "t1", status: "completed", text: "The build ended." });
    await flush();
    one.driver.end({ text: "REPORT: The build is green." });
    await flush();
    expect(heard(b).map((h) => [h.agent, h.text])).toEqual([[two.session, "It is all there."], [one.session, "The build is green."]]);
    await b.shutdown();
  });

  test("a failed one says so, and what ran it goes", async () => {
    const b = await talking();
    const one = await task(b, "Compare the insurers");
    one.driver.end({ reason: "failed", failure: "error", text: "the provider refused" });
    await flush();
    expect(heard(b)).toMatchObject([{ agent: one.session, stopReason: "error", text: "the provider refused" }]);
    expect([b.host.get(one.session)?.status, one.driver.stopped]).toEqual(["failed", true]);
    await b.shutdown();
  });

  test("a report that is too long is cut, and the whole of it is in a file it names", async () => {
    const b = await talking();
    const one = await task(b, "Compare the insurers"), long = "A row of the table. ".repeat(1_000).trim();
    one.driver.end({ text: `REPORT: ${long}` });
    await flush();
    const { text } = heard(b)[0]! as { text: string }, path = /the whole report is in (.+)\.\]$/.exec(text)?.[1];
    expect(text.length).toBeLessThan(FORK_REPORT_MAX + 500);
    expect(path !== undefined && existsSync(path) && readFileSync(path, "utf8").trim() === long).toBe(true);
    await b.shutdown();
  });

  test("what it is on stays what it began with, and where it works is its own", async () => {
    const b = await talking();
    const before = b.bots.effective("alpha").model, one = await task(b, "Compare the insurers");
    await b.bots.setUserLayer("alpha", { model: "fireworks/glm-5" }, { kind: "user" } as never);
    expect([b.bots.effective("alpha").model, one.ctx.current().model]).toEqual(["fireworks/glm-5", before]);
    const at = b.host.get(MAIN)?.attachedComputer;
    one.ctx.attachedChanged!("device_laptop");
    expect([b.host.get(one.session)?.attachedComputer, b.host.get(MAIN)?.attachedComputer]).toEqual(["device_laptop", at]);
    await b.shutdown();
  });
});

describe("a bot that leaves while a task runs", () => {
  test("switched off, the task ends; back again, the bot hears it once", async () => {
    const b = await talking();
    const one = await task(b, "Compare the insurers");
    await b.registry.setEnabled("alpha", false);
    await b.bots.settled();
    await flush();
    expect([b.host.get(one.session)?.status, one.driver.stopped]).toEqual(["stopped", true]);
    await b.registry.setEnabled("alpha", true);
    await b.bots.settled();
    await flush();
    expect(heard(b)).toMatchObject([{ agent: one.session, stopReason: "stopped" }]);
    await b.shutdown();
  });

  test("deleted, the task ends with it and nothing is told to a conversation that is gone", async () => {
    const b = await boot({ home: tempDir(), clock: new FakeClock(), plugins: [], botSource: "records" });
    const id = String((await b.bots.createBot({ name: "Nova", instructions: "You are Nova." }, { kind: "user" })).id), mainSession = `b_${id}`;
    await flush();
    const { session } = await b.bots.fork(mainSession, { title: "Compare the insurers", text: "Compare them." });
    await flush();
    const driver = b.drivers.for(session);
    await b.bots.deleteBot(id);
    await flush();
    expect([driver.stopped, b.host.get(session), b.host.get(mainSession)]).toEqual([true, undefined, undefined]);
    await b.shutdown();
  });
});

describe("a task that is cut off", () => {
  const once = (b: Up, session: string) => {
    expect(heard(b).map((h) => [h.agent, h.stopReason])).toEqual([[session, "cancelled"]]);
    expect(heard(b)[0]!.text).toContain("It isn't resumed");
  };
  test("by a crash: the bot hears it once, at this start and at no later one", async () => {
    const home = tempDir(), clock = new FakeClock(), first = await talking(home, clock);
    const { session } = await task(first, "Compare the insurers");
    // The engine dies here: no shutdown.
    const again = await boot({ home, clock, plugins: await alpha() });
    await flush();
    expect(again.host.get(session)?.status).toBe("stopped");
    once(again, session);
    await again.shutdown();
    const third = await boot({ home, clock, plugins: await alpha() });
    await flush();
    once(third, session);
    await third.shutdown();
  });

  test("by a restart: the same", async () => {
    const home = tempDir(), clock = new FakeClock(), first = await talking(home, clock);
    const { session } = await task(first, "Compare the insurers");
    await first.shutdown();
    const again = await boot({ home, clock, plugins: await alpha() });
    await flush();
    expect(again.host.get(session)?.status).toBe("stopped");
    once(again, session);
    await again.shutdown();
  });

  test("a report given before the restart is heard once, not again as cut off", async () => {
    const home = tempDir(), clock = new FakeClock(), first = await talking(home, clock);
    const { session, driver } = await task(first, "Compare the insurers");
    driver.end({ text: "REPORT: The second." });
    await flush();
    await first.shutdown();
    const again = await boot({ home, clock, plugins: await alpha() });
    await flush();
    expect(heard(again)).toMatchObject([{ agent: session, stopReason: "end_turn", text: "The second." }]);
    await again.shutdown();
  });
});

test("a bot that runs on another environment by then hears it there, in a form every version takes", async () => {
  const b = await talking();
  const { session } = await task(b, "Compare the insurers");
  const report = { from: "task-notification", agent: session, backend: FORK_BACKEND, stopReason: "end_turn", text: "The second.", transcript: "" } as DeliveredInput;
  const sent = placedAgentReport(b.host, "Studio", report, { engine: true, deliveryId: "engine:report:x" }) as { from: string; label: string; text: string; deliveryId: string };
  expect(sent).toMatchObject({ from: "notice", label: AGENT_REPORT_LABEL, deliveryId: "engine:report:x" });
  for (const part of [session, "Compare the insurers", "The second."]) expect(sent.text).toContain(part);
  await b.shutdown();
});
