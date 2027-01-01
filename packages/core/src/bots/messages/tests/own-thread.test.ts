// A bot in a thread of its own (spec §6.4): what it writes stays with it, and the person reads what it sends.
import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { REACTION_SETTLES_MS } from "../../../sessions/durable-host";
import { removeTemps } from "../../tests/fixtures";
import { NO_HOOKS } from "../../../runtime-sdk/turn-loop/hooks";
import { NEW_WAY } from "../lines";
import { McpAppsService } from "../../../mcp-apps/service";
import type { BotDriverDeps } from "../../../runtime-sdk/turn-loop/driver";
import { botPageAgain, type PageCall } from "../../../mcp-apps/again";
import { KeptPages } from "../../../mcp-apps/kept";
import { tempDir } from "../../tests/fixtures";
import { TOOL_USE_ID_META } from "../../../runtime-sdk/turn-loop/servers";
import { LUNA, talk, until, type Talk } from "./scripted";

afterAll(removeTemps);
const said = (t: Talk) => t.page().flatMap((e) => (e.type === "user_message" || e.type === "assistant_message" ? [`${e.type === "user_message" ? "person" : "bot"}: ${String(e["text"])}`] : []));
const idOf = (t: Talk, text: string) => String(t.page().find((e) => e["text"] === text)!["message"]);

/** The person writes, and the bot sends each of `answers`. */
async function exchange(t: Talk, words: string, ...answers: string[]): Promise<void> {
  const turns = t.ended(), seen = t.model.seen.length;
  await t.tell(words);
  await until("the bot to have it", () => t.model.seen.length > seen);
  for (const text of answers) await t.model.call("MessagePerson", { body: text });
  t.model.ends();
  await t.turnOver(turns + 1);
}

describe("a bot's own thread", () => {
  test("the person reads what it sends and nothing else it writes", async () => {
    const t = await talk();
    await t.tell("are you there?");
    await until("the bot to have it", () => t.model.seen.length === 1);
    t.model.writes("They ask whether I am here. A short yes will do.");
    const sent = await t.model.call("MessagePerson", { body: "Yes!" });
    await t.model.call("MessagePerson", { body: "What is it?" });
    t.model.writes("Now I wait for what they want.");
    t.model.ends("Now I wait for what they want.");
    await t.turnOver(1);
    expect(sent.isError).toBe(false);
    expect(sent.text).toMatch(/^Sent: message m\d+-[0-9a-z]{5}, /);
    expect(said(t)).toEqual(["person: are you there?", "bot: Yes!", "bot: What is it?"]);
    // Its calls aren't beside the messages, and its own words are nowhere.
    expect(t.page().some((e) => e.type === "tool_call" || e.type === "tool_result")).toBe(false);
    expect(JSON.stringify(t.side.host.history(LUNA))).not.toContain("wait for what");
    expect(JSON.stringify(t.live)).not.toContain("short yes");
    // The turn's end carries what was sent, for a notification.
    expect(t.side.host.history(LUNA).findLast((r) => r.type === "turn_ended")).toMatchObject({ end: { reason: "end_turn", text: "Yes!\n\nWhat is it?" } });
    await t.close();
  });

  test("after its last message it is asked once more and ends by itself: with nothing or a closing word, never shown, never sent, never asked again", async () => {
    for (const closing of ["", "Done."]) {
      const t = await talk({ follow: true });
      await t.tell("is it raining?");
      await until("the bot to have it", () => t.model.seen.length === 1);
      expect((await t.model.call("MessagePerson", { body: "No, dry until six." })).ends).toBe(false);
      if (closing !== "") t.model.writes(closing);
      t.model.ends(closing);
      await t.turnOver(1);
      await Bun.sleep(30);
      expect(said(t)).toEqual(["person: is it raining?", "bot: No, dry until six."]);
      expect([t.model.seen.length, t.ended(), t.side.host.history(LUNA).filter((r) => r.type === "turn_started").length]).toEqual([1, 1, 1]);
      expect(t.side.host.history(LUNA).findLast((r) => r.type === "turn_ended")).toMatchObject({ end: { reason: "end_turn", text: "No, dry until six." } });
      if (closing !== "") expect(JSON.stringify([t.side.host.history(LUNA), t.live])).not.toContain(closing);
      await t.close();
    }
  });

  test("what it writes by the names from before is understood: a message as it comes in, one it answers, a correction, one taken back", async () => {
    const t = await talk({ follow: true });
    await t.tell("soup or salad?");
    await until("the bot to have it", () => t.model.seen.length === 1);
    const asked = String(t.page()[0]!["message"]), before = { reply_to: asked, text: "Soup.\n\nWith bread.", ends_turn: true };
    const call = t.model.begins("MessagePerson", JSON.stringify(before));
    await until("its first bubble", () => t.live.some((e) => e.type === "reply_bubble"));
    const r = await t.model.call("MessagePerson", before, call);
    expect(r).toMatchObject({ isError: false, ends: false });
    const id = /message (m\d+-\w{5})/.exec(r.text)![1]!, two = /message (m\d+-\w{5})/.exec((await t.model.call("MessagePerson", { text: "Or both." })).text)![1]!;
    expect(t.page().find((e) => e["message"] === id)!["replyTo"]).toMatchObject({ message: asked });
    expect((await t.model.call("EditMessage", { message: id, text: "Soup, with bread." })).isError).toBe(false);
    expect((await t.model.call("EditMessage", { message: two, take_back: true })).isError).toBe(false);
    t.model.ends();
    await t.turnOver(1);
    expect(said(t).slice(0, 2)).toEqual(["person: soup or salad?", "bot: Soup, with bread."]);
    expect(said(t).join()).not.toContain("both");
    // None of them is offered.
    const listed = JSON.stringify((t.model.options.mcpServers!["moss_core"] as { instance: { listTools(): { name: string }[] } }).instance.listTools().filter((x) => /Message|Conversation|UploadFiles/.test(x.name)));
    expect(listed).not.toMatch(/reply_to|ends_?turn|take_back|files_title|"text"|"files"/i);
    await t.close();
  });

  test("a page a tool drew reaches the person with the message the bot sends it in, by the id the tool's result gave", async () => {
    const mcpApps = new McpAppsService({ version: "0", deliver: async () => {} }), told: unknown[] = [];
    const server = { server: "acme-charts", plugin: "acme", tools: [{ name: "plot", inputSchema: { type: "object" }, load: "preload", ui: { resourceUri: "ui://acme/chart", visibility: ["model", "app"] } }, { name: "count", inputSchema: { type: "object" }, load: "preload" }], computers: ["Studio"], reachable: true };
    const runner = { run: async (_s: string, _t: string, _i: unknown, c: { pages?: boolean }) => { told.push(c.pages === true); return { result: { content: [{ type: "text", text: "12 points" }] }, computer: "Studio" }; } };
    const ui = { tools: () => server.tools, read: async () => [{ uri: "ui://acme/chart", mimeType: "text/html;profile=mcp-app", text: "<p>chart</p>" }] };
    const t = await talk({ deps: { mcpApps, mcp: { servers: () => [server], runner, ui } as never } });
    await t.tell("show me");
    await until("the bot to have it", () => t.model.seen.length === 1);
    const plugin = (t.model.options.mcpServers!["acme-charts"] as { instance: { callTool(n: string, a: unknown, x?: unknown): Promise<{ content: { text: string }[] }> } }).instance;
    const answer = async (tool: string, id: string) => (await plugin.callTool(tool, {}, { _meta: { [TOOL_USE_ID_META]: id } })).content.map((c) => c.text);
    expect(await answer("count", "toolu_0")).toEqual(["12 points"]);
    const said = await answer("plot", "toolu_1");
    expect(said[0]).toBe("12 points");
    const page = /page: "([^"]+)"/.exec(said[1]!)![1]!;
    // Nobody said that this message came from where a page can be shown: the server isn't told that one can.
    expect(told).toEqual([false, false]);
    expect((await t.model.call("MessagePerson", { body: "The chart", page: "toolu_9" })).isError).toBe(true);
    expect((await t.model.call("MessagePerson", { page })).text).toContain("needs a line of text");
    expect((await t.model.call("MessagePerson", { body: "The chart", page })).isError).toBe(false);
    t.model.ends();
    await t.turnOver(1);
    expect(t.page().filter((e) => e.type === "assistant_message").map((e) => [e.text, e.page])).toEqual([["The chart", { callId: page, from: "acme-charts" }]]);
    expect((await mcpApps.open(LUNA, page)).html).toBe("<p>chart</p>");
    await t.close();
  });

  test("a page the bot sent is drawn again after MOSS started again, before anybody said a word: as it was kept, or by the log", async () => {
    const ui = { resourceUri: "ui://acme/chart", visibility: ["model", "app"] }, URI = "ui://acme/chart";
    const acme = { server: "acme-charts", plugin: "acme", tools: [{ name: "plot", inputSchema: { type: "object" }, load: "preload", ui }] };
    const result = { content: [{ type: "text", text: "12 points" }], structuredContent: { points: [1, 2] } };
    const runner = { run: async () => ({ result, computer: "Studio" }) };
    const mcp = (server: typeof acme) => ({ servers: () => [server], runner, ui: { tools: () => server.tools, read: async () => [{ uri: URI, mimeType: "text/html;profile=mcp-app", text: "<p>chart</p>" }] } }) as never;
    const home = tempDir("own-thread-"), kept = new KeptPages({ home, may: () => true, secrets: async () => [] });
    /** MOSS as it starts on this home: its bots' sessions, and the pages' service as the engine makes it. */
    const start = async (server = acme, keeps = true) => {
      const pagesAgain: NonNullable<BotDriverDeps["pagesAgain"]> = new Map();
      let t: Awaited<ReturnType<typeof talk>>;
      const mcpApps = new McpAppsService({ version: "0", deliver: async () => {}, ...(keeps ? { kept } : {}), again: (sid, callId, was) => botPageAgain(t.side.host, pagesAgain, sid, callId, was as PageCall | undefined) });
      t = await talk({ home, deps: { mcpApps, pagesAgain, mcp: mcp(server) } });
      /** The result the page is given as it starts. */
      const given = async (callId: string) => {
        expect((await mcpApps.open(LUNA, callId)).html).toBe("<p>chart</p>");
        await mcpApps.request(LUNA, callId, { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} });
        return (await mcpApps.request(LUNA, callId, { jsonrpc: "2.0", method: "ui/notifications/initialized" })).messages.find((m) => m["method"] === "ui/notifications/tool-result")?.["params"];
      };
      return { t, mcpApps, given };
    };
    const first = await start();
    await first.t.tell("show me");
    await until("the bot to have it", () => first.t.model.seen.length === 1);
    const m = first.t.model, id = "toolu_1", input = { week: 2 };
    m.frame({ type: "assistant", message: { id: "msg_1", role: "assistant", model: "m", content: [{ type: "tool_use", id, name: "mcp__acme-charts__plot", input }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } } });
    const out = await (m.options.mcpServers!["acme-charts"] as { instance: { callTool(n: string, a: unknown, x?: unknown): Promise<{ content: unknown[] }> } }).instance.callTool("plot", input, { _meta: { [TOOL_USE_ID_META]: id } });
    m.frame({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: out.content, is_error: false }] } });
    expect((await m.call("MessagePerson", { body: "The chart", page: id })).isError).toBe(false);
    m.ends();
    await first.t.turnOver(1);
    await first.t.close();

    const again = await start();
    expect([again.t.model.opened, await again.given(id)]).toEqual([0, result]);
    await again.t.close();
    // Nothing kept of it: the log has the call, with its result's words.
    const bare = await start(acme, false);
    expect(await bare.given(id)).toEqual({ content: [{ type: "text", text: expect.stringContaining("12 points") }] });
    await bare.t.close();
    // The connector is there no more, or its tool names another page.
    const gone = await start({ ...acme, tools: [{ ...acme.tools[0]!, ui: { ...ui, resourceUri: "ui://acme/other" } }] });
    await expect(gone.mcpApps.open(LUNA, id)).rejects.toThrow("can't be shown any more");
    await gone.t.close();
  });

  test("a turn without a message ends without one, and nobody asks for it", async () => {
    const t = await talk();
    await t.tell("thanks!");
    await until("the bot to have it", () => t.model.seen.length === 1);
    t.model.writes("Nothing to add.");
    t.model.ends("Nothing to add.");
    await t.turnOver(1);
    expect(said(t)).toEqual(["person: thanks!"]);
    expect(t.model.seen).toHaveLength(1);
    const end = t.side.host.history(LUNA).findLast((r) => r.type === "turn_ended")!;
    expect(end.type === "turn_ended" && end.end.text).toBeUndefined();
    await t.close();
  });

  test("what a provider refuses is told as before", async () => {
    const t = await talk();
    await t.tell("hm");
    await until("the bot to have it", () => t.model.seen.length === 1);
    t.model.writes("I can't help with that.");
    t.model.frame({ type: "system", subtype: "model_refusal_no_fallback", trigger: "refusal", original_model: "m", request_id: null, content: "I can't help with that." });
    t.model.ends("I can't help with that.");
    await t.turnOver(1);
    expect(said(t)).toEqual(["person: hm", "bot: I can't help with that."]);
    await t.close();
  });

  test("a turn that breaks off is told as before", async () => {
    const t = await talk();
    await t.tell("hm");
    await until("the bot to have it", () => t.model.seen.length === 1);
    t.model.ends("the provider is overloaded", { is_error: true, terminal_reason: "api_error" });
    await t.turnOver(1);
    expect(t.side.host.history(LUNA).findLast((r) => r.type === "turn_ended")).toMatchObject({ end: { reason: "failed", text: "the provider is overloaded" } });
    await t.close();
  });

  test("a message comes in whole bubbles while it is written, and once", async () => {
    const t = await talk({ follow: true });
    await t.tell("what should I cook?");
    await until("the bot to have it", () => t.model.seen.length === 1);
    const text = "Soup it is.\n\nWith \"good\" bread \u{1F35E}, and a caf\u00e9 after.\n\nShall I write the list?";
    const call = t.model.begins("MessagePerson", JSON.stringify({ body: text }));
    await until("the first bubbles", () => t.live.filter((e) => e.type === "reply_bubble").length === 2);
    expect(said(t)).toEqual(["person: what should I cook?"]);
    const r = await t.model.call("MessagePerson", { body: text }, call);
    expect(r).toMatchObject({ isError: false, ends: false });
    t.model.ends();
    await t.turnOver(1);
    const bubbles = t.live.filter((e) => e.type === "reply_bubble");
    expect(bubbles.map((e) => String(e["text"]).trim())).toEqual(["Soup it is.", "With \"good\" bread \u{1F35E}, and a caf\u00e9 after."]);
    expect(bubbles.map((e) => e["first"])).toEqual([true, false]);
    expect(said(t)).toEqual(["person: what should I cook?", `bot: ${text}`]);
    await t.close();
  });

  test("its paragraphs and line breaks arrive as written: past a plugin's hook, with a files block taken out, and in a correction", async () => {
    const heard: string[] = [];
    const t = await talk({ deps: { hooks: { ...NO_HOOKS, rewritesReplies: () => true, messageOut: async (_s, text) => { heard.push(text); return text.replace("Porto", "Lisbon"); } } } });
    try {
      await t.tell("the trip?");
      await until("the bot to have it", () => t.model.seen.length === 1);
      const plan = '```moss-bot\n{"type":"files","items":["file_0123456789abcdef0123456789abcdef"]}\n```';
      const id = /message (m\d+-\w{5})/.exec((await t.model.call("MessagePerson", { body: `The train to Porto is full.\n\nThere are two others:\nat 9:14\nat 11:40\n\n${plan}\n\nWhich one do you want?` })).text)![1]!;
      const text = "The train to Lisbon is full.\n\nThere are two others:\nat 9:14\nat 11:40\n\nWhich one do you want?";
      expect(heard).toEqual([text.replace("Lisbon", "Porto")]);
      expect(said(t)).toEqual(["person: the trip?", `bot: ${text}`]);
      await t.model.call("EditMessage", { message: id, body: "The train to Porto is full.\n\nOne is left:\nat 11:40\n\nShall I take it?" });
      expect(said(t)).toEqual(["person: the trip?", "bot: The train to Lisbon is full.\n\nOne is left:\nat 11:40\n\nShall I take it?"]);
      t.model.ends();
      await t.turnOver(1);
    } finally { await t.close(); }
  });

  test("a message that comes in one piece still comes at a person's pace for whoever follows", async () => {
    const t = await talk({ follow: true });
    await t.tell("what should I cook?");
    await until("the bot to have it", () => t.model.seen.length === 1);
    let there = false;
    const sending = t.model.call("MessagePerson", { body: "Soup it is.\n\nWith bread.\n\nShall I write the list?" }).then((r) => { there = true; return r; });
    await until("the first bubble", () => t.live.some((e) => e.type === "reply_bubble"));
    expect(t.live.filter((e) => e.type === "reply_bubble")).toHaveLength(1);
    expect(there).toBe(false);
    for (let i = 0; i < 40 && !there; i++) { t.clock.advance(200); await new Promise((r) => setTimeout(r, 2)); }
    expect((await sending).isError).toBe(false);
    expect(t.live.filter((e) => e.type === "reply_bubble").map((e) => String(e["text"]).trim())).toEqual(["Soup it is.", "With bread."]);
    t.model.ends();
    await t.turnOver(1);
    await t.close();
  });

  test("a call that arrives in one piece is let go bubble by bubble all the same", async () => {
    const t = await talk({ follow: true });
    await t.tell("what should I cook?");
    await until("the bot to have it", () => t.model.seen.length === 1);
    const input = { body: "Soup it is.\n\nWith bread.\n\nShall I write the list?" };
    const call = t.model.begins("MessagePerson", JSON.stringify(input), 100_000);
    let there = false;
    const sending = t.model.call("MessagePerson", input, call).then(() => { there = true; });
    await until("the first bubble", () => t.live.some((e) => e.type === "reply_bubble"));
    expect(t.live.filter((e) => e.type === "reply_bubble")).toHaveLength(1);
    for (let i = 0; i < 40 && !there; i++) { t.clock.advance(200); await new Promise((r) => setTimeout(r, 2)); }
    await sending;
    expect(t.live.filter((e) => e.type === "reply_bubble")).toHaveLength(2);
    expect(said(t)).toEqual(["person: what should I cook?", `bot: ${input.body}`]);
    t.model.ends();
    await t.turnOver(1);
    await t.close();
  });

  test("a long paragraph arriving in one piece comes in sentences and reads the same on reload", async () => {
    const t = await talk({ follow: true });
    await t.tell("how did the trip go?");
    await until("the bot to have it", () => t.model.seen.length === 1);
    const sentence = "夕方の電車に乗って、海辺の小さな駅まで行きました。";
    const text = sentence.repeat(110);
    let done = false;
    const sending = t.side.host.say(LUNA, { text }).then(() => { done = true; });
    for (let i = 0; i < 10 && !done; i++) { t.clock.advance(2_000); await new Promise((r) => setImmediate(r)); }
    await sending;
    t.model.ends();
    await t.turnOver(1);
    const parts = t.live.filter((e) => e.type === "reply_bubble").map((e) => String(e["text"]));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.trimEnd().endsWith("。") && p.length < 1_000)).toBe(true);
    const saved = String(t.page().find((e) => e.type === "assistant_message")!["text"]);
    expect(saved.startsWith(parts.join(""))).toBe(true);
    expect(saved.replaceAll("\n\n", "")).toBe(text);
    await t.close();
  });

  test("a stop between two paced bubbles keeps only what the person already saw", async () => {
    const t = await talk({ follow: true });
    await t.tell("how was the trip?");
    await until("the bot to have it", () => t.model.seen.length === 1);
    const sending = t.side.host.say(LUNA, { text: "First.\n\nSecond.\n\nThird." });
    await until("the first bubble", () => t.live.some((e) => e.type === "reply_bubble"));
    const seen = t.live.filter((e) => e.type === "reply_bubble").map((e) => String(e["text"])).join("");
    expect(seen.trim()).toBe("First.");
    const onReconnect = t.side.host.replySoFar(LUNA);
    await t.side.host.interrupt(LUNA);
    await sending;
    await t.turnOver(1);
    expect([onReconnect.trim(), said(t).at(-1)?.trim()]).toEqual(["First.", "bot: First."]);
    await t.close();
  });

  test("a message that was begun and refused leaves nothing, and the next one starts afresh", async () => {
    const t = await talk({ follow: true });
    await t.tell("hello");
    await until("the bot to have it", () => t.model.seen.length === 1);
    const call = t.model.begins("MessagePerson", JSON.stringify({ body: "One.\n\nTwo.\n\nThree", attachmentIds: 3 }));
    await until("its first bubbles", () => t.live.some((e) => e.type === "reply_bubble"));
    expect((await t.model.call("MessagePerson", { body: "One.\n\nTwo.\n\nThree", attachmentIds: 3 }, call)).isError).toBe(true);
    t.model.ends();
    await t.turnOver(1);
    expect(said(t)).toEqual(["person: hello"]);
    expect(t.side.host.replySoFar(LUNA)).toBe("");
    await t.close();
  });

  test("a message the person cuts off keeps what they saw, and the bot is told", async () => {
    const t = await talk({ follow: true });
    await t.tell("tell me a story");
    await until("the bot to have it", () => t.model.seen.length === 1);
    t.model.writes("My own plan for the story.");
    t.model.begins("MessagePerson", JSON.stringify({ body: "Once there was a fox.\n\nIt lived by the sea.\n\nOne day" }));
    await until("its first bubbles", () => t.live.filter((e) => e.type === "reply_bubble").length === 2);
    await t.tell("shorter please");
    await until("the bot to have the next one", () => t.model.seen.length === 2);
    // (Their message was there first, and stopped it.)
    expect(said(t).map((m) => m.trim())).toEqual(["person: tell me a story", "person: shorter please", "bot: Once there was a fox.\n\nIt lived by the sea."]);
    expect(t.model.seen[1]).toContain("You were stopped while you wrote message m");
    expect(t.model.seen[1]).toContain("It lived by the sea.");
    t.model.ends();
    await t.turnOver(2);
    await t.close();
  });

  test("a model that takes no tools, and the way before, show what the bot writes", async () => {
    const t = await talk({ way: "before" });
    await t.tell("hello");
    await until("the bot to have it", () => t.model.seen.length === 1);
    expect(t.model.seen[0]).not.toContain("MessagePerson");
    t.model.writes("Hello yourself.");
    t.model.ends("Hello yourself.");
    await t.turnOver(1);
    expect(said(t)).toEqual(["person: hello", "bot: Hello yourself."]);
    // The same conversation goes on the new way: told once, its earlier messages stay.
    await t.close();
    const next = await talk({ home: t.home, clock: t.clock });
    await exchange(next, "and now?", "Now I write to you.");
    expect(next.model.seen[0]).toContain(NEW_WAY);
    expect(JSON.stringify(next.model.options.systemPrompt)).toContain("MessagePerson");
    await exchange(next, "fine", "Good.");
    expect(next.model.seen[1]).not.toContain(NEW_WAY);
    // Nor on another environment, which has the conversation and nothing of the runtime's own.
    rmSync(join(next.home, "sessions-runtime"), { recursive: true, force: true });
    expect(said(next)).toEqual(["person: hello", "bot: Hello yourself.", "person: and now?", "bot: Now I write to you.", "person: fine", "bot: Good."]);
    await next.close();
    const moved = await talk({ home: t.home, clock: t.clock });
    await exchange(moved, "still there?", "Yes.");
    expect(moved.model.seen[0]).not.toContain(NEW_WAY);
    await moved.close();
  });

  test("a report comes into the bot's thread, which decides whether it is worth a message", async () => {
    const t = await talk();
    t.side.host.deliver(LUNA, { from: "routine", routine: "r1", name: "Morning news", sideThread: "s_1", text: "Nothing new.", notify: true });
    await until("the bot to have it", () => t.model.seen.length === 1);
    expect(t.model.seen[0]).toContain("This came into your own thread");
    expect(t.model.seen[0]).toContain("send them one with MessagePerson");
    t.model.writes("Not worth it.");
    t.model.ends("Not worth it.");
    await t.turnOver(1);
    expect(said(t)).toEqual([]);
    await t.close();
  });

  test("what it does by itself comes in the engine's own words, not as a routine's report", async () => {
    const t = await talk();
    t.side.host.deliver(LUNA, { from: "routine", routine: "own:begin", name: "Its first words", sideThread: "s_1", text: "You found this: tidy the notes.", notify: true, own: "begin" });
    await until("the bot to have it", () => t.model.seen.length === 1);
    expect(t.model.seen[0]).toContain("You found this: tidy the notes.");
    expect(t.model.seen[0]).toContain("MessagePerson");
    expect(t.model.seen[0]).not.toContain("This came into your own thread");
    expect(t.model.seen[0]).not.toContain("Its first words");
    t.model.ends("");
    await t.turnOver(1);
    expect(said(t)).toEqual([]);
    await t.close();
  });
});

describe("replies", () => {
  test("the bot gets which message the person answers, in its words, and a reply to a reply stays in the thread", async () => {
    const t = await talk();
    await exchange(t, "plan my week", "Monday is for the dentist.", "Tuesday is free.");
    const dentist = idOf(t, "Monday is for the dentist.");
    await t.tell("at what time?", dentist);
    await until("the bot to have it", () => t.model.seen.length === 2);
    expect(t.model.seen[1]).toContain(`It answers your message ${dentist}`);
    expect(t.model.seen[1]).toContain("\"Monday is for the dentist.\"");
    const own = idOf(t, "at what time?");
    expect(t.model.seen[1]).toContain(`[Message ${own}, `);
    await t.model.call("MessagePerson", { body: "At nine.", replyTo: own });
    t.model.ends();
    await t.turnOver(2);
    const nine = t.page().find((e) => e["text"] === "At nine.")!;
    expect(nine["replyTo"]).toMatchObject({ message: own, thread: dentist });
    for (const from of [dentist, own, String(nine["message"])]) {
      const found = t.side.host.threadOf(LUNA, from)!;
      expect(found.thread).toBe(dentist);
      expect(found.seqs).toEqual([dentist, own, String(nine["message"])].map((m) => t.side.host.message(LUNA, m)!.seq));
    }
    await t.close();
  });

  test("what the bot sends to a person who writes in a thread goes into it, from its first bubble on", async () => {
    const t = await talk({ follow: true });
    await exchange(t, "plan my week", "Monday is for the dentist.");
    const dentist = idOf(t, "Monday is for the dentist.");
    await t.tell("at what time?", dentist);
    await until("the bot to have it", () => t.model.seen.length === 2);
    const own = idOf(t, "at what time?"), there = { message: own, thread: dentist, said: { by: "person", text: "at what time?" } };
    const text = "At nine.\n\nShall I remind you?\n\nIt is on Main Street.";
    const call = t.model.begins("MessagePerson", JSON.stringify({ body: text }));
    await until("the first bubble", () => t.live.some((e) => e.type === "reply_bubble"));
    expect(t.live.filter((e) => e.type === "reply_bubble").map((e) => e["replyTo"])).toEqual([there, undefined]);
    expect(t.live.filter((e) => e.type === "assistant_delta").some((e) => e["replyTo"] !== undefined)).toBe(false);
    await t.model.call("MessagePerson", { body: text }, call);
    // What has nothing to do with it goes beside it.
    await t.model.call("MessagePerson", { body: "Your parcel is here.", replyTo: "chat" });
    t.model.ends();
    await t.turnOver(2);
    expect(t.page().find((e) => e["text"] === text)!["replyTo"]).toEqual(there);
    expect(t.page().find((e) => e["text"] === "Your parcel is here.")!["replyTo"]).toBeUndefined();
    // A thumb up in the thread is their word there, so what follows from it stays in it.
    await t.tell("yes, remind me", idOf(t, text));
    await until("the bot to have it", () => t.model.seen.length === 3);
    await t.model.call("MessagePerson", { body: "Shall I put it in?" });
    t.model.ends();
    await t.turnOver(3);
    const last = idOf(t, "Shall I put it in?");
    await t.side.host.react(LUNA, { message: last, emoji: "\u{1F44D}", by: "person", device: "d_1" });
    t.clock.advance(REACTION_SETTLES_MS);
    await until("the bot to have it", () => t.model.seen.length === 4);
    await t.model.call("MessagePerson", { body: "It is in." });
    t.model.ends();
    await t.turnOver(4);
    expect(t.page().find((e) => e["text"] === "It is in.")!["replyTo"]).toMatchObject({ message: last, thread: dentist });
    // The next message is in the chat again, and so is what answers it.
    await exchange(t, "and Tuesday?", "Free.");
    expect(t.page().find((e) => e["text"] === "Free.")!["replyTo"]).toBeUndefined();
    await t.close();
  });

  test("a reply says how the message it answers begins, as that one stands now", async () => {
    const t = await talk();
    await exchange(t, "the train?", "It leaves at 9:14.");
    const train = idOf(t, "It leaves at 9:14.");
    await exchange(t, "thanks", "Sure.");
    await t.tell("which platform?", train);
    await until("the bot to have it", () => t.model.seen.length === 3);
    const answered = () => t.page().find((e) => e["text"] === "which platform?")!["replyTo"];
    expect(answered()).toEqual({ message: train, thread: train, said: { by: "bot", text: "It leaves at 9:14." } });
    await t.model.call("EditMessage", { message: train, body: "It leaves at 9:40." });
    expect(answered()).toMatchObject({ said: { text: "It leaves at 9:40." } });
    await t.model.call("EditMessage", { message: train, takeBack: true });
    expect(answered()).toEqual({ message: train, thread: train, said: { by: "bot", text: "", takenBack: true } });
    t.model.ends();
    await t.turnOver(3);
    await t.close();
  });

  test("a reply to one bubble keeps which one it is, and the bot reads that bubble's words", async () => {
    const t = await talk();
    const report = "Your site runs at the new place now.\n\nI need **your password** there.\n\nCan you sign in there today?";
    await exchange(t, "how is the move going?", report);
    const message = idOf(t, report), on = { piece: "2", words: "Can you sign in there today?" };
    await t.tell("Yes, tonight after eight.", message, on);
    await until("the bot to have it", () => t.model.seen.length === 2);
    expect(t.model.seen[1]).toContain(`It answers this part of your message ${message}`);
    expect(t.model.seen[1]).toContain("\"Can you sign in there today?\"");
    expect(t.model.seen[1]).not.toContain("Your site runs");
    const answered = () => t.page().find((e) => e["text"] === "Yes, tonight after eight.")!["replyTo"];
    expect(answered()).toEqual({ message, thread: message, said: { by: "bot", text: report }, on });
    expect((await t.model.call("ReadConversation", { message: idOf(t, "Yes, tonight after eight.") })).text).toContain(`answers "Can you sign in there today?" in ${message}`);
    // Corrected elsewhere the bubble still stands; with other words in it, it doesn't.
    await t.model.call("EditMessage", { message, body: report.replace("new place", "new host") });
    expect(answered()).toMatchObject({ on });
    await t.model.call("EditMessage", { message, body: "Your site runs at the new host now." });
    expect(answered()).toEqual({ message, thread: message, said: { by: "bot", text: "Your site runs at the new host now." } });
    await t.model.call("EditMessage", { message, takeBack: true });
    expect(answered()).toEqual({ message, thread: message, said: { by: "bot", text: "", takenBack: true } });
    t.model.ends();
    await t.turnOver(2);
    await t.close();
  });

  test("the bot can answer one part of the person's message, by its words after the id", async () => {
    const t = await talk({ follow: true });
    const asks = "Did the parcel come?\n\nAnd what about Friday, are we going?";
    await t.tell(asks);
    await until("the bot to have it", () => t.model.seen.length === 1);
    const message = idOf(t, asks), on = { piece: "0", words: "what about Friday" };
    const part = { body: "Yes, at nine.\n\nBring a jacket.", replyTo: `${message} "what about Friday"` };
    const call = t.model.begins("MessagePerson", JSON.stringify({ replyTo: part.replyTo, body: part.body }));
    await until("the first bubble", () => t.live.some((e) => e.type === "reply_bubble"));
    expect(t.live.find((e) => e.type === "reply_bubble")!["replyTo"]).toMatchObject({ message, on });
    await t.model.call("MessagePerson", part, call);
    // Words that aren't in it name no part of it; the message is answered as a whole.
    await t.model.call("MessagePerson", { body: "It did.", replyTo: `${message} the letter` });
    t.model.ends();
    await t.turnOver(1);
    const to = (text: string) => t.page().find((e) => e["text"] === text)!["replyTo"];
    expect(to(part.body)).toEqual({ message, thread: message, said: { by: "person", text: asks }, on });
    expect(to("It did.")).toEqual({ message, thread: message, said: { by: "person", text: asks } });
    await t.close();
  });

  test("many messages at one instant keep their order and an old reply target over compaction and restart", async () => {
    const t = await talk();
    const lines = Array.from({ length: 30 }, (_, i) => `駅 ${i} 🚉`);
    await exchange(t, "Which stations?", ...lines);
    const ids = lines.map((text) => idOf(t, text));
    expect(new Set(ids).size).toBe(lines.length);
    t.side.host.recordCore(LUNA, { type: "compaction", phase: "ended", reason: "cache", outcome: "compacted" });
    await t.close();
    const next = await talk({ home: t.home, clock: t.clock });
    expect(said(next)).toEqual(["person: Which stations?", ...lines.map((s) => `bot: ${s}`)]);
    expect(lines.map((text) => idOf(next, text))).toEqual(ids);
    await next.tell("Which line?");
    await until("the bot to have the question", () => next.model.seen.length === 1);
    const replyTo = ids[0]!;
    await next.model.call("MessagePerson", { body: "North.", replyTo });
    expect(next.page().find((e) => e["text"] === "North.")?.["replyTo"]).toMatchObject({ message: replyTo, thread: replyTo });
    await next.model.call("EditMessage", { message: replyTo, takeBack: true });
    const answer = await next.model.call("MessagePerson", { body: "South.", replyTo });
    expect(answer.text).toContain("a message of its own");
    expect(next.page().find((e) => e["text"] === "South.")?.["replyTo"]).toBeUndefined();
    next.model.ends();
    await next.turnOver(2);
    await next.close();
  });

  test("a reply to a message that isn't there still goes, as one of its own", async () => {
    const t = await talk();
    await t.tell("hello", "m999-abcde");
    await until("the bot to have it", () => t.model.seen.length === 1);
    const r = await t.model.call("MessagePerson", { body: "Hi.", replyTo: "m998-abcde" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("It went as a message of its own");
    expect(t.page().filter((e) => e["replyTo"] !== undefined)).toEqual([]);
    t.model.ends();
    await t.turnOver(1);
    await t.close();
  });
});

describe("reactions, corrections and taking back", () => {
  const settle = async (t: Talk, ms = REACTION_SETTLES_MS): Promise<void> => { t.clock.advance(ms); await new Promise((r) => setTimeout(r, 20)); };
  const like = "\u{1F44D}", heart = "\u2764\uFE0F";
  const react = (t: Talk, message: string, emoji: string | null) => t.side.host.react(LUNA, { message, emoji, by: "person", device: "d_1" });

  test("a thumb up on the bot's latest message reaches it by itself, in a turn of its own thread", async () => {
    const t = await talk();
    await exchange(t, "find a table for two", "Shall I book it?");
    const ask = idOf(t, "Shall I book it?");
    react(t, ask, like);
    await settle(t, REACTION_SETTLES_MS - 1);
    expect(t.model.seen).toHaveLength(1);
    await settle(t, 1);
    await until("the bot to have it", () => t.model.seen.length === 2);
    expect(t.model.seen[1]).toContain(`They reacted ${like} to message ${ask}: "Shall I book it?"`);
    // It is the person's word: the turn is theirs.
    expect(t.side.host.history(LUNA).findLast((r) => r.type === "turn_started")).toMatchObject({ origin: "user" });
    await t.model.call("MessagePerson", { body: "Booked." });
    t.model.ends();
    await t.turnOver(2);
    expect(t.page().find((e) => e["message"] === ask)!["reactions"]).toEqual({ person: like, pieces: { "0": like } });
    // The turn it began shows no input of its own: the reaction was there already. (Its request went out: `message_delivery`.)
    const at = t.page().findIndex((e) => e.type === "message_reaction");
    expect(t.page().slice(at).map((e) => e.type)).toEqual(["message_reaction", "turn_started", "message_delivery", "assistant_message", "turn_completed"]);
    await t.close();
  });

  test("taking back the newest messages makes the last visible one the one a reaction wakes, also after restart", async () => {
    const t = await talk();
    await exchange(t, "the plan?", "Shall I send it?", "Draft one.", "Draft two.");
    const ask = idOf(t, "Shall I send it?");
    for (const draft of ["Draft one.", "Draft two."]) await t.side.host.changeSaid(LUNA, idOf(t, draft), null);
    expect(t.side.host.latestMessage(LUNA)?.id).toBe(ask);
    await t.close();
    const next = await talk({ home: t.home, clock: t.clock });
    expect(next.side.host.latestMessage(LUNA)?.id).toBe(ask);
    await react(next, ask, like);
    await settle(next);
    await until("the reaction to the remaining message", () => next.model.seen.length === 1);
    expect(next.model.seen[0]).toContain(`They reacted ${like} to message ${ask}`);
    next.model.ends();
    await next.turnOver(2);
    await next.close();
  });

  test("one taken back at once isn't acted on, and one changed is told as it ended", async () => {
    const t = await talk();
    await exchange(t, "hi", "Shall I?");
    const ask = idOf(t, "Shall I?");
    react(t, ask, like);
    await settle(t, 2_000);
    react(t, ask, null);
    await settle(t, 20_000);
    expect(t.model.seen).toHaveLength(1);
    react(t, ask, like);
    await settle(t, 4_000);
    react(t, ask, heart);
    await settle(t, 4_000);
    expect(t.model.seen).toHaveLength(1);
    await settle(t, 1_000);
    await until("the bot to have it", () => t.model.seen.length === 2);
    expect(t.model.seen[1]).toContain(`They reacted ${heart}`);
    t.model.ends();
    await t.turnOver(2);
    await t.close();
  });

  test("one on an older message starts nothing and comes with the person's next message, once", async () => {
    const t = await talk();
    await exchange(t, "hi", "First.", "Second.");
    const first = idOf(t, "First.");
    react(t, first, heart);
    await settle(t, 60_000);
    expect(t.model.seen).toHaveLength(1);
    await exchange(t, "and?", "Yes.");
    expect(t.model.seen[1]).toContain(`They reacted ${heart} to message ${first}`);
    await exchange(t, "so?", "So.");
    expect(t.model.seen[2]).not.toContain("They reacted");
    await t.close();
  });

  test("each bubble and each file has a reaction of its own, and the bot is told which one was meant", async () => {
    const t = await talk();
    await t.tell("what should I cook?");
    await until("the bot to have it", () => t.model.seen.length === 1);
    await t.model.call("MessagePerson", { body: "Soup.\n\nOr a salad." });
    const id = idOf(t, "Soup.\n\nOr a salad.");
    await t.side.host.recordReplyFiles(LUNA, [{ n: 1, name: "soup.pdf", kind: "file", state: "ok", written: "/x/soup.pdf" }], undefined, { of: id });
    t.model.ends();
    await t.turnOver(1);
    const on = (emoji: string | null, piece: string, words?: string) => t.side.host.react(LUNA, { message: id, emoji, by: "person", device: "d_1", piece, ...(words === undefined ? {} : { words }) });
    await on(heart, "1", "Or a salad.");
    await on(like, "f1");
    const files = t.page().find((e) => e.type === "reply_files")!;
    expect(t.page().find((e) => e.type === "assistant_message")!["reactions"]).toEqual({ pieces: { "1": heart } });
    expect(files).toMatchObject({ message: id, reactions: { pieces: { f1: like } } });
    // Each says the place it stands in: the words', and the files'.
    expect(t.page().filter((e) => e.type === "message_reaction").map((e) => [e["piece"], e["of"], e["words"]])).toEqual([["1", t.side.host.message(LUNA, id)!.seq, undefined], ["f1", files.seq, undefined]]);
    await settle(t);
    await until("the bot to have it", () => t.model.seen.length >= 2);
    t.model.ends();
    await until("both to be told", () => t.model.seen.join("\n").includes(`They reacted ${like}`));
    expect(t.model.seen.join("\n")).toContain(`They reacted ${heart} to message ${id}: "Or a salad."`);
    expect(t.model.seen.join("\n")).toContain(`They reacted ${like} to message ${id}: "soup.pdf"`);
    t.model.ends();
    // One goes, the other stays.
    await on(null, "1");
    expect(t.page().find((e) => e.type === "assistant_message")!["reactions"]).toBeUndefined();
    expect(t.page().find((e) => e.type === "reply_files")!["reactions"]).toEqual({ pieces: { f1: like } });
    await t.close();
  });

  test("while the bot works, one reaches it like anything the person sends", async () => {
    const t = await talk();
    await exchange(t, "hi", "First.", "Second.");
    await t.tell("do the long thing");
    await until("the bot to have it", () => t.model.seen.length === 2);
    react(t, idOf(t, "First."), heart);
    await settle(t);
    await until("the reaction to reach it", () => t.model.seen.length === 3);
    expect(t.model.seen[2]).toContain(`They reacted ${heart}`);
    t.model.ends(); t.model.ends();
    await t.turnOver(2);
    await t.close();
  });

  test("one the engine stopped on is told after a restart", async () => {
    const t = await talk();
    await exchange(t, "hi", "Shall I?");
    react(t, idOf(t, "Shall I?"), like);
    await t.close();
    const next = await talk({ home: t.home, clock: t.clock });
    await settle(next);
    await until("the bot to have it", () => next.model.seen.length === 1);
    expect(next.model.seen[0]).toContain(`They reacted ${like}`);
    next.model.ends();
    await next.turnOver(2);
    await next.close();
  });

  test("the bot reacts, corrects a message of its own and takes one back; never the person's", async () => {
    const t = await talk();
    await t.tell("the train?");
    await until("the bot to have it", () => t.model.seen.length === 1);
    const theirs = idOf(t, "the train?");
    const one = /message (m\d+-\w{5})/.exec((await t.model.call("MessagePerson", { body: "It leaves at 9:14." })).text)![1]!;
    const two = /message (m\d+-\w{5})/.exec((await t.model.call("MessagePerson", { body: "From platform 3." })).text)![1]!;
    expect((await t.model.call("ReactToMessage", { message: theirs, emoji: like })).isError).toBe(false);
    expect((await t.model.call("ReactToMessage", { message: one, emoji: like })).isError).toBe(true);
    expect((await t.model.call("ReactToMessage", { message: theirs, emoji: "ok" })).isError).toBe(true);
    expect((await t.model.call("EditMessage", { message: one, body: "It leaves at 9:40." })).text).toContain("They hadn't seen it yet");
    // A correction is of the words; a new picture is a new message.
    expect(await t.model.call("EditMessage", { message: one, body: "It leaves at 9:40. ![the board](/tmp/board.png)" })).toMatchObject({ isError: true, text: expect.stringContaining("new message") });
    expect((await t.model.call("EditMessage", { message: two, takeBack: true })).isError).toBe(false);
    expect((await t.model.call("EditMessage", { message: theirs, body: "the bus?" })).isError).toBe(true);
    expect((await t.model.call("EditMessage", { message: two, body: "Again" })).isError).toBe(true);
    t.model.ends();
    await t.turnOver(1);
    expect(said(t)).toEqual(["person: the train?", "bot: It leaves at 9:40."]);
    const stamp = t.page().find((e) => e["message"] === one)!;
    expect(stamp["edited"]).toBeNumber();
    expect(t.page().find((e) => e["message"] === theirs)!["reactions"]).toEqual({ bot: like });
    // The apps there are take a message out by its place, as one the person takes back.
    expect(t.page().find((e) => e.type === "message_delivery" && e["state"] !== "taken")).toMatchObject({ state: "not_delivered", takenBack: true, message: two, messages: [t.side.host.message(LUNA, two)!.seq] });
    // Where it stood, a page says that there was one, and nothing of it.
    expect(t.page().filter((e) => e["message"] === two).map((e) => [e.type, e["by"], e["text"]])).toEqual([["message_gone", "bot", undefined], ["message_delivery", undefined, undefined]]);
    expect(JSON.stringify(t.page())).not.toContain("platform 3");
    await t.close();
  });
});
