// A project that moves to another environment, with two whole engines (`agents/moves.ts`): from then on it is there for everyone. Its record on
// both, a session put into it, the person's words to all its sessions, and a report to its main agent, each from the environment it left.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import type { ProjectView, SessionView } from "@waifucave/moss-protocol";
import { ended, environment, fresh, pairUp, say, stands, stopAll, until, type Engine } from "./runtime-sdk/whole-engines";

setDefaultTimeout(90_000);
afterEach(stopAll);

const project = async (e: Engine, id: string) => ((await e.app.request("projects.list", {})).projects as ProjectView[]).find((p) => p.id === id);
const start = async (e: Engine, computer: string, prompt: string) =>
  (await e.app.request("agent.start", { backend: "moss-code", computer, root: `home/${computer}/work`, prompt, clientMessageId: crypto.randomUUID() })).session as string;
const heard = async (e: Engine, id: string) => ((await e.app.request("session.history", { id, limit: 500 })).events as object[]).map((x) => JSON.stringify(x));

const rests = (e: Engine, id: string) => until(`${id} at rest`, async () => (await e.app.request("session.get", { id })).session.status !== "prompting");

test("moved from one environment, a project is on the other one for both: its page, a session put into it, words to all of them, and the reports", async () => {
  const { api, net } = fresh();
  const studio = await (await environment("Studio", net, api))(), laptop = await (await environment("Laptop", net, api))();
  await pairUp(studio, laptop);
  const { project: id } = await studio.app.request("projects.create", { name: "Garden", goal: "A calendar", backend: "moss-code", computer: "Studio", root: "home/Studio/work" }) as { project: string };
  const member = await start(studio, "Studio", "Plan the beds");
  await ended(studio, member, 1);
  await studio.app.request("projects.moveSession", { session: member, project: id });
  await rests(studio, id);
  await until("Laptop knows it", async () => (await project(laptop, id))?.computer === "Studio");

  await studio.app.request("session.move", { id, computer: "Laptop", ask: false });
  await stands(studio, id, "ready");
  await studio.app.request("session.moveGo", { id, take: [] });
  await stands(studio, id, "done");
  for (const e of [studio, laptop]) {
    await until("both say where it is", async () => (await project(e, id))?.computer === "Laptop");
    expect(await project(e, id)).toMatchObject({ name: "Garden", goal: "A calendar", root: "home/Laptop/MOSS/work", state: { sessions: 1 } });
    const opened = await e.app.request("projects.get", { id }) as { sessions: SessionView[] };
    expect(opened.sessions.map((s) => [s.id, s.computer, s.root])).toEqual([[member, "Laptop", "home/Laptop/MOSS/work"]]);
  }

  // From the environment it left: another session goes into it and stays where it is, and all are written to.
  const other = await start(studio, "Studio", "Count the seeds");
  await ended(studio, other, 1);
  expect(await studio.app.request("projects.moveSession", { session: other, project: id })).toEqual({ ok: true });
  await until("Laptop lists it", async () => ((await laptop.app.request("projects.get", { id })).sessions as SessionView[]).some((s) => s.id === other && s.computer === "Studio"));
  expect(await studio.app.request("projects.tell", { id, text: "Use metres.", clientMessageId: crypto.randomUUID() })).toEqual({ told: 2, missed: [] });
  // Each reports to the main agent there: the one that moved and the one that never did.
  for (const from of [member, other]) await until(`the report of ${from}`, async () => (await heard(laptop, id)).some((x) => x.includes(`"type":"agent_finished"`) && x.includes(from)));
  // Its main agent, spoken to from the environment it left, works there and knows what waited for it.
  expect((await heard(laptop, id)).filter((x) => x.includes("not_delivered"))).toEqual([]);
  await say(studio, id, "What now?");
  await until("its answer", async () => api.asked.some((a) => a.text.includes("What now?")));
  const asked = api.asked.find((a) => a.text.includes("What now?"))!.text;
  for (const words of ["The user moved this project from Studio to Laptop", "The person put a session into this project"]) expect(asked).toContain(words);
});
