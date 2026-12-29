// A bot looks up its own conversation, and the small parts it is made of: ids, the words read out of a call as it is written, what a bot is told.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionRecord } from "../../../contracts/session-host";
import { ROUTINE_REPORT_FRAME } from "../../../runtime-sdk/turn-loop/input";
import { BOT_FILES, BOT_WORKING, BOT_WRITING, withBotReplies, withoutBotReplies } from "../../basic-replies";
import { removeTemps, tempDir } from "../../tests/fixtures";
import { recordsAsTheyStand } from "../host";
import { messageIdOf } from "../ledger";
import { momentOf } from "../tools";
import { BOT_SENDING, inOwnThread, ROUTINE_REPORT_OWN } from "../ways";
import { WordsOfCall } from "../writing";
import { LUNA, talk, until, type Talk } from "./scripted";

afterAll(removeTemps);
const DAY = 24 * 60 * 60_000;

/** One turn in which the bot sends `answer`, and what `ask` calls. */
async function turn(t: Talk, words: string, calls: (t: Talk) => Promise<void>): Promise<void> {
  const turns = t.ended(), seen = t.model.seen.length;
  await t.tell(words);
  await until("the bot to have it", () => t.model.seen.length > seen);
  await calls(t);
  t.model.ends();
  await t.turnOver(turns + 1);
}
const sends = (text: string) => async (t: Talk) => { await t.model.call("MessagePerson", { body: text }); };

describe("a bot looks up its conversation", () => {
  test("by words, by day, by who said it, and around a message; from before a compaction too, and only its own", async () => {
    const t = await talk();
    await turn(t, "My sister's birthday is in May, she loves peonies", sends("Noted, peonies in May."));
    const firstDay = t.clock.now();
    t.clock.advance(3 * DAY);
    await turn(t, "Which café had the good cake?", sends("Café Mirador, by the river."));
    t.side.host.recordCore(LUNA, { type: "compaction", phase: "ended", reason: "cache-cold" });
    t.clock.advance(3 * DAY);
    await turn(t, "what flowers for my sister?", async () => {
      const find = async (q: Record<string, unknown>) => (await t.model.call("SearchConversation", q)).text;
      const flowers = await find({ query: "peonies may" });
      expect(flowers.indexOf("Noted, peonies in May.")).toBeLessThan(flowers.indexOf("My sister's birthday"));
      expect(flowers).toContain("· the person\n");
      expect(await find({ query: "peonies", by: "me" })).not.toContain("My sister's birthday");
      // Without the accents, as people write.
      expect(await find({ query: "cafe" })).toContain("Café Mirador");
      const d = new Date(firstDay), day = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      expect(await find({ from: day, to: day })).not.toContain("Mirador");
      expect(await find({ from: day, to: day })).toContain("peonies");
      expect(await find({ query: "peonies zeppelin" })).toContain("No message has all those words");
      expect(await find({ query: "zeppelin" })).toBe("No message like that in this conversation.");
      const page = await find({ limit: 2, by: "person" });
      const last = /before: "(m\d+-\w{5})"/.exec(page)![1]!;
      expect(await find({ by: "person", before: last })).toContain("My sister's birthday");
      const mirador = /(m\d+-\w{5}) · [^\n]* · you[^\n]*\nCafé Mirador/.exec(await find({ query: "mirador" }))![1]!;
      const around = (await t.model.call("ReadConversation", { message: mirador, before: 1, after: 0 })).text;
      expect(around).toContain("Which café had the good cake?");
      expect(around).not.toContain("peonies");
      expect(around).toContain("[Earlier messages stand before these.]");
      expect((await t.model.call("ReadConversation", { message: "m9999-aaaaa" })).isError).toBe(true);
    });
    // A look changes nothing and stands in the log as any tool call.
    expect(t.side.host.history(LUNA).some((r) => r.type === "driver" && r.event.type === "tool_call" && r.event["name"] === "SearchConversation")).toBe(true);
    await t.close();
  });

  test("search refuses dates that would silently roll into another month", async () => {
    const t = await talk();
    await turn(t, "When was it?", async () => {
      for (const date of ["2027-02-29", "2026-04-31T12:00Z", "2026-13-01", "2026-01-00"]) {
        expect((await t.model.call("SearchConversation", { from: date, to: date })).isError).toBe(true);
      }
      expect((await t.model.call("SearchConversation", { from: "2028-02-29", to: "2028-02-29" })).isError).toBe(false);
    });
    await t.close();
  });

  test("a long message found after compaction says how much can be read without sending the bot in circles", async () => {
    const t = await talk();
    const text = "旅".repeat(19_999) + "🍵" + "春の旅行";
    await turn(t, text, sends("Noted."));
    t.side.host.recordCore(LUNA, { type: "compaction", phase: "ended", reason: "cache-cold" });
    await turn(t, "what did we plan?", async () => {
      const found = (await t.model.call("SearchConversation", { query: "春の旅行" })).text;
      const message = /m\d+-\w{5}/.exec(found)![0]!;
      const around = (await t.model.call("ReadConversation", { message, before: 0, after: 0 })).text;
      expect([found, around].some((s) => s.includes("shows the whole"))).toBe(false);
      expect(found.includes("ReadConversation")).toBe(true);
      expect(around.slice(-100)).toContain("20000");
      expect(around.slice(-100)).toContain(String(text.length));
      expect(around.includes("�")).toBe(false);
    });
    await t.close();
  });

  test("what was corrected is found by its new words, and what was taken back not at all", async () => {
    const t = await talk();
    await turn(t, "the train?", async () => {
      const id = /message (m\d+-\w{5})/.exec((await t.model.call("MessagePerson", { body: "At fourteen past nine." })).text)![1]!;
      const gone = /message (m\d+-\w{5})/.exec((await t.model.call("MessagePerson", { body: "Platform seven." })).text)![1]!;
      await t.model.call("EditMessage", { message: id, text: "At twenty to ten." });
      await t.model.call("EditMessage", { message: gone, takeBack: true });
      expect((await t.model.call("SearchConversation", { query: "fourteen" })).text).toBe("No message like that in this conversation.");
      expect((await t.model.call("SearchConversation", { query: "seven" })).text).toBe("No message like that in this conversation.");
      expect((await t.model.call("SearchConversation", { query: "twenty" })).text).toContain("corrected");
    });
    const kept = JSON.stringify(recordsAsTheyStand(t.side.host.history(LUNA).filter((r) => r.type === "input" || r.type === "driver" && r.event.type === "assistant_message"), t.side.host.standing(LUNA)));
    expect(kept).toContain("twenty to ten");
    expect(kept).not.toContain("fourteen");
    expect(kept).not.toContain("Platform seven");
    await t.close();
  });

  test("the bot learns whether its messages were seen, and what was written before a compaction keeps its id over a restart", async () => {
    const t = await talk();
    await turn(t, "hi", async () => {
      await t.model.call("MessagePerson", { body: "One." });
      t.clock.advance(1_000);
      expect((await t.model.call("MessagePerson", { body: "Two." })).text).toContain("not seen yet");
    });
    t.clock.advance(1_000);
    await turn(t, "ok", async () => { expect((await t.model.call("MessagePerson", { body: "Three." })).text).toMatch(/Your message before it \(m\d+-\w{5}\): seen/); });
    const ids = t.page().map((e) => e["message"]);
    await t.close();
    const next = await talk({ home: t.home, clock: t.clock });
    expect(next.page().map((e) => e["message"])).toEqual(ids);
    await next.close();
  });
});

describe("files", () => {
  test("go with the message, as they went before; one that isn't there is told", async () => {
    const files = tempDir("own-thread-files-");
    mkdirSync(files, { recursive: true });
    const report = join(files, "report.pdf");
    writeFileSync(report, "%PDF-1.4");
    const checks = { locateTree: () => undefined, treePathOf: () => undefined, refusal: () => undefined };
    const tree = { directory: { self: () => "Studio", list: () => [], get: () => undefined } as never, resolve: () => { throw new Error("unused"); }, names: () => ["Studio"] };
    const t = await talk({ deps: { tree, replyFiles: () => checks, recordReplyFiles: (id, f, caption, sent) => t.side.host.recordReplyFiles(id, f, caption, sent) } });
    await turn(t, "the report?", async () => {
      const r = await t.model.call("MessagePerson", { body: "Here it is.", files: [report, join(files, "gone.pdf")], files_title: "The report" });
      expect(r.isError).toBe(false);
      expect(r.text).toContain("Not shown to the person");
      expect(r.text).toContain("gone.pdf");
      const alone = await t.model.call("MessagePerson", { files: [report] });
      expect(alone.text).toMatch(/^Sent: message m/);
      expect((await t.model.call("MessagePerson", { files: [join(files, "gone.pdf")] })).isError).toBe(true);
      expect((await t.model.call("MessagePerson", { body: " " })).isError).toBe(true);
    });
    const events = t.page().filter((e) => e.type === "assistant_message" || e.type === "reply_files");
    expect(events.map((e) => e.type)).toEqual(["assistant_message", "reply_files", "reply_files"]);
    expect(events[1]).toMatchObject({ caption: "The report", of: events[0]!["message"], message: events[0]!["message"], files: [{ name: "report.pdf" }] });
    expect(events[2]!["of"]).toBeUndefined();
    expect(events[2]!["message"]).not.toBe(events[0]!["message"]);
    // Taken back, a message goes with its files.
    await t.side.host.changeSaid(LUNA, String(events[0]!["message"]), null);
    expect(t.page().filter((e) => e.type === "assistant_message" || e.type === "reply_files")).toHaveLength(1);
    await t.close();
  });
});

describe("the small parts", () => {
  test("the words of a message are read out of its call, however it is cut", () => {
    const text = "A \"quote\", a \\ back\\slash,\na line \u{1F35E}\u{1F44D}\u{1F3FD} and t\u00eb\u0301xt {\"text\":\"no\"}";
    const ascii = (v: string) => v.replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
    for (const json of [JSON.stringify({ reply_to: "m1-aaaaa", files: ["/a, \"text\": b", "text"], text, ends_turn: true }), JSON.stringify({ replyTo: "m1-aaaaa", body: text, attachmentIds: ["body", "\"body\": 1"] }), JSON.stringify({ text, more: { text: "inner" } }, null, 2), ascii(JSON.stringify({ text }))]) {
      for (const size of [1, 2, 3, 7, 1_000]) {
        const w = new WordsOfCall();
        let out = "";
        for (let i = 0; i < json.length; i += size) out += w.push(json.slice(i, i + size));
        expect(out).toBe(text);
      }
    }
  });
  test("an id is a record's place and time, the one it had where it was written", () => {
    const at = { seq: 12, ts: 1_781_270_000_000 };
    expect(messageIdOf(at)).toMatch(/^m12-[0-9a-z]{5}$/);
    expect(messageIdOf({ seq: 40, ts: 1_781_279_999_999, late: true, lateFrom: at } as unknown as SessionRecord)).toBe(messageIdOf(at));
    expect(messageIdOf({ ...at, ts: at.ts + 1 })).not.toBe(messageIdOf(at));
  });
  test("a day is that whole day by this environment's clock", () => {
    const d = new Date(2026, 11, 20);
    expect(momentOf("2026-12-20", false)).toBe(d.getTime());
    expect(momentOf("2026-12-20", true)).toBe(new Date(2026, 11, 21).getTime() - 1);
    expect(momentOf("soon", false)).toBeUndefined();
  });
  test("what a bot is told: how it writes stays last and word for word, and the way before is the local model's still", () => {
    for (const forms of [true, false]) {
      const before = withBotReplies("You are Luna.", forms), now = inOwnThread(before);
      expect(now.startsWith("You are Luna.\n\n")).toBe(true);
      expect(now.endsWith(BOT_WRITING)).toBe(true);
      expect(now).toContain(BOT_SENDING);
      expect(now).not.toContain(BOT_FILES);
      expect(withoutBotReplies(before)).toBe("You are Luna.");
    }
    expect(inOwnThread("A plugin's own words.")).toBe(`A plugin's own words.\n\n${BOT_SENDING}`);
    // How it works is one text for both.
    for (const forms of [true, false]) expect(inOwnThread(withBotReplies("You are Luna.", forms))).toContain(BOT_WORKING);
    expect(ROUTINE_REPORT_OWN).not.toBe(ROUTINE_REPORT_FRAME);
    expect(ROUTINE_REPORT_OWN).toContain("end your turn without a message instead");
  });
});
