// A routine that waits for a Slack message, against a Slack of the test's own: made-up people, channels and answers, in the forms its server's answers were
// seen in and in others. Nothing is asked of Slack.
import { describe, expect, test } from "bun:test";
import type { OwnToolAnswer } from "@waifucave/moss-plugin-sdk";
import { HOUR, MINUTE, watchWorld } from "@waifucave/moss-plugin-sdk/message-watch/testing";
import { channelPage, namedIn, oneWriter } from "../src/answer";
import { slackSource } from "../src/source";
import manifest from "../moss.json";

const ANNA = "U0ANNA00001", BEN = "U0BEN000002", ME = "U0MYSELF003", CHANNEL = "C0GENERAL01";
const NAMES: Record<string, string> = { [ANNA]: "Anna Example", [BEN]: "Ben Sample", [ME]: "Me Myself" };
/** Who and what is in this Slack, for its searches by name or id. */
const PEOPLE = [{ id: ANNA, name: "Anna Example" }, { id: "U0ANNA00009", name: "Anna Sample" }, { id: BEN, name: "Ben Sample" }, { id: ME, name: "Me Myself" }], CHANNELS = [{ id: CHANNEL, name: "general" }, { id: "C0GENERAL02", name: "general-chatter" }];
const listed = (what: string, id: string, all: { id: string; name: string }[]): string => (all.length === 0 ? `# Search Results\n\nNo ${what} found.` : `# Search Results\n\n## ${what} (${all.length} results)\n${all.map((x, i) => `### Result ${i + 1} of ${all.length}\nName: ${x.name}\n${id}: ${x.id}\n`).join("\n")}`);
type Said = { ts: string; user: string; text: string };

const asText = (list: Said[], cursor?: string, head = "Channel: #general (C0GENERAL01)"): string => JSON.stringify({
  messages: `${head}\n\n${list.map((m) => `=== Message from ${NAMES[m.user]} <${m.user.toLowerCase()}@example.com> (${m.user}) at 2026-12-20 10:00:00 CET === \nMessage TS: ${m.ts}\n${m.text}\n`).join("\n")}`,
  pagination_info: cursor === undefined ? "End of results - No more pages available.\n" : `For the next page of results use cursor \`${cursor}\`\n`,
});

/** One conversation, read as Slack's tool reads it: after `oldest`, the newest first. */
function slack(o: { knowsMe?: boolean; searches?: boolean } = {}) {
  const said: Said[] = [], state = { answer: undefined as OwnToolAnswer | undefined };
  const w = watchWorld(slackSource, (tool, input) => {
    if (state.answer !== undefined) return state.answer;
    const q = String(input["query"]).toLowerCase(), hits = <T extends { id: string; name: string }>(all: T[]): T[] => all.filter((x) => x.id.toLowerCase() === q || x.name.toLowerCase().includes(q));
    if (o.searches === false && /users|channels/.test(tool)) return { ok: true, text: "{}" };
    if (tool === "slack_search_users") return { ok: true, text: JSON.stringify({ results: listed("users", "User ID", hits(PEOPLE)) }) };
    if (tool === "slack_search_channels") return { ok: true, text: JSON.stringify({ results: listed("channels", "Channel ID", hits(CHANNELS)) }) };
    if (tool.startsWith("slack_search")) return { ok: true, text: JSON.stringify({ results: o.knowsMe === false ? "# Search Results for: from:me\n\nNo messages found." : `# Search Results for: from:me\n\n## Messages (1 results)\n### Result 1 of 1\nChannel: #general (ID: ${CHANNEL})\nFrom: Me Myself (ID: ${ME})\nTime: 2026-12-01 10:00:00 CET\nMessage_ts: 1796000000.000100\nText:\nhello` }) };
    const all = said.filter((m) => Number(m.ts) > Number(input["oldest"] ?? 0)).reverse(), size = Number(input["limit"]), from = Number(input["cursor"] ?? 0);
    return { ok: true, text: asText(all.slice(from, from + size), from + size < all.length ? String(from + size).padStart(4, "0") : undefined) };
  });
  let n = 0;
  const say = (user: string, text: string): string => { const ts = `${Math.floor(w.now() / 1000)}.${String(++n).padStart(6, "0")}`; said.push({ ts, user, text }); return ts; };
  return { ...w, get watch() { return w.watch; }, say, state };
}

describe("a routine that waits for a Slack message", () => {
  test("nothing old starts it; new messages of one look start one run with all of them, the earliest first", async () => {
    const s = slack();
    s.say(ANNA, "from before");
    expect((await s.watch.check({ in: CHANNEL })).summary).toBe("When a message comes in #general in Slack, looked at every 2 minutes");
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(40 * MINUTE);
    expect(s.runs).toEqual([]);
    s.say(ANNA, "the parcel is here");
    s.say(BEN, "thanks!");
    await s.pass(2 * MINUTE);
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]!.text).toStartWith("2 new messages, the earliest first, in Slack.");
    expect(s.runs[0]!.came).toEqual({ messages: 2, in: "Slack, #general" });
    expect(s.runs[0]!.text.indexOf("the parcel is here")).toBeLessThan(s.runs[0]!.text.indexOf("thanks!"));
    expect(s.runs[0]!.text).toContain(`Anna Example (${ANNA})`);
    expect(s.runs[0]!.text).not.toContain("from before");
    await s.pass(HOUR);
    expect(s.runs).toHaveLength(1);
    // While nothing is new, one short read each time and no search.
    expect(s.asked.slice(-5).every((a) => a.tool === "slack_read_channel" && a.input["oldest"] !== undefined)).toBe(true);
  });

  test("what the signed-in person wrote themself never starts it, sent by an app for them or not; what an app sent for another does", async () => {
    const s = slack();
    await s.watch.check({ in: CHANNEL });
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(MINUTE);
    s.say(ME, "I wrote this");
    s.say(ME, "my bot wrote this\n*Sent using* <@U0APP000009|MOSS>");
    await s.pass(HOUR);
    expect(s.runs).toEqual([]);
    expect(s.looks("slack_search_public")).toHaveLength(1);
    s.say(BEN, "Ben's app wrote this\n*Sent using* <@U0APP000009|Other>");
    await s.pass(15 * MINUTE);
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]!.text).toContain("Ben's app wrote this");
  });

  test("where Slack doesn't say who is signed in, a channel needs `from`; with it only that one's messages count", async () => {
    const s = slack({ knowsMe: false });
    await expect(s.watch.check({ in: CHANNEL })).rejects.toThrow("Name the one person to wait for in `from`");
    const { fields } = await s.watch.check({ in: CHANNEL, from: "anna example" });
    s.watch.arm("r_1", fields!);
    await s.pass(MINUTE);
    s.say(BEN, "not this one");
    s.say(ANNA, "this one");
    await s.pass(DAY());
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]!.text).toContain("this one");
    expect(s.runs[0]!.text).not.toContain("not this one");
  });
  const DAY = () => 20 * HOUR;

  test("Slack is searched only while a routine is made or changed: never by a look, after a restart or a new sign-in", async () => {
    const s = slack();
    await s.watch.check({ in: CHANNEL });
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(3 * 24 * HOUR);
    s.start();
    s.watch.arm("r_1", { in: CHANNEL });
    s.state.answer = { ok: false, why: "sign-in", says: "the person isn't signed in to Slack in MOSS, or their sign-in has ended" };
    await s.pass(HOUR);
    s.state.answer = undefined;
    await s.pass(HOUR);
    s.runs.length = 0;
    // Somebody else may be signed in now: what an app sent doesn't count until the trigger is set again.
    s.say(BEN, "sent for Ben\n*Sent using* <@U0APP000009|MOSS>");
    s.start();
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(24 * HOUR);
    expect(s.runs).toEqual([]);
    expect(s.asked.filter((a) => a.tool.startsWith("slack_search"))).toHaveLength(1);
    await s.watch.check({ in: CHANNEL });
    expect(s.asked.filter((a) => a.tool.startsWith("slack_search"))).toHaveLength(2);
    s.say(BEN, "sent for Ben once more\n*Sent using* <@U0APP000009|MOSS>");
    await s.pass(HOUR);
    expect(s.runs).toHaveLength(1);
  });

  test("a channel whose routine came here without being made here is not read: it says once to name somebody", async () => {
    const s = slack();
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(24 * HOUR);
    expect(s.asked).toEqual([]);
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]!.text).toContain("Name the one person to wait for in `from`, or give the routine its trigger again");
  });

  test("one person's direct messages: named by them, and only what they write counts", async () => {
    const s = slack();
    s.say(ANNA, "before");
    expect((await s.watch.check({ in: `<@${ANNA}>` })).summary).toBe("When Anna Example writes to you in Slack, looked at every 2 minutes");
    s.watch.arm("r_1", { in: ANNA, words: "parcel" });
    await s.pass(MINUTE);
    s.say(ME, "where is the parcel?");
    s.say(ANNA, "good morning");
    s.say(ANNA, "The PARCEL came");
    await s.pass(15 * MINUTE);
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]!.text).toStartWith("A new message in Slack.");
    expect(s.runs[0]!.text).toContain("The PARCEL came");
    expect(s.runs[0]!.text).not.toContain("good morning");
    await expect(s.watch.check({ in: ME })).rejects.toThrow("the signed-in person themself");
  });

  test("a person or words everywhere is refused with what can be watched instead", async () => {
    const s = slack();
    for (const fields of [{}, { words: "parcel" }, { in: "https://example.com/archives/C0GENERAL01" }]) {
      await expect(s.watch.check(fields)).rejects.toThrow("Slack only lets MOSS watch one channel, or one person's direct messages");
    }
    expect(s.asked).toEqual([]);
    const { says } = await s.watch.check({ in: `https://example.slack.com/archives/${CHANNEL}/p1796000000000100` });
    // Without the key for it: this one place, and what would let it be more.
    expect(says).toContain("It doesn't see other channels or conversations");
    expect(says).toContain("With one more key Slack tells it at once, and anywhere");
    await expect(s.watch.check({ in: CHANNEL, every: "30s" })).rejects.toThrow("`every` is how often to look, such as 2m");
  });

  test("a name is looked up while the routine is made, and kept beside its id: the calls take the id, the lists the name", async () => {
    const s = slack();
    for (const typed of ["Anna Example", "@anna example", "U0ANNA00001", "<@U0ANNA00001>", "Anna Example (U0ANNA00001)"]) {
      const { fields, summary } = await s.watch.check({ in: typed, words: "parcel" });
      expect([typed, fields]).toEqual([typed, { in: ANNA, words: "parcel", names: { [ANNA]: "Anna Example" } }]);
      expect(summary).toStartWith("When Anna Example writes to you in Slack");
    }
    for (const typed of ["general", "#General", CHANNEL, `https://example.slack.com/archives/${CHANNEL}`]) {
      const { fields, summary } = await s.watch.check({ in: typed, from: "Ben Sample" });
      expect([typed, fields]).toEqual([typed, { in: CHANNEL, from: BEN, names: { [CHANNEL]: "#general", [BEN]: "Ben Sample" } }]);
      expect(summary).toStartWith("When Ben Sample writes in #general in Slack");
    }
    // Read by the id, and said by the name at once, before any message came.
    const { fields } = await s.watch.check({ in: "Anna Example" });
    expect(s.watch.arm("r_1", fields!).summary).toStartWith("When Anna Example writes to you");
    const before = s.asked.length;
    s.say(BEN, "not hers");
    await s.pass(HOUR);
    s.say(ANNA, "hers");
    await s.pass(HOUR);
    expect(s.asked.slice(before).every((a) => a.tool === "slack_read_channel" && a.input["channel_id"] === ANNA)).toBe(true);
    expect(s.runs).toHaveLength(1);
    // What is known already isn't looked up again.
    const users = s.looks("slack_search_users").length;
    await s.watch.check(fields!);
    expect(s.looks("slack_search_users")).toHaveLength(users);
  });

  test("several and none are said plainly, and nothing is guessed; an id goes on working where the names can't be looked up", async () => {
    const s = slack();
    await expect(s.watch.check({ in: "Anna" })).rejects.toThrow(`Slack finds several for “Anna”: Anna Example (${ANNA}), Anna Sample (U0ANNA00009). Write the whole name, or the id`);
    await expect(s.watch.check({ in: "Clara" })).rejects.toThrow("Slack finds neither a person nor a channel called “Clara”");
    await expect(s.watch.check({ in: "#lunch" })).rejects.toThrow("Slack finds no channel called “#lunch”");
    await expect(s.watch.check({ in: CHANNEL, from: "Clara" })).rejects.toThrow("Slack finds nobody called “Clara”");
    const odd = slack({ searches: false });
    await expect(odd.watch.check({ in: "Anna Example" })).rejects.toThrow("a form MOSS doesn't know");
    expect((await odd.watch.check({ in: ANNA })).fields).toEqual({ in: ANNA });
    expect((await odd.watch.check({ in: CHANNEL })).fields).toEqual({ in: CHANNEL, names: { [CHANNEL]: "#general" } });
  });

  test("the more routines wait for Slack, the less often each looks: four a minute at most, all together; one that chose its own time keeps it", async () => {
    const s = slack();
    for (let i = 0; i < 20; i++) s.watch.arm(`r_${i}`, { in: `C0ROOM${String(i).padStart(4, "0")}`, from: ANNA, every: "1m" });
    await s.pass(MINUTE);
    const before = s.asked.length;
    await s.pass(HOUR);
    expect(s.asked.length - before).toBeLessThanOrEqual(240);
    expect(s.asked.length - before).toBeGreaterThan(200);
    expect(slackSource().betweenMs).toBe(15_000);
    // One from before, without a time of its own, takes the usual one; one with a time keeps that.
    const old = slack();
    expect(old.watch.arm("r_1", { in: CHANNEL }).summary).toEndWith("looked at every 2 minutes");
    expect(old.watch.arm("r_1", { in: CHANNEL, every: "15m" }).summary).toEndWith("looked at every 15 minutes");
  });

  test("a restart and a pause lose nothing and repeat nothing; a run that didn't start is tried again", async () => {
    const s = slack();
    await s.watch.check({ in: CHANNEL });
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(MINUTE);
    s.say(ANNA, "while it was off");
    s.start();
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(15 * MINUTE);
    expect(s.runs).toHaveLength(1);
    s.watch.disarm("r_1");
    s.say(ANNA, "while it was paused");
    await s.pass(HOUR);
    s.o.fire = () => { throw new Error("not now"); };
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(MINUTE);
    expect(s.runs).toHaveLength(1);
    s.o.fire = undefined;
    await s.pass(15 * MINUTE);
    expect(s.runs.map((r) => r.text.includes("while it was paused"))).toEqual([false, true]);
    // On disk: times, ids and names, never what somebody wrote.
    expect(s.disk()).not.toContain("while it was");
  });

  test("signed out: refused as it is made; later said once, and it takes up from where it stopped", async () => {
    const s = slack();
    await s.watch.check({ in: CHANNEL });
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(MINUTE);
    s.state.answer = { ok: false, why: "sign-in", says: "the person isn't signed in to Slack in MOSS, or their sign-in has ended" };
    await expect(s.watch.check({ in: CHANNEL })).rejects.toThrow("isn't signed in to Slack");
    s.say(ANNA, "in between");
    await s.pass(12 * HOUR);
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]!.text).toContain("isn't signed in to Slack");
    expect(s.runs[0]!.text).not.toContain("in between");
    s.state.answer = undefined;
    await s.pass(15 * MINUTE);
    expect(s.runs).toHaveLength(2);
    expect(s.runs[1]!.text).toContain("in between");
  });

  test("Slack asks for rest: a longer pause each time, as long as it says at least, and for every routine; no run", async () => {
    const s = slack();
    await s.watch.check({ in: CHANNEL });
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(MINUTE);
    s.state.answer = { ok: false, why: "later", says: "Slack couldn't be asked: the server answered 429 and asks to wait 30 s" };
    const looks = async (ms: number): Promise<number> => { const n = s.asked.length; await s.pass(ms); return s.asked.length - n; };
    // Then after 5, 10, 20, 40 and 80 minutes.
    expect(await looks(3 * HOUR)).toBe(6);
    s.state.answer = undefined;
    await s.pass(4 * HOUR);
    // It says how long itself: another routine waits as well.
    s.state.answer = { ok: false, why: "later", says: "Slack couldn't be asked: the server answered 429 and asks to wait 3600 s" };
    await s.pass(2 * MINUTE);
    s.watch.arm("r_2", { in: ANNA });
    expect(await looks(50 * MINUTE)).toBe(0);
    s.state.answer = undefined;
    s.say(ANNA, "after the rest");
    await s.pass(15 * MINUTE);
    expect(s.runs.map((r) => r.routine)).toEqual(["r_1"]);
  });

  test("an answer in a form nobody knows starts nothing and is said by its shape alone, once", async () => {
    const s = slack();
    await s.watch.check({ in: CHANNEL });
    s.watch.arm("r_1", { in: CHANNEL });
    await s.pass(MINUTE);
    s.state.answer = { ok: true, text: JSON.stringify({ blocks: "Anna: the secret plan\nBen: the other plan\nand a third line" }) };
    await expect(s.watch.check({ in: CHANNEL })).rejects.toThrow("blocks (text of");
    await s.pass(24 * HOUR);
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]!.text).toContain("a form MOSS doesn't know");
    expect(s.runs[0]!.text).not.toMatch(/Anna|secret|plan/);
  });
});

describe("Slack's answers", () => {
  test("a channel's page reads as text and as data, with its cursor", () => {
    const page = channelPage(asText([{ ts: "1796000001.000200", user: ANNA, text: "one\nMessage TS: 1.2 is no time" }, { ts: "1796000002.000300", user: BEN, text: "two" }], "Q1VSU0="));
    expect(page).toEqual({ cursor: "Q1VSU0=", channel: "#general", messages: [
      { ts: "1796000001.000200", user: ANNA, name: "Anna Example", text: "one\nMessage TS: 1.2 is no time" }, { ts: "1796000002.000300", user: BEN, name: "Ben Sample", text: "two" }] });
    expect(channelPage("", { messages: [{ ts: "1796000001.000200", user: ANNA, text: "one" }], response_metadata: { next_cursor: "abcd" } })).toEqual({ cursor: "abcd", messages: [{ ts: "1796000001.000200", user: ANNA, text: "one" }] });
    expect(channelPage(`From: Anna Example (ID: ${ANNA})\nTime: 2026-12-20\nMessage_ts: 1796000001.000200\nhello`)?.messages).toEqual([{ ts: "1796000001.000200", user: ANNA, name: "Anna Example", text: "hello" }]);
  });
  test("an empty channel is none; anything else isn't read", () => {
    for (const text of [asText([]), JSON.stringify({ messages: "Channel: #general (C0GENERAL01)\nNo messages found in this channel." }), JSON.stringify({ messages: [] })]) expect(channelPage(text)?.messages).toEqual([]);
    for (const text of ["", "{}", "[1, 2]", JSON.stringify({ messages: "Anna wrote something\nBen did too" }), JSON.stringify({ messages: [{ said: "hello" }] }), "Message TS: 1796000001.000200\nby nobody"]) expect([text, channelPage(text)]).toEqual([text, undefined]);
  });
  test("people and channels a search found read as text and as data; what names nobody isn't read", () => {
    const anna = [{ id: ANNA, names: ["Anna Example"] }];
    for (const text of [listed("users", "User ID", [{ id: ANNA, name: "Anna Example" }]), `- Anna Example (${ANNA})`, `Name: Anna Example\nID: ${ANNA}\nTitle: Makes things`, JSON.stringify({ results: { users: [{ id: ANNA, real_name: "Anna Example" }] } })]) expect([text, namedIn("person", text)]).toEqual([text, anna]);
    expect(namedIn("person", "", { users: [{ id: ANNA, name: "anna.e", profile: { display_name: "Anna", real_name: "Anna Example" } }] })).toEqual([{ id: ANNA, names: ["Anna", "Anna Example", "anna.e"] }]);
    expect(namedIn("person", `- Anna Example (${ANNA})\n- Ben Sample (${BEN})`)).toEqual([...anna, { id: BEN, names: ["Ben Sample"] }]);
    // Who made a channel is no channel.
    expect(namedIn("channel", `### Result 1 of 1\nName: #general\nCreator: Anna Example (${ANNA})\nPermalink: [link](https://example.slack.com/archives/${CHANNEL})`)).toEqual([{ id: CHANNEL, names: ["general"] }]);
    for (const text of ["No users found.", JSON.stringify({ users: [] })]) expect(namedIn("person", text)).toEqual([]);
    for (const text of ["", "{}", "Anna Example, somewhere"]) expect([text, namedIn("person", text)]).toEqual([text, undefined]);
  });
  test("the signed-in person is the one writer of all that was found, else nobody", () => {
    expect(oneWriter("", { results: { messages: [{ author_user_id: ME }, { author_user_id: ME }] } })).toBe(ME);
    expect(oneWriter(JSON.stringify({ results: `From: Me (ID: ${ME})\nMessage_ts: 1.1\nFrom: Ben (ID: ${BEN})` }))).toBeUndefined();
    expect(oneWriter("nothing")).toBeUndefined();
    expect(oneWriter(`From: Una UNDERHILL (ID: ${ME})\nMessage_ts: 1.1`)).toBe(ME);
  });
  test("the manifest names only fields the trigger reads, each with a name for the person", () => {
    const f = manifest.contributes.triggers[0]!.fields.properties;
    expect(Object.keys(f)).toEqual(["in", "from", "words", "every"]);
    for (const x of Object.values(f)) expect(x.title.length).toBeGreaterThan(0);
  });
});
