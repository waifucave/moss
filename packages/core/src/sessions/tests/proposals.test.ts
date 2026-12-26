// A session an agent proposes: a record in the conversation it was made in, decided once by the person, and there after a restart.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { SessionStart } from "../../agents/bridge/sessions";
import { DurableSessionHost } from "../durable-host";
import { proposalMethods, SessionProposals } from "../proposals";
import { projectRecords } from "../wire";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const APP: Caller = { kind: "user", client: "app" };
const PHONE = (device: string): Caller => ({ kind: "user", client: "ios", device });
const START = { backend: "moss-code", computer: "Studio", root: "home/Studio/shop", model: "opus", worktree: {}, title: "Tests" };

function world(home = mkdtempSync(join(tmpdir(), "moss-proposals-"))) {
  temps.push(home);
  const host = new DurableSessionHost({ home, clock: new FakeClock(), warn: () => {} });
  if (host.get("s_one") === undefined) host.open({ id: "s_one", kind: "coding", computer: "Studio", backend: "moss-code", root: "home/Studio/shop" }, new FakeSessionDriver());
  const started: [SessionStart, string][] = [];
  const box: { hold?: Promise<void>; fails?: string } = {};
  const proposals = new SessionProposals({ host: () => host, start: async (p, task) => { started.push([p, task]); await box.hold; if (box.fails !== undefined) throw new Error(box.fails); return { session: `s_new${started.length}` }; } });
  const methods = proposalMethods(proposals, (device) => device === "paired");
  const press = (start: boolean, caller: Caller = APP, proposal = proposals.of("s_one").at(-1)!.proposal) => methods["session.answerProposal"]!({ id: "s_one", proposal, start }, { caller });
  const shown = () => projectRecords(host.history("s_one"), { kind: "coding" } as never).filter((e) => (e as { type: string }).type === "session_proposal") as unknown as Record<string, unknown>[];
  return { home, host, started, box, proposals, press, shown };
}

test("proposed, it stands in the conversation with the whole task; Start starts it once, whoever presses, and the record says which session it became", async () => {
  const w = world();
  await flush();
  expect(w.proposals.propose("s_one", START, "Write the tests.")).toBeUndefined();
  expect(w.shown()).toMatchObject([{ state: "open", title: "Tests", task: "Write the tests.", backend: "moss-code", root: "home/Studio/shop", model: "opus", worktree: true }]);
  expect(w.started).toEqual([]);
  let go = () => {};
  w.box.hold = new Promise<void>((r) => { go = r; });
  const presses = [w.press(true), w.press(true, PHONE("paired"))];
  go();
  expect(await Promise.all(presses)).toEqual([{ session: "s_new1" }, { session: "s_new1" }]);
  expect(await w.press(true)).toEqual({ session: "s_new1" });
  expect(await w.press(false)).toEqual({ session: "s_new1" });
  expect(w.started).toEqual([[START, "Write the tests."]]);
  expect(w.shown().map((e) => [e.state, e.session])).toEqual([["open", undefined], ["started", "s_new1"]]);
  expect(w.proposals.of("s_one")).toMatchObject([{ state: "started", session: "s_new1", task: "Write the tests." }]);
});

test("set aside, nothing starts; one is open at a time; both are so after a restart", async () => {
  const w = world();
  w.proposals.propose("s_one", START, "Write the tests.");
  expect(w.proposals.propose("s_one", { ...START, title: "Docs" }, "Write the docs.")).toEqual({ refused: expect.stringContaining("hasn't decided") });
  expect(await w.press(false)).toEqual({});
  expect(await w.press(true)).toEqual({});
  expect(w.started).toEqual([]);
  expect(w.proposals.propose("s_one", { ...START, title: "Docs" }, "Write the docs.")).toBeUndefined();
  await w.host.close();
  const again = world(w.home);
  expect(again.proposals.of("s_one").map((p) => [p.title, p.state])).toEqual([["Tests", "dismissed"], ["Docs", "open"]]);
  expect(await again.press(true)).toEqual({ session: "s_new1" });
});

test("a start that fails leaves it open, to be pressed again; a phone that isn't paired any more starts none; one that isn't there is said", async () => {
  const w = world();
  w.proposals.propose("s_one", START, "Write the tests.");
  w.box.fails = "The folder isn't there.";
  await expect(w.press(true)).rejects.toThrow("The folder isn't there.");
  delete w.box.fails;
  await expect(w.press(true, PHONE("removed"))).rejects.toThrow("paired");
  await expect(w.press(true, { kind: "session", sessionId: "s_one", sessionKind: "coding" })).rejects.toThrow("only the person");
  await expect(w.press(true, APP, "p_gone")).rejects.toThrow("isn't proposed here");
  expect(await w.press(true)).toEqual({ session: "s_new2" });
});

test("one that is to know the conversation is started with the one it was proposed in; the others with none", async () => {
  const w = world();
  await flush();
  w.proposals.propose("s_one", { ...START, copyOf: "s_one" }, "Carry it through.");
  expect(w.shown()).toMatchObject([{ state: "open", conversation: true }]);
  await w.press(true);
  w.proposals.propose("s_one", START, "Write the tests.");
  await w.press(true);
  expect(w.started.map(([p]) => p.copyOf)).toEqual(["s_one", undefined]);
});
