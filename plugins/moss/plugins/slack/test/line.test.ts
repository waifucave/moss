// Slack tells MOSS of a message itself (Socket Mode), against a connection and a Slack of the test's own: envelopes in the form Slack's pages show, made-up people,
// channels and addresses. Nothing is asked of Slack.
import { describe, expect, test } from "bun:test";
import { HOUR, MINUTE, watchWorld } from "@waifucave/moss-plugin-sdk/message-watch/testing";
import { addressFrom, noticeOf, SlackLine, type LineSocket, type Opened } from "../src/line";
import { meantFor, noteOf, slackSource } from "../src/source";
import manifest from "../moss.json";

const ANNA = "U0ANNA00001", BEN = "U0BEN000002", ME = "U0MYSELF003", GENERAL = "C0GENERAL01", OTHER = "C0OTHER0001", HERS = "D0ANNA00001";
const NAMES: Record<string, string> = { [ANNA]: "Anna Example", [BEN]: "Ben Sample", [ME]: "Me Myself" };
interface Said { ts: string; user: string; text: string; channel: string; thread?: string }

/** A Slack whose connection the test holds: `say` writes a message and tells of it, unless `untold`. */
function world(first: Opened = { url: "wss://example.slack.com/link" }) {
  const said: Said[] = [], sockets: { sent: string[]; socket: LineSocket; closed: boolean }[] = [];
  const state = { key: first, count: undefined as number | undefined, unread: new Set<string>(), found: undefined as string | undefined };
  let line!: SlackLine, w!: ReturnType<typeof watchWorld<ReturnType<ReturnType<typeof slackSource>["fields"]>, { ts: string }>>, n = 0, since: number | undefined;
  const text = (list: Said[], channel: string): string => JSON.stringify({ messages: `Channel: #${channel === GENERAL ? "general" : "other"} (${channel})\n\n${list.map((m) => `=== Message from ${NAMES[m.user]} <a@example.com> (${m.user}) at 2026-12-20 10:00:00 CET === \nMessage TS: ${m.ts}\n${m.text}\n`).join("\n")}`, pagination_info: "End of results - No more pages available.\n" });
  const source = () => slackSource(line);
  // (`line` is made before the world asks for its source: its clock is the world's, which is there by the time it is used.)
  line = new SlackLine({
    address: async () => state.key,
    open: async () => {
      const s = { sent: [] as string[], closed: false, socket: undefined as unknown as LineSocket };
      s.socket = { send: (t) => { s.sent.push(t); }, close: () => { s.closed = true; } };
      sockets.push(s);
      return s.socket;
    },
    now: () => w.now(), after: (ms, fn) => w.after(ms, fn),
    heard: (x) => w.watch.soon((f) => meantFor(f, x)),
    changed: () => { if (line.since !== undefined && line.since !== since) w.watch.soon(() => true); since = line.since; w.watch.again(); },
  });
  w = watchWorld(source as never, (tool, input) => {
    if (tool === "slack_search_public_and_private" && String(input["query"]).includes("after:")) return { ok: true, text: state.found ?? "{}" };
    if (tool.startsWith("slack_search")) return { ok: true, text: JSON.stringify({ results: `# Search Results for: from:me\n\n## Messages (1 results)\n### Result 1 of 1\nChannel: #general (ID: ${GENERAL})\nFrom: Me Myself (ID: ${ME})\nMessage_ts: 1765000000.000001\nText:\nhello` }) };
    const channel = String(input["channel_id"]);
    if (state.unread.has(channel)) return { ok: true, failed: true, text: "channel_not_found" };
    return { ok: true, text: text(said.filter((m) => m.thread === undefined && (m.channel === channel || (channel === m.user && m.channel.startsWith("D"))) && Number(m.ts) > Number(input["oldest"] ?? 0)).reverse(), channel) };
  }) as never;
  const last = () => sockets.at(-1)!;
  const hello = (): void => last().socket.onmessage?.(JSON.stringify({ type: "hello", num_connections: state.count ?? sockets.filter((s) => !s.closed).length, debug_info: { approximate_connection_time: 18060 } }));
  const tell = (m: Said, id = `Ev${n}`, to = last()): void => to.socket.onmessage?.(JSON.stringify({ envelope_id: `e-${id}`, type: "events_api", accepts_response_payload: false, payload: { type: "event_callback", event_id: id, event: { type: "message", channel: m.channel, user: m.user, text: m.text, ts: m.ts, channel_type: m.channel.startsWith("D") ? "im" : "channel", ...(m.thread === undefined ? {} : { thread_ts: m.thread }) } } }));
  const say = (user: string, channel: string, words: string, o: { untold?: true; thread?: string } = {}): Said => {
    const m = { ts: `${Math.floor(w.now() / 1000)}.${String(++n).padStart(6, "0")}`, user, channel, text: words, ...(o.thread === undefined ? {} : { thread: o.thread }) };
    said.push(m);
    if (o.untold !== true) tell(m);
    return m;
  };
  /** Connected, and proved by one message somewhere else. */
  const proved = async (): Promise<void> => { line.want(true); await w.pass(1); hello(); say(BEN, "C0NOWHERE01", "anything"); await w.pass(1); };
  return { w, line, state, sockets, last, hello, tell, say, proved };
}

describe("Slack tells of a message itself", () => {
  test("a routine for one channel runs within seconds of a message, and MOSS looks there every 15 minutes besides", async () => {
    const s = world();
    await s.proved();
    expect(s.line.state).toBe("tells");
    expect((await s.w.watch.check({ in: GENERAL })).summary).toBe("When a message comes in #general in Slack, told by Slack at once");
    s.w.watch.arm("r_1", { in: GENERAL });
    await s.w.pass(MINUTE);
    s.say(ANNA, GENERAL, "the parcel is here");
    await s.w.pass(10_000);
    expect(s.w.runs).toHaveLength(1);
    expect(s.w.runs[0]!.text).toContain("the parcel is here");
    const before = s.w.looks("slack_read_channel").length;
    // (The connection is held alive by what comes: a word every few minutes.)
    for (let i = 0; i < 10; i++) { s.say(BEN, OTHER, "elsewhere"); await s.w.pass(3 * MINUTE); }
    expect(s.w.looks("slack_read_channel").length - before).toBe(2);
    expect(s.w.runs).toHaveLength(1);
  });

  test("what the person writes themself wakes nobody, and a message told twice starts one run", async () => {
    const s = world();
    await s.proved();
    await s.w.watch.check({ in: GENERAL });
    s.w.watch.arm("r_1", { in: GENERAL });
    await s.w.pass(MINUTE);
    s.say(ME, GENERAL, "I wrote this");
    await s.w.pass(MINUTE);
    expect(s.w.runs).toEqual([]);
    const m = s.say(ANNA, GENERAL, "once");
    s.tell(m);
    await s.w.pass(MINUTE);
    s.tell(m, "EvOther");
    await s.w.pass(MINUTE);
    expect(s.w.runs).toHaveLength(1);
  });

  test("one person anywhere: their message in any place the signed-in person can read; one Slack doesn't show that person is never told", async () => {
    const s = world();
    await s.proved();
    expect((await s.w.watch.check({ from: ANNA })).summary).toContain("writes anywhere in Slack, told by Slack at once");
    s.w.watch.arm("r_1", { from: ANNA });
    await s.w.pass(MINUTE);
    s.say(BEN, OTHER, "not hers");
    s.say(ANNA, OTHER, "in the other channel");
    s.say(ANNA, HERS, "between us");
    await s.w.pass(MINUTE);
    expect(s.w.runs).toHaveLength(1);
    expect(s.w.runs[0]!.text).toContain("in the other channel");
    expect(s.w.runs[0]!.text).toContain("between us");
    expect(s.w.runs[0]!.text).not.toContain("not hers");
    s.state.unread.add("C0SOMEBODY1");
    s.say(ANNA, "C0SOMEBODY1", "for somebody else alone");
    await s.w.pass(MINUTE);
    expect(s.w.runs).toHaveLength(1);
  });

  test("words anywhere: only messages that have them, the person's own not", async () => {
    const s = world();
    await s.proved();
    await s.w.watch.check({ words: "parcel" });
    s.w.watch.arm("r_1", { words: "parcel" });
    await s.w.pass(MINUTE);
    s.say(ME, GENERAL, "where is my parcel");
    s.say(BEN, GENERAL, "good morning");
    s.say(ANNA, OTHER, "The PARCEL came");
    await s.w.pass(MINUTE);
    expect(s.w.runs).toHaveLength(1);
    expect(s.w.runs[0]!.text).toContain("The PARCEL came");
    expect(s.w.runs[0]!.text).not.toContain("where is my parcel");
  });

  test("a reply inside a thread is not told, as without the connection", async () => {
    const s = world();
    await s.proved();
    await s.w.watch.check({ from: ANNA });
    s.w.watch.arm("r_1", { from: ANNA });
    await s.w.pass(MINUTE);
    s.say(ANNA, GENERAL, "a reply", { thread: "1765000000.000001" });
    await s.w.pass(HOUR);
    expect(s.w.runs).toEqual([]);
  });

  test("without the key MOSS looks every two minutes, says so, and anywhere is refused with where the key goes", async () => {
    const s = world({ no: "no-key" });
    s.line.want(true);
    await s.w.pass(1);
    expect(s.line.state).toBe("no-key");
    const said = await s.w.watch.check({ in: GENERAL });
    expect(said.summary).toBe("When a message comes in #general in Slack, looked at every 2 minutes");
    expect(said.says).toContain("It can be added at any time");
    await expect(s.w.watch.check({ from: ANNA })).rejects.toThrow("one more key of the person's Slack app");
    // The key is added later: the connection comes by itself.
    s.state.key = { url: "wss://example.slack.com/link" };
    await s.w.pass(MINUTE);
    s.hello();
    expect(s.line.state).toBe("open");
    expect(noteOf(s.line)).toContain("Until the first message has come that way, MOSS looks as well");
  });

  test("a key Slack doesn't take, and Socket Mode switched off, are said by name; MOSS goes on looking", async () => {
    const s = world({ no: "refused", why: "invalid_auth" });
    s.line.want(true);
    await s.w.pass(1);
    expect(noteOf(s.line)).toContain("Slack doesn't take the key");
    expect((await s.w.watch.check({ in: GENERAL })).summary).toContain("looked at every 2 minutes");
    await expect(s.w.watch.check({ from: ANNA })).rejects.toThrow("invalid_auth");
    const off = world();
    await off.proved();
    off.last().socket.onmessage?.(JSON.stringify({ type: "disconnect", reason: "link_disabled", debug_info: {} }));
    expect(off.line.state).toBe("refused");
    await expect(off.w.watch.check({ from: ANNA })).rejects.toThrow("Socket Mode is switched off");
  });

  test("until a message came by itself MOSS looks as before, and again once one came that Slack didn't tell of", async () => {
    const s = world();
    s.line.want(true);
    await s.w.pass(1);
    s.hello();
    await s.w.watch.check({ in: GENERAL });
    s.w.watch.arm("r_1", { in: GENERAL });
    await s.w.pass(MINUTE);
    const m = s.say(ANNA, GENERAL, "seen by a look", { untold: true });
    await s.w.pass(3 * MINUTE);
    expect(s.w.runs).toHaveLength(1);
    s.tell(m);
    expect(s.line.state).toBe("tells");
    await s.w.pass(MINUTE);
    s.say(ANNA, GENERAL, "not told", { untold: true });
    // (Nothing else comes, so the connection is renewed: the test answers for each.)
    for (let i = 0; i < 20; i++) { await s.w.pass(MINUTE); if (s.last().socket.onmessage && !s.last().closed) s.hello(); }
    expect(s.w.runs).toHaveLength(2);
    expect(s.line.state).toBe("open");
  });

  test("a connection that is about to end is replaced before, without a gap, and what comes on either is told once", async () => {
    const s = world();
    await s.proved();
    const since = s.line.since;
    await s.w.watch.check({ from: ANNA });
    s.w.watch.arm("r_1", { from: ANNA });
    await s.w.pass(MINUTE);
    const old = s.last();
    old.socket.onmessage?.(JSON.stringify({ type: "disconnect", reason: "refresh_requested", debug_info: {} }));
    await s.w.pass(1);
    expect(s.sockets).toHaveLength(2);
    expect(old.closed).toBe(false);
    s.hello();
    const m = s.say(ANNA, GENERAL, "in between");
    s.tell(m, "EvAgain", old);
    await s.w.pass(MINUTE);
    expect(old.closed).toBe(true);
    expect(s.line.since).toBe(since!);
    expect(s.line.state).toBe("tells");
    expect(s.w.runs).toHaveLength(1);
  });

  test("a connection silent for four minutes is replaced before the core ends it", async () => {
    const s = world();
    await s.proved();
    await s.w.pass(4 * MINUTE + 1_000);
    expect(s.sockets).toHaveLength(2);
    expect(s.sockets[0]!.closed).toBe(false);
    s.hello();
    await s.w.pass(10_000);
    expect(s.sockets[0]!.closed).toBe(true);
    expect(s.line.connected).toBe(true);
  });

  test("a look at the clock that comes late means a sleep: the connection from before it counts as gone", async () => {
    const s = world();
    await s.proved();
    const since = s.line.since!;
    s.w.skip(20 * MINUTE);
    await s.w.pass(1);
    expect(s.sockets[0]!.closed).toBe(true);
    expect(s.sockets).toHaveLength(2);
    expect(s.line.connected).toBe(false);
    s.hello();
    expect(s.line.since!).toBeGreaterThan(since);
  });

  test("the next connection breaks off before it spoke: it is opened again, and the one there is stays", async () => {
    const s = world();
    await s.proved();
    await s.w.pass(4 * MINUTE + 1_000);
    expect(s.sockets).toHaveLength(2);
    s.last().socket.onclose?.({ code: 1006, reason: "" });
    expect(s.line.connected).toBe(true);
    await s.w.pass(6_000);
    expect(s.sockets).toHaveLength(3);
  });

  test("after a gap one channel is read from where it stood, and anywhere is searched once", async () => {
    const s = world();
    await s.proved();
    await s.w.watch.check({ in: GENERAL });
    await s.w.watch.check({ from: ANNA });
    s.w.watch.arm("r_1", { in: GENERAL });
    s.w.watch.arm("r_2", { from: ANNA });
    await s.w.pass(MINUTE);
    s.last().socket.onclose?.({ code: 1006, reason: "" });
    expect(s.line.state).toBe("away");
    const m = s.say(ANNA, GENERAL, "while it was away", { untold: true });
    s.state.found = JSON.stringify({ messages: [{ ts: m.ts, user: ANNA, text: m.text, username: "Anna Example" }] });
    await s.w.pass(6_000);
    s.hello();
    await s.w.pass(MINUTE);
    expect(s.w.runs.map((r) => r.routine).sort()).toEqual(["r_1", "r_2"]);
    expect(s.w.asked.filter((a) => String(a.input["query"] ?? "").includes("after:"))).toHaveLength(1);
  });

  test("somebody else's connection to the same app is noticed, and MOSS looks as well", async () => {
    const s = world();
    s.state.count = 2;
    await s.proved();
    expect(s.line.state).toBe("shared");
    expect(noteOf(s.line)).toContain("so MOSS looks as well");
    expect((await s.w.watch.check({ in: GENERAL })).summary).toContain("looked at every 2 minutes");
    // One that is gone soon after is counted again, not kept for as long as the connection.
    s.state.count = undefined;
    await s.w.pass(21_000);
    s.hello();
    expect(s.line.state).toBe("tells");
    s.state.count = 5;
    await s.w.pass(4 * MINUTE + 1_000);
    s.hello();
    expect(s.line.state).toBe("shared");
    // A routine for everywhere can't look: it says that it misses those.
    expect((await s.w.watch.check({ from: ANNA })).says).toContain("those are missed here");
  });

  test("nobody waits: the connection is let go", async () => {
    const s = world();
    await s.proved();
    s.line.want(false);
    expect(s.last().closed).toBe(true);
    expect(s.line.state).toBe("off");
    await s.w.pass(24 * HOUR);
    expect(s.sockets).toHaveLength(1);
  });

  test("each envelope is acknowledged by its number alone", async () => {
    const s = world();
    await s.proved();
    expect(s.last().sent.map((t) => JSON.parse(t) as unknown)).toEqual([{ envelope_id: "e-Ev1" }]);
  });
});

describe("what Slack answers for a connection", () => {
  const answer = (o: unknown) => async (): Promise<Response> => Response.json(o);
  test("an address of Slack's own is taken; a refusal by its code; anything else counts as not reached", async () => {
    expect(await addressFrom(answer({ ok: true, url: "wss://wss-primary.slack.com/link/?x=1" }))).toEqual({ url: "wss://wss-primary.slack.com/link/?x=1" });
    expect(await addressFrom(answer({ ok: true, url: "wss://example.com/link" }))).toEqual({ no: "away" });
    expect(await addressFrom(answer({ ok: false, error: "token_revoked" }))).toEqual({ no: "refused", why: "token_revoked" });
    expect(await addressFrom(answer({ ok: false, error: "internal_error" }))).toEqual({ no: "away" });
    expect(await addressFrom(async () => { throw Object.assign(new Error("no key"), { code: "no_credential" }); })).toEqual({ no: "no-key" });
    expect(await addressFrom(async () => { throw new Error("unreachable"); })).toEqual({ no: "away" });
  });
  test("an edit, a deletion, somebody joining and a reaction are no messages; a file and an app's message are", () => {
    const of = (event: Record<string, unknown>) => noticeOf({ event: { type: "message", channel: GENERAL, user: ANNA, text: "x", ts: "1765000000.000001", ...event } });
    expect(of({})).toMatchObject({ channel: GENERAL, user: ANNA, direct: false });
    expect(of({ subtype: "file_share" })).toBeDefined();
    expect(of({ subtype: "bot_message", user: undefined, bot_id: "B0APP000001" })).toMatchObject({ user: "B0APP000001" });
    for (const e of [{ subtype: "message_changed" }, { subtype: "message_deleted" }, { subtype: "channel_join" }, { type: "reaction_added" }, { hidden: true }]) expect(of(e)).toBeUndefined();
  });
});

test("the set-up page switches on Socket Mode and the four events, and asks for the key by hand alone", () => {
  const url = new URL((manifest.guide[0] as { url: string }).url), app = JSON.parse(url.searchParams.get("manifest_json")!) as { settings: Record<string, unknown>; oauth_config: { scopes: { user: string[] } } };
  expect(app.settings["socket_mode_enabled"]).toBe(true);
  expect(app.settings["event_subscriptions"]).toEqual({ user_events: ["message.channels", "message.groups", "message.im", "message.mpim"] });
  // An event of a kind of place needs the right to read there, which the app asks for anyway.
  for (const scope of ["channels:history", "groups:history", "im:history", "mpim:history"]) expect(app.oauth_config.scopes.user).toContain(scope);
  expect(manifest.guide.some((g) => g.text.includes("connections:write"))).toBe(true);
  expect(manifest.auth.map((a) => a.method)).toEqual(["api-key"]);
});
