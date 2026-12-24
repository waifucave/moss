// A side chat and a branch as a page calls them (src/main/ui/beside-calls.ts): the person's press, and a first question with it.
import { expect, test } from "bun:test";
import { PickTokens, routeCall, type TreeRoute } from "../src/main/ui/tree-calls";

function page(o: { part?: string; caps?: string[]; pressed?: boolean; unsent?: boolean } = {}) {
  const sent: [string, any][] = [];
  const call = (method: string, params: unknown): Promise<any> => routeCall({
    caller: { windowId: 1, pluginId: o.part ?? "moss/shell", capabilities: new Set(o.caps ?? ["sessions.work", "user.send"]) }, method, params, tokens: new PickTokens(), takeGesture: () => o.pressed !== false, layer: async () => "layer", log: () => {}, refuse: (why: string) => new Error(why),
    request: async (m: string, p: unknown) => { sent.push([m, p]); if (m === "session.send" && o.unsent) throw new Error("lost"); return m === "session.send" ? { seq: 0 } : { id: "agent_new" }; },
  } as unknown as TreeRoute);
  return { call, sent, words: (p: Promise<unknown>) => p.then(() => "done", (e: Error) => e.message) };
}

test("a side chat with its first question: made, then the person's words to it, never to the session", async () => {
  const p = page();
  expect(await p.call("session.sideChat", { id: "agent_1", question: "Why oak?" })).toEqual({ id: "agent_new" });
  expect(p.sent[0]).toEqual(["session.sideChat", { id: "agent_1" }]);
  expect(p.sent[1]).toMatchObject(["session.send", { id: "agent_new", message: { text: "Why oak?" } }]);
  expect(p.sent.length).toBe(2);
  expect(await page({ unsent: true }).call("session.sideChat", { id: "agent_1", question: "Why oak?" })).toEqual({ id: "agent_new", unsent: "The question didn't go. It is still here to send again." });
});

test("a branch names its answer and its folder", async () => {
  const p = page();
  await p.call("session.branch", { id: "agent_1", seq: 7, place: "worktree" });
  await p.call("session.branch", { id: "agent_1", place: "folder" });
  expect(p.sent).toEqual([["session.branch", { id: "agent_1", place: "worktree", seq: 7 }], ["session.branch", { id: "agent_1", place: "folder" }]]);
});

test("a message of a chat written anew: the new version is made, then the words go to it", async () => {
  const p = page();
  const params = { id: "agent_1", place: "folder", instead: 9, text: "And per day?" };
  expect(await p.call("session.branch", params)).toEqual({ id: "agent_new" });
  expect(p.sent[0]).toEqual(["session.branch", { id: "agent_1", place: "folder", instead: 9 }]);
  expect(p.sent[1]).toMatchObject(["session.send", { id: "agent_new", message: { text: "And per day?" } }]);
  expect(await page({ unsent: true }).call("session.branch", params)).toEqual({ id: "agent_new", unsent: "Your message didn't go. It is in the box to send again." });
  const said = (o: Parameters<typeof page>[0], more: object) => { const q = page(o); return q.words(q.call("session.branch", { ...params, ...more })); };
  expect(await said({}, { text: " " })).toBe("what does the message say now?");
  expect(await said({}, { place: "worktree" })).toBe("in place of which message?");
  expect(await said({ caps: ["sessions.work"] }, {})).toContain("user.send");
});

test("refused: another plugin's part, no press, a question without the right to send, and what isn't theirs", async () => {
  const said = (o: Parameters<typeof page>[0], method: string, params: unknown) => { const p = page(o); return p.words(p.call(method, params)); };
  expect(await said({ part: "acme-panel" }, "session.sideChat", { id: "agent_1" })).toContain("MOSS Code's own");
  expect(await said({ pressed: false }, "session.branch", { id: "agent_1", place: "folder" })).toContain("only right after the user's own");
  expect(await said({ caps: ["sessions.work"] }, "session.sideChat", { id: "agent_1", question: "Why?" })).toContain("user.send");
  expect(await said({}, "session.branch", { id: "agent_1", place: "elsewhere" })).toBe("in which folder?");
  expect(await said({}, "session.branch", { id: "agent_1", place: "folder", seq: -1 })).toBe("from which answer?");
  expect(await said({}, "session.sideChat", { id: "agent_1", level: "automatic" })).toContain("doesn't take level");
});
