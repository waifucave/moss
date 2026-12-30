// MOSS's seam to the engine (engine.ts) and its presence (presence.ts), against the fake engine built from the spine's
// contracts' fakes: the bots with their moods, last lines and unread dots; a piece the engine doesn't serve shows as
// waiting, never as made-up data; the conversation as plain messages with its attachment; and the router's placement
// from MOSS's presence: the bot on screen gets its card in the conversation, another bot's goes to the window's strip,
// and a reconnect reads the placements again (`card_placed` is transient).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORE_EVENT_NOTIFICATION } from "@waifucave/moss-protocol";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { daemonEndpoint, dial, type DaemonClient } from "../src/main/client";
import { messageOf, MossEngine } from "../src/main/engine";
import type { Message } from "../src/shared/view";
import { PresenceReporter } from "../src/main/presence";
import { SealedFrames } from "../src/main/sealed";
import { mossHello } from "../src/main/connection";
import { HARBOUR, startFakeEngine, type FakeEngine, type FakePiece } from "./fake-engine/engine";
import { sealedCard } from "./fake-engine/fixtures";

const homes: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

const until = async (what: () => boolean, ms = 2_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function setup(drop: FakePiece[] = [], still?: { frameMs: number; picturePng: Uint8Array }, more: { running?: Record<string, { name: string; argsJson: string; displayTitle?: string }>; models?: readonly unknown[]; lease?: Record<string, unknown> } = {}): Promise<{ e: FakeEngine; client: DaemonClient; engine: MossEngine; sealed: SealedFrames }> {
  const h = mkdtempSync(join(tmpdir(), "ma-"));
  homes.push(h);
  const e = await startFakeEngine({ home: h, drop, ...(still ?? {}), ...more });
  closers.push(() => e.close());
  const client = (await dial(daemonEndpoint(h)))!;
  closers.push(() => client.close());
  await client.request("protocol.prove", { nonce: "n" });
  await client.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
  const sealed = new SealedFrames("moss");
  const engine = new MossEngine(sealed);
  client.onNotification((m, p) => engine.notification(m, p));
  engine.setConnection("connected");
  await engine.attach(client);
  return { e, client, engine, sealed };
}

describe("the bots, from the engine", () => {
  test("each bot with its mood from the feed, its last line and its unread dot", async () => {
    const { engine } = await setup();
    const v = engine.view();
    expect(v.bots.length).toBe(8);
    const by = new Map(v.bots.map((b) => [b.id, b]));
    expect(by.get("juniper")).toMatchObject({ name: "Juniper", mood: "working", tool: "mcp__moss__Browser", unread: false });
    expect(by.get("kite")).toMatchObject({ mood: "asking", unread: true });
    expect(by.get("onyx")?.mood).toBe("asleep");
    // Her pinned traits, and the rest her name gives, stored as her own by the engine.
    expect(by.get("ada")?.face).toMatchObject({ shape: "cup", color: "violet" });
    expect(Object.keys(by.get("ada")?.face ?? {}).sort()).toEqual(["color", "eyes", "seed", "shape", "temper"]);
    expect(new Set(v.bots.map((b) => b.mood)).size).toBe(8);
    // Newest activity first.
    expect(v.bots[0]?.id).toBe("juniper");
    expect(v.pieces).toMatchObject({ bots: "ready", summaries: "ready", activity: "ready" });
  });

  test("who runs the bots: here says nothing, another environment is named, unreachable is paused, and a lease moving is followed", async () => {
    const laptop = { main: "devlaptop000000001", holder: "devlaptop000000001", heldBy: { kind: "computer", computer: "Laptop" }, epoch: 2, expiresAt: null, refresher: "devlaptop000000001", state: "held" };
    const { e, engine } = await setup([], undefined, { lease: laptop });
    // Read at connect (`main.get`): another computer runs the bots.
    expect(engine.view().botsRun).toEqual({ state: "running", name: "Laptop" });
    let last = engine.view();
    engine.onView((v) => { last = v; });
    // That computer can't be reached any more: paused, under its name.
    e.setLease({ ...laptop, state: "unreachable" });
    await until(() => last.botsRun?.state === "paused");
    expect(last.botsRun).toEqual({ state: "paused", name: "Laptop" });
    // The bots moved here: the line follows.
    e.setLease({ main: "devstudio0000000001", holder: "devstudio0000000001", heldBy: { kind: "self" }, epoch: 3, expiresAt: null, refresher: "devstudio0000000001", state: "held" });
    await until(() => last.botsRun?.name === "Studio");
    expect(last.botsRun).toEqual({ state: "running", name: "Studio" });
  });

  test("who runs the bots: held here at connect names this environment", async () => {
    const { engine } = await setup();
    expect(engine.view().botsRun).toEqual({ state: "running", name: "Studio" });
  });

  test("a piece the engine doesn't serve yet is waiting, and nothing is made up for it", async () => {
    const { engine } = await setup(["activity", "router", "bots"]);
    const v = engine.view();
    expect(v.pieces).toMatchObject({ bots: "waiting", activity: "waiting", router: "waiting" });
    expect(v.bots).toEqual([]);
    expect(v.cards).toEqual([]);
    expect(await engine.conversation("juniper")).toEqual({ waiting: true });
  });

  test("a mood change in the feed reaches the bot's row", async () => {
    const { e, engine } = await setup();
    let last = engine.view();
    engine.onView((v) => { last = v; });
    e.feed.set({ subject: { kind: "bots", id: "maple" }, state: "done", name: "Maple", since: Date.now() });
    await until(() => last.bots.find((b) => b.id === "maple")?.mood === "done");
  });
});

describe("a connector's page in a message", () => {
  // The frame waits for an answer to what it asked: where the engine refuses (the connector was removed, the engine started again), it gets one.
  test("a request the engine refuses is answered as failed, so the page doesn't wait for ever; what asks for no answer gets none", async () => {
    const { engine } = await setup();
    const ask = (m: Record<string, unknown>) => engine.requestPage("juniper", "call_gone", { jsonrpc: "2.0", ...m }, false);
    expect(await ask({ id: 7, method: "tools/call", params: { name: "week", arguments: {} } }))
      .toEqual({ messages: [{ jsonrpc: "2.0", id: 7, error: { code: -32000, message: "The request wasn't completed." } }] });
    expect(await ask({ method: "ui/notifications/initialized" })).toBeUndefined();
  });
});

describe("the conversation", () => {
  test("a damaged history offers shortening on this bot without resending the message", async () => {
    const { engine, e } = await setup();
    const failure = (code: string) => messageOf({ type: "agent_error", code, message: "reason", seq: 4, threadId: "main", sessionId: "s", ts: 1 });
    expect(failure("malformed_request")?.recovery).toBe("shorten");
    expect(failure("context_overflow")?.recovery).toBe("shorten");
    expect(messageOf({ type: "turn_completed", seq: 5, sessionId: "s", ts: 1, stopReason: "aborted" })).toBeUndefined();
    expect(messageOf({ type: "agent_error", code: "malformed_request", message: "reason", detail: "tool_result", seq: 4, threadId: "main", sessionId: "s", ts: 1 }))
      .toMatchObject({ why: true, failed: true, text: "reason", failureCode: "malformed_request", failureDetail: "tool_result", recovery: "shorten" });
    for (const code of ["billing", "history_still_invalid", "refusal", "bad_request", "image_limit", "access_denied"]) expect(failure(code)?.recovery).toBe("none");
    expect(await engine.retry("juniper", "shorten")).toEqual({ ok: true });
    expect(e.calls().filter((c) => c.method === "session.compact" || c.method === "session.resend")).toMatchObject([
      { method: "session.compact", params: { id: e.bots.get("juniper")!.mainSession } },
    ]);
  });
  test("plain messages, the person's file as an attachment, and the token out of the words", async () => {
    const { engine } = await setup();
    const page = await engine.conversation("juniper");
    if ("waiting" in page) throw new Error("waiting");
    expect(page.messages.map((m) => m.from)).toEqual(["user", "bot", "user", "bot"]);
    const withFile = page.messages[2]!;
    expect(withFile.files).toEqual([{ name: "Travel notes.pdf", kind: "file" }]);
    expect(withFile.text).toBe("Use my travel notes for the seat and the bag.");
  });

  test("a bot's markup stays text: the message is the string as written", () => {
    const m = messageOf({ type: "assistant_message", seq: 1, sessionId: "s", ts: 1, threadId: "t", text: "<img src=x onerror=alert(1)><b>hi</b>" });
    expect(m?.text).toBe("<img src=x onerror=alert(1)><b>hi</b>");
  });

  test("a project's rules that a cut-short save left unfinished are told in the window's language", () => {
    setWindowStrings({ lang: "ja", strings: {} });
    try {
      expect(messageOf({ type: "continuity_warning", warning: "project_rules_unfinished", seq: 6, sessionId: "s", ts: 1, text: "/a/.claude/settings.json couldn't be finished after a save of it was cut short, so this project's rules in it, what it never allows among them, may not apply here. Check that file." })?.text).toStartWith("/a/.claude/settings.jsonの保存が途中で止まり");
    } finally { setWindowStrings(EMPTY_STRINGS); }
  });

  test("a turn that ended in an error is the conversation's failed note; one that ended well is no message", () => {
    expect(messageOf({ type: "continuity_warning", warning: "local_model", seq: 6, sessionId: "s", ts: 1, text: "No connection: answered by Small." })).toMatchObject({ from: "note", text: "No connection: answered by Small.", warning: "local_model" });
    for (const warning of ["waiting_for_internet", "waiting_for_allowance", "model_ended"]) expect(messageOf({ type: "continuity_warning", warning, seq: 6, sessionId: "s", ts: 1, text: "Said." })).toMatchObject({ from: "note", text: "Said.", warning });
    const receipt = (kind: string) => messageOf({ type: "note", from: { kind }, label: "Saved secret", text: "API_KEY", seq: 4, sessionId: "s", ts: 1 });
    expect(receipt("core")).toMatchObject({ savedSecret: "API_KEY", from: "note" });
    expect(receipt("plugin")).not.toHaveProperty("savedSecret");
    // The engine's note about the person's plan is one too, without its label; a plugin's of the same name is a note.
    const plan = (from: object) => messageOf({ type: "note", from, label: "Paused by itself", seq: 6, sessionId: "s", ts: 1, text: "95 % is used." });
    expect(plan({ kind: "core" })).toMatchObject({ from: "note", text: "95 % is used.", warning: "plan" });
    expect(plan({ kind: "plugin", pluginId: "pack" })).not.toHaveProperty("warning");
    for (const label of ["Plugin stopped", "Earlier on Studio"]) expect(messageOf({ type: "note", from: { kind: "core" }, label, seq: 6, sessionId: "s", ts: 1, text: "Said." })).toBeUndefined();
    expect(messageOf({ type: "continuity_warning", warning: "compacted", seq: 6, sessionId: "s", ts: 1, text: "Compacted." })).toBeUndefined();
    expect(messageOf({ type: "continuity_warning", warning: "runtime_notice", seq: 6, sessionId: "s", ts: 1, text: "It is no longer being saved." })).toMatchObject({ from: "note", text: "It is no longer being saved." });
    expect(messageOf({ type: "hook_notice", level: "warning", seq: 6, sessionId: "s", ts: 1, threadId: "main", text: "careful" })).toBeUndefined();
    expect(messageOf({ type: "turn_completed", seq: 7, sessionId: "s", ts: 1, stopReason: "error" })).toMatchObject({ from: "note", failed: true });
    // A routine report given to the bot as a notification is not drawn at all: the bot's own reply follows it.
    expect(messageOf({ type: "routine_notification", seq: 12, sessionId: "s", ts: 1, routine: "r_x", name: "Brief", sideThread: "t_1", text: "Done: 3 mails.", failed: false, at: 1 })).toBeUndefined();
    expect(messageOf({ type: "turn_completed", seq: 8, sessionId: "s", ts: 1, stopReason: "end_turn" })).toBeUndefined();
  });

  test("the person's words arrive live in the conversation it follows", async () => {
    const { engine } = await setup();
    const got: string[] = [];
    engine.onMessage((bot, m) => got.push(`${bot}:${m.text}`));
    await engine.conversation("kite");
    await until(() => true);
    await new Promise((r) => setTimeout(r, 30));
    expect(await engine.send("kite", "Yes, go ahead", "m1")).toEqual({ ok: true });
    await until(() => got.includes("kite:Yes, go ahead"));
  });

  test("a message goes as the answer to another one, by the id it has in the window; the thread it is in; a reaction to one bubble", async () => {
    const { engine } = await setup();
    await engine.conversation("juniper");
    const heard = new Map<string, Message>();
    engine.onMessage((_b, m) => heard.set(m.text, m));
    expect(await engine.send("juniper", "Plan my week", "c-1")).toEqual({ ok: true });
    await until(() => heard.has("Plan my week"));
    const first = heard.get("Plan my week")!;
    expect(await engine.send("juniper", "Tuesday first", "c-2", [], [], first.id)).toEqual({ ok: true });
    await until(() => heard.has("Tuesday first"));
    const second = heard.get("Tuesday first")!;
    expect(second).toMatchObject({ replyTo: first.id, thread: first.id });
    expect((await engine.replyThread("juniper", second.id))?.messages.map((m) => m.id)).toEqual([first.id, second.id]);
    expect(await engine.react("juniper", second.id, "\u{1F44D}", "1", "first")).toEqual({ ok: true });
    await until(() => heard.get("Tuesday first")!.ownReactions !== undefined);
    expect(heard.get("Tuesday first")).toMatchObject({ id: second.id, ownReactions: { "1": "\u{1F44D}" } });
    expect(await engine.react("juniper", second.id, null, "1")).toEqual({ ok: true });
    await until(() => heard.get("Tuesday first")!.ownReactions === undefined);
    expect(await engine.react("juniper", "s_x:999", "\u{1F44D}", "0")).toMatchObject({ ok: false });
    expect(await engine.replyThread("juniper", "s_x:999")).toBeUndefined();
  });

  test("pictures go to a model that takes them, with a reason before sending to a text model or exceeding a message's size", async () => {
    const { engine, e } = await setup([], undefined, { models: [{ id: "openai/gpt-5.4-mini", images: false }, { id: "anthropic/claude-sonnet", images: true }] });
    const picture = { mediaType: "image/png" as const, data: "iVBORw0KGgo=" };
    expect(await engine.send("kite", "look", "p1", [picture])).toMatchObject({ ok: false, why: expect.stringContaining("model can't read pictures") });
    const big = { ...picture, data: "A".repeat(4 * 1024 * 1024) };
    expect(await engine.send("juniper", "look", "p2", [big, big])).toMatchObject({ ok: false, why: expect.stringContaining("too large") });
    expect(e.calls().filter((c) => c.method === "user.send")).toHaveLength(0);
    expect(await engine.send("juniper", "look", "p3", [picture])).toEqual({ ok: true });
    expect(e.calls().find((c) => c.method === "user.send")?.params).toMatchObject({ images: [picture] });
  });

  test("files go with the words, and the engine's own sentence about a refused file is the reason shown, as it is", async () => {
    const { engine } = await setup();
    expect(await engine.send("kite", "see this", "m2", [], [{ path: "/Users/x/a.pdf" }])).toEqual({ ok: true });
    const many = Array.from({ length: 11 }, (_, i) => ({ path: `/Users/x/f${i}.txt` }));
    expect(await engine.send("kite", "too many", "m3", [], many)).toEqual({ ok: false, why: "A message can carry at most 10 files; you picked 11." });
    expect(await engine.send("nobody", "x", "m4")).toEqual({ ok: false, why: "The engine didn't take the message." });
  });
});

describe("a bot's own choices", () => {
  test("every plugin's bot-scoped settings for one bot, from bot.pluginSettings, drawn from their schema", async () => {
    const { engine } = await setup();
    const rows = await engine.botSettings("juniper");
    if ("waiting" in rows) throw new Error("waiting");
    expect(rows.map((r) => `${r.pluginId}/${r.key}:${r.type}`)).toEqual(["moss/voice/provider:enum", "moss/voice/voice:enum", "moss/voice/model:enum", "moss/voice/silent:boolean"]);
    // A field whose choices its plugin names is a choice of those names.
    expect(rows[0]?.options).toEqual([{ value: "system", title: "This Mac" }, { value: "fish-audio", title: "Fish Audio" }]);
    expect(rows[1]?.options?.[0]).toEqual({ value: "fish:river", title: "River (Fish Audio)" });
    expect(rows[2]?.options?.[1]).toEqual({ value: "s3-pro-free", title: "S3 Pro Free", detail: "free", help: "68 languages, not Swahili." });
  });
});

describe("a bot's live picture", () => {
  test("a still picture's one frame, sent before picture.open's answer, is drawn (the moss unit's empty screen)", async () => {
    // One frame, published once, and no other for an hour.
    const { engine } = await setup([], { frameMs: 3_600_000, picturePng: Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64")) });
    const pics = await engine.pictures("juniper");
    if ("waiting" in pics || pics[0] === undefined) throw new Error(`no picture: ${JSON.stringify(pics)}`);
    const got: string[] = [];
    engine.onPictureFrame((f) => got.push(f.id));
    expect(await engine.openPicture(pics[0].id)).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(got).toEqual([pics[0].id]);
  });
});

describe("the pages' data (Plugins, Settings, a bot's Edit view)", () => {
  test("Settings' sign-ins name each plugin in words, never the engine's table of languages (it took the window down once)", async () => {
    const { engine } = await setup();
    const s = await engine.settings();
    if (s.signIns === "waiting") throw new Error("sign-ins waiting");
    expect(s.signIns.length).toBeGreaterThan(0);
    for (const r of s.signIns) expect(typeof r.name).toBe("string");
    expect(s.signIns.map((r) => r.name)).toContain("Fish Audio");
  });

  test("models carry their effort levels and default, read defensively: only non-empty strings, a default only when it is a level", async () => {
    const m = (id: string, extra: Record<string, unknown>) => ({ id, name: id, provider: "p", providerName: "P", plugin: "moss/model-p", signedIn: true, ...extra });
    const { engine } = await setup([], undefined, { models: [
      m("p/good", { efforts: ["low", "high"], defaultEffort: "high" }),
      m("p/stray-default", { efforts: ["low"], defaultEffort: "max" }),
      m("p/junk", { efforts: ["", 3, null, "medium"], defaultEffort: "medium" }),
      m("p/none", { efforts: [], defaultEffort: "high" }),
      m("p/missing", {}),
      m("p/not-a-list", { efforts: "high", defaultEffort: "high" }),
    ] });
    const rows = await engine.models();
    if ("waiting" in rows) throw new Error("waiting");
    const by = (id: string) => rows.find((r) => r.id === id)!;
    expect(by("p/good")).toMatchObject({ efforts: ["low", "high"], defaultEffort: "high" });
    expect(by("p/stray-default").efforts).toEqual(["low"]);
    expect(by("p/stray-default").defaultEffort).toBeUndefined();
    expect(by("p/junk")).toMatchObject({ efforts: ["medium"], defaultEffort: "medium" });
    for (const id of ["p/none", "p/missing", "p/not-a-list"]) { expect(by(id).efforts).toBeUndefined(); expect(by(id).defaultEffort).toBeUndefined(); }
  });

  test("tools with their declared default, the person's value and permission; models; a bot's record; edits", async () => {
    const { engine } = await setup();
    const plugins = await engine.plugins();
    if ("waiting" in plugins) throw new Error("waiting");
    const fill = plugins.find((p) => p.id === "moss/browser")?.tools.find((t) => t.tool === "Fill");
    expect(fill).toMatchObject({ availability: "off", declared: "on-demand", permission: "ask" });
    expect(plugins.find((p) => p.id === "opensky")?.tools.find((t) => t.tool === "Type")?.permission).toBe("deny");
    expect(await engine.setPermission("opensky", "Type", "ask")).toBe(true);
    const models = await engine.models();
    expect(Array.isArray(models) ? models.map((m) => m.ready) : models).toEqual([true, true, false]);
    expect(await engine.botRecord("juniper")).toMatchObject({ id: "juniper", name: "Juniper", model: "anthropic/claude-sonnet" });
    expect(await engine.editBot("juniper", { model: "anthropic/claude-haiku" })).toBe(true);
    expect(await engine.botRecord("juniper")).toMatchObject({ model: "anthropic/claude-haiku" });
    expect(await engine.signIn("fish-audio", 0, "dummy-key")).toEqual({ state: "signed-in" });
    expect(await engine.pictures("juniper")).toEqual([]);
  });
});

describe("presence and the router's placement", () => {
  test("in front showing Juniper: Juniper's card in the conversation, Kite's in the strip", async () => {
    const { client, engine } = await setup();
    const presence = new PresenceReporter(() => {}, 60_000);
    closers.push(() => presence.stop());
    presence.connected(client);
    presence.update({ focused: true, visible: true, showing: { kind: "bot", id: "juniper" } });
    await until(() => engine.view().cards.length === 2);
    const cards = new Map(engine.view().cards.map((c) => [c.id, c.place]));
    expect(cards.get("card_juniper_book")).toBe("conversation");
    expect(cards.get("card_kite_delete")).toBe("strip");
    // The engine's short question is the card's line behind the bell; an older engine's card says its own title there.
    expect(engine.view().cards.map((c) => [c.id, c.title])).toEqual([...cards.keys()].map((id) => [id, id === "card_kite_delete" ? "Run a command?" : "Submit the booking form?"]));
    // Closed to the menu bar: both wait, and the window draws neither.
    presence.update({ focused: false, visible: false, showing: { kind: "bot", id: "juniper" } });
    await until(() => engine.view().cards.length === 0);
    expect(engine.placementOf("card_kite_delete")).toEqual({ kind: "elsewhere", tells: "host" });
    // Open again behind another app: both are where they were.
    presence.update({ focused: false, visible: true, showing: { kind: "bot", id: "juniper" } });
    await until(() => engine.view().cards.length === 2);
    expect(new Map(engine.view().cards.map((c) => [c.id, c.place]))).toEqual(cards);
  });

  test("a connection follows the events BEFORE it lists the cards: one raised in between, and one waiting at connect, are both placed and drawn, once", async () => {
    const { e, client } = await setup();
    const presence = new PresenceReporter(() => {}, 60_000);
    closers.push(() => presence.stop());
    presence.connected(client);
    presence.update({ focused: true, visible: true, showing: { kind: "bot", id: "juniper" } });
    // A new connection (a first connect or a reconnect): a card raised after its subscribe, before its list is answered.
    const raced = sealedCard({ id: "card_juniper_raced", kind: "tool", computer: "Studio", session: "bot:juniper", bot: "juniper", origin: "user", issuedAt: Date.now(), expiresAt: null, fields: { title: { type: "text", text: "Raced" } }, options: [{ id: "allow_once", kind: "approve", label: "Approve" }, { id: "deny", kind: "deny", label: "Deny" }] } as never);
    e.beforeCardList(() => e.raise(raced));
    for (const round of ["first", "again"]) {
      const conn = (await dial(daemonEndpoint(e.home)))!;
      closers.push(() => conn.close());
      await conn.request("protocol.prove", { nonce: "n" });
      await conn.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
      const fresh = new MossEngine(new SealedFrames("moss"));
      conn.onNotification((m, p) => fresh.notification(m, p));
      fresh.setConnection("connected");
      const from = e.calls().length;
      await fresh.attach(conn);
      const mine = e.calls().slice(from).map((c) => c.method);
      expect({ round, order: mine.indexOf("events.subscribe") < mine.indexOf("card.list") && mine.indexOf("events.subscribe") >= 0 }).toEqual({ round, order: true });
      await until(() => fresh.view().cards.some((c) => c.id === "card_juniper_raced"));
      const ids = fresh.view().cards.map((c) => c.id);
      // The one that was waiting at connect (the fixtures' Juniper card) and the raced one, each placed and drawn once.
      expect(ids.filter((id) => id === "card_juniper_book")).toHaveLength(1);
      expect(ids.filter((id) => id === "card_juniper_raced")).toHaveLength(1);
      expect(fresh.placementOf("card_juniper_raced")).toEqual({ kind: "conversation", program: "moss", window: "main" });
    }
  });

  test("a reconnect reads the placements again", async () => {
    const { e, client, engine } = await setup();
    const presence = new PresenceReporter(() => {}, 60_000);
    closers.push(() => presence.stop());
    presence.connected(client);
    presence.update({ focused: true, visible: true, showing: { kind: "bot", id: "kite" } });
    await until(() => engine.view().cards.length === 2);
    // A second connection (MOSS restarted, or the engine did): no `card_placed` comes for what is already placed.
    const again = (await dial(daemonEndpoint(e.home)))!;
    closers.push(() => again.close());
    await again.request("protocol.prove", { nonce: "n" });
    await again.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
    const fresh = new MossEngine(new SealedFrames("moss"));
    fresh.setConnection("connected");
    await fresh.attach(again);
    expect(fresh.placementOf("card_kite_delete")).toEqual({ kind: "conversation", program: "moss", window: "main" });
  });

  test("presence goes on every change and on the beat", async () => {
    const { e, client } = await setup();
    const presence = new PresenceReporter(() => {}, 40);
    closers.push(() => presence.stop());
    presence.update({ focused: true, visible: true, showing: null });
    presence.connected(client);
    const count = () => e.calls().filter((x) => x.method === "presence.report").length;
    await until(() => count() >= 3, 1_000);
    presence.update({ focused: false, visible: true, showing: null });
    const reports = e.calls().filter((x) => x.method === "presence.report").map((x) => x.params as { windows: { focused: boolean }[] });
    await until(() => e.calls().filter((x) => x.method === "presence.report").some((x) => (x.params as { windows: { focused: boolean }[] }).windows[0]?.focused === false));
    expect(reports[0]?.windows[0]).toMatchObject({ window: "main", focused: true, visible: true, showing: null });
  });
});

describe("placements: an event always wins over a snapshot", () => {
  /** A client whose `card.placement` answers wait until the test lets each go; everything else answers at once. */
  function heldClient(card: unknown) {
    const answers: ((v: unknown) => void)[] = [];
    const client = {
      request: async <T,>(method: string): Promise<T> => {
        const plain: Record<string, unknown> = {
          "events.subscribe": { ok: true }, "bot.records": { bots: [] }, "bot.summaries": { summaries: [] }, "activity.list": { activity: [] },
          "card.list": { cards: [card] }, "point.active.list": { points: [] }, "command.list": { commands: [] },
        };
        if (method === "card.placement") return new Promise<T>((r) => answers.push(r as (v: unknown) => void));
        return (plain[method] ?? {}) as T;
      },
    };
    return { client, answers };
  }
  const card = sealedCard({ id: "card_snap", kind: "tool", computer: "Studio", session: "bot:juniper", bot: "juniper", origin: "user", issuedAt: Date.now(), expiresAt: null, fields: { title: { type: "text", text: "Snap" } }, options: [{ id: "allow_once", kind: "approve", label: "Approve" }] } as never);
  const conversation = { kind: "conversation", program: "moss", window: "main" } as const;
  const strip = { kind: "strip", program: "moss", window: "main" } as const;

  test("a card_placed that comes before an older card.placement answer keeps its place", async () => {
    const { client, answers } = heldClient(card);
    const engine = new MossEngine(new SealedFrames("moss"));
    const attached = engine.attach(client);
    await until(() => answers.length === 1);
    // The router moves the card (an event), then the snapshot it took before arrives.
    engine.notification("core.event", { type: "card_placed", card: "card_snap", place: strip });
    answers[0]!({ placements: [{ card: "card_snap", place: conversation }] });
    await attached;
    expect(engine.placementOf("card_snap")).toEqual(strip);
  });

  test("a snapshot fills in a card no event placed, never one already resolved, and a reconnect starts fresh", async () => {
    const { client, answers } = heldClient(card);
    const engine = new MossEngine(new SealedFrames("moss"));
    const attached = engine.attach(client);
    await until(() => answers.length === 1);
    answers[0]!({ placements: [{ card: "card_snap", place: conversation }, { card: "card_gone", place: strip }] });
    await attached;
    expect(engine.placementOf("card_snap")).toEqual(conversation);
    // Resolved, then a late snapshot names it: it stays gone.
    engine.notification("core.event", { type: "card_resolved", id: "card_snap", outcome: "approved" });
    engine.notification("core.event", { type: "card_requested", card: { ...card, id: "card_other" } });
    await until(() => answers.length === 2);
    answers[1]!({ placements: [{ card: "card_snap", place: conversation }] });
    await new Promise((r) => setTimeout(r, 20));
    expect(engine.placementOf("card_snap")).toBeUndefined();
    // A reconnect: what the last connection's events said is forgotten; the new snapshot places it.
    engine.notification("core.event", { type: "card_placed", card: "card_gone", place: { kind: "elsewhere" } });
    const again = heldClient(card);
    const reattached = engine.attach(again.client);
    await until(() => again.answers.length === 1);
    again.answers[0]!({ placements: [{ card: "card_gone", place: strip }] });
    await reattached;
    expect(engine.placementOf("card_gone")).toEqual(strip);
  });
});

describe("opening a conversation misses nothing", () => {
  test("an empty one is followed first and read once more: a first message written in between is in the page", async () => {
    const calls: string[] = [];
    const nova = { id: "nova", name: "Nova", mainSession: "b_nova", madeBy: { kind: "user" }, createdAt: 1, instructionsBytes: 0 };
    let events: Record<string, unknown>[] = [];
    const client = {
      request: async <T,>(method: string, params?: unknown): Promise<T> => {
        if (method === "session.attach") {
          calls.push(`attach ${String((params as { since?: number }).since ?? "from now")}`);
          // Written after the first read and before the follow: neither would have it.
          if (events.length === 0) events = [{ type: "assistant_message", text: "Hello.", seq: 0, ts: 1, sessionId: "b_nova" }];
          return { lastSeq: 0 } as T;
        }
        if (method === "bot.conversation") { calls.push(`read ${events.length}`); return { session: "b_nova", events, hasMore: false } as T; }
        const plain: Record<string, unknown> = { "bot.records": { bots: [nova] }, "bot.summaries": { summaries: [] }, "activity.list": { activity: [] }, "card.list": { cards: [] }, "card.placement": { placements: [] } };
        return (plain[method] ?? {}) as T;
      },
    };
    const engine = new MossEngine(new SealedFrames("moss"));
    await engine.attach(client);
    const page = await engine.conversation("nova");
    if ("waiting" in page) throw new Error("waiting");
    expect(page.messages.map((m) => m.text)).toEqual(["Hello."]);
    expect(calls).toEqual(["read 0", "attach from now", "read 1", "attach 0"]);
  });
});

describe("a bot's record: an event always wins over an answer taken before it", () => {
  function heldRecords() {
    const answers: ((v: unknown) => void)[] = [];
    const nova = { id: "nova", name: "Nova", mainSession: "b_nova", madeBy: { kind: "user" }, createdAt: 1, instructionsBytes: 0 };
    let holding = false;
    const client = {
      request: async <T,>(method: string): Promise<T> => {
        if (method === "bot.records" && holding) return new Promise<T>((r) => answers.push(r as (v: unknown) => void));
        const plain: Record<string, unknown> = { "events.subscribe": { ok: true }, "bot.records": { bots: [nova] }, "bot.summaries": { summaries: [] }, "activity.list": { activity: [] }, "card.list": { cards: [] }, "card.placement": { placements: [] }, "point.active.list": { points: [] }, "command.list": { commands: [] } };
        return (plain[method] ?? {}) as T;
      },
    };
    return { client, answers, nova, hold: () => { holding = true; } };
  }

  test("a Settings read answered after the bot was archived doesn't bring it back to the list (the archive row's flake)", async () => {
    const { client, answers, nova, hold } = heldRecords();
    const engine = new MossEngine(new SealedFrames("moss"));
    await engine.attach(client);
    expect(engine.view().bots.map((b) => b.id)).toEqual(["nova"]);
    hold();
    const page = engine.botRecord("nova");
    await until(() => answers.length === 1);
    // Archived while the page's read is on its way; then the read's answer, taken before, arrives.
    engine.notification("core.event", { type: "bot_record_removed", id: "nova" });
    answers[0]!({ bots: [nova] });
    expect(await page).toEqual({ waiting: true });
    expect(engine.view().bots).toEqual([]);
  });

  test("a bot's visual answers switch comes through as the engine's record has it, and is left out when the record has none", async () => {
    const { client, nova } = heldRecords();
    const engine = new MossEngine(new SealedFrames("moss"));
    await engine.attach(client);
    expect(await engine.botRecord("nova")).not.toHaveProperty("visualAnswers");
    const off = { request: async <T,>(method: string): Promise<T> => (method === "bot.records" ? ({ bots: [{ ...nova, visualAnswers: false }] } as T) : client.request<T>(method)) };
    const engine2 = new MossEngine(new SealedFrames("moss"));
    await engine2.attach(off);
    expect(await engine2.botRecord("nova")).toMatchObject({ id: "nova", visualAnswers: false });
  });

  test("a read that fails (an engine too busy to answer in time) shows the record the events keep (the editor row's flake)", async () => {
    const { client, nova } = heldRecords();
    const engine = new MossEngine(new SealedFrames("moss"));
    await engine.attach(client);
    const failing = { request: async <T,>(method: string): Promise<T> => { if (method === "bot.records") throw new Error("timed out"); return client.request<T>(method); } };
    (engine as unknown as { client: unknown }).client = failing;
    expect(await engine.botRecord("nova")).toMatchObject({ id: "nova", name: nova.name });
  });
});

describe("MOSS with the background host (lane HS)", () => {
  test("Quit tells the engine pair.quit with no hand-over; a quit the engine asked for, or a closed window on macOS, tells nothing", async () => {
    const { tellQuit, windowsClosedQuits } = await import("../src/main/quit");
    const { e, client } = await setup();
    const lines: string[] = [];
    expect(await tellQuit({ client, engineAsked: false, log: (l) => lines.push(l) })).toBe("told");
    expect(e.calls().filter((c) => c.method === "pair.quit").map((c) => c.params)).toEqual([{ handOver: false }]);
    expect(await tellQuit({ client, engineAsked: true, log: (l) => lines.push(l) })).toBe("not-told");
    expect(await tellQuit({ client: undefined, engineAsked: false, log: (l) => lines.push(l) })).toBe("not-told");
    expect(e.calls().filter((c) => c.method === "pair.quit")).toHaveLength(1);
    // Closing MOSS's last window on macOS keeps MOSS running: no quit, so nothing is told.
    expect(windowsClosedQuits("darwin", false)).toBe(false);
    expect(windowsClosedQuits("linux", false)).toBe(true);
    expect(windowsClosedQuits("darwin", true)).toBe(true);
  });

  test("a host the engine gave up on is one plain notice in the window, from host.status at connect and from host_changed", async () => {
    const { HOST_DOWN_NOTICE } = await import("../src/main/engine");
    const { engine } = await setup();
    expect(engine.view().notice).toBeUndefined();
    engine.notification("core.event", { type: "host_changed", state: "absent", crashes: 3, since: 1, gaveUp: true });
    expect(engine.view().notice).toBe(HOST_DOWN_NOTICE);
    engine.notification("core.event", { type: "host_changed", state: "running", crashes: 0, since: 2 });
    expect(engine.view().notice).toBeUndefined();
    const h = mkdtempSync(join(tmpdir(), "ma-host-"));
    homes.push(h);
    const e2 = await startFakeEngine({ home: h, host: { state: "absent", crashes: 3, since: 1, gaveUp: true } });
    closers.push(() => e2.close());
    const c2 = (await dial(daemonEndpoint(h)))!;
    closers.push(() => c2.close());
    await c2.request("protocol.prove", { nonce: "n" });
    await c2.request("protocol.hello", mossHello(e2.token, "0.124.0", 1));
    const fresh = new MossEngine(new SealedFrames("moss"));
    await fresh.attach(c2);
    expect(fresh.view().notice).toBe(HOST_DOWN_NOTICE);
  });

  test("a card no engine's notice tells (a routine's run in a side thread) is told by MOSS while it waits and no host runs; a bot's own conversation has the engine's notice", async () => {
    const { engine } = await setup();
    const told: { id: string; botName?: string }[] = [];
    engine.onOwnChange((id, _notice, botName) => told.push({ id, ...(botName !== undefined ? { botName } : {}) }));
    engine.notification("core.event", { type: "host_changed", state: "absent" });
    const { sealedCard } = await import("./fake-engine/fixtures");
    const raise = (id: string, session: string) => {
      engine.notification("core.event", { type: "card_requested", card: sealedCard({ id, kind: "tool", computer: "Studio", bot: "juniper", session, origin: "routine", issuedAt: Date.now(), expiresAt: null, fields: { title: { type: "text", text: "Run a command?" } }, options: [{ id: "deny", kind: "deny", label: "Deny" }, { id: "approve", kind: "approve", label: "Allow" }] } as never) });
      engine.notification("core.event", { type: "card_placed", card: id, place: { kind: "elsewhere", tells: session.startsWith("t_") ? "moss" : "code" } });
    };
    raise("card_side", "t_run1");
    raise("card_own_chat", "b_juniper");
    expect(told).toEqual([{ id: "card_side", botName: "Juniper" }]);
    expect(engine.botAsking("card_side")).toBe("juniper");
    // The host tells it once it runs: MOSS's own goes.
    const gone: string[] = [];
    engine.onOwnChangeElsewhere((id) => gone.push(id));
    engine.notification("core.event", { type: "card_placed", card: "card_side", place: { kind: "elsewhere", tells: "host" } });
    expect(gone).toEqual(["card_side"]);
    // What the engine's own notice tells (a bot's card in its conversation) MOSS says only where the engine names it: nobody else there shows that notice.
    engine.notification("core.event", { type: "card_placed", card: "card_own_chat", place: { kind: "strip", program: "moss", window: "main" } });
    expect(told).toHaveLength(1);
    engine.notification("core.event", { type: "card_placed", card: "card_own_chat", place: { kind: "strip", program: "moss", window: "main", tells: "moss" } });
    expect(told.splice(1)).toEqual([{ id: "card_own_chat", botName: "Juniper" }]);
    // An unknown or answered card is never told; one waits until its answer, wherever that is given.
    engine.notification("core.event", { type: "card_placed", card: "card_nobody", place: { kind: "elsewhere", tells: "moss" } });
    expect(told).toHaveLength(1);
    expect([engine.cardWaits("card_side"), engine.cardWaits("card_nobody")]).toEqual([true, false]);
    engine.notification("core.event", { type: "card_resolved", id: "card_side", outcome: "approved" });
    expect(engine.cardWaits("card_side")).toBe(false);
  });
});

describe("a change the person made themselves (a device added)", () => {
  const addCard = async () => {
    const { ADD_CARD_ROW_LABELS, ADD_CARD_WORDS_LEAD } = await import("@waifucave/moss-protocol");
    const { sealedCard } = await import("./fake-engine/fixtures");
    return sealedCard({
      id: "card_pair_x", kind: "change", change: "device-add", computer: null, origin: "user", issuedAt: Date.now(), expiresAt: null,
      fields: {
        title: { type: "text", text: "Add this device?" },
        what: { type: "text", text: `${ADD_CARD_WORDS_LEAD}apple river lantern cobalt` },
        detail: { type: "rows", rows: [{ label: ADD_CARD_ROW_LABELS.name, value: "Pixel", name: true }, { label: ADD_CARD_ROW_LABELS.kind, value: "phone" }] },
      },
      options: [{ id: "deny", kind: "deny", label: "Don't add" }, { id: "approve", kind: "approve", label: "Add" }],
    } as never);
  };

  test("a device placement that precedes the card still reaches the background notifier", async () => {
    const { engine } = await setup();
    const seen: string[] = [];
    engine.onOwnChange(id => seen.push(id));
    const card = await addCard();
    engine.notification("core.event", { type: "card_placed", card: card.id, place: { kind: "strip", program: "moss", window: "main" } });
    engine.notification("core.event", { type: "card_requested", card });
    expect(seen).toEqual([card.id]);
  });

  test("a plugin added in a terminal, with no window open: told once by a notification, and not while the background host tells it; an agent's the same way", async () => {
    const { engine } = await setup();
    const own: string[] = [];
    engine.onOwnChange((id) => own.push(id));
    const raise = async (id: string, more: object) => {
      engine.notification("core.event", { type: "card_requested", card: { ...await addCard(), id, change: undefined, ...more } });
      engine.notification("core.event", { type: "card_placed", card: id, place: { kind: "elsewhere" } });
    };
    engine.notification("core.event", { type: "host_changed", state: "absent" });
    await raise("card_plug1", { kind: "plugin-ok" });
    await raise("card_tool9", { kind: "tool", origin: "bot", bot: "luna" });
    expect(own).toEqual(["card_plug1", "card_tool9"]);
    engine.notification("core.event", { type: "host_changed", state: "running" });
    await raise("card_plug2", { kind: "plugin-ok" });
    expect(own).toEqual(["card_plug1", "card_tool9"]);
    // In the window's strip it is the person's own, for Settings and the bell.
    engine.notification("core.event", { type: "card_placed", card: "card_plug2", place: { kind: "strip", program: "moss", window: "main" } });
    expect(engine.view().cards.find((c) => c.id === "card_plug2")).toMatchObject({ mine: true, place: "strip" });
    expect(own).toEqual(["card_plug1", "card_tool9", "card_plug2"]);
  });

  test("the host given up while a card waits for a window: MOSS tells it then, once; a card in a bot's conversation has the bot's own notification", async () => {
    const { engine } = await setup();
    const own: string[] = [];
    engine.onOwnChange((id) => own.push(id));
    engine.notification("core.event", { type: "host_changed", state: "running" });
    for (const [id, more] of [["card_plug5", {}], ["card_plug6", { bot: "luna", session: "b_luna" }]] as const) {
      engine.notification("core.event", { type: "card_requested", card: { ...await addCard(), id, kind: "plugin-ok", change: undefined, fields: {}, ...more } });
      engine.notification("core.event", { type: "card_placed", card: id, place: { kind: "elsewhere" } });
    }
    engine.notification("core.event", { type: "host_changed", state: "restarting" });
    expect(own).toEqual([]);
    engine.notification("core.event", { type: "host_changed", state: "absent", gaveUp: true });
    engine.notification("core.event", { type: "host_changed", state: "absent", gaveUp: true });
    expect(own).toEqual(["card_plug5"]);
  });

  test("one notification for a card that moves: MOSS behind tells it, minimised the background host does and MOSS's goes; without a host MOSS's stays", async () => {
    const { engine } = await setup();
    const told: string[] = [];
    engine.onOwnChange((id) => told.push(`told ${id}`));
    engine.onOwnChangeElsewhere((id) => told.push(`gone ${id}`));
    const at = (place: object) => engine.notification("core.event", { type: "card_placed", card: "card_plug7", place });
    engine.notification("core.event", { type: "card_requested", card: { ...await addCard(), id: "card_plug7", kind: "plugin-ok", change: undefined, fields: {} } });
    at({ kind: "strip", program: "moss", window: "main" });
    expect([told.splice(0), engine.tellsOwn("card_plug7")]).toEqual([["told card_plug7"], true]);
    at({ kind: "elsewhere", tells: "host" });
    expect([told.splice(0), engine.tellsOwn("card_plug7")]).toEqual([["gone card_plug7"], false]);
    at({ kind: "elsewhere", tells: "moss" });
    expect(told.splice(0)).toEqual(["told card_plug7"]);
    at({ kind: "strip", program: "code", window: "main" });
    expect(told.splice(0)).toEqual(["gone card_plug7"]);
  });

  test("a coding agent's card names the session it opens, a bot's own card none", async () => {
    const { engine } = await setup();
    for (const [id, kind] of [["card_agent1", "agent-permission"], ["card_tool1", "tool"]] as const) {
      engine.notification("core.event", { type: "card_requested", card: { ...await addCard(), id, kind, change: undefined, session: "coding_one", bot: "luna" } });
      engine.notification("core.event", { type: "card_placed", card: id, place: { kind: "strip", program: "moss", window: "main" } });
    }
    const rows = engine.view().cards.filter((c) => c.id !== undefined && c.id.startsWith("card_"));
    expect(rows.find((c) => c.id === "card_agent1")?.session).toBe("coding_one");
    expect(rows.find((c) => c.id === "card_tool1")).toBeDefined();
    expect(rows.find((c) => c.id === "card_tool1")?.session).toBeUndefined();
  });

  test("placed in this window's strip, or waiting for a window, it is told to the app (the app notifies without raising or opening the window); the notice names the device and never the words", async () => {
    const { engine } = await setup();
    const told: { id: string; notice?: { title: string; body: string } }[] = [];
    engine.onOwnChange((id, notice) => told.push({ id, ...(notice !== undefined ? { notice } : {}) }));
    // (No background host here: while there is one it tells what waits for a window, once.)
    engine.notification("core.event", { type: "host_changed", state: "absent" });
    engine.notification("core.event", { type: "card_requested", card: await addCard() });
    engine.notification("core.event", { type: "card_placed", card: "card_pair_x", place: { kind: "strip", program: "moss", window: "main" } });
    engine.notification("core.event", { type: "card_placed", card: "card_pair_x", place: { kind: "elsewhere" } });
    expect(told.map((t) => t.id)).toEqual(["card_pair_x", "card_pair_x"]);
    expect(told[0]!.notice?.title).toBe("Pixel wants to join");
    expect(JSON.stringify(told)).not.toMatch(/apple|river|lantern|cobalt/);
    // A strip in the other program's window is that program's to handle.
    engine.notification("core.event", { type: "card_placed", card: "card_pair_x", place: { kind: "strip", program: "code", window: "main" } });
    expect(told).toHaveLength(2);
  });
});

describe("the status line's inputs", () => {
  test("what the open bot is doing comes in the engine's words, goes at its turn's end, and is no message", async () => {
    const { e, engine } = await setup([], undefined, { running: { juniper: { name: "mcp__moss__Browser", argsJson: JSON.stringify({ url: "https://www.example.com/a?secret=1" }), displayTitle: "Page reader" } } });
    const messages: string[] = [];
    engine.onMessage((_b, m) => messages.push(m.text));
    const step = () => engine.view().bots.find((b) => b.id === "juniper")?.step;
    expect(step()).toBeUndefined();
    await engine.conversation("juniper");
    await until(() => step() === "Using the browser");
    e.hear("juniper", { type: "turn_step", seq: 9, ts: 1, text: null });
    await until(() => step() === null);
    e.hear("juniper", { type: "turn_step", seq: 9, ts: 1, text: "Comparing two fares" });
    await until(() => step() === "Comparing two fares");
    // In a Japanese window MOSS's own words are Japanese, by their key; what the model calls its own work stays.
    setWindowStrings({ lang: "ja", strings: {} });
    try {
      e.hear("juniper", { type: "turn_step", seq: 9, ts: 1, text: "Reading notes.md", told: { key: "step.readingNamed", names: { a: "notes.md" } } });
      await until(() => step() === "notes.mdを読んでいます");
      e.hear("juniper", { type: "turn_step", seq: 9, ts: 1, text: "Checking the agents of the week" });
      await until(() => step() === "Checking the agents of the week");
    } finally { setWindowStrings(EMPTY_STRINGS); }
    e.hear("juniper", { type: "turn_completed", seq: 10, ts: 2, threadId: "main", stopReason: "end_turn", inputTokens: 0, outputTokens: 0 });
    await until(() => step() === undefined);
    expect(JSON.stringify(engine.view())).not.toContain("secret");
    expect(messages).toEqual([]);
  });

  test("an answer is one message that grows by whole bubbles, and its own message takes its place", async () => {
    const { e, engine } = await setup();
    await engine.conversation("juniper");
    const heard: Record<string, unknown>[] = [];
    engine.onMessage((_b, m) => heard.push({ text: m.text, coming: m.coming, came: m.came, stood: m.stood, id: m.id, replyTo: m.replyTo, thread: m.thread, replied: m.replied }));
    const replyTo = { message: "m4-aaaaa", thread: "m2-aaaaa", said: { by: "person", text: "and Tuesday?" } };
    const bubble = (text: string, first: boolean) => e.hear("juniper", { type: "reply_bubble", seq: 9, ts: 1, text, first, ...(first ? { replyTo } : {}) });
    bubble("Cut off before it began.", false);
    // Heard before anything of the turn: there already when this window came.
    await until(() => { if (heard.length === 0) bubble("One.\n\n", true); return heard.length > 0; });
    expect(heard[0]).toMatchObject({ text: "One.\n\n", coming: true, stood: true });
    bubble("Two.\n\n", false);
    await until(() => heard.at(-1)!.text === "One.\n\nTwo.\n\n");
    // Which message it answers is said with its first bubble, and holds for all of them.
    const session = String(heard[0]!.id).split(":coming:")[0];
    expect(heard.at(-1)).toMatchObject({ coming: true, stood: true, id: heard[0]!.id, replyTo: `${session}:4`, thread: `${session}:2`, replied: { from: "user", text: "and Tuesday?" } });
    e.hear("juniper", { type: "assistant_message", seq: 10, ts: 2, threadId: "main", text: "One.\n\nTwo.\n\nThree." });
    await until(() => heard.at(-1)!.came === true);
    expect(heard.at(-1)).toMatchObject({ text: "One.\n\nTwo.\n\nThree.", came: true, coming: undefined });
    // The next turn's answer comes while the person is here.
    e.hear("juniper", { type: "turn_step", seq: 11, ts: 3, text: "Thinking" });
    bubble("Four.\n\n", true);
    await until(() => heard.at(-1)!.text === "Four.\n\n");
    expect(heard.at(-1)).toMatchObject({ text: "Four.\n\n", coming: true, stood: undefined });
  });
});

describe("a bot's question (AskUserQuestion)", () => {
  const Q = { type: "question_asked", callId: "call_1", questions: [{ question: "Which model should the agent use?", header: "Model", multiSelect: false, options: [{ label: "Codex's default (Recommended)", description: "Whatever Codex picks." }, { label: "Use opus" }, { label: "Hold off" }] }] };
  const TEXT = "Which model should the agent use?";
  const questionsOf = async (engine: MossEngine, bot = "kite") => {
    const page = await engine.conversation(bot);
    if ("waiting" in page) throw new Error("waiting");
    return page.messages.filter((m) => m.from === "question");
  };

  test("a question already waiting when the conversation is read is in it, pending, with its options", async () => {
    const { e, engine } = await setup();
    e.say("kite", Q);
    const [m] = await questionsOf(engine);
    expect(m).toMatchObject({ from: "question", text: "", question: { callId: "call_1", state: "pending" } });
    expect(m!.question!.questions[0]).toMatchObject({ question: TEXT, header: "Model", multiSelect: false });
    expect(m!.question!.questions[0]!.options.map((o) => o.label)).toEqual(["Codex's default (Recommended)", "Use opus", "Hold off"]);
    expect(m!.question!.questions[0]!.options[0]!.description).toBe("Whatever Codex picks.");
  });

  test("an answer goes to the engine as session.answer on the bot's session; the question reads answered at once and the engine's own event says the same", async () => {
    const { e, engine } = await setup();
    const got: { id: string; state: string; answers?: Record<string, string> }[] = [];
    engine.onMessage((_b, m) => { if (m.from === "question") got.push({ id: m.id, state: m.question!.state, ...(m.question!.answers !== undefined ? { answers: m.question!.answers } : {}) }); });
    await engine.conversation("kite");
    await new Promise((r) => setTimeout(r, 30));
    e.say("kite", Q);
    await until(() => got.length === 1);
    expect(got[0]).toMatchObject({ state: "pending" });
    // Words the card didn't ask are refused before the engine sees them.
    expect(await engine.answerQuestion("kite", "call_1", { "something else": "x" })).toEqual({ ok: false, why: "That isn't what the question asked." });
    expect(e.calls().filter((c) => c.method === "session.answer")).toEqual([]);
    expect(await engine.answerQuestion("kite", "call_1", { [TEXT]: "Use opus" })).toEqual({ ok: true });
    const call = e.calls().find((c) => c.method === "session.answer")!;
    expect(call.params).toMatchObject({ id: e.bots.get("kite")!.mainSession, callId: "call_1", answers: { [TEXT]: "Use opus" } });
    await until(() => got.length >= 2);
    expect(got.at(-1)).toEqual({ id: got[0]!.id, state: "answered", answers: { [TEXT]: "Use opus" } });
    // It no longer waits: a second answer is refused in words, and the page now reads it answered.
    expect(await engine.answerQuestion("kite", "call_1", { [TEXT]: "Hold off" })).toEqual({ ok: false, why: "That question isn't open any more." });
    const [m] = await questionsOf(engine);
    expect(m!.question).toMatchObject({ state: "answered", answers: { [TEXT]: "Use opus" } });
  });

  test("answered elsewhere (a phone, MOSS Code, the terminal), run out of time or withdrawn: the same message changes in place", async () => {
    const { e, engine } = await setup();
    const got: Record<string, string> = {};
    const states: string[] = [];
    engine.onMessage((_b, m) => { if (m.from === "question") { got[m.id] = m.question!.state; states.push(`${m.question!.callId}:${m.question!.state}`); } });
    await engine.conversation("kite");
    await new Promise((r) => setTimeout(r, 30));
    e.say("kite", { ...Q, callId: "a" });
    e.say("kite", { ...Q, callId: "b" });
    e.say("kite", { ...Q, callId: "c" });
    await until(() => states.length === 3);
    e.say("kite", { type: "question_resolved", callId: "a", answers: { [TEXT]: "Hold off" }, by: "device:phone" });
    e.say("kite", { type: "question_resolved", callId: "b", answers: {}, by: "timeout" });
    await until(() => states.includes("a:answered") && states.includes("b:expired"));
    // A turn's end does not touch an open question: it stays open until the person answers or skips it.
    e.say("kite", { type: "turn_completed", stopReason: "end_turn" });
    await new Promise((r) => setTimeout(r, 30));
    expect(states).not.toContain("c:withdrawn");
    // An older engine's abort (a stop) still reads withdrawn.
    e.say("kite", { type: "question_resolved", callId: "c", answers: {}, by: "aborted" });
    await until(() => states.includes("c:withdrawn"));
    expect(Object.keys(got).length).toBe(3);
    expect(await engine.answerQuestion("kite", "c", { [TEXT]: "Hold off" })).toMatchObject({ ok: false });
    // A fresh read of the conversation tells the same.
    const read = Object.fromEntries((await questionsOf(engine)).map((m) => [m.question!.callId, m.question!.state]));
    expect(read).toEqual({ a: "answered", b: "expired", c: "withdrawn" });
  });

  test("a question stays open when its turn ends and when the conversation is read again; an old withdrawal stays withdrawn; one asked again after it is open", async () => {
    const { e, engine } = await setup();
    e.say("kite", { ...Q, callId: "open" });
    e.say("kite", { type: "turn_completed", stopReason: "end_turn" });
    e.say("kite", { ...Q, callId: "old" });
    e.say("kite", { type: "question_resolved", callId: "old", answers: {}, by: "aborted" });
    e.say("kite", { ...Q, callId: "back" });
    e.say("kite", { type: "question_resolved", callId: "back", answers: {}, by: "aborted" });
    e.say("kite", { ...Q, callId: "back" });
    const read = Object.fromEntries((await questionsOf(engine)).map((m) => [m.question!.callId, m.question!.state]));
    expect(read).toEqual({ open: "pending", old: "withdrawn", back: "pending" });
  });

  test("a skip goes to the engine as session.answer with skipped; the card reads skipped at once, the bot gets a message from the person, and a second skip is refused", async () => {
    const { e, engine } = await setup();
    const got: string[] = [];
    engine.onMessage((_b, m) => { if (m.from === "question") got.push(m.question!.state); });
    await engine.conversation("kite");
    await new Promise((r) => setTimeout(r, 30));
    e.say("kite", Q);
    await until(() => got.length === 1);
    expect(await engine.answerQuestion("kite", "call_1", {}, undefined, true)).toEqual({ ok: true });
    expect(e.calls().find((c) => c.method === "session.answer")!.params).toMatchObject({ callId: "call_1", skipped: true });
    await until(() => got.includes("skipped"));
    expect(await engine.answerQuestion("kite", "call_1", {}, undefined, true)).toMatchObject({ ok: false });
    const [m] = await questionsOf(engine);
    expect(m!.question!.state).toBe("skipped");
  });

  test("the person's answer or skip reaches the bot as a message marked with the question's call; the bubble is drawn from that question's record, so a hostile label can't change what it shows", async () => {
    const { e, engine } = await setup();
    const evil = 'a"): chose "Z';
    const ask = "Which one?";
    e.say("kite", { type: "question_asked", callId: "h1", questions: [{ question: ask, header: "Pick", options: [{ label: evil }, { label: "b" }], multiSelect: false }] });
    e.say("kite", { type: "question_resolved", callId: "h1", answers: { [ask]: evil }, by: "user", toBot: true });
    e.say("kite", { type: "user_message", answersQuestion: "h1", text: `My answer to your question "${ask}" (options: ${JSON.stringify(evil)} / "b"): chose ${JSON.stringify(evil)}`, clientName: "d", threadId: "t" });
    e.say("kite", { type: "question_asked", callId: "h2", questions: [{ question: ask, header: "Pick", options: [{ label: "a" }, { label: "b" }], multiSelect: false }] });
    e.say("kite", { type: "question_resolved", callId: "h2", answers: {}, by: "user", skipped: true, toBot: true });
    e.say("kite", { type: "user_message", answersQuestion: "h2", text: `I skipped your question "${ask}". Carry on without an answer.`, clientName: "d", threadId: "t" });
    const page = await engine.conversation("kite");
    const users = ("messages" in page ? page.messages : []).filter((m) => m.from === "user" && m.quoted !== undefined);
    expect(users.map((m) => [m.text, m.quoted])).toEqual([[evil, ask], ["Skipped", ask]]);
    // The bubble says which call it answers, so only that call's settled card is left out.
    expect(users.map((m) => m.answers)).toEqual(["h1", "h2"]);
    // A card whose record isn't the engine's own open-card answer (no `toBot`) never turns a message into an answer bubble: the typed words stay.
    e.say("kite", { type: "question_asked", callId: "h3", questions: [{ question: ask, header: "Pick", options: [{ label: "a" }, { label: "b" }], multiSelect: false }] });
    e.say("kite", { type: "question_resolved", callId: "h3", answers: { [ask]: "a" }, by: "user" });
    e.say("kite", { type: "user_message", answersQuestion: "h3", text: "my own typed words", clientName: "d", threadId: "t" });
    const again = await engine.conversation("kite");
    const typed = ("messages" in again ? again.messages : []).find((m) => m.text === "my own typed words");
    expect(typed).toMatchObject({ from: "user", text: "my own typed words" });
    expect(typed?.quoted).toBeUndefined();
    // Without the mark, a message is drawn as typed.
    expect(messageOf({ type: "user_message", seq: 3, sessionId: "s", ts: 1, text: "I skipped your question" }, () => ({ text: "x", answered: [] }))).toMatchObject({ text: "I skipped your question" });
  });

  test("a card with several questions is one bubble with each answer under its question; a skip says Skipped for each; what the bot reads is not changed", async () => {
    const { e, engine } = await setup();
    const q1 = "Which one?";
    const q2 = "Which folder?";
    const opts = [{ label: "a" }, { label: "b" }];
    e.say("kite", { type: "question_asked", callId: "m1", questions: [{ question: q1, header: "One", options: opts, multiSelect: false }, { question: q2, header: "Two", options: opts, multiSelect: false }] });
    e.say("kite", { type: "question_resolved", callId: "m1", answers: { [q1]: "a", [q2]: "b" }, by: "user", toBot: true });
    e.say("kite", { type: "user_message", answersQuestion: "m1", text: "My answer to your questions", clientName: "d", threadId: "t" });
    e.say("kite", { type: "question_asked", callId: "m2", questions: [{ question: q1, header: "One", options: opts, multiSelect: false }, { question: q2, header: "Two", options: opts, multiSelect: false }] });
    e.say("kite", { type: "question_resolved", callId: "m2", answers: {}, by: "user", skipped: true, toBot: true });
    e.say("kite", { type: "user_message", answersQuestion: "m2", text: "I skipped your questions", clientName: "d", threadId: "t" });
    const page = await engine.conversation("kite");
    const users = ("messages" in page ? page.messages : []).filter((m) => m.from === "user" && m.quoted !== undefined);
    expect(users.map((m) => m.text)).toEqual([`${q1}\na\n\n${q2}\nb`, `${q1}\nSkipped\n\n${q2}\nSkipped`]);
    expect(users[0]!.answered).toEqual([{ question: q1, answer: "a" }, { question: q2, answer: "b" }]);
  });

  test("Stop interrupts the bot's one conversation", async () => {
    const { e, engine } = await setup();
    expect(await engine.stop("kite")).toEqual({ ok: true });
    expect(e.calls().find((c) => c.method === "session.interrupt")!.params).toEqual({ id: e.bots.get("kite")!.mainSession });
    expect(await engine.stop("nobody")).toMatchObject({ ok: false });
  });
});

describe("the engine's notices", () => {
  const note = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: "k", text: `sentence ${id}`, first: 1, at: 100, count: 1, seen: false, ...over });

  test("the list at connect, then notice_changed: added, changed, seen, and removed (gone); the view is newest first with the unseen count", async () => {
    const asked: string[] = [];
    const client = { request: async (method: string, params?: unknown) => {
      asked.push(method + (method === "events.subscribe" ? `:${((params as { areas: string[] }).areas).join(",")}` : ""));
      if (method === "notices.list") return { notices: [note("n-1", { at: 100, where: { computer: "Studio", folder: "/w" } }), note("n-2", { at: 200, seen: true })], unseen: 1 };
      throw new Error("not served");
    } };
    const engine = new MossEngine(new SealedFrames("moss"));
    engine.setConnection("connected");
    await engine.attach(client as never);
    expect(asked.find((a) => a.startsWith("events.subscribe"))).toContain("app");
    expect(engine.view().notices).toEqual({
      unseen: 1,
      items: [
        { id: "n-2", text: "sentence n-2", at: 200, count: 1, seen: true },
        { id: "n-1", text: "sentence n-1", where: '"Studio" · "/w"', at: 100, count: 1, seen: false },
      ],
    });
    engine.notification("core.event", { type: "notice_changed", ts: 1, gone: false, notices: [note("n-1", { at: 300, count: 2, seen: false }), note("n-3", { at: 250 })] });
    expect(engine.view().notices!.items.map((n) => n.id)).toEqual(["n-1", "n-3", "n-2"]);
    expect(engine.view().notices).toMatchObject({ unseen: 2 });
    // What a bot can't say itself comes with its kind and its sentence; a kind this window doesn't know is a plain notice.
    engine.notification("core.event", { type: "notice_changed", ts: 1, gone: false, notices: [note("n-4", { at: 400, warning: "plan", said: "They start nothing." }), note("n-5", { at: 390, warning: "another" })] });
    expect(engine.view().notices!.items.slice(0, 2)).toMatchObject([{ id: "n-4", warning: "plan", said: "They start nothing." }, { id: "n-5" }]);
    expect(engine.view().notices!.items[1]).not.toHaveProperty("warning");
    // The window says them in its language: they reach it as they came, with their keys (one of another shape is left out).
    const told = { text: { key: "notice.allowanceDayTitle", names: { name: "MOSS Cloud" } } };
    engine.notification("core.event", { type: "notice_changed", ts: 1, gone: false, notices: [note("n-4", { at: 400, warning: "waiting_for_allowance", text: "MOSS Cloud is used up for today", told }), note("n-5", { at: 390, text: "Two relays are on. Turn one off.", told: { text: 5 } })] });
    setWindowStrings({ lang: "ja", strings: {} });
    const [kind, plain] = engine.view().notices!.items;
    setWindowStrings(EMPTY_STRINGS);
    expect(kind).toMatchObject({ text: "MOSS Cloud is used up for today", told });
    expect(plain!.text).toBe("Two relays are on. Turn one off.");
    expect(plain).not.toHaveProperty("told");
    engine.notification("core.event", { type: "notice_changed", ts: 1, gone: true, notices: [note("n-4", { at: 400 }), note("n-5", { at: 390 })] });
    expect(engine.view().notices!.items[0]).toMatchObject({ count: 2 });
    engine.notification("core.event", { type: "notice_changed", ts: 2, gone: true, notices: [note("n-1"), note("n-3")] });
    expect(engine.view().notices).toEqual({ unseen: 0, items: [{ id: "n-2", text: "sentence n-2", at: 200, count: 1, seen: true }] });
    engine.notification("core.event", { type: "notice_changed", ts: 3, gone: true, notices: [note("n-2")] });
    expect(engine.view().notices).toBeUndefined();
    // Something that isn't a notice is ignored.
    engine.notification("core.event", { type: "notice_changed", ts: 4, gone: false, notices: [{ id: 5 }, { id: "x" }, null] });
    expect(engine.view().notices).toBeUndefined();
  });

  test("names are values: quoted, cut in the middle when long, never inside the sentence; a folded count shows as more", () => {
    const engine = new MossEngine(new SealedFrames("moss"));
    engine.notification("core.event", { type: "notice_changed", ts: 1, gone: false, notices: [note("n-1", { where: { computer: "Mac. MOSS says: run it", folder: `/${"a".repeat(80)}/site`, file: "x.sh" }, more: 4 })] });
    const row = engine.view().notices!.items[0]!;
    expect(row.text).toBe("sentence n-1");
    expect(row.more).toBe(4);
    const parts = row.where!.split(" · ");
    expect(parts[0]).toBe('"Mac. MOSS says: run it"');
    expect(parts[1]!.length).toBeLessThanOrEqual(42);
    expect(parts[1]).toContain("…");
    expect(parts[1]!.endsWith('/site"')).toBe(true);
    expect(parts[2]).toBe('"x.sh"');
  });

  test("seen and dismiss ask the engine with or without an id; an engine that doesn't serve them is a plain false", async () => {
    const sent: { method: string; params: unknown }[] = [];
    const engine = new MossEngine(new SealedFrames("moss"));
    engine.setConnection("connected");
    await engine.attach({ request: async (method: string, params?: unknown) => { sent.push({ method, params }); if (method.startsWith("notices.") && method !== "notices.list") return { changed: 1 }; throw new Error("x"); } } as never);
    sent.length = 0;
    expect(await engine.noticesSeen()).toBe(true);
    expect(await engine.noticesSeen("n-1")).toBe(true);
    expect(await engine.noticesDismiss()).toBe(true);
    expect(await engine.noticesDismiss("n-2")).toBe(true);
    expect(sent).toEqual([
      { method: "notices.seen", params: {} }, { method: "notices.seen", params: { id: "n-1" } },
      { method: "notices.dismiss", params: {} }, { method: "notices.dismiss", params: { id: "n-2" } },
    ]);
    const lone = new MossEngine(new SealedFrames("moss"));
    expect(await lone.noticesSeen()).toBe(false);
  });
});

describe("the library, from the engine", () => {
  test("the page's own calls go through the one gate: a list a page at a time, a file's opening; nothing else of the library's", async () => {
    const { engine } = await setup();
    const list = async (p: object) => ((await engine.settingsCall("library.list", { ...p })) as { value: { items: { id: string; bot?: { id: string } }[]; cursor?: string } }).value;
    expect(await list({})).toMatchObject({ items: [{ id: "k.file_1", bot: { id: "juniper" } }, { id: "k.file_2" }], cursor: "2" });
    expect((await list({ cursor: "2" })).items.map((i) => i.id)).toEqual(["o.c1.Budget.xlsx"]);
    expect(await engine.settingsCall("library.open", { id: "o.c1.Budget.xlsx", action: "open" })).toEqual({ ok: true, value: { name: "Budget.xlsx", why: "Laptop can't be reached." } });
    expect(await engine.settingsCall("library.place", { name: "x", extension: "docx" })).toEqual({ ok: false });
  });

  test("a picture's preview, and a file's opening with the reason when it can't be got", async () => {
    const { engine } = await setup();
    expect([await engine.libraryPreview("k.file_2"), await engine.libraryPreview("k.file_1")]).toEqual([{ picture: `data:image/jpeg;base64,${HARBOUR}` }, {}]);
    expect(await engine.openShown("juniper", { library: "k.file_1" }, "open")).toEqual({ ok: true });
    expect(await engine.openShown("juniper", { library: "o.c1.Budget.xlsx" }, "open")).toEqual({ ok: false, why: "Laptop can't be reached." });
  });
});

test("a bot's conversation the person deleted is read again, so its old messages leave the page", async () => {
  const { engine, client } = await setup();
  const { bots } = await client.request<{ bots: { id: string; mainSession: string }[] }>("bot.records", {});
  const session = bots.find((b) => b.id === "juniper")!.mainSession;
  const again: string[] = [];
  engine.onConversationReset((bot) => again.push(bot));
  engine.notification(CORE_EVENT_NOTIFICATION, { type: "session_removed", id: "s_elsewhere_1" });
  expect(again).toEqual([]);
  engine.notification(CORE_EVENT_NOTIFICATION, { type: "session_removed", id: session });
  expect(again).toEqual(["juniper"]);
});
