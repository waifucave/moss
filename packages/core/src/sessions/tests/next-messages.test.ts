// What the person might write next (`sessions/next-messages.ts`): once an answer, only for one that stands there last, by the light model.
import { describe, expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-protocol";
import type { SessionRecord, SessionRecordBody } from "../../contracts/session-host";
import { asks, FRESH_MS, messagesOf, NEXT_MESSAGES_INSTRUCTION, NextMessages, SENT_CHARS, WRITTEN_CHARS } from "../next-messages";

const NOW = 10_000_000;
const user = (text: string): SessionRecordBody => ({ type: "input", input: { from: "user", text, device: "d", sentAt: 1, clientMessageId: text } as never, disposition: "started" as never });
const said = (text: string): SessionRecordBody => ({ type: "driver", event: { type: "agent_text", text } });
const ended = (reason = "end_turn"): SessionRecordBody => ({ type: "turn_ended", end: { reason: reason as never } });
const TURN = [user("Fix the cart"), said("Fixed. Shall I add a test, or push it?"), ended()];

function world(bodies: SessionRecordBody[], o: { view?: Partial<SessionView>; light?: boolean; age?: number; fails?: boolean; writes?: string } = {}) {
  const records = bodies.map((b, seq) => ({ ...b, seq, sessionId: "s", ts: NOW - (o.age ?? 1_000) })) as SessionRecord[];
  const asked: { model: string | undefined; instructions: string; content: string; max: number }[] = [];
  const view = { id: "s", kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, model: "anthropic/claude-opus-5-5", ...o.view } as SessionView;
  const next = new NextMessages({
    view: () => view, length: () => records.length, history: (_id, { afterSeq, limit }) => records.slice(afterSeq + 1, afterSeq + 1 + limit), now: () => NOW,
    modelOf: (v) => v.model,
    light: (model) => (o.light === false ? undefined : { write: async (instructions, content, max) => { asked.push({ model, instructions, content, max }); if (o.fails) throw new Error("no"); return o.writes ?? "CHOICE\n- Add a test\n2. Push it\nadd a test\n"; } }),
  });
  return { next, asked, view, push: (b: SessionRecordBody) => records.push({ ...b, seq: records.length, sessionId: "s", ts: NOW } as SessionRecord) };
}

describe("the messages suggested after an answer", () => {
  test("made once an answer, from the conversation and the answer; another answer makes others", async () => {
    const w = world(TURN);
    expect(await w.next.of("s")).toEqual(["Add a test", "Push it"]);
    expect(await w.next.of("s")).toEqual(["Add a test", "Push it"]);
    expect(w.asked).toEqual([{ model: "anthropic/claude-opus-5-5", instructions: NEXT_MESSAGES_INSTRUCTION, content: "LAST MESSAGE\nPERSON: Fix the cart\n\nANSWER\nAGENT: Fixed. Shall I add a test, or push it?\n\n(End. If the AGENT asks what the PERSON wanted, look under BEFORE for it. Now the one word, then what the PERSON sends next, if anything.)", max: WRITTEN_CHARS }]);
    for (const b of [user("Push it"), said("Pushed."), ended()]) w.push(b);
    await w.next.of("s");
    expect(w.asked).toHaveLength(2);
    expect(w.asked[1]!.content).toContain("Pushed.");
  });

  test("the conversation is sent short: its title, the first message, the latest with what each was answered, the last one and the answer", async () => {
    const talk = [user("Build a page that lists the birds I saw"), said("The page is there."), ended()];
    for (let i = 1; i <= 9; i++) talk.push(user(`Change ${i}`), ...Array.from({ length: 60 }, () => said("")), said(`Did change ${i}.`), ended());
    const w = world([...talk, user("Now what I asked first"), said("I don't know what you asked first. What is the task?"), ended()], { view: { title: "Bird list" } });
    await w.next.of("s");
    expect(w.asked[0]!.content).toBe(["BEFORE", "ABOUT: Bird list", "PERSON: Build a page that lists the birds I saw", "AGENT: The page is there.", "(more in between)",
      ...[4, 5, 6, 7, 8, 9].flatMap((i) => [`PERSON: Change ${i}`, `AGENT: Did change ${i}.`]), "", "LAST MESSAGE", "PERSON: Now what I asked first", "", "ANSWER", "AGENT: I don't know what you asked first. What is the task?", "", "(End. If the AGENT asks what the PERSON wanted, look under BEFORE for it. Now the one word, then what the PERSON sends next, if anything.)"].join("\n"));
  });

  test("a message stays known when its turn made more calls than are read at once", async () => {
    const w = world([user("Fix the cart"), ...Array.from({ length: 450 }, () => said("")), said("Fixed."), ended()]);
    await w.next.of("s");
    expect(w.asked[0]!.content).toBe("LAST MESSAGE\nPERSON: Fix the cart\n\nANSWER\nAGENT: Fixed.\n\n(End. If the AGENT asks what the PERSON wanted, look under BEFORE for it. Now the one word, then what the PERSON sends next, if anything.)");
  });

  test("however long it is, no more than a little is sent: the answer's start and end", async () => {
    const w = world([...Array.from({ length: 40 }, (_, i) => [user(`${i} ${"m".repeat(5_000)}`), said(`${"r".repeat(5_000)}`), ended()]).flat(), user("m".repeat(5_000)), said(`start ${"a".repeat(4_000)}middle${"a".repeat(4_000)} end`), ended()], { view: { title: "t".repeat(400) } });
    await w.next.of("s");
    const sent = w.asked[0]!.content;
    expect(sent.length).toBeLessThanOrEqual(SENT_CHARS);
    expect([sent.includes("AGENT: start"), sent.includes(`${"a".repeat(1_000)} end\n\n(End`), sent.includes("middle")]).toEqual([true, true, false]);
  });

  test("none where only the person can know, where nothing is left, and where the model doesn't say how it stands", async () => {
    for (const writes of ["NEEDS", "Done.", "**NEEDS**\nThe name is Alex", "DONE\nThanks!", "NEEDS: which name it is", "Add a test\nPush it", "OPEN", "OPEN\nDONE", ""]) expect([writes, await world(TURN, { writes }).next.of("s")]).toEqual([writes, []]);
  });

  test("an agent that has lost the earlier request is given it again, never its own question back", async () => {
    const LOST = [user("Add a map to the bird page"), said("I'll look at the page."), ended(), user("Now do what I asked first"), said("I don't know what you asked first. What is the task?"), ended()];
    const w = world(LOST, { writes: "LOST\nAdd a map to the bird page\nWhich task do you mean?\nCan you tell me the task again?" });
    expect(await w.next.of("s")).toEqual(["Add a map to the bird page"]);
    expect(w.asked[0]!.content).toContain("PERSON: Add a map to the bird page");
  });

  test("what the agent asks for isn't said back to it; a choice it offers may be, in its words", async () => {
    const CODE = [user("deploy it"), said("It stopped. Please give me the code from your phone, or run `deploy login` yourself."), ended()];
    expect(await world(CODE, { writes: "OPEN\nGive me the code or run `deploy login`" }).next.of("s")).toEqual([]);
    expect(await world([user("make it faster"), said("Two ways: compare by date, or by checksum. Which one?"), ended()], { writes: "CHOICE\nCompare by date" }).next.of("s")).toEqual(["Compare by date"]);
    expect(await world(TURN, { writes: "CHOICE\nPERSON: Add a test\n\nANSWER\nAGENT: Fixed." }).next.of("s")).toEqual(["Add a test"]);
  });

  test("their last message isn't suggested again; after an answer that asks nothing, a question may be theirs", async () => {
    expect(await world(TURN, { writes: "OPEN\nfix the cart\nFix the cart's test too" }).next.of("s")).toEqual(["Fix the cart's test too"]);
    expect(await world([user("Why is it slow?"), said("It reads the file twice."), ended()], { writes: "OPEN: Where does it read it twice?" }).next.of("s")).toEqual(["Where does it read it twice?"]);
  });

  test("nothing is asked of a model while the agent works or waits, after a stop, for an old answer, without words, for a bot, in a side chat, or with a message after it", async () => {
    const cases: ReturnType<typeof world>[] = [
      world(TURN, { view: { status: "prompting" } }), world(TURN, { view: { needsYou: { cards: 1, questions: 0 } } }), world(TURN, { view: { kind: "bot" } }), world(TURN, { view: { sideOf: "s_main" } }), world(TURN, { view: { archived: true } }),
      world(TURN, { age: FRESH_MS + 1 }), world([user("Fix"), said("Half"), ended("interrupted")]), world([user("Fix"), ended()]), world([...TURN, user("Wait")]), world([]),
    ];
    for (const w of cases) expect([await w.next.of("s"), w.asked]).toEqual([[], []]);
  });

  test("without a light model there are none; a failed try is not made again for the same answer", async () => {
    expect(await world(TURN, { light: false }).next.of("s")).toEqual([]);
    const w = world(TURN, { fails: true });
    expect([await w.next.of("s"), await w.next.of("s"), w.asked.length]).toEqual([[], [], 1]);
  });

  test("what was made is not shown once something came after the answer meanwhile", async () => {
    const w = world(TURN);
    const asked = w.next.of("s");
    w.push(user("Something else"));
    expect(await asked).toEqual([]);
  });
});

test("a name in marks at a line's end keeps them; a line in quotes loses them", () => {
  expect(messagesOf("OPEN\nRun `bun test`\n`bun test`\n“Push it”")).toEqual(["Run `bun test`", "bun test", "Push it"]);
});

test("a model's lines as messages: list marks, quotes and doubles gone, three at most, a sentence too long left out", () => {
  expect(messagesOf('OPEN\n1. "Run the tests"\n\n* Run the tests\n• Zeig mir die Änderungen\n- Undo it\n- One more')).toEqual(["Run the tests", "Zeig mir die Änderungen", "Undo it"]);
  expect(messagesOf(`**Choice**\n${"word ".repeat(30)}\n<b>\u202eok</b>`)).toEqual(["b ok /b"]);
  expect(messagesOf("")).toEqual([]);
});

test("an answer asks when one of its last lines does, choices under the question or not", () => {
  expect(asks("Done.\n\nWhich one?\n1. The list\n2. The map")).toBe(true);
  expect(asks("Soll ich es hochladen?**")).toBe(true);
  expect(asks("Why was it slow? It read the file twice.")).toBe(false);
  expect(asks("")).toBe(false);
});
