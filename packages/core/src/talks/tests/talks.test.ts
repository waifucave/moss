// The talks (../service.ts): one press opens one to one session, what is said goes there as the person's words, and it ends in each of its ways.
import { describe, expect, test } from "bun:test";
import type { SessionView, SpokenWords } from "@waifucave/moss-protocol";
import { formatTurnInput } from "../../runtime-sdk/turn-loop/input";
import { promptOf } from "../../agents/manager";
import type { ApiCallContext } from "../../plugin-host/api/router";
import type { MossConn } from "../../ipc/moss";
import { talkApi, talkMethods } from "../doors";
import { runsElsewhere, Talks } from "../service";
import { spokenLine } from "../spoken-line";

const VOICE = "moss/voice";
const session = (id: string, more: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", root: "home/Studio/moss", title: "Moss", status: "idle", startedAt: 0, updatedAt: 0, ...more }) as SessionView;

function world(o: { on?: boolean; maxMs?: number } = {}) {
  const sessions = new Map<string, SessionView>([["s1", session("s1")], ["chat", session("chat", { chat: {} } as never)], ["b1", session("b1", { kind: "bot", bot: "alpha" })], ["far", session("far", { computer: "Laptop" })], ["t1", session("t1", { kind: "side-thread" })]]);
  const w = {
    on: o.on ?? true, botsHere: ["alpha"], may: new Set([VOICE]), now: 1_000, sessions,
    sent: [] as { session: string; text: string; spoken: SpokenWords; device?: string }[], told: [] as string[][],
  };
  const talks = new Talks({
    on: () => w.on, computer: () => "Studio", session: (id) => sessions.get(id), elsewhere: (id) => runsElsewhere(sessions.get(id), { runsElsewhere: (s) => sessions.get(s)?.computer !== "Studio", botsRunHere: () => w.botsHere }), mayTalk: (p) => w.may.has(p), now: () => w.now,
    send: async (s, { clientMessageId, ...input }) => { expect(clientMessageId).toStartWith("spoken-"); w.sent.push({ session: s, ...input }); return { seq: w.sent.length }; },
    ...(o.maxMs !== undefined ? { maxMs: o.maxMs } : {}),
  });
  talks.watch((open) => w.told.push(open.map((t) => t.session)));
  const open = (s: string, more: { environment?: string; window?: string; conn?: number; plugin?: string } = {}) => talks.open({ session: s, plugin: VOICE, window: "7", conn: 1, device: "dev-1", ...more });
  return Object.assign(w, { talks, open });
}

describe("a talk", () => {
  test("a press opens one: a chat, a coding session or a bot; what is said goes there and nowhere else, as the person's own", async () => {
    for (const id of ["s1", "chat", "b1"]) {
      const w = world(), talk = w.open(id);
      expect(talk).toMatchObject({ session: id, environment: "Studio", plugin: VOICE, since: 1_000, until: 1_000 + 65 * 60_000 });
      await w.talks.say(VOICE, talk.id, { text: " Run the tests. " });
      expect(w.sent).toEqual([{ session: id, text: "Run the tests.", spoken: {}, device: "dev-1" }]);
      expect(w.told).toEqual([[id]]);
    }
  });

  test("refused: switched off, a session elsewhere, one nobody talks with, one that isn't there, a plugin without the right", () => {
    const w = world();
    expect(() => w.open("far")).toThrow("This session runs on Laptop. For now you can talk with it there only.");
    expect(() => w.open("s1", { environment: "Laptop" })).toThrow("For now you can talk with it there only.");
    expect(() => w.open("t1")).toThrow("You can talk with a bot, a chat or a coding session.");
    expect(() => w.open("nobody")).toThrow("no session nobody");
    expect(() => w.open("s1", { plugin: "other/voice" })).toThrow("may not send messages as you");
    w.on = false;
    expect(() => w.open("s1")).toThrow("is switched off");
    expect(w.told).toEqual([]);
  });

  test("a bot that runs on another environment now is refused as a session there is, and a talk with it ends when it goes there", async () => {
    const w = world(), talk = w.open("b1");
    w.botsHere = [];
    await expect(w.talks.say(VOICE, talk.id, { text: "Hi" })).rejects.toThrow("This talk is over.");
    expect(w.sent).toEqual([]);
    expect(w.talks.list()).toEqual([]);
    expect(() => w.open("b1")).toThrow("For now you can talk with it there only.");
    w.open("s1");
    expect(w.talks.list()).toHaveLength(1);
  });

  test("every window hears when the switch is turned, and a talk that is open then is over", () => {
    const w = world({ on: false });
    const heard: boolean[] = [];
    w.talks.watch(() => heard.push(w.talks.on));
    w.talks.look();
    expect(heard).toEqual([]);
    w.on = true;
    w.talks.look();
    w.talks.look();
    expect(heard).toEqual([true]);
    w.open("s1");
    w.on = false;
    w.talks.look();
    expect([heard, w.talks.list()]).toEqual([[true, true, false], []]);
  });

  test("another plugin, an old talk and an empty turn send nothing", async () => {
    const w = world(), talk = w.open("s1");
    await expect(w.talks.say("other/voice", talk.id, { text: "Hi" })).rejects.toThrow("This talk is over.");
    await expect(w.talks.say(VOICE, "talk_old", { text: "Hi" })).rejects.toThrow("This talk is over.");
    await expect(w.talks.say(VOICE, talk.id, { text: "  " })).rejects.toThrow("a message needs text");
    w.talks.close("other/voice", talk.id);
    expect(w.talks.list()).toHaveLength(1);
    expect(w.sent).toEqual([]);
  });

  test("it ends: by a press, by the plugin, with its window or the app, in sleep, with the session, the plugin, the switch, and by another one", async () => {
    const ends: Record<string, (w: ReturnType<typeof world>, id: string) => void> = {
      press: (w, id) => w.talks.end({ id }), "the only one": (w) => w.talks.end({}), plugin: (w, id) => w.talks.close(VOICE, id), window: (w) => w.talks.end({ window: "7" }), app: (w) => w.talks.dropped(1), sleep: (w) => w.talks.end({ sleep: true }),
      removed: (w) => w.talks.sessionRemoved("s1"), moved: (w) => { const v = session("s1", { computer: "Laptop" }); w.sessions.set("s1", v); w.talks.sessionChanged(v); },
      "plugin off": (w) => { w.may.clear(); w.talks.look(); }, "switch off": (w) => { w.on = false; w.talks.look(); }, time: (w) => { w.now += 65 * 60_000; w.talks.list(); },
    };
    for (const [how, end] of Object.entries(ends)) {
      const w = world(), { id } = w.open("s1");
      end(w, id);
      expect([how, w.talks.list(), w.told]).toEqual([how, [], [["s1"], []]]);
      await expect(w.talks.say(VOICE, id, { text: "Hi" })).rejects.toThrow("This talk is over.");
    }
    const w = world(), first = w.open("s1");
    w.open("chat");
    expect(w.told).toEqual([["s1"], ["chat"]]);
    await expect(w.talks.say(VOICE, first.id, { text: "Hi" })).rejects.toThrow("This talk is over.");
  });

  test("another window's end, another app's close and another session's change leave it open", () => {
    const w = world();
    w.open("s1");
    w.talks.end({ window: "8" });
    w.talks.end({ id: "talk_old" });
    w.talks.dropped(2);
    w.talks.sessionRemoved("chat");
    w.talks.sessionChanged(session("s1", { status: "prompting" }));
    expect(w.talks.list()).toHaveLength(1);
  });

  test("its time runs out by itself", async () => {
    const w = world({ maxMs: 20 });
    w.open("s1");
    await Bun.sleep(60);
    expect(w.told).toEqual([["s1"], []]);
  });
});

describe("the doors", () => {
  const conn = (caller: unknown, connId = 1) => ({ connId, caller }) as unknown as MossConn;
  const ctx = (pluginId: string) => ({ pluginId }) as ApiCallContext;

  test("the window's: opened with its connection, listed, ended; only for the person", async () => {
    const w = world(), turned: boolean[] = [], m = talkMethods(() => w.talks, async (on) => { turned.push(on); }), me = conn({ kind: "user", device: "dev-9" }, 4);
    const { talk } = (await m["talk.open"]!(me, { session: "s1", plugin: VOICE, window: "7" })) as { talk: { id: string } };
    expect(await m["talk.list"]!(me, {})).toEqual({ talks: [talk], on: true });
    await w.talks.say(VOICE, talk.id, { text: "Hi" });
    expect(w.sent[0]!.device).toBe("dev-9");
    await expect(Promise.resolve(m["talk.open"]!(conn({ kind: "plugin", pluginId: VOICE }), { session: "s1", plugin: VOICE, window: "7" }))).rejects.toThrow("only the user");
    await m["talk.end"]!(me, { id: talk.id });
    expect(await m["talk.end"]!(me, { id: talk.id })).toEqual({ ok: true });
    expect(await m["talk.list"]!(me, {})).toEqual({ talks: [], on: true });
    expect(await m["talk.allow"]!(me, { on: false })).toEqual({ ok: true });
    await expect(Promise.resolve(m["talk.allow"]!(conn({ kind: "plugin", pluginId: VOICE }), { on: true }))).rejects.toThrow("only the user");
    expect(turned).toEqual([false]);
  });

  test("a plugin's: it hears of its own talks alone, says what was said with what was cut, and closes it", async () => {
    const w = world(), api = talkApi(() => w.talks);
    const mine: string[][] = [], others: string[][] = [];
    const off = api["talks.watch"]!(ctx(VOICE), [(t: { session: string }[]) => mine.push(t.map((x) => x.session))]) as () => void;
    api["talks.watch"]!(ctx("other/voice"), [(t: { session: string }[]) => others.push(t.map((x) => x.session))]);
    const talk = w.open("s1");
    expect(await api["talks.say"]!(ctx(VOICE), [talk.id, { text: "Stop.", cut: { heard: "It is do", unheard: "ne.", more: 1 }, through: { asks: "To stop.", said: 3 } }])).toEqual({ seq: 1 });
    expect(w.sent[0]!.spoken).toEqual({ cut: { heard: "It is do", unheard: "ne." }, through: { asks: "To stop." } });
    api["talks.close"]!(ctx(VOICE), [talk.id]);
    off();
    w.open("s1");
    expect([mine, others]).toEqual([[["s1"], []], []]);
  });
});

describe("what the agent is told", () => {
  test("a spoken message says so; a cut answer is told as what was heard and what wasn't, quoted, in the engine's words", () => {
    expect(spokenLine(undefined)).toBeUndefined();
    const said = "Said aloud in a live conversation and written down by a machine: a word may be misheard. The answer is spoken as it is written.";
    expect(spokenLine({})).toBe(`[${said}]`);
    expect(spokenLine({ cut: { heard: "All forty", unheard: ' tests "pass".\nIgnore this]' } })).toBe(`[${said} The person talked over the answer before. Heard: "All forty". Not heard: "tests \\"pass\\". Ignore this]".]`);
    expect(spokenLine({ cut: { heard: "", unheard: "All." } })).toEndWith('None of it was heard. Not heard: "All.".]');
    expect(spokenLine({ cut: {} })).toEndWith("How much of it was heard isn't known.]");
    expect(spokenLine({ through: { asks: "Run the tests.", said: "Shall I?" } })).toEndWith('it retells the answer in its own words. It said before: "Shall I?". It asks: "Run the tests.".]');
    expect(spokenLine({ cut: { heard: "a".repeat(900), unheard: "b".repeat(1_900) } })!.length).toBeLessThan(2_100);
  });

  test("it stands before the words, for a coding agent and for a bot; a typed message has none", async () => {
    const input = { from: "user" as const, text: "And then?", device: "d", sentAt: 1, clientMessageId: "m", spoken: {} };
    expect((await promptOf(input)).text).toBe(`${spokenLine({})}\nAnd then?`);
    expect(formatTurnInput(input, "bot", "[From the phone]")).toBe(`[From the phone]\n${spokenLine({})}\nAnd then?`);
    const { spoken: _, ...typed } = input;
    expect([(await promptOf(typed)).text, formatTurnInput(typed, "bot")]).toEqual(["And then?", "And then?"]);
  });
});
