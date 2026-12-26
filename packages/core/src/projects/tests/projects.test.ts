// A coding project across the person's environments (projects/service.ts): two of them, each with a real manager and a real session
// host, over an in-memory link. The records' own stream has its rows in `sync.test.ts`; here a record written on one is put on the other.
import { listing } from "../../sessions/tests/listing";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ContractError } from "../../contracts/common";
import type { ProjectView, SessionView } from "@waifucave/moss-protocol";
import { HandOver } from "../../agents/hand-over";
import { MoveHalves } from "../../agents/move-halves";
import { AnyPlace, StartPlaces } from "../../agents/places";
import { agentMethods, startedThere } from "../../agents/rpc";
import { SentFiles } from "../../agents/sent-files";
import { doored } from "../../links/tests/doored";
import { closePair, LAPTOP, make, STUDIO } from "../../agents/tests/pair";
import { waitFor, type World, type WorldOptions } from "../../agents/tests/world";
import { DurableSessionHost } from "../../sessions/durable-host";
import { actHere } from "../../sessions/kept-there";
import { sessionLogPath, sessionMetaPath } from "../../sessions/ids";
import { hostOs } from "../../tree/names";
import type { MethodHandler } from "../../rpc/handler";
import { projectMethods } from "../rpc";
import { Projects } from "../service";
import { projectsPath, ProjectStore } from "../store";

setDefaultTimeout(60_000);
const closers: (() => void)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) c(); await closePair(); });

const OFFERS = JSON.stringify([{ title: "Read the code", text: "Have a session read the code and say what is there." }, { title: "", text: "left out" }, { title: "Write tests", text: "Hand the missing tests to a session." }]);

function world(o: { suggest?: (words: string) => Promise<string> } = {}) {
  const say = [[{ say: "Done." }], [{ say: "Done." }], [{ say: "Done." }]];
  let up = true;
  // A line for a session of the other environment goes over the link the bots' part keeps; here it is that host's own.
  const relay = (to: number): WorldOptions["forward"] => (view, input) => (up ? sides[to]!.host.deliver(view.id, input) : Promise.reject(new ContractError("computer_offline", "Not delivered: it is off")));
  const p = make({ a: { durableHost: true, namedHost: true, script: say as never, forward: relay(1)! }, b: { durableHost: true, namedHost: true, script: say as never, forward: relay(0)! } });
  const asked: string[] = [];
  const sides: { host: DurableSessionHost }[] = [];
  const side = (w: World, self: string, peer: string) => {
    const named = (id: string) => ({ id, computer: id === LAPTOP ? "Laptop" : "Studio", runsCore: true, kind: "desktop" });
    const registry = { get: (id: string) => (id === peer ? named(peer) : undefined), list: () => [named(peer)] };
    const host = w.host as unknown as DurableSessionHost, transport = p.net.endpoint(self);
    const over = new HandOver({ host, manager: w.manager, self: () => w.computer });
    const place: AnyPlace = new AnyPlace({
      kept: { offered: (from, raw) => lists.hear(from, raw), cards: () => ({ ok: true }), changed: () => ({ ok: true }), terminals: () => ({ ok: true }), act: (raw, from) => actHere({ host, method: (name) => methods[name], self: () => ({ name: w.computer, level: "ask" }) }, raw, from), told: () => ({ ok: true }), begin: (raw) => over.begin(raw), beginAgent: (raw) => over.beginAgent(raw), file: async () => ({}), made: async () => ({}), remove: async () => ({}) },
      self: () => w.computer, files: new SentFiles({ mossHome: w.mossHome, userHome: w.userHome, self: () => w.computer }),
      moves: new MoveHalves({ self: () => w.computer, mossHome: w.mossHome, userHome: w.userHome, os: hostOs(), startRoot: (r) => w.manager.startRoot(r), reads: () => undefined, memory: async () => ({ projects: w.mossHome, temp: w.mossHome }), over }),
      here: new StartPlaces({ self: () => w.computer, userHome: w.userHome, startRoot: (r) => w.manager.startRoot(r) }),
      link: { transport, registry: registry as never, level: () => "ask" },
    });
    const projects = new Projects({
      home: w.mossHome, self: () => w.computer, host, now: () => Date.now(), open: (c, id) => there.open(c, id), folder: (r) => w.manager.startRoot(r),
      // The person's message to a session of the other environment goes over the link the bots' part keeps; here it is that host's own.
      send: (id, m) => { const there = host.runsElsewhere(id) ? sides.find((x) => x.host !== host)!.host : host; return there.sendUser(id, { ...m, device: self, sentAt: Date.now() }); },
      reachable: () => up, waitMs: 2_000,
      suggest: (words) => { asked.push(words); return (o.suggest ?? (async () => OFFERS))(words); },
    });
    projects.start();
    const off = place.mount();
    const { there, lists, close } = listing({ host, transport, registry, self, computer: () => w.computer, peer, other: named(peer).computer, place: () => place });
    closers.push(() => { off(); close(); projects.close(); });
    const methods: Record<string, MethodHandler> = {
      ...agentMethods({
        manager: w.manager, backends: () => [w.backend], computer: w.computer, localDevice: () => self, place: () => place, session: (id) => host.get(id), phoneMayStart: (d) => d === PAIRED, finishProject: (id) => projects.finish(id),
        startThere: () => over.startThere((c, params) => place.ask(c, params["projectName"] === undefined ? "session.begin" : "projects.begin", params)), there: () => there,
      }),
      ...projectMethods(() => projects),
    };
    const door = doored(methods, () => there, (d) => d === PAIRED, undefined, (id) => projects.at(id), { done: startedThere({ there: () => there }) });
    const call = (method: string, params: unknown = {}, phone?: string) => door[method]!(params, { caller: phone === undefined ? { kind: "user", client: "app" } : { kind: "user", client: "ios", device: phone } } as never) as Promise<any>;
    return { w, host, projects, call };
  };
  const a = side(p.a, STUDIO, LAPTOP), b = side(p.b, LAPTOP, STUDIO);
  sides.push(a, b);
  void p.net.endpoint(STUDIO).connect(LAPTOP);
  for (const [from, to] of [[a, b], [b, a]] as const) { closers.push(from.host.projects.watch((id) => to.host.projects.put(id, from.host.projects.get(id)))); closers.push(from.host.icons.watch((id) => to.host.icons.set(id, from.host.icons.get(id)))); }
  const cut = () => { up = false; p.net.partition(STUDIO, LAPTOP); };
  return { p, a, b, asked, cut };
}
/** The phone that is paired. */
const PAIRED = "phonepaired00000000";
const about = { name: "Shop", icon: "rocket", colour: "green", goal: "Sell chairs", folders: ["home/Laptop/project1"], instructions: "Write in Danish.", backend: "fake" };
const only = async (s: { call(m: string): Promise<{ projects: ProjectView[] }> }) => (await s.call("projects.list")).projects[0]!;

test("a paired phone starts a project, reads it and changes it; one that isn't paired starts none", async () => {
  const { a } = world(), at = { ...about, computer: "Studio", root: "home/Studio/project1" };
  await expect(a.call("projects.create", at, "phoneunknown0000000")).rejects.toThrow("isn't paired with an answer key any more");
  const { project } = await a.call("projects.create", at, PAIRED);
  await a.call("projects.edit", { id: project, patch: { name: "Chair shop" } }, PAIRED);
  expect((await a.call("projects.get", { id: project }, PAIRED)).project).toMatchObject({ id: project, name: "Chair shop", computer: "Studio" });
  expect((await a.call("projects.list", {}, PAIRED)).projects).toHaveLength(1);
});

test("a project has what the person said about it, its main agent is told, and an edit changes the views at once", async () => {
  const { a, p } = world();
  const { project } = await a.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" });
  expect(await only(a)).toMatchObject({ id: project, name: "Shop", icon: "rocket", colour: "green", goal: "Sell chairs", computer: "Studio", state: { sessions: 0, needsYou: 0 } });
  const { instructions } = await p.a.manager.bridgeHandlers().tools(project);
  for (const words of ["Sell chairs", "- home/Laptop/project1", "Write in Danish.", "Never implement changes or merge yourself"]) expect(instructions).toContain(words);
  await a.call("projects.edit", { id: project, patch: { name: "Chair shop", colour: null, goal: null, pinned: true, icon: "star" } });
  expect(a.host.get(project)).toMatchObject({ title: "Chair shop", pinned: true, icon: "star", project: { id: project, name: "Chair shop" } });
  const now = await only(a);
  expect(now).toMatchObject({ name: "Chair shop", pinned: true, instructions: "Write in Danish." });
  expect("colour" in now || "goal" in now).toBe(false);
  // Renamed and unpinned as a session in the sidebar.
  a.host.organize(project, { title: "Chairs" });
  a.host.organize(project, { pinned: false });
  expect(await only(a)).toMatchObject({ name: "Chairs" });
  expect("pinned" in (await only(a))).toBe(false);
  expect(a.host.get(project)?.pinned).toBe(false);
});

test("a project started from another environment runs and is kept there, and both list it", async () => {
  const { a, b } = world();
  const { project } = await b.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" });
  expect(a.host.keptHere(project)).toBe(true);
  expect(b.host.keptHere(project)).toBe(false);
  expect(b.host.get(project)).toMatchObject({ computer: "Studio", title: "Shop", project: { id: project, name: "Shop" } });
  expect(await only(a)).toMatchObject({ name: "Shop" });
  expect(await only(b)).toMatchObject({ name: "Shop", computer: "Studio", goal: "Sell chairs", icon: "rocket", state: { sessions: 0 } });
});

test("a project begun elsewhere is listed here with how it stands, its sessions open here, and what they write goes on arriving", async () => {
  const { a, b, p } = world();
  const { project } = await a.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" });
  const { sessionId } = await p.a.manager.start({ caller: { kind: "project", session: project }, backend: "fake", root: "home/Studio/project1", title: "Catalog", prompt: "Check" });
  await waitFor(() => a.host.get(sessionId)?.status === "idle", "the member's turn");
  await waitFor(async () => { const { state } = await only(b); return state?.sessions === 1 && state.working === 0; }, "the member listed there, at rest");
  expect(await only(b)).toMatchObject({ name: "Shop", state: { sessions: 1, working: 0 } });
  expect((await b.call("projects.get", { id: project })).sessions.map((s: SessionView) => s.title)).toEqual(["Catalog"]);
  await b.call("projects.openSession", { project, session: project });
  await b.call("projects.openSession", { project, session: sessionId });
  expect(b.host.history(sessionId).length).toBe(a.host.history(sessionId).length);
  expect(b.host.keptHere(sessionId)).toBe(false);
  expect(b.host.get(sessionId)).toMatchObject({ computer: "Studio", project: { id: project } });
  const had = a.host.length(sessionId);
  await a.host.sendUser(sessionId, { text: "One more.", device: STUDIO, clientMessageId: "m2", sentAt: p.a.clock.now() });
  await waitFor(() => a.host.length(sessionId) > had && a.host.get(sessionId)?.status === "idle" && b.host.length(sessionId) === a.host.length(sessionId), "the copy to follow");
});

test("with its environment off a project can be read and changed here, says it is off, and finishing it waits for that environment", async () => {
  const { a, b, cut } = world();
  const { project } = await b.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" });
  cut();
  const away = await only(b);
  expect(away).toMatchObject({ offline: true });
  expect("state" in away).toBe(false);
  await b.call("projects.edit", { id: project, patch: { goal: "Sell tables" } });
  expect(await b.call("projects.openSession", { project, session: "agent_neverheardof" }).catch((e: Error) => e.message)).toBe("That session can't be opened from here now. Open it on Studio.");
  expect((await b.call("projects.get", { id: project })).project).toMatchObject({ goal: "Sell tables", offline: true });
  expect(await b.call("agent.finishProject", { session: project }).catch((e: Error) => e.message)).toBe("Studio can't be reached now, and this project is there. Try again when it is back.");
  expect(a.host.get(project)?.project?.id).toBe(project);
});

test("a project finished from another environment keeps its sessions, and stays listed as finished", async () => {
  const { a, b, p } = world();
  const { project } = await b.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" });
  const { sessionId } = await p.a.manager.start({ caller: { kind: "project", session: project }, backend: "fake", root: "home/Studio/project1", title: "Catalog", prompt: "Check" });
  await waitFor(() => a.host.get(sessionId)?.status === "idle" && a.host.get(project)?.status === "idle" && a.host.history(project).some((r) => r.type === "input"), "the report");
  await b.call("projects.openSession", { project, session: sessionId });
  await waitFor(() => a.host.get(project)?.status === "idle", "the main agent to rest");
  await b.call("agent.finishProject", { session: project });
  for (const s of [a, b]) {
    await waitFor(() => s.host.get(project)?.project === undefined && s.host.get(sessionId)?.project === undefined, "both to know");
    expect((await only(s)).finishedAt).toBeGreaterThan(0);
    expect(s.host.get(project)).toMatchObject({ title: "Shop" });
    expect(s.host.get(project)?.project).toBeUndefined();
    expect(s.host.get(sessionId)?.project).toBeUndefined();
  }
});

const shop = (s: { call(m: string, p: unknown): Promise<any> }) => s.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" }) as Promise<{ project: string }>;
/** A session the person started themselves. */
const own = async (s: ReturnType<typeof world>["a"], title: string) => {
  const { sessionId } = await s.w.manager.start({ caller: { kind: "user", clientMessageId: `start-${title}`, device: "a".repeat(32) }, backend: "fake", root: `home/${s.w.computer}/project1`, title, prompt: `Look at the ${title}.` });
  await waitFor(() => s.host.get(sessionId)?.status === "idle", `${title}'s first turn`);
  return sessionId;
};
const notes = (s: ReturnType<typeof world>["a"], id: string) => s.host.history(id).flatMap((r) => (r.type === "input" && r.input.from === "note" ? [r.input.text] : []));

test("a session is put into a project and taken out again: it keeps what it is and has said, and the main agent is told in a line", async () => {
  const { a } = world();
  const { project } = await shop(a);
  const id = await own(a, "catalog");
  a.host.organize(id, { pinned: true });
  await a.w.manager.setLevel(id, "ask");
  await a.host.settled(id);
  const { project: _p, updatedAt: _u, ...before } = a.host.get(id)!, had = a.host.length(id);
  await a.call("projects.moveSession", { session: id, project });
  expect(a.host.get(id)).toMatchObject({ project: { id: project, name: "Shop" } });
  const { project: _q, updatedAt: _v, ...after } = a.host.get(id)!;
  expect(after).toEqual(before);
  expect(a.host.length(id)).toBe(had);
  expect((await a.call("projects.get", { id: project })).sessions.map((s: SessionView) => s.id)).toEqual([id]);
  expect(notes(a, project)).toHaveLength(1);
  for (const words of ["catalog", id, "home/Studio/project1", "Look at the catalog."]) expect(notes(a, project)[0]).toContain(words);
  // It is a member like the others: its turns are told to the main agent.
  await a.host.sendUser(id, { text: "Go on.", device: STUDIO, clientMessageId: "m1", sentAt: Date.now() });
  await waitFor(() => a.host.history(project).some((r) => r.type === "input" && r.input.from === "task-notification" && r.input.agent === id), "its report");
  await a.call("projects.moveSession", { session: id, project: null });
  expect(a.host.get(id)?.project).toBeUndefined();
  expect(notes(a, project)[1]).toContain("out of this project");
  for (const session of [project]) expect(await a.call("projects.moveSession", { session, project: null }).catch((e: Error) => e.message)).toContain("main conversation");
});

test("a line for the main agent goes with its next turn, once, and isn't mixed into a command", async () => {
  const { a } = world();
  const { project } = await shop(a);
  const id = await own(a, "catalog");
  await a.call("projects.moveSession", { session: id, project });
  const say = async (text: string) => {
    await a.host.sendUser(project, { text, device: STUDIO, clientMessageId: text, sentAt: Date.now() });
    await waitFor(() => a.host.history(project).filter((r) => r.type === "turn_ended").length === a.host.history(project).filter((r) => r.type === "turn_started").length && a.host.get(project)?.status === "idle", `the turn of ${text}`);
  };
  const prompts = () => readFileSync(join(a.w.mossHome, "agents", project, "acp.ndjson"), "utf8").split("\n").filter((l) => l.includes('"session/prompt"')).map((l) => JSON.parse(l).msg.params.prompt[0].text as string);
  const line = "The person put a session into this project";
  await say("/compact");
  expect(prompts().at(-1)).not.toContain(line);
  await say("What now?");
  expect(prompts().at(-1)).toContain(line);
  await say("And then?");
  expect(prompts().at(-1)).not.toContain(line);
});

test("a chat goes into a project too: it stays a chat in a folder of its own, gets the person's words with the others, and comes out again", async () => {
  const { a } = world();
  const { project } = await shop(a);
  const { sessionId: id } = await a.w.manager.start({ caller: { kind: "user", clientMessageId: "chat", device: "a".repeat(32) }, backend: "fake", root: "home/Studio/project1", chat: true, title: "Trip", prompt: "Where to?" });
  await waitFor(() => a.host.get(id)?.status === "idle", "the chat's first turn");
  const { chat, root } = a.host.get(id)!;
  expect(chat).toBeDefined();
  await a.call("projects.moveSession", { session: id, project });
  expect(a.host.get(id)).toMatchObject({ chat, root, project: { id: project } });
  expect(await a.call("projects.tell", { id: project, text: "Use metres.", clientMessageId: "all-1" })).toEqual({ told: 1, missed: [] });
  expect(a.host.history(id).some((r) => r.type === "input" && r.input.from === "user" && r.input.text === "Use metres.")).toBe(true);
  await a.call("projects.moveSession", { session: id, project: null });
  expect(a.host.get(id)).toMatchObject({ chat, root });
  expect(a.host.get(id)?.project).toBeUndefined();
});

test("a session another environment keeps joins there, is readable at the main agent's, stays a member over a restart, and leaves when the project is finished", async () => {
  const { a, b } = world();
  const { project } = await shop(a);
  const id = await own(b, "stock");
  await b.call("projects.moveSession", { session: id, project });
  expect(b.host.keptHere(id)).toBe(true);
  expect(b.host.get(id)).toMatchObject({ computer: "Laptop", root: "home/Laptop/project1", project: { id: project } });
  await waitFor(() => a.host.get(id)?.project?.id === project, "it listed there as a member");
  expect(a.host.get(id)).toMatchObject({ computer: "Laptop", title: "stock", project: { id: project } });
  expect(a.host.keptHere(id)).toBe(false);
  expect(notes(a, project)[0]).toContain("on Laptop");
  const again = new DurableSessionHost({ home: b.w.mossHome, computer: "Laptop", clock: b.w.clock, approvals: b.w.approvals, projects: b.host.projects });
  try { expect(again.get(id)?.project?.id).toBe(project); } finally { await again.close(); }
  // Out from the main agent's side: done where the session is.
  await a.call("projects.moveSession", { session: id, project: null });
  expect(b.host.get(id)?.project).toBeUndefined();
  await b.call("projects.moveSession", { session: id, project });
  await a.call("agent.finishProject", { session: project });
  expect(b.host.get(id)?.project).toBeUndefined();
});

test("what changes in a project is heard on the other environment: a session that joins or leaves, and suggestions that only its own one makes", async () => {
  let answer = (_: string) => {};
  const { a, b, asked } = world({ suggest: () => new Promise((r) => { answer = r; }) });
  const heard = { here: 0, offers: 0 };
  closers.push(b.projects.watch(() => { heard.here++; }), a.projects.watch((c) => { if (c.offers) heard.offers++; }));
  const { project } = await b.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" });
  await waitFor(() => asked.length === 1, "the question");
  // Read from the other one, it is that environment's own answer.
  expect(await b.call("projects.get", { id: project })).toMatchObject({ looking: true, suggestions: [] });
  answer(OFFERS);
  await waitFor(async () => (await b.call("projects.get", { id: project })).suggestions.length === 2, "the suggestions, read from the other environment");
  await waitFor(() => heard.offers > 0, "the word that they came");
  const id = await own(a, "catalog");
  await waitFor(() => b.host.get(id) !== undefined, "it listed there");
  for (const [to, members] of [[project, 1], [null, 0]] as const) {
    await waitFor(async () => (await only(b)).state?.sessions === 1 - members, "how it stood");
    const had = heard.here;
    await a.call("projects.moveSession", { session: id, project: to });
    await waitFor(async () => heard.here > had && (await only(b)).state?.sessions === members, "the change heard and read there");
  }
});

test("the project deleted on its own environment, a session another one keeps goes on by itself", async () => {
  const { a, b } = world();
  const { project } = await shop(a);
  const id = await own(b, "stock");
  await b.call("projects.moveSession", { session: id, project });
  await a.host.remove(project);
  expect(b.host.get(id)).toMatchObject({ title: "stock", computer: "Laptop" });
  expect(b.host.get(id)?.project).toBeUndefined();
});

test("a session pressed into a project whose main conversation isn't listed here yet waits for it and goes in; one that never comes is said as that", async () => {
  const { b, a } = world();
  const id = await own(b, "stock");
  const { project } = await shop(a);
  // The record is here first.
  expect(b.host.projects.get(project)).toBeDefined();
  expect(b.host.get(project)).toBeUndefined();
  await b.call("projects.moveSession", { session: id, project });
  expect(b.host.get(id)?.project?.id).toBe(project);
  expect(notes(a, project)).toHaveLength(1);
  await b.call("projects.moveSession", { session: id, project: null });
  b.host.projects.put("agent_neverlisted", b.host.projects.get(project));
  expect(await b.call("projects.moveSession", { session: id, project: "agent_neverlisted" }).catch((e: Error) => e.message)).toBe("Studio hasn't said yet what is in this project. Try again in a moment.");
  expect(b.host.get(id)?.project).toBeUndefined();
});

test("with the project's environment off a session stays where it was", async () => {
  const { a, b, cut } = world();
  const { project } = await shop(a);
  const id = await own(b, "stock");
  cut();
  expect(await b.call("projects.moveSession", { session: id, project }).catch((e: Error) => e.message)).toContain("Studio can't be reached now");
  expect(b.host.get(id)?.project).toBeUndefined();
});

test("the person's words go to every session of a project that isn't archived, on each environment, and the main agent hears it in a line", async () => {
  const { a, b, cut } = world();
  const { project } = await shop(a);
  const [here, old, there] = [await own(a, "catalog"), await own(a, "attic"), await own(b, "stock")];
  await a.call("projects.moveSession", { session: here, project });
  await a.call("projects.moveSession", { session: old, project });
  await b.call("projects.moveSession", { session: there, project });
  await waitFor(() => a.host.get(there)?.project?.id === project, "it listed there as a member");
  a.host.organize(old, { archived: true });
  const heard = (s: ReturnType<typeof world>["a"], id: string, text: string) => s.host.history(id).filter((r) => r.type === "input" && r.input.from === "user" && r.input.text === text).length;
  expect(await b.call("projects.tell", { id: project, text: "Use metres.", clientMessageId: "all-1" })).toEqual({ told: 2, missed: [] });
  expect([heard(a, here, "Use metres."), heard(b, there, "Use metres."), heard(a, old, "Use metres."), heard(a, project, "Use metres.")]).toEqual([1, 1, 0, 0]);
  expect(notes(a, project).at(-1)).toContain("Use metres.");
  // Its agent is sent them with its next turn: each session that joined, and the person's words.
  await a.host.sendUser(project, { text: "What now?", device: STUDIO, clientMessageId: "lead-1", sentAt: Date.now() });
  await waitFor(() => a.host.history(project).some((r) => r.type === "input" && r.input.from === "user" && r.input.text === "What now?") && a.host.get(project)?.status === "idle", "the main agent's turn");
  const asked = readFileSync(join(a.w.mossHome, "agents", project, "acp.ndjson"), "utf8");
  for (const words of [`(${there})`, "The person put a session into this project", "The person wrote to every session of this project themselves (2 got it)", "What now?"]) expect(asked).toContain(words);
  // The same press again is the same message.
  await a.call("projects.tell", { id: project, text: "Use metres.", clientMessageId: "all-1" });
  expect(heard(a, here, "Use metres.")).toBe(1);
  cut();
  expect(await a.call("projects.tell", { id: project, text: "And grams.", clientMessageId: "all-2" })).toEqual({ told: 1, missed: [{ session: there, title: "stock", environment: "Laptop", why: "off" }] });
  expect(await b.call("projects.tell", { id: project, text: "And grams.", clientMessageId: "all-3" }).catch((e: Error) => e.message)).toContain("Studio can't be reached now");
});

test("suggestions are made once from the goal and the folder, said to be on their way meanwhile, and are gone once the person has said something", async () => {
  let answer = (_: string) => {};
  const { a, p, asked } = world({ suggest: () => new Promise((r) => { answer = r; }) });
  writeFileSync(join(p.a.project, "README.md"), "A shop for chairs.");
  writeFileSync(join(p.a.project, ".env"), "KEY=dummy");
  const { project } = await a.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" });
  const offers = async () => (await a.call("projects.get", { id: project })).suggestions;
  expect((await a.call("projects.list")).projects[0]).toMatchObject({ pinned: true });
  await waitFor(() => asked.length === 1, "the question");
  expect(await a.call("projects.get", { id: project })).toMatchObject({ looking: true, suggestions: [] });
  answer(OFFERS);
  await waitFor(async () => (await offers()).length > 0, "the suggestions");
  expect(await offers()).toEqual([{ title: "Read the code", text: "Have a session read the code and say what is there." }, { title: "Write tests", text: "Hand the missing tests to a session." }]);
  expect("looking" in (await a.call("projects.get", { id: project }))).toBe(false);
  expect(asked[0]).toContain("Goal: Sell chairs");
  expect(asked[0]).toContain("A shop for chairs.");
  expect(asked[0]).not.toContain(".env");
  a.projects.close();
  const again = new Projects({ home: p.a.mossHome, self: () => "Studio", host: a.host, now: () => Date.now(), folder: (r) => p.a.manager.startRoot(r), suggest: async (w) => { asked.push(w); return OFFERS; } });
  again.start();
  closers.push(() => again.close());
  await Bun.sleep(100);
  expect((await again.get(project)).suggestions).toHaveLength(2);
  expect(asked).toHaveLength(1);
  await a.host.sendUser(project, { text: "Begin.", device: STUDIO, clientMessageId: "m1", sentAt: p.a.clock.now() });
  expect((await again.get(project)).suggestions).toEqual([]);
});

test("a project without a model to ask has no suggestions, and one from before there were records is listed", async () => {
  const { a, p } = world({ suggest: async () => { throw new Error("no model is signed in"); } });
  const { project } = await a.call("projects.create", { name: "Plain", backend: "fake", computer: "Studio", root: "home/Studio/project1" });
  expect((await a.call("projects.get", { id: project })).suggestions).toEqual([]);
  a.host.projects.put(project, undefined);
  expect((await a.call("projects.list")).projects).toEqual([]);
  const later = new Projects({ home: p.a.mossHome, self: () => "Studio", host: a.host, now: () => Date.now() });
  later.start();
  closers.push(() => later.close());
  expect((await later.list())[0]).toMatchObject({ id: project, name: "Plain", root: "home/Studio/project1", backend: "fake" });
});

test("the main session deleted takes its project along, and the file is only the person's", async () => {
  const { a, p } = world();
  const { project } = await a.call("projects.create", { name: "Plain", backend: "fake", computer: "Studio", root: "home/Studio/project1" });
  expect(Object.keys(JSON.parse(readFileSync(projectsPath(p.a.mossHome), "utf8")))).toEqual([project]);
  expect(new ProjectStore(projectsPath(p.a.mossHome)).get(project)?.name).toBe("Plain");
  await a.host.remove(project);
  expect((await a.call("projects.list")).projects).toEqual([]);
});

/** A project and a plain session on one environment, and an engine started on them with a projects' file that can't be read. */
const damaged = async () => {
  const { a, p } = world(), home = p.a.mossHome;
  const { project } = await a.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" });
  const { sessionId: plain } = await p.a.manager.start({ caller: { kind: "user", device: STUDIO, clientMessageId: "plain" }, backend: "fake", root: "home/Studio/project1", title: "Plain", prompt: "Look." });
  await waitFor(() => a.host.get(plain)?.status === "idle", "the plain session's turn");
  const text = "{ not a projects' file";
  writeFileSync(projectsPath(home), text);
  const said: string[] = [];
  const start = () => { const host = new DurableSessionHost({ home, computer: "Studio", clock: p.a.clock, approvals: p.a.approvals, warn: (line) => said.push(line) }); closers.push(() => void host.close()); return host; };
  const files = (id: string) => [sessionLogPath(home, undefined, id), sessionMetaPath(home, undefined, id)].filter((f) => existsSync(f)).length;
  /** The file is as it was, is never taken for "no projects", and one line said so. */
  const left = () => {
    expect(readFileSync(projectsPath(home), "utf8")).toBe(text);
    expect(() => new ProjectStore(projectsPath(home)).list()).toThrow();
    expect(said.filter((l) => l.includes("projects.json"))).toHaveLength(1);
  };
  return { project, plain, start, files, left };
};

test("with a projects' file that can't be read, a plain session is deleted for good", async () => {
  const { plain, start, files, left } = await damaged();
  expect(files(plain)).toBe(2);
  expect((await start().remove(plain)).map((r) => r.id)).toEqual([plain]);
  expect(files(plain)).toBe(0);
  expect(start().get(plain)).toBeUndefined();
  left();
});

test("with a projects' file that can't be read, a project's main session is deleted for good", async () => {
  const { project, plain, start, files, left } = await damaged();
  await start().remove(project);
  expect(files(project)).toBe(0);
  const again = start();
  expect(again.get(project)).toBeUndefined();
  expect(again.get(plain)?.title).toBe("Plain");
  left();
});

test("with a projects' file that can't be read, a project's main session is named, pinned and finished as before", async () => {
  const { project, start, left } = await damaged();
  const host = start();
  host.organize(project, { title: "Chairs" });
  host.organize(project, { pinned: false });
  expect(host.get(project)).toMatchObject({ title: "Chairs", project: { id: project } });
  expect(host.get(project)?.pinned).toBe(false);
  await host.finishProject(project);
  expect(start().get(project)).toMatchObject({ title: "Chairs" });
  expect(start().get(project)?.project).toBeUndefined();
  left();
});
