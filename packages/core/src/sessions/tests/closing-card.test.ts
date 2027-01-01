// The card an agent leaves as it ends its turn (../closing-card.ts): what it may hold, when it shows, and the four ways it goes.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionView } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { readClosing } from "../closing-card";
import { DurableSessionHost } from "../durable-host";
import { projectRecords } from "../wire";

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const ID = "s_code";
const CARD = { recap: "The three rows are in. The page is not published.", ask: "Publish the page?", actions: ["Publish it", "Show me first"] };
const words = (text: string) => ({ text, device: "phone0000000000000", sentAt: 1, clientMessageId: `m-${text}` });

async function world() {
  const home = mkdtempSync(join(tmpdir(), "moss-closing-"));
  homes.push(home);
  const host = new DurableSessionHost({ home, clock: new FakeClock() }), driver = new FakeSessionDriver();
  host.open({ id: ID, kind: "coding", computer: "Studio", backend: "fake" }, driver);
  const turn = async (text: string, card?: Parameters<typeof host.leaveClosing>[1], end?: Parameters<typeof driver.end>[0]) => {
    await host.sendUser(ID, words(text));
    await flush();
    const left = card === undefined ? undefined : host.leaveClosing(ID, card);
    driver.emit({ type: "agent_text", text: "All three are in. Publish the page?" });
    driver.end(end);
    await flush();
    return left;
  };
  return { home, host, driver, turn, again: () => new DurableSessionHost({ home, clock: new FakeClock() }).get(ID), open: () => host.get(ID)?.closing, asks: () => host.get(ID)?.needsYou?.questions };
}

test("a recap alone, a question, and a question with up to four answers are taken, each on one line", () => {
  expect(readClosing({ recap: "  Done.\nAll rows pass. " })).toEqual({ recap: "Done. All rows pass." });
  expect(readClosing({ recap: "Done.", ask: "Go on?" })).toEqual({ recap: "Done.", ask: "Go on?" });
  expect(readClosing(CARD)).toEqual(CARD);
  expect(readClosing({ ...CARD, actions: [] })).toEqual({ recap: CARD.recap, ask: CARD.ask });
  // What never shows isn't sent in the person's name.
  expect(readClosing({ ...CARD, actions: ["Pub\u200Blish\u2028it"] })).toEqual({ ...CARD, actions: ["Pub lish it"] });
});

test("no recap, answers with no question, a fifth one, a long one, two alike and an empty one are refused, each with why", () => {
  const why = (raw: unknown) => { const r = readClosing(raw); return "refused" in r ? r.refused : undefined; };
  for (const raw of [undefined, {}, { recap: " " }, { recap: "x".repeat(601) }, { recap: 3 }]) expect(why(raw)).toContain("`recap`");
  expect(why({ recap: "Done.", actions: ["Yes"] })).toContain("give the question in `ask`");
  expect(why({ ...CARD, ask: "x".repeat(241) })).toContain("`ask`");
  for (const actions of [["1", "2", "3", "4", "5"], ["x".repeat(41)], ["Yes", ""], "Yes"]) expect(why({ ...CARD, actions })).toContain("`actions` are at most 4");
  expect(why({ ...CARD, actions: ["Yes", "Yes "] })).toContain("the same");
});

test("it shows once the turn has ended, counts as one question, and is there after a restart; the conversation has only the closing words", async () => {
  const w = await world();
  await w.host.sendUser(ID, words("Add the rows"));
  await flush();
  expect(w.host.leaveClosing(ID, CARD)).toBe(true);
  // A second one in the same turn isn't taken.
  expect(w.host.leaveClosing(ID, { recap: "Again." })).toBe(false);
  expect([w.open(), w.asks()]).toEqual([undefined, 0]);
  const seen: SessionView[] = [];
  w.host.watch((v) => seen.push(v));
  w.driver.emit({ type: "agent_text", text: "All three are in. Publish the page?" });
  w.driver.end();
  await flush();
  expect(w.open()).toMatchObject(CARD);
  expect(w.asks()).toBe(1);
  expect(seen.at(-1)?.closing).toEqual(w.open());
  expect(SessionView.parse(w.host.get(ID)).closing).toEqual(w.open());
  expect(w.again()?.closing).toEqual(w.open());
  expect(w.again()?.needsYou).toEqual({ cards: 0, questions: 1 });
  expect(w.host.openQuestions(ID)).toEqual([]);
  expect(projectRecords(w.host.history(ID), { kind: "coding" }).map((e) => e.type)).toEqual(["user_message", "turn_started", "assistant_message", "turn_completed"]);
});

test("without a question it is the recap alone, and nothing waits for the person", async () => {
  const w = await world();
  await w.turn("Tidy up", { recap: "It is tidy." });
  expect([w.open()?.recap, w.asks()]).toEqual(["It is tidy.", 0]);
});

test("it goes when the person writes, and a press is their message: also while it waits behind a turn", async () => {
  const w = await world();
  await w.turn("Add the rows", CARD);
  await w.host.sendUser(ID, words("Publish it"));
  expect([w.open(), w.asks()]).toEqual([undefined, 0]);
  await flush();
  w.host.leaveClosing(ID, CARD);
  // Written before that turn is over: the question is answered already.
  await w.host.sendUser(ID, words("And the footer"));
  w.driver.end();
  await flush();
  expect([w.open(), w.again()?.closing]).toEqual([undefined, undefined]);
});

test("it goes when it is put away, by its own id alone, and its question is not brought up again as a reminder", async () => {
  const w = await world();
  await w.turn("Add the rows", CARD);
  const seq = w.host.history(ID).find((r) => r.type === "driver" && r.event.type === "agent_text")!.seq, reminder = { seq, start: 18, end: 35 };
  w.host.rememberInput(ID, reminder);
  expect(w.host.get(ID)?.inputQuestion).toBeUndefined();
  w.host.putAwayClosing(ID, "another");
  expect(w.open()).toMatchObject(CARD);
  const { id } = w.open()!;
  w.host.putAwayClosing(ID, id);
  w.host.putAwayClosing(ID, id);
  w.host.rememberInput(ID, reminder);
  expect([w.open(), w.asks(), w.host.get(ID)?.inputQuestion, w.again()?.closing]).toEqual([undefined, 0, undefined, undefined]);
  expect(w.host.history(ID).filter((r) => r.type === "driver" && r.event.type === "closing_card_away").length).toBe(1);
});

test("it goes when a new turn begins, whoever began it", async () => {
  const w = await world();
  await w.turn("Add the rows", CARD);
  await w.host.deliver(ID, { from: "session", session: "s_other", text: "The build is green." });
  await flush();
  expect([w.open(), w.asks()]).toEqual([undefined, 0]);
  w.driver.end();
  await flush();
  expect([w.open(), w.again()?.closing]).toEqual([undefined, undefined]);
});

test("a turn that failed or was stopped leaves none, and nor does a session that has ended", async () => {
  for (const reason of ["failed", "interrupted"] as const) {
    const w = await world();
    await w.turn("Add the rows", CARD, { reason });
    expect([reason, w.open(), w.asks()]).toEqual([reason, undefined, 0]);
  }
  const w = await world();
  await w.turn("Add the rows", CARD);
  await w.host.stop(ID, "the person ended it");
  expect([w.open(), w.asks()]).toEqual([undefined, 0]);
});
