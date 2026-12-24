// The Projects page's calls (src/main/ui/project-calls.ts): made and changed by the person's own press, folders as pick tokens beside the
// ones a project already has, and what the engine refuses said in its sentence.
import { expect, test } from "bun:test";
import { RpcCallError } from "../src/main/protocol/client";
import { PickTokens, routeCall, type TreeRoute } from "../src/main/ui/tree-calls";

const PART = "moss/canvas";
function page(answers: Record<string, (p: any) => unknown> = {}, o: { part?: string; gesture?: boolean } = {}) {
  const tokens = new PickTokens(() => 1_000), sent: [string, any][] = [], shown: string[] = [];
  const call = (method: string, params: unknown): Promise<any> => routeCall({
    caller: { windowId: 1, pluginId: o.part ?? PART, capabilities: new Set(["sessions.start", "sessions.read"]) },
    method, params, tokens, takeGesture: () => o.gesture !== false, layer: async () => "layer", log: () => {}, refuse: (why: string) => new Error(why), openSession: (_w: number, id: string) => void shown.push(id),
    request: async (m: string, p: unknown) => { sent.push([m, p]); if (m === "computer.list") return { computers: [{ name: "Studio", link: "self" }, { name: "Laptop", link: "lan" }] }; return answers[m]!(p); },
  } as unknown as TreeRoute);
  return { call, shown, of: (m: string) => sent.filter((s) => s[0] === m).map((s) => s[1]), folder: (path: string) => tokens.issue(o.part ?? PART, path, "agent.start") };
}
const ID = "agent_projectone";

test("the person's words to all sessions and a session's move go on as they are, right after a press; what the engine refuses comes back as words", async () => {
  const p = page({ "projects.tell": () => ({ told: 2, missed: [] }), "projects.moveSession": () => { throw new RpcCallError(-32600, "Laptop can't be reached now.", { code: "computer_offline", about: "environment" }); } });
  expect(await p.call("projects.tell", { id: ID, text: "Use metres.", clientMessageId: "all-1", more: 1 })).toEqual({ told: 2, missed: [] });
  expect(p.of("projects.tell")).toEqual([{ id: ID, text: "Use metres.", clientMessageId: "all-1" }]);
  await expect(p.call("projects.tell", { id: ID, text: " ", clientMessageId: "all-2" })).rejects.toThrow("that isn't a message");
  expect(await p.call("projects.moveSession", { session: ID, project: null })).toEqual({ refused: { about: "environment", why: "Laptop can't be reached now." } });
  expect(p.of("projects.moveSession")).toEqual([{ session: ID, project: null }]);
});

test("a project is made in a picked folder of the environment named, with further folders of any, and its tab is shown", async () => {
  const p = page({ "projects.create": () => ({ project: ID }) });
  expect(await p.call("projects.create", { computer: "Laptop", root: p.folder("home/Laptop/shop"), folders: [p.folder("home/Studio/art")], backend: "moss-code", name: " Shop ", icon: "rocket", colour: "green", goal: "Sell chairs" })).toEqual({ project: ID });
  expect(p.of("projects.create")).toEqual([{ name: "Shop", icon: "rocket", colour: "green", goal: "Sell chairs", backend: "moss-code", computer: "Laptop", root: "home/Laptop/shop", folders: ["home/Studio/art"] }]);
  expect(p.shown).toEqual([ID]);
  // A path of the page's own making is no pick.
  expect(await p.call("projects.create", { computer: "Laptop", root: "home/Laptop/shop", backend: "moss-code", name: "Shop" })).toEqual({ refused: { about: "folder", why: "Choose the folder again." } });
  expect(await p.call("projects.create", { computer: "Laptop", root: p.folder("home/Laptop/shop"), backend: "moss-code", name: " " })).toEqual({ refused: { about: "agent", why: "Give the project a short name." } });
});

test("a project made where it can't be opened from yet: the page gets the sentence, and no tab of it is shown", async () => {
  const p = page({ "projects.create": () => ({ project: ID, note: "“Shop” was started on Laptop." }) });
  expect(await p.call("projects.create", { computer: "Laptop", root: p.folder("home/Laptop/shop"), backend: "moss-code", name: "Shop" })).toEqual({ project: ID, note: "“Shop” was started on Laptop." });
  expect(p.shown).toEqual([]);
});

test("an edit keeps the folders it had, adds picked ones, and refuses any other path", async () => {
  const p = page({ "projects.get": () => ({ project: { folders: ["home/Studio/art"] } }), "projects.edit": () => ({ ok: true }) });
  expect(await p.call("projects.edit", { id: ID, patch: { name: "Shop", goal: null, folders: ["home/Studio/art", p.folder("home/Laptop/photos")] } })).toEqual({ ok: true });
  expect(p.of("projects.edit")).toEqual([{ id: ID, patch: { name: "Shop", goal: null, folders: ["home/Studio/art", "home/Laptop/photos"] } }]);
  expect((await p.call("projects.edit", { id: ID, patch: { folders: ["home/Studio/other"] } })).refused.about).toBe("folder");
  await expect(p.call("projects.edit", { id: ID, patch: { computer: "Laptop" } })).rejects.toThrow("that isn't a change of a project");
});

test("a change needs the person's own press, and the page needs none to read; another plugin has neither", async () => {
  const still = page({ "projects.list": () => ({ projects: [] }) }, { gesture: false });
  expect(await still.call("projects.list", {})).toEqual({ projects: [] });
  await expect(still.call("projects.edit", { id: ID, patch: { pinned: true } })).rejects.toThrow("key press or click");
  await expect(page({}, { part: "acme/other" }).call("projects.list", {})).rejects.toThrow("MOSS Code's own");
});

test("a coding routine is made in a picked folder with an agent that environment offers, and changed by its press; a path is no pick", async () => {
  const routine = { id: "r_shop0001", backend: "moss-code" };
  const p = page({ "agent.options": () => ({ known: true, models: [{ id: "opus", efforts: ["high"] }], efforts: [] }), "coderoutines.get": () => ({ routine }), "coderoutines.create": () => ({ routine }), "coderoutines.edit": () => ({ routine }), "coderoutines.delete": () => ({ ok: true }) });
  const said = { computer: "Laptop", name: " Links ", schedule: "0 9 * * *", instructions: "Check every link.", backend: "moss-code", model: "opus", effort: "high" };
  await p.call("coderoutines.create", { ...said, root: p.folder("home/Laptop/docs") });
  expect(p.of("coderoutines.create")).toEqual([{ ...said, name: "Links", root: "home/Laptop/docs" }]);
  expect(await p.call("coderoutines.create", { ...said, root: "home/Laptop/docs" })).toEqual({ refused: { about: "folder", why: "Choose the folder again." } });
  const at = { computer: "Laptop", id: routine.id };
  await p.call("coderoutines.edit", { ...at, patch: { paused: true, effort: null, root: p.folder("home/Laptop/site") } });
  expect(p.of("coderoutines.edit")).toEqual([{ ...at, patch: { paused: true, effort: null, root: "home/Laptop/site" } }]);
  await expect(p.call("coderoutines.edit", { ...at, patch: { level: "automatic" } })).rejects.toThrow("that isn't a change of a routine");
  await expect(p.call("coderoutines.edit", { ...at, patch: { model: "other" } })).resolves.toMatchObject({ refused: { about: "agent" } });
  await expect(page({}, { gesture: false }).call("coderoutines.delete", at)).rejects.toThrow("key press or click");
});

test("an environment that is away is said in the engine's sentence", async () => {
  const p = page({ "projects.openSession": () => { throw new RpcCallError(-32600, "Studio can't be reached now.", { code: "computer_offline", about: "environment" }); } });
  expect(await p.call("projects.openSession", { project: ID, session: ID })).toEqual({ refused: { about: "environment", why: "Studio can't be reached now." } });
});
