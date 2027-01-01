// The message box's own doors on a coding session: what it can do (`session.offers`), a message told to wait (`session.send`'s `wait`), and
// a waiting one taken back or sent now. A session another environment keeps answers there. Throwaway homes only.
import { afterEach, expect, test } from "bun:test";
import { carried, PLAN_QUESTION, PLAN_START, SESSIONS_METHODS as M, type Caller, type MethodSpec } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { KeptThere } from "../../sessions/kept-there";
import { doored } from "../../links/tests/doored";
import { botQuestions } from "../questions";
import { sessionsMethods } from "../rpc";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

const theApp: Caller = { kind: "user", client: "app" };

async function setup() {
  const home = tempDir();
  const clock = new FakeClock();
  const b = await boot({ home, clock, plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
  const driver = Object.assign(new FakeSessionDriver(), { canFold: false });
  b.host.open({ id: "c_one", kind: "coding", computer: "Studio" }, driver);
  const there: unknown[] = [], started: string[] = [], levels: unknown[] = [];
  const questions = botQuestions({ host: b.host });
  const folders: unknown[] = [];
  const kept = new KeptThere({ host: b.host, send: () => Promise.reject(new Error("no message goes there here")), ask: async (computer, call, act) => { there.push([computer, act]); expect(call).toBe("session.act"); return { joins: false, compacts: false, commands: [], waiting: [] }; } });
  const phoneMay = (device: string) => device === "phone00000000000000";
  const methods = doored(sessionsMethods({
    home, computer: "Studio", bots: b.bots, host: b.host, clock, localDevice: "studio0000000000000",
    agentOffers: async () => ({ joins: true, compacts: true, sideChats: true, commands: [{ name: "review", description: "Review", kind: "command" }] }),
    phoneMay,
    setAgentFolder: async (id, folder, on) => { folders.push([id, folder, on]); },
    changeAgentFolder: async (id, folder) => { folders.push([id, folder]); },
    there: kept, questions, startAgentPlan: async (id) => { started.push(id); b.host.update(id, { level: "ask", planning: null }); },
    setAgentLevel: async (id, level, planning) => { levels.push([id, level, planning]); return "now"; },
  }), () => kept, phoneMay);
  const call = async (spec: MethodSpec, params: unknown, caller = theApp) => spec.result.parse(await methods[spec.name]!(params, { caller }));
  const send = (text: string, wait?: true) => call(M.sessionSend, { id: "c_one", message: { text, clientMessageId: `m-${text}`, ...(wait ? { wait } : {}) } }) as Promise<{ seq: number }>;
  return { b, call, send, driver, there, folders, started, levels, questions };
}

test("what the box can do, with the messages that wait; one taken back is gone, and its words come back", async () => {
  const s = await setup();
  await s.send("start");
  const { seq } = await s.send("and then this", true);
  expect(await s.call(M.sessionOffers, { id: "c_one" })).toEqual({ joins: true, compacts: true, sideChats: true, commands: [{ name: "review", description: "Review", kind: "command" }], waiting: [{ seq, text: "and then this", images: 0, files: 0 }] });
  expect(s.b.host.get("c_one")?.queued).toBe(1);
  expect(await s.call(M.sessionTakeBack, { id: "c_one", seq })).toEqual({ text: "and then this" });
  expect(s.b.host.get("c_one")?.queued).toBeUndefined();
  expect(s.call(M.sessionTakeBack, { id: "c_one", seq })).rejects.toThrow("isn't waiting any more");
  await s.b.shutdown();
});

test("a paired phone reads it, and takes back or sends what waits, as the app does; a side chat has no side chat of its own", async () => {
  const s = await setup();
  const phone = { kind: "user", client: "ios", device: "phone00000000000000" } as Caller;
  const says = (text: string) => s.call(M.sessionSend, { id: "c_one", message: { text, clientMessageId: `p-${text}`, wait: true } }, phone) as Promise<{ seq: number }>;
  await s.send("start");
  const [first, second] = [await says("one"), await says("two")];
  // Each is named by the place its message has in the conversation: the phone hides that one while it stands over the box.
  const shown = s.b.host.history("c_one").flatMap((r) => (r.type === "input" && r.input.from === "user" ? [r.seq] : [])).slice(-2);
  expect(s.b.host.waitingMessages("c_one").map((w) => w.seq)).toEqual(shown);
  expect(((await s.call(M.sessionOffers, { id: "c_one" }, phone)) as { waiting: { text: string }[] }).waiting.map((w) => w.text)).toEqual(["one", "two"]);
  expect(await s.call(M.sessionTakeBack, { id: "c_one", seq: second.seq }, phone)).toEqual({ text: "two" });
  await s.call(M.sessionSendWaiting, { id: "c_one", seq: first.seq }, phone);
  s.b.host.duplicate("c_one", "c_side", "Beside", { side: true });
  s.b.host.reopenStopped("c_side", new FakeSessionDriver());
  expect(await s.call(M.sessionOffers, { id: "c_side" }, phone)).not.toHaveProperty("sideChats");
  await s.b.shutdown();
});

test("a bot's conversation has none of these, and only the person has them", async () => {
  const s = await setup();
  expect(s.call(M.sessionOffers, { id: s.b.bots.mainSession("alpha") })).rejects.toThrow("only a coding session");
  for (const spec of [M.sessionOffers, M.sessionTakeBack, M.sessionSendWaiting]) expect(s.call(spec, { id: "c_one", ...(spec === M.sessionOffers ? {} : { seq: 0 }) }, { kind: "plugin", pluginId: "weather" } as Caller)).rejects.toThrow();
  await s.b.shutdown();
});

test("the card an agent left as its turn ended is put away from the phone, by the person alone", async () => {
  const s = await setup();
  const phone = { kind: "user", client: "ios", device: "phone00000000000000" } as Caller;
  await s.send("add the rows");
  await flush();
  s.b.host.leaveClosing("c_one", { recap: "The rows are in.", ask: "Publish the page?", actions: ["Publish it"] });
  s.driver.end();
  await flush();
  const read = async () => ((await s.call(M.sessionGet, { id: "c_one" }, phone)) as { session: { closing?: { id: string; ask?: string }; needsYou?: { questions: number } } }).session;
  const { closing } = await read();
  expect(closing?.ask).toBe("Publish the page?");
  expect(s.call(M.sessionPutAway, { id: "c_one", card: closing!.id }, { kind: "plugin", pluginId: "weather" } as Caller)).rejects.toThrow();
  expect((await read()).closing).toEqual(closing);
  expect(await s.call(M.sessionPutAway, { id: "c_one", card: closing!.id }, phone)).toEqual({ ok: true });
  expect([(await read()).closing, (await read()).needsYou?.questions]).toEqual([undefined, 0]);
  await s.b.shutdown();
});

test("a session another environment keeps is asked there", async () => {
  const s = await setup();
  const id = "c_there0001";
  s.b.host.ingest({ id, kind: "coding", computer: "Laptop", status: "idle", startedAt: 1, updatedAt: 1, needsYou: { cards: 0, questions: 0 } } as never, [{ type: "status", status: "idle", seq: 0, sessionId: id, ts: 1, epoch: 0 }] as never, { from: "laptop", late: false });
  expect(await s.call(M.sessionOffers, { id })).toMatchObject({ joins: false });
  expect(s.there).toEqual([["Laptop", { method: "session.offers", params: { id } }]]);
  // Its folders and its answer style too, and the environment that keeps it takes each of these.
  s.there.length = 0;
  for (const [spec, more] of [[M.sessionAddFolder, { folder: "home/Laptop/site" }], [M.sessionRemoveFolder, { folder: "home/Laptop/site" }], [M.sessionChangeFolder, { folder: "home/Laptop/site" }], [M.sessionUnlinkPr, { url: "https://github.com/acme/tools/pull/13" }], [M.sessionSetStyle, { style: "default" }], [M.sessionSetManyAgents, { on: true }], [M.sessionSetCompactAt, { size: 500_000 }]] as const) await s.call(spec, { id, ...more }).catch(() => undefined);
  expect(s.there.map((x) => (x as [string, { method: string }])[1].method)).toEqual(["session.addFolder", "session.removeFolder", "session.changeFolder", "session.unlinkPr", "session.setStyle", "session.setManyAgents", "session.setCompactAt"]);
  for (const name of ["session.offers", "session.addFolder", "session.removeFolder", "session.changeFolder", "session.unlinkPr", "session.setStyle", "session.setManyAgents", "session.setCompactAt", "session.takeBack", "session.sendWaiting", "session.putAway"]) expect(carried(name)?.key).toBe("id");
  await s.b.shutdown();
});

test("another folder for a coding session, and one taken back: the person's alone, never a bot's conversation", async () => {
  const s = await setup();
  const folder = "home/Studio/site";
  await s.call(M.sessionAddFolder, { id: "c_one", folder });
  await s.call(M.sessionRemoveFolder, { id: "c_one", folder });
  expect(s.folders).toEqual([["c_one", folder, true], ["c_one", folder, false]]);
  expect(s.call(M.sessionAddFolder, { id: s.b.bots.mainSession("alpha"), folder })).rejects.toThrow("only a coding session");
  expect(s.call(M.sessionAddFolder, { id: "c_one", folder }, { kind: "plugin", pluginId: "weather" } as Caller)).rejects.toThrow();
  await s.b.shutdown();
});

test("a paired phone gives a session another folder and takes it back; a phone that isn't paired any more does neither", async () => {
  const s = await setup();
  const folder = "home/Studio/site", phone = (device: string) => ({ kind: "user", client: "ios", device }) as Caller;
  for (const spec of [M.sessionAddFolder, M.sessionRemoveFolder]) {
    await s.call(spec, { id: "c_one", folder }, phone("phone00000000000000"));
    expect(s.call(spec, { id: "c_one", folder }, phone("removed000000000000"))).rejects.toThrow("isn't paired");
  }
  expect(s.folders).toEqual([["c_one", folder, true], ["c_one", folder, false]]);
  await s.b.shutdown();
});

test("a pull request its agent made elsewhere is taken off a session by the person alone, and once", async () => {
  const s = await setup();
  const [url, other] = ["https://github.com/acme/tools/pull/13", "https://github.com/acme/tools/pull/14"];
  s.b.host.setLinkedPrs("c_one", [url!, other!]);
  expect(s.call(M.sessionUnlinkPr, { id: "c_one", url }, { kind: "plugin", pluginId: "weather" } as Caller)).rejects.toThrow();
  await s.call(M.sessionUnlinkPr, { id: "c_one", url });
  expect(s.b.host.linkedPrs("c_one")).toEqual([other!]);
  expect(s.call(M.sessionUnlinkPr, { id: "c_one", url })).rejects.toThrow("isn't linked");
  await s.b.shutdown();
});

test("another folder for a coding session to go on in: the person's alone, never a bot's conversation", async () => {
  const s = await setup();
  const folder = "home/Studio/site";
  await s.call(M.sessionChangeFolder, { id: "c_one", folder });
  expect(s.folders).toEqual([["c_one", folder]]);
  expect(s.call(M.sessionChangeFolder, { id: s.b.bots.mainSession("alpha"), folder })).rejects.toThrow("only a coding session");
  for (const caller of [{ kind: "plugin", pluginId: "weather" }, { kind: "session", sessionId: "c_one", sessionKind: "coding" }]) expect(s.call(M.sessionChangeFolder, { id: "c_one", folder }, caller as Caller)).rejects.toThrow();
  expect(s.folders.length).toBe(1);
  await s.b.shutdown();
});

test("a finished plan is started by the person alone, from the app or a paired phone, also when no turn waits on it any more", async () => {
  const s = await setup();
  const ask = async (callId: string) => {
    s.b.host.update("c_one", { level: "read-only", planning: { then: "ask" } });
    const over = new AbortController();
    const asking = s.questions.askPlan("c_one", callId, "1. Make it.", over.signal, () => true);
    over.abort();
    expect(await asking).toBeUndefined();
    expect(s.b.host.openQuestions("c_one").map((q) => q.callId)).toEqual([callId]);
  };
  const said = () => s.b.host.history("c_one").flatMap((r) => (r.type === "input" && r.input.from === "user" ? [r.input.text] : []));
  await ask("plan_1");
  expect(s.call(M.sessionAnswer, { id: "c_one", callId: "plan_1", answers: { [PLAN_QUESTION]: PLAN_START } }, { kind: "plugin", pluginId: "weather" } as Caller)).rejects.toThrow();
  await s.call(M.sessionAnswer, { id: "c_one", callId: "plan_1", answers: { [PLAN_QUESTION]: PLAN_START } });
  expect([s.started, said()]).toEqual([["c_one"], ["Start with the plan."]]);
  await ask("plan_2");
  await s.call(M.sessionAnswer, { id: "c_one", callId: "plan_2", answers: { [PLAN_QUESTION]: "Smaller steps." } }, { kind: "user", client: "ios", device: "phone00000000000000" } as Caller);
  expect([s.started, said()]).toEqual([["c_one"], ["Start with the plan.", "Smaller steps."]]);
  await s.b.shutdown();
});

test("a plan that is to go on fully automatic asks first, as that level does", async () => {
  const s = await setup();
  expect(s.call(M.sessionSetLevel, { id: "c_one", level: "read-only", planning: { then: "automatic" } })).rejects.toThrow("needs your confirmation");
  expect(s.call(M.sessionSetLevel, { id: "c_one", level: "ask", planning: {} })).rejects.toThrow("read-only");
  expect(await s.call(M.sessionSetLevel, { id: "c_one", level: "read-only", planning: {} })).toEqual({ ok: true, applies: "now" });
  await s.call(M.sessionSetLevel, { id: "c_one", level: "read-only", planning: { then: "automatic" }, confirmed: true });
  expect(s.levels).toEqual([["c_one", "read-only", {}], ["c_one", "read-only", { then: "automatic" }]]);
  await s.b.shutdown();
});
