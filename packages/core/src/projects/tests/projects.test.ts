// A coding project across the person's environments (projects/service.ts): two of them, each with a real manager and a real session
// host, over an in-memory link. The records' own stream has its rows in `sync.test.ts`; here a record written on one is put on the other.
import { listing } from "../../sessions/tests/listing";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectView, SessionView } from "@waifucave/moss-protocol";
import { HandOver } from "../../agents/hand-over";
import { MoveHalves } from "../../agents/move-halves";
import { AnyPlace, StartPlaces } from "../../agents/places";
import { agentMethods } from "../../agents/rpc";
import { SentFiles } from "../../agents/sent-files";
import { closePair, LAPTOP, make, STUDIO } from "../../agents/tests/pair";
import { waitFor, type World } from "../../agents/tests/world";
import { DurableSessionHost } from "../../sessions/durable-host";
import { sessionLogPath, sessionMetaPath } from "../../sessions/ids";
import { hostOs } from "../../tree/names";
import { projectMethods } from "../rpc";
import { Projects } from "../service";
import { projectsPath, ProjectStore } from "../store";

setDefaultTimeout(60_000);
const closers: (() => void)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) c(); await closePair(); });

const OFFERS = JSON.stringify([{ title: "Read the code", text: "Have a session read the code and say what is there." }, { title: "", text: "left out" }, { title: "Write tests", text: "Hand the missing tests to a session." }]);

function world(o: { suggest?: (words: string) => Promise<string> } = {}) {
  const say = [[{ say: "Done." }], [{ say: "Done." }], [{ say: "Done." }]];
  const p = make({ a: { durableHost: true, namedHost: true, script: say as never }, b: { durableHost: true, namedHost: true, script: say as never } });
  const asked: string[] = [];
  const side = (w: World, self: string, peer: string) => {
    const named = (id: string) => ({ id, computer: id === LAPTOP ? "Laptop" : "Studio", runsCore: true, kind: "desktop" });
    const registry = { get: (id: string) => (id === peer ? named(peer) : undefined), list: () => [named(peer)] };
    const host = w.host as unknown as DurableSessionHost, transport = p.net.endpoint(self);
    const over = new HandOver({ host, manager: w.manager, self: () => w.computer });
    const place: AnyPlace = new AnyPlace({
      kept: { offered: (from, raw) => lists.hear(from, raw), cards: () => ({ ok: true }), changed: () => ({ ok: true }), act: async () => ({}), told: () => ({ ok: true }), begin: (raw) => over.begin(raw), file: async () => ({}), made: async () => ({}), remove: async () => ({}) }, projects: () => projects,
      self: () => w.computer, files: new SentFiles({ mossHome: w.mossHome, userHome: w.userHome, self: () => w.computer }),
      moves: new MoveHalves({ self: () => w.computer, mossHome: w.mossHome, userHome: w.userHome, os: hostOs(), startRoot: (r) => w.manager.startRoot(r), reads: () => undefined, memory: async () => ({ projects: w.mossHome, temp: w.mossHome }), over }),
      here: new StartPlaces({ self: () => w.computer, userHome: w.userHome, startRoot: (r) => w.manager.startRoot(r) }),
      link: { transport, registry: registry as never, level: () => "ask" },
    });
    const projects = new Projects({
      home: w.mossHome, self: () => w.computer, host, now: () => Date.now(), ask: (c, call, params) => place.ask(c, call, params), open: (c, id) => there.open(c, id), folder: (r) => w.manager.startRoot(r),
      suggest: (words) => { asked.push(words); return (o.suggest ?? (async () => OFFERS))(words); },
    });
    projects.start();
    const off = place.mount();
    const { there, lists, close } = listing({ host, transport, registry, self, computer: () => w.computer, peer, other: named(peer).computer, place: () => place });
    closers.push(() => { off(); close(); projects.close(); });
    const methods = {
      ...agentMethods({
        manager: w.manager, backends: () => [w.backend], computer: w.computer, localDevice: () => self, place: () => place, session: (id) => host.get(id), finishProject: (id) => projects.finish(id),
        startThere: () => over.startThere((c, params) => place.ask(c, params["projectName"] === undefined ? "session.begin" : "projects.begin", params)), there: () => there,
      }),
      ...projectMethods(() => projects),
    };
    const call = (method: string, params: unknown = {}) => methods[method]!(params, { caller: { kind: "user", client: "app" } } as never) as Promise<any>;
    return { w, host, projects, call };
  };
  const a = side(p.a, STUDIO, LAPTOP), b = side(p.b, LAPTOP, STUDIO);
  for (const [from, to] of [[a, b], [b, a]] as const) { closers.push(from.host.projects.watch((id) => to.host.projects.put(id, from.host.projects.get(id)))); closers.push(from.host.icons.watch((id) => to.host.icons.set(id, from.host.icons.get(id)))); }
  const cut = () => p.net.partition(STUDIO, LAPTOP);
  return { p, a, b, asked, cut };
}
const about = { name: "Shop", icon: "rocket", colour: "green", goal: "Sell chairs", folders: ["home/Laptop/project1"], instructions: "Write in Danish.", backend: "fake" };
const only = async (s: { call(m: string): Promise<{ projects: ProjectView[] }> }) => (await s.call("projects.list")).projects[0]!;

test("a project has what the person said about it, its main agent is told, and an edit changes the views at once", async () => {
  const { a, p } = world();
  const { project } = await a.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" });
  expect(await only(a)).toMatchObject({ id: project, name: "Shop", icon: "rocket", colour: "green", goal: "Sell chairs", computer: "Studio", here: true, state: { sessions: 0, needsYou: 0 } });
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
  expect(await only(a)).toMatchObject({ name: "Shop", here: true });
  expect(await only(b)).toMatchObject({ name: "Shop", computer: "Studio", goal: "Sell chairs", icon: "rocket", here: true, state: { sessions: 0 } });
});

test("a project begun elsewhere is listed here with how it stands, its sessions open here, and what they write goes on arriving", async () => {
  const { a, b, p } = world();
  const { project } = await a.call("projects.create", { ...about, computer: "Studio", root: "home/Studio/project1" });
  const { sessionId } = await p.a.manager.start({ caller: { kind: "project", session: project }, backend: "fake", root: "home/Studio/project1", title: "Catalog", prompt: "Check" });
  await waitFor(() => a.host.get(sessionId)?.status === "idle", "the member's turn");
  expect(await only(b)).toMatchObject({ name: "Shop", here: false, state: { sessions: 1 } });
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
  expect(away).toMatchObject({ offline: true, here: true });
  expect("state" in away).toBe(false);
  await b.call("projects.edit", { id: project, patch: { goal: "Sell tables" } });
  expect(await b.call("projects.openSession", { project, session: "agent_neverheardof" }).catch((e: Error) => e.message)).toBe("That session can't be opened from here now. Open it on Studio.");
  expect((await b.call("projects.get", { id: project })).project).toMatchObject({ goal: "Sell tables", offline: true });
  expect(await b.call("agent.finishProject", { session: project }).catch((e: Error) => e.message)).toBe("Studio can't be reached now.");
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
    expect((await only(s)).finishedAt).toBeGreaterThan(0);
    expect(s.host.get(project)).toMatchObject({ title: "Shop" });
    expect(s.host.get(project)?.project).toBeUndefined();
    expect(s.host.get(sessionId)?.project).toBeUndefined();
  }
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
  const start = () => { const host = new DurableSessionHost({ home, clock: p.a.clock, approvals: p.a.approvals, warn: (line) => said.push(line) }); closers.push(() => void host.close()); return host; };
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
