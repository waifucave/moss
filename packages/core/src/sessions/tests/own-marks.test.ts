// What the person set of one coding session on this environment: read later, keep awake, plugins turned off (`setOwn`).
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionView } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost, PINS_MAX } from "../durable-host";
import type { SessionDriver, TurnControl } from "../../contracts/session-host";
import { markUnread } from "../unread";

let home: string | undefined;
afterEach(() => { if (home !== undefined) rmSync(home, { recursive: true, force: true }); home = undefined; });

test("the marks of a session show in its view, last a restart, and go again; a bot's conversation takes none", async () => {
  home = mkdtempSync(join(tmpdir(), "moss-marks-"));
  const open = () => new DurableSessionHost({ home: home!, clock: new FakeClock(), computer: "Studio" } as never);
  let host = open();
  host.open({ id: "s_code", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
  host.open({ id: "s_bot", kind: "bot", bot: "pip", computer: "Studio" }, new FakeSessionDriver());
  await flush();
  const seen: SessionView[] = [];
  host.watch((v) => { seen.push(v); });
  host.organize("s_code", { unread: true });
  host.setOwn("s_code", { awake: true });
  host.setOwn("s_code", { plugin: { id: "weather", on: false } });
  host.setOwn("s_code", { awake: true }); // as it is: nothing is told
  expect(seen).toHaveLength(3);
  host = open();
  expect([host.get("s_code"), host.pluginsOff("s_code")]).toEqual([expect.objectContaining({ unread: true, awake: true }), ["weather"]]);
  host.setOwn("s_code", { unread: false });
  host.setOwn("s_code", { awake: false, plugin: { id: "weather", on: true } });
  const v = host.get("s_code")!;
  expect([v.unread, v.awake, host.pluginsOff("s_code")]).toEqual([undefined, undefined, []]);
  expect(() => host.setOwn("s_bot", { awake: true })).toThrow("Choose a coding session");
});

test("what the person said no to, and the proposal that waits for them, are the session's over a restart; a branch has the no's alone", () => {
  home = mkdtempSync(join(tmpdir(), "moss-marks-"));
  const open = () => new DurableSessionHost({ home: home!, clock: new FakeClock(), computer: "Studio" } as never);
  let host = open();
  host.open({ id: "s_code", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
  for (const key of ["a", "b", "a"]) host.refuseSuggestion("s_code", key);
  host.setSuggestion("s_code", { key: "c", plugin: "mcp-c" });
  host = open();
  expect([host.refusedSuggestions("s_code"), host.suggestion("s_code"), host.suggestedBy("mcp-c")]).toEqual([["b", "a"], { key: "c", plugin: "mcp-c" }, ["s_code"]]);
  host.duplicate("s_code", "s_branch", "Branch", { upTo: 0 });
  expect([host.refusedSuggestions("s_branch"), host.suggestedBy("mcp-c")]).toEqual([["b", "a"], ["s_code"]]);
  host.setSuggestion("s_code", undefined);
  expect(open().suggestedBy("mcp-c")).toEqual([]);
});

test("a session is unread once its turn ended, and read again when the person writes in it; a member another session started never is", async () => {
  home = mkdtempSync(join(tmpdir(), "moss-marks-"));
  const host = new DurableSessionHost({ home, clock: new FakeClock(), computer: "Studio" } as never);
  const stop = markUnread(host);
  const seen: boolean[] = [];
  host.watch((v) => { if (v.id === "s_code" && (v.unread === true) !== (seen.at(-1) ?? false)) seen.push(v.unread === true); });
  const driver = () => ({ canFold: false, turn: async () => ({ reason: "end_turn", text: "done" }), interrupt: async () => undefined, release: async () => undefined }) as never;
  host.open({ id: "s_code", kind: "coding", computer: "Studio" }, driver());
  host.open({ id: "s_member", kind: "coding", computer: "Studio", startedBy: { kind: "session", session: "s_code" } } as never, driver());
  const say = async (id: string, m: string) => { await host.sendUser(id, { text: "go", device: "d", clientMessageId: m, sentAt: 1 }); for (let i = 0; i < 50 && host.get(id)?.status !== "idle"; i++) await Bun.sleep(5); await host.settled(id); };
  await say("s_code", "m1"); await say("s_code", "m2");
  expect([seen, host.get("s_code")?.unread]).toEqual([[true, false, true], true]);
  await say("s_member", "m3");
  expect(host.get("s_member")?.unread).toBeUndefined();
  stop();
});

test("answers are pinned in their order with their first line; not a question, nothing past the bound, nothing in a side chat; a branch keeps those up to its last answer", async () => {
  home = mkdtempSync(join(tmpdir(), "moss-marks-"));
  const host = new DurableSessionHost({ home, clock: new FakeClock(), computer: "Studio" } as never);
  const driver = new FakeSessionDriver();
  host.open({ id: "s_code", kind: "coding", computer: "Studio" }, driver);
  await host.sendUser("s_code", { text: "go", device: "d", clientMessageId: "m", sentAt: 1 });
  for (let i = 0; i <= PINS_MAX; i++) driver.emit({ type: "assistant_message", text: `\n## **Answer** ${i}\nmore` });
  const answers = host.history("s_code").filter((r) => r.type === "driver" && r.event.type === "assistant_message").map((r) => r.seq);
  for (const seq of answers.slice(0, PINS_MAX).reverse()) host.pin("s_code", seq, true);
  expect(host.pins("s_code").map((p) => p.seq)).toEqual(answers.slice(0, PINS_MAX).reverse());
  expect(host.pins("s_code").at(-1)).toMatchObject({ text: "Answer 0" });
  expect(() => host.pin("s_code", answers.at(-1)!, true)).toThrow(`This session has ${PINS_MAX} pinned answers already. Take one off first.`);
  host.pin("s_code", answers[1]!, false);
  expect(() => host.pin("s_code", 0, true)).toThrow("Only an answer of this session can be pinned.");
  expect(() => host.pin("s_code", 1_000_000, true)).toThrow("Only an answer");
  host.pin("s_code", answers.at(-1)!, true);
  host.duplicate("s_code", "s_branch", "Branch", { upTo: answers[3]! + 1 });
  expect(host.pins("s_branch").map((p) => p.seq)).toEqual([answers[3]!, answers[2]!, answers[0]!]);
  host.duplicate("s_code", "s_side", undefined, { side: true });
  expect(host.get("s_side")!.pins).toBeUndefined();
  expect(() => host.pin("s_side", 0, true)).toThrow("A side chat has no pins.");
  for (const seq of host.pins("s_branch").map((p) => p.seq)) host.pin("s_branch", seq, false);
  expect([host.get("s_branch")!.pins, typeof host.get("s_code")!.pins]).toEqual([undefined, "number"]);
});

test("a running turn's view says how many tokens its model has written, and a finished one nothing", async () => {
  home = mkdtempSync(join(tmpdir(), "moss-marks-"));
  const host = new DurableSessionHost({ home, clock: new FakeClock(), computer: "Studio" } as never);
  const seen: (number | undefined)[] = [];
  host.watch((v) => { if (v.turnTokens !== seen.at(-1)) seen.push(v.turnTokens); });
  const driver: SessionDriver = {
    canFold: false,
    turn: async (_input: unknown, ctl: TurnControl) => { for (const n of [0, 40, 40, 75]) ctl.written?.(n); return { reason: "end_turn", text: "done" }; },
    interrupt: async () => undefined, release: async () => undefined,
  } as never;
  host.open({ id: "s_code", kind: "coding", computer: "Studio" }, driver);
  await host.sendUser("s_code", { text: "go", device: "d", clientMessageId: "m1", sentAt: 1 });
  for (let i = 0; i < 50 && host.get("s_code")?.status !== "idle"; i++) await Bun.sleep(5);
  expect([seen, host.get("s_code")?.turnTokens]).toEqual([[40, 75, undefined], undefined]);
  expect(JSON.stringify(host.history("s_code"))).not.toContain("75");
});

test("how far the person has read a session is kept: never back, never past its end, up to their own words when they write; a copy of it begins unopened", async () => {
  home = mkdtempSync(join(tmpdir(), "moss-marks-"));
  const open = () => new DurableSessionHost({ home: home!, clock: new FakeClock(), computer: "Studio" } as never);
  let host = open();
  const driver = new FakeSessionDriver();
  host.open({ id: "s_code", kind: "coding", computer: "Studio" }, driver);
  expect(host.get("s_code")!.seen).toBeUndefined();
  const { seq } = await host.sendUser("s_code", { text: "go", device: "d", clientMessageId: "m", sentAt: 1 });
  expect(host.get("s_code")!.seen).toBe(seq);
  for (const text of ["one", "two", "three"]) driver.emit({ type: "assistant_message", text });
  const end = host.history("s_code").at(-1)!.seq;
  const at = (seen: number) => { host.setOwn("s_code", { seen }); return host.get("s_code")!.seen; };
  expect([at(end - 1), at(seq), at(end + 100)]).toEqual([end - 1, end - 1, end]);
  host.duplicate("s_code", "s_branch", "Branch", { upTo: end });
  expect(host.get("s_branch")!.seen).toBeUndefined();
  host = open();
  expect(host.get("s_code")!.seen).toBe(end);
});
