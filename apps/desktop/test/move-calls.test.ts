// A session's move as a page calls it (src/main/ui/move-calls.ts): no path reaches the page, and its choice is looked up again.
import { expect, test } from "bun:test";
import { PickTokens, routeCall, type TreeRoute } from "../src/main/ui/tree-calls";

const READY = { state: "ready", computer: "Laptop", agent: "answered", place: "home/Laptop/MOSS/app", worktree: false, size: 10, free: 100, things: [{ id: "/Users/u/Downloads/chair.obj", name: "chair.obj", kind: "file", size: 9, by: "agent", where: "Downloads", why: "the model", ticked: true }] };
function page(part = "moss/canvas") {
  const sent: [string, unknown][] = [];
  const call = (method: string, params: unknown): Promise<any> => routeCall({
    caller: { windowId: 1, pluginId: part, capabilities: new Set(["sessions.work", "sessions.read"]) }, method, params, tokens: new PickTokens(), takeGesture: () => true, layer: async () => "layer", log: () => {}, refuse: (why: string) => new Error(why),
    request: async (m: string, p: unknown) => { sent.push([m, p]); return m === "session.moveStatus" ? READY : { ok: true }; },
  } as unknown as TreeRoute);
  return { call, sent };
}

test("the list by ids of its own; the choice goes to the engine by the paths it gave", async () => {
  const p = page();
  await p.call("session.move", { id: "agent_1", computer: "Laptop" });
  expect(p.sent).toEqual([["session.move", { id: "agent_1", computer: "Laptop", ask: true }]]);
  const got = await p.call("session.moveStatus", { id: "agent_1" });
  expect(JSON.stringify(got)).not.toContain("/Users");
  expect(got.things).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{24}$/), name: "chair.obj", kind: "file", size: 9, by: "agent", where: "Downloads", why: "the model", ticked: true }]);
  await p.call("session.moveGo", { id: "agent_1", take: [got.things[0].id] });
  expect(p.sent.at(-1)).toEqual(["session.moveGo", { id: "agent_1", take: ["/Users/u/Downloads/chair.obj"] }]);
  await expect(p.call("session.moveGo", { id: "agent_1", take: ["/Users/u/.ssh"] })).rejects.toThrow("The list has changed.");
  await expect(p.call("session.move", { id: "agent_1", computer: "Laptop", root: "x" })).rejects.toThrow("doesn't take root");
  await expect(page("acme-panel").call("session.move", { id: "agent_1", computer: "Laptop" })).rejects.toThrow("MOSS Code's own");
});
