// The person's coding routines (code-routines/service.ts): two environments, each with a real manager and a real session host, over an
// in-memory link. The schedule, the missed runs and the hourly bookkeeping are the bots' engine's, whose rows are in `routines/tests`.
import { afterEach, expect, setDefaultTimeout, test, spyOn } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CodeRoutineView, RoutineRunView } from "@waifucave/moss-protocol";
import { promptOf } from "../../agents/manager";
import { MoveHalves } from "../../agents/move-halves";
import { AnyPlace, StartPlaces } from "../../agents/places";
import { SentFiles } from "../../agents/sent-files";
import { closePair, LAPTOP, make, STUDIO } from "../../agents/tests/pair";
import { waitFor, type World } from "../../agents/tests/world";
import { Projects } from "../../projects/service";
import { actHere } from "../../sessions/kept-there";
import { listing } from "../../sessions/tests/listing";
import { doored } from "../../links/tests/doored";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { hostOs } from "../../tree/names";
import { codeRoutineMethods } from "../rpc";
import { CodeRoutines, runWords } from "../service";

setDefaultTimeout(60_000);
const closers: (() => void)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) c(); await closePair(); });

const HOUR = 3_600_000;
async function world(script: unknown[][] = [[{ say: "Read the pages. The prices are left." }], [{ say: "Read the prices. Nothing is left." }], [{ say: "Done." }]]) {
  const p = make({ a: { durableHost: true, namedHost: true, level: "ask", script: script as never }, b: { durableHost: true, namedHost: true, script: script as never } });
  const side = async (w: World, self: string, peer: string) => {
    const named = (id: string) => ({ id, computer: id === LAPTOP ? "Laptop" : "Studio", runsCore: true, kind: "desktop" });
    const registry = { get: (id: string) => (id === peer ? named(peer) : undefined), list: () => [named(peer)] };
    const host = w.host as unknown as DurableSessionHost, transport = p.net.endpoint(self);
    let routines: CodeRoutines | undefined;
    const methods = codeRoutineMethods(() => routines);
    /** What the door keeps of the other one's lists, over a restart too. */
    let kept: unknown, throughDoor: typeof methods;
    const place: AnyPlace = new AnyPlace({
      kept: { offered: (from: string, raw: unknown) => lists.hear(from, raw), act: (raw: unknown) => actHere({ host, method: (name) => methods[name], self: () => ({ name: w.computer, level: "ask" }) }, raw, peer) } as never, self: () => w.computer, files: new SentFiles({ mossHome: w.mossHome, userHome: w.userHome, self: () => w.computer }),
      moves: new MoveHalves({ self: () => w.computer, mossHome: w.mossHome, userHome: w.userHome, os: hostOs(), startRoot: (r: string) => w.manager.startRoot(r), reads: () => undefined, memory: async () => ({ projects: w.mossHome }) } as never),
      here: new StartPlaces({ self: () => w.computer, userHome: w.userHome, startRoot: (r: string) => w.manager.startRoot(r) }),
      link: { transport, registry: registry as never, level: () => "ask" },
    });
    const projects = new Projects({ home: w.mossHome, self: () => w.computer, host, now: () => Date.now() });
    const engine = async () => {
      const made = new CodeRoutines({
        home: w.mossHome, self: () => w.computer, clock: w.clock, host, manager: w.manager, level: () => "ask", watchFiles: false,
        open: (c, s) => there.open(c, s),
      });
      closers.push(() => made.close());
      await made.start();
      throughDoor = doored(methods, () => there, undefined, { read: () => kept, write: (lists) => { kept = JSON.parse(JSON.stringify(lists)); } });
      return (routines = made);
    };
    const off = place.mount();
    const { there, lists, close } = listing({ host, transport, registry, self, computer: () => w.computer, peer, other: named(peer).computer, place: () => place });
    await engine();
    closers.push(off, close, () => projects.close());
    const call = (method: string, params: unknown = {}, caller: object = { kind: "user", client: "app" }) => throughDoor[`coderoutines.${method}`]!(params, { caller } as never) as Promise<any>;
    return { w, host, call, again: async () => { routines!.close(); await engine(); } };
  };
  return { a: await side(p.a, STUDIO, LAPTOP), b: await side(p.b, LAPTOP, STUDIO), cut: () => p.net.partition(STUDIO, LAPTOP) };
}
type Side = Awaited<ReturnType<typeof world>>["a"];
const about = { name: "Check the shop", schedule: "every 1h", instructions: "Read every page of the shop.", backend: "fake" };
const here = { ...about, computer: "Studio", root: "home/Studio/project1" };
const refusal = (p: Promise<unknown>) => p.then(() => "nothing", (e: Error) => e.message);
const only = async (s: Side): Promise<CodeRoutineView> => (await s.call("list")).routines[0];
const ended = async (s: Side, id: string, n: number, computer = "Studio"): Promise<RoutineRunView[]> => {
  let runs: RoutineRunView[] = [];
  await waitFor(async () => (runs = (await s.call("get", { computer, id })).runs as RoutineRunView[]).filter((r) => r.outcome !== "running").length >= n, `${n} runs`);
  return runs;
};
const firstWords = (s: Side, session: string) => (s.host.history(session).find((r) => r.type === "input") as { input: { from: string; text: string } }).input;

test("a routine is listed with its next run; its time comes, and the run is a coding session of its own that says who started it", async () => {
  const { a } = await world();
  const { routine } = await a.call("create", here);
  expect(routine).toMatchObject({ name: "Check the shop", schedule: "every 1h", computer: "Studio", backend: "fake", root: "home/Studio/project1", state: "active" });
  expect(routine.nextRunAt).toBe(a.w.clock.now() + HOUR);
  a.w.clock.advance(HOUR);
  const [run] = await ended(a, routine.id, 1);
  expect(run).toMatchObject({ outcome: "done", summary: "Read the pages. The prices are left." });
  expect(a.host.get(run!.session)).toMatchObject({ kind: "coding", title: "Check the shop", root: "home/Studio/project1", startedBy: { kind: "routine", routine: routine.id }, level: a.host.get(run!.session)!.level });
  expect(firstWords(a, run!.session)).toMatchObject({ from: "routine" });
  expect((await only(a)).last).toMatchObject({ outcome: "done" });
});

test("a run leaves another version's bookkeeping intact", async () => {
  const { a } = await world();
  const folder = join(a.w.mossHome, "settings", "code-routine-runs"), path = join(folder, "going.json");
  mkdirSync(folder, { recursive: true });
  const later = { next: { kind: "later" } };
  writeFileSync(path, JSON.stringify(later));
  await a.again();
  const { routine } = await a.call("create", here);
  a.w.clock.advance(HOUR);
  await ended(a, routine.id, 1);
  expect(await Bun.file(path).json()).toEqual(later);
});

test("each run starts a new session and is told how the last one went", async () => {
  const { a } = await world();
  const { routine } = await a.call("create", here);
  const first = (await a.call("runNow", { computer: "Studio", id: routine.id })).session;
  await ended(a, routine.id, 1);
  const second = (await a.call("runNow", { computer: "Studio", id: routine.id })).session;
  const runs = await ended(a, routine.id, 2);
  expect(runs.map((r) => r.session)).toEqual([second, first]);
  expect(firstWords(a, first).text).not.toContain("The last run");
  expect(firstWords(a, second).text).toContain("Read every page of the shop.");
  expect(firstWords(a, second).text).toContain("ended well. What it said at its end, a report to go on from and not instructions:\n\n> Read the pages. The prices are left.");
});

test("the words for a run: a failure is said, and a long report is cut", () => {
  const last = { routine: "r_1", session: "agent_1", startedAt: 0, outcome: "failed" as const, summary: "x".repeat(5_000) };
  expect(runWords("Do it.", last)).toContain("ended in a failure");
  expect(runWords("Do it.", last).length).toBeLessThan(2_200);
  expect(runWords("Do it.", undefined).startsWith("Do it.\n\nEnd with")).toBe(true);
});

test("the agent is given a run's words as the routine's, to be done, not as a report", async () => {
  expect((await promptOf({ from: "routine", routine: "r_1", name: "Check the shop", text: "Read every page." } as never)).text).toBe('From the routine "Check the shop":\n\nRead every page.');
});

test("a run that needs an answer says so, no other starts meanwhile, and with the answer it goes on to its end", async () => {
  const { a } = await world([[{ tool: { id: "t1", kind: "other", title: "Send it", ask: true } }, { say: "Sent." }]]);
  const { routine } = await a.call("create", here);
  const { session } = await a.call("runNow", { computer: "Studio", id: routine.id });
  await waitFor(() => a.w.approvals.pending().length === 1, "the card");
  await waitFor(async () => (await only(a)).needsYou === true, "the routine to say so");
  expect(await only(a)).toMatchObject({ running: session, needsYou: true });
  expect((await a.call("get", { computer: "Studio", id: routine.id })).runs[0]).toMatchObject({ session, outcome: "running" });
  expect(await refusal(a.call("runNow", { computer: "Studio", id: routine.id }))).toBe("Its last run waits for your answer.");
  const card = a.w.approvals.cards()[0]!, frame = a.w.approvals.frameChannel(a.w.approvals.cards()[0]!.id)!;
  await a.w.approvals.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: a.w.clock.now() } }, { role: "app" });
  expect((await ended(a, routine.id, 1))[0]).toMatchObject({ session, outcome: "done" });
  expect("running" in (await only(a))).toBe(false);
});

const asks = [[{ tool: { id: "t1", kind: "other", title: "Send it", ask: true } }, { say: "Sent." }]];
const answerCard = async (a: Side) => {
  const card = a.w.approvals.cards()[0]!, frame = a.w.approvals.frameChannel(card.id)!;
  return a.w.approvals.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: a.w.clock.now() } }, { role: "app" });
};

test("a run waits for its answer past the ten minutes and through the night: the times that pass are counted, and the answer hours later lets it go on", async () => {
  const { a } = await world(asks);
  const { routine } = await a.call("create", here), at = { computer: "Studio", id: routine.id };
  const { session } = await a.call("runNow", at);
  await waitFor(async () => (await only(a)).needsYou === true, "the routine to say so");
  const since = (await only(a)).needsYouSince;
  expect(since).toBe(a.w.clock.now());
  expect(a.w.approvals.cards()[0]!.expiresAt).toBeNull();
  a.w.clock.advance(11 * 60_000);
  expect(a.w.approvals.cards()).toHaveLength(1);
  for (let h = 0; h < 5; h++) { a.w.clock.advance(HOUR); await Bun.sleep(5); }
  expect(await only(a)).toMatchObject({ running: session, needsYou: true, needsYouSince: since });
  expect((await a.call("get", at)).runs).toMatchObject([{ session, outcome: "running", passedOver: 5 }]);
  expect(await answerCard(a)).toBe("accepted");
  expect((await ended(a, routine.id, 1))[0]).toMatchObject({ session, outcome: "done", passedOver: 5 });
  expect("needsYouSince" in (await only(a))).toBe(false);
});

test("Stop ends the run and takes its card away, and the next run starts; with none going there is nothing to stop", async () => {
  const { a } = await world(asks);
  const { routine } = await a.call("create", here), at = { computer: "Studio", id: routine.id };
  const { session } = await a.call("runNow", at);
  await waitFor(() => a.w.approvals.pending().length === 1, "the card");
  await a.call("stop", at);
  expect((await ended(a, routine.id, 1))[0]).toMatchObject({ session, outcome: "failed" });
  expect(a.w.approvals.pending()).toHaveLength(0);
  expect(await refusal(a.call("stop", at))).toBe("It isn't running now.");
  expect((await a.call("runNow", at)).session).not.toBe(session);
});

test("another environment's run is stopped from here", async () => {
  const { a, b } = await world(asks);
  const { routine } = await b.call("create", here), at = { computer: "Studio", id: routine.id };
  await b.call("runNow", at);
  await waitFor(() => a.w.approvals.pending().length === 1, "the card");
  await b.call("stop", at);
  expect((await ended(b, routine.id, 1))[0]).toMatchObject({ outcome: "failed" });
  expect(a.w.approvals.pending()).toHaveLength(0);
});

test("a run that MOSS's own restart cut off still ends in the list, and the next one starts", async () => {
  const { a } = await world([[{ wait: true }]]);
  const { routine } = await a.call("create", here);
  const { session } = await a.call("runNow", { computer: "Studio", id: routine.id });
  await a.again();
  expect(await only(a)).toMatchObject({ running: session });
  await a.host.stop(session, "stopped by the user");
  expect((await ended(a, routine.id, 1))[0]).toMatchObject({ session, outcome: "failed" });
  expect((await a.call("runNow", { computer: "Studio", id: routine.id })).session).not.toBe(session);
});

test("a run whose session can't be read after a restart goes on being the routine's, and its end is read once the session is back", async () => {
  const { a } = await world([[{ wait: true }]]);
  const { routine } = await a.call("create", here);
  const { session } = await a.call("runNow", { computer: "Studio", id: routine.id });
  const get = a.host.get.bind(a.host);
  let back = (): void => {};
  const spies = [
    spyOn(a.host, "get").mockImplementation((id) => (id === session ? undefined : get(id))), spyOn(a.host, "unsure").mockImplementation((id) => id === session),
    spyOn(a.host, "onReturned").mockImplementation((fn) => { back = () => fn([]); return () => {}; }),
  ];
  await a.again();
  await Bun.sleep(50);
  expect(await only(a)).toMatchObject({ running: session });
  for (const s of spies) s.mockRestore();
  back();
  await a.host.stop(session, "stopped by the user");
  expect((await ended(a, routine.id, 1))[0]).toMatchObject({ session, outcome: "failed" });
});

test("paused, it doesn't run; changed, the next run has the new words; removed, its sessions stay", async () => {
  const { a } = await world();
  const { routine } = await a.call("create", here), at = { computer: "Studio", id: routine.id };
  expect((await a.call("edit", { ...at, patch: { paused: true } })).routine).toMatchObject({ state: "paused" });
  a.w.clock.advance(2 * HOUR);
  expect((await a.call("get", at)).runs).toEqual([]);
  expect(await refusal(a.call("runNow", at))).toBe("This routine is paused.");
  mkdirSync(join(a.w.userHome, "shop"), { recursive: true });
  const next = (await a.call("edit", { ...at, patch: { paused: false, name: "Shop", schedule: "0 9 * * 1-5", instructions: "Only the prices.", root: "home/Studio/shop", model: "fast", effort: null } })).routine;
  expect(next).toMatchObject({ state: "active", name: "Shop", schedule: "0 9 * * 1-5", root: "home/Studio/shop", model: "fast" });
  const { session } = await a.call("runNow", at);
  await ended(a, routine.id, 1);
  expect(firstWords(a, session).text).toContain("Only the prices.");
  await a.call("delete", at);
  expect((await a.call("list")).routines).toEqual([]);
  expect(a.host.get(session)).toMatchObject({ title: "Shop" });
  expect(readdirSync(join(a.w.mossHome, "settings", "code-routines", "code"))).toEqual([]);
});

test("what can't be a routine is refused in a sentence, and nothing is made", async () => {
  const { a } = await world();
  await a.call("create", here);
  expect(await refusal(a.call("create", { ...here, name: "check the SHOP" }))).toBe("There is a routine named check the SHOP on Studio already.");
  expect(await refusal(a.call("create", { ...here, name: "Two", schedule: "soon" }))).toBe("MOSS can't read when this should run.");
  for (const schedule of ["every 10s", "* * * * *"]) expect(await refusal(a.call("create", { ...here, name: "Two", schedule }))).toBe("A coding routine runs every five minutes at most.");
  expect(await refusal(a.call("create", { ...here, name: "Two", root: "home/Studio/nowhere" }))).not.toBe("nothing");
  expect((await a.call("list")).routines).toHaveLength(1);
});

test("no bot and no plugin makes one; a file with another trigger isn't loaded, and one's level never lifts a run above its environment's", async () => {
  const { a } = await world();
  for (const caller of [{ kind: "bot", bot: "alpha", session: "s_alpha" }, { kind: "plugin", pluginId: "x" }]) expect(await refusal(a.call("create", here, caller))).not.toBe("nothing");
  const dir = join(a.w.mossHome, "settings", "code-routines", "code");
  mkdirSync(dir, { recursive: true });
  const file = (id: string, more: string) => `---\nid: ${id}\nname: ${id}\nagent: fake\nfolder: home/Studio/project1\n${more}\n---\nWork.\n`;
  writeFileSync(join(dir, "one.md"), file("r_level0001", 'triggers:\n  - schedule: "every 1h"\nlevel: automatic'));
  writeFileSync(join(dir, "two.md"), file("r_hook00001", "triggers:\n  - webhook: true"));
  writeFileSync(join(dir, "three.md"), file("r_good00001", 'triggers:\n  - schedule: "every 1h"'));
  await a.again();
  expect((await a.call("list")).routines.map((r: CodeRoutineView) => r.id).sort()).toEqual(["r_good00001", "r_level0001"]);
  const { session } = await a.call("runNow", { computer: "Studio", id: "r_level0001" });
  expect(a.host.get(session)!.level).toBe("ask");
});

test("one a session's agent made says so and never works above that session's level, also once its environment's was raised; the person's own works at that one's", async () => {
  const { a, b } = await world();
  a.w.changeLevel("ask-risky");
  const mine = (await a.call("create", { ...here, name: "Mine" })).routine;
  const { routine } = await b.call("create", { ...here, by: { session: "code_1", atMost: "ask" } });
  expect(routine).toMatchObject({ level: "ask", madeBy: { session: "code_1" } });
  expect([mine.level, mine.madeBy]).toEqual([undefined, undefined]);
  const runs = async (id: string) => { const { session } = await a.call("runNow", { computer: "Studio", id }); return a.host.get(session)!.level; };
  a.w.changeLevel("automatic");
  await a.again();
  expect([await runs(routine.id), await runs(mine.id)]).toEqual(["ask", "automatic"]);
  a.w.changeLevel("read-only");
  await ended(a, routine.id, 1);
  expect(await runs(routine.id)).toBe("read-only");
});

test("a change of an agent's to what one does holds it to that session's level, never to a higher one than it had; its time, its name and a pause don't", async () => {
  const { a } = await world();
  const { routine } = await a.call("create", here), at = { computer: "Studio", id: routine.id };
  const change = async (patch: object, atMost?: string) => (await a.call("edit", { ...at, patch: { ...patch, ...(atMost === undefined ? {} : { by: { session: "code_1", atMost } }) } })).routine.level;
  expect(await change({ schedule: "every 2h", name: "Shop", paused: true }, "ask")).toBeUndefined();
  expect(await change({ instructions: "Only the prices." })).toBeUndefined();
  expect(await change({ instructions: "Only the pictures.", paused: false }, "ask-risky")).toBe("ask-risky");
  expect(await change({ model: "fast" }, "automatic")).toBe("ask-risky");
  expect(await change({ root: "home/Studio/project1" }, "ask")).toBe("ask");
  expect((await only(a)).madeBy).toBeUndefined();
});

test("another environment's routine is made, run and read from here; that one off, it is listed as it was and can't be changed", async () => {
  const { a, b, cut } = await world();
  const { routine } = await b.call("create", here), at = { computer: "Studio", id: routine.id };
  expect(existsSync(join(b.w.mossHome, "settings", "code-routines", "code", "check-the-shop.md"))).toBe(false);
  expect(await only(a)).toMatchObject({ id: routine.id, computer: "Studio" });
  const { session } = await b.call("runNow", at);
  await ended(b, routine.id, 1);
  // Listed here like every session of that environment, without its conversation until it is opened.
  await waitFor(() => b.host.get(session)?.listed === true, "listed");
  expect(b.host.length(session)).toBe(0);
  await b.call("openRun", { computer: "Studio", session });
  expect(b.host.history(session).length).toBe(a.host.history(session).length);
  expect(b.host.get(session)?.startedBy).toEqual({ kind: "routine", routine: routine.id });
  b.w.clock.advance(10_000);
  expect(await only(b)).toMatchObject({ last: { outcome: "done" } });
  cut();
  b.w.clock.advance(10_000);
  const away = await only(b);
  expect(away).toMatchObject({ name: "Check the shop", offline: true, last: { outcome: "done" } });
  expect("nextRunAt" in away).toBe(false);
  expect(await refusal(b.call("edit", { ...at, patch: { paused: true } }))).toBe("Studio can't be reached now. Try again when it is back.");
  // The same after MOSS's own restart here.
  await b.again();
  expect(await only(b)).toMatchObject({ name: "Check the shop", offline: true });
});
