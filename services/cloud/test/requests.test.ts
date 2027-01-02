// What goes in, what goes on to the upstream and what comes back.
import { beforeEach, describe, expect, it } from "vitest";
import { b64u, sha256, utf8 } from "../../shared/encoding";
import { nextMonth } from "../src/money";
import { passOn, type Heard } from "../src/stream";
import { accountToken, counts, errorOf, forget, frames, plan, said, service, turn, uniqueAccount, upstream } from "./helpers";

beforeEach(forget);
const token = () => accountToken({ account: uniqueAccount() });
const PICTURE = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUg==" } };
const user = (...content: unknown[]) => ({ role: "user", content });
const text = (t: string) => ({ type: "text", text: t });
const READ = { name: "Read", description: "Reads a file.", input_schema: { type: "object", properties: { b: { type: "string" }, a: { type: "string" } } } };

describe("a request", () => {
  it("reports a broken answer if a piece of text is unreadable, even with a normal end after it", async () => {
    const data = [
      'data: {"type":"message_start","message":{"model":"upstream"}}',
      'data: {"type":"content_block_delta","delta":{"text":"before"}}',
      'data: {"type":"content_block_delta","delta":{"text":"cut',
      'data: {"type":"message_stop"}',
    ].join("\n\n");
    const ended: Heard[] = [];
    const stream = passOn(new Response(data).body!, {
      model: "test", mostBytes: 100, giveUp() {}, ended: (h) => ended.push(h),
    });
    const r = { text: await new Response(stream).text() };
    expect(said(r)).toBe("before");
    expect(frames(r).map((f) => f.type)).toEqual(["message_start", "content_block_delta", "error"]);
    expect(r.text).not.toContain("cut");
    expect(ended.map((h) => h.whole)).toEqual([false]);
  });

  it("is answered as a stream by the upstream's model, under the name MOSS asked for", async () => {
    await plan({ text: ["Good ", "morning."], usage: { input: 20, cached: 100, output: 6 } });
    const r = await service().ask(await token());
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    expect(said(r)).toBe("Good morning.");
    expect(frames(r).map((f) => f.type)).toEqual(["message_start", "ping", "content_block_start", "content_block_delta", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]);
    expect(frames(r)[0].message).toMatchObject({ model: "claude-haiku-5-5", usage: { input_tokens: 20, cache_read_input_tokens: 100 } });
    expect(r.text).not.toContain("vendor");
  });

  it("goes to the one address with the service's own key and the upstream's own model id, and carries only what a turn needs", async () => {
    const mine = await token();
    const more = { metadata: { user_id: "somebody" }, temperature: 1, top_p: 0.5, speed: "fast", inference_geo: "eu", service_tier: "auto", mcp_servers: [{ url: "https://elsewhere.test" }], container: "c", context_management: {}, stop_sequences: ["x"], betas: ["y"] };
    await service().ask(mine, more, { "x-moss-session": "b_alpha", "x-other": "1", "anthropic-beta": "something-2026" });
    const { sent, counted } = await upstream();
    expect([sent.length, counted.length]).toEqual([1, 0]);
    expect(sent[0]!.url).toBe("https://upstream.test/v1/messages");
    expect(sent[0]!.headers["x-api-key"]).toBe("made-up-upstream-key");
    expect(sent[0]!.body).toEqual({ ...turn(), model: "vendor-haiku", metadata: { user_id: expect.stringMatching(/^[\w-]{22}$/) } });
    for (const h of ["x-other", "x-moss-session", "anthropic-beta", "authorization"]) expect(sent[0]!.headers[h]).toBeUndefined();
    expect(JSON.stringify(sent[0])).not.toContain(mine);
  });

  it("names an account by a number alone: the same each time, another for another account and under another secret, and not the account's id or a hash of it", async () => {
    const [ada, ben] = [uniqueAccount(), uniqueAccount()], s = service();
    for (const [at, account] of [[s, ada], [s, ada], [s, ben], [service({ PERSON_KEY: "A".repeat(43) }), ada]] as const) await at.ask(await accountToken({ account }), { metadata: { user_id: "mine" } });
    const { sent } = await upstream();
    const ids = sent.map((x) => (x.body.metadata as { user_id: string }).user_id);
    expect(ids[1]).toBe(ids[0]!);
    expect(new Set(ids).size).toBe(3);
    expect(Object.keys(sent[0]!.body.metadata as object)).toEqual(["user_id"]);
    expect(JSON.stringify(sent)).not.toContain(ada);
    for (const plain of [ada, `cloud-person|${ada}`, `cloud-account|${ada}`]) expect(b64u(await sha256(utf8(plain))).startsWith(ids[0]!.slice(0, 8))).toBe(false);
  });

  it("leaves its beginning as it came, MOSS's marks for the cache too: the tools, instructions and messages of a second request start with the first's, byte for byte", async () => {
    const s = service(), t = await token();
    const system = [{ ...text("The same for everybody."), cache_control: { type: "ephemeral", ttl: "1h" } }, { ...text("Luna's own."), cache_control: { type: "ephemeral" } }];
    const first = [user(text("hi")), { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "sig==" }, text("Hello.")] }];
    await s.ask(t, { system, messages: first, tools: [READ] });
    await s.ask(t, { system, messages: [...first, user(text("and now?"))], tools: [READ] });
    const [one, two] = (await upstream()).sent.map((x) => x.body);
    expect(one!.messages).toEqual(first);
    expect(JSON.stringify(two!.messages).startsWith(JSON.stringify(one!.messages).slice(0, -1))).toBe(true);
    for (const b of [one, two]) { expect(JSON.stringify(b!.tools)).toBe(JSON.stringify([READ])); expect(b!.system).toEqual(system); }
  });

  it("may hold MOSS's tools, a tool's call and its result, a picture that came with it, and the model's own thinking as it gave it", async () => {
    await plan({ thinking: { text: "I'll look.", signature: "c2ln" }, text: [], toolCall: { id: "call_1", name: "Read", arguments: "{\"path\":\"a.txt\"}" } });
    const s = service(), t = await token();
    const asked = await s.ask(t, { tools: [READ, { ...READ, name: "Later", defer_loading: true }], tool_choice: { type: "auto" }, messages: [user(text("what is this?"), PICTURE)] });
    expect(frames(asked).filter((f) => f.type === "content_block_start").map((f) => f.content_block.type)).toEqual(["thinking", "tool_use"]);
    expect(frames(asked).find((f) => f.delta?.type === "signature_delta").delta.signature).toBe("c2ln");
    const messages = [
      user(text("what is this?"), PICTURE),
      { role: "assistant", content: [{ type: "thinking", thinking: "I'll look.", signature: "c2ln" }, { type: "redacted_thinking", data: "eA==" }, { type: "tool_use", id: "call_1", name: "Read", input: { path: "a.txt" } }, { type: "tool_use", id: "call_2", name: "Read", input: {} }] },
      user({ type: "tool_result", tool_use_id: "call_1", content: [text("it says hi"), PICTURE, { type: "tool_reference", tool_name: "Later" }] }, { type: "tool_result", tool_use_id: "call_2", content: "no such file", is_error: true }),
    ];
    expect((await s.ask(t, { tools: [READ], messages })).status).toBe(200);
    const { sent } = await upstream();
    expect(sent[0]!.body).toMatchObject({ tools: [READ, { ...READ, name: "Later", defer_loading: true }], tool_choice: { type: "auto" } });
    expect(sent[1]!.body.messages).toEqual(messages);
  });

  it("is refused for another model, a picture behind a link, a tool that isn't MOSS's own, no stream, or something that isn't a request", async () => {
    const s = service(), t = await token();
    const another = await s.ask(t, { model: "gpt-6.2-sol" });
    expect([another.status, errorOf(another).code]).toEqual([404, "model_not_found"]);
    for (const body of [
      { messages: [user({ type: "image", source: { type: "url", url: "https://elsewhere.test/a.png" } })] },
      { messages: [user({ type: "document", source: { type: "file", file_id: "f" } })] },
      { tools: [{ type: "web_search_20260318", name: "web_search" }] },
      { messages: [{ role: "assistant", content: [{ type: "server_tool_use", id: "s", name: "web_search", input: {} }] }] },
      { stream: false }, { messages: [] }, { messages: [{ role: "robot", content: "x" }] },
    ]) {
      const r = await s.ask(t, body);
      expect([r.status, errorOf(r).code]).toEqual([400, "bad_request"]);
    }
    expect((await s.call(t, "POST", "/v1/messages", "not json")).status).toBe(400);
    expect((await upstream()).sent).toHaveLength(0);
  });

  it("asks for no more output and effort than is served, and for less where MOSS does", async () => {
    const s = service(), t = await token();
    await s.ask(t, { output_config: { effort: "max" }, max_tokens: 900_000, thinking: { type: "enabled", budget_tokens: 9_000 } });
    await s.ask(t, { output_config: { effort: "low" }, max_tokens: 200, thinking: { type: "disabled" } });
    await s.ask(t, { output_config: undefined, thinking: undefined });
    const bodies = (await upstream()).sent.map((x) => [x.body.output_config, x.body.max_tokens, x.body.thinking]);
    expect(bodies).toEqual([[{ effort: "high" }, 16_384, { type: "adaptive" }], [{ effort: "low" }, 200, { type: "disabled" }], [{ effort: "high" }, 16_384, { type: "adaptive" }]]);
  });

  it("that is longer than the service reads at once is refused so that MOSS makes the conversation shorter; near that line the upstream counts it", async () => {
    const s = service({ MAX_INPUT_TOKENS: "1000" }), t = await token();
    const far = await s.ask(t, turn("word ".repeat(2_000)));
    expect([far.status, errorOf(far).code]).toEqual([400, "context_length_exceeded"]);
    expect(errorOf(far).message).toMatch(/^prompt is too long: 3\d{3} tokens > 1000 maximum$/);
    expect((await upstream()).counted).toHaveLength(0);
    // Reckoned at about 1,100: its own count decides, and it is sent what it will read.
    const near = turn("word ".repeat(600));
    await counts(1_001);
    const over = await s.ask(t, near);
    expect([over.status, errorOf(over).message]).toEqual([400, "prompt is too long: 1001 tokens > 1000 maximum"]);
    await counts(1_000);
    expect((await s.ask(t, near)).status).toBe(200);
    const { sent, counted } = await upstream();
    expect([sent.length, counted.length]).toEqual([1, 2]);
    const { max_tokens: _m, stream: _s, output_config: _o, metadata: _u, ...read } = sent[0]!.body;
    expect(counted[1]!.body).toEqual(read);
    // Refused before it cost anything, and nothing stays set aside.
    expect(await s.status()).toMatchObject({ day: { requests: 1 }, running: { heldDollars: 0 } });
    await forget();
    // It doesn't say: the careful reckoning stands.
    expect((await s.ask(t, near)).status).toBe(400);
    expect((await s.ask(t, turn("word ".repeat(400)))).status).toBe(200);
  });
});

describe("who is served", () => {
  it("nobody without a MOSS account, or with a token for another service", async () => {
    const s = service();
    expect((await s.ask("nonsense")).status).toBe(401);
    expect((await s.call(null, "POST", "/v1/messages", turn())).status).toBe(401);
    expect((await s.ask(await accountToken({ account: "a", aud: "push.waifucave.com" }))).status).toBe(401);
  });

  it("while the account service's keys can't be had, nobody is told to sign in again: the answer says to ask again in a moment", async () => {
    const s = service({ ACCOUNT_JWKS: undefined, ACCOUNT_JWKS_URL: "https://accounts.test/away.json" } as never);
    for (const r of [await s.ask(await accountToken({ account: uniqueAccount() })), await s.call(await accountToken({ account: uniqueAccount() }), "GET", "/v1/allowance")]) {
      expect([r.status, errorOf(r).code, r.headers.get("retry-after")]).toEqual([503, "auth_unavailable", "10"]);
    }
    expect((await upstream()).sent).toHaveLength(0);
  });

  it("only the accounts on the list, which is on unless the setting says everyone in so many letters; an empty one serves nobody", async () => {
    const named = uniqueAccount(), other = uniqueAccount();
    for (const ACCESS of ["list", "", "true", "Everyone", undefined]) {
      const s = service({ ACCESS, ALLOWED_ACCOUNTS: ` ${named} , someone-else` });
      expect((await s.ask(await accountToken({ account: named }))).status).toBe(200);
      const r = await s.ask(await accountToken({ account: other }));
      expect([r.status, errorOf(r).code]).toEqual([403, "not_served"]);
      for (const empty of ["", undefined, " , "]) expect((await service({ ACCESS, ALLOWED_ACCOUNTS: empty }).ask(await accountToken({ account: named }))).status).toBe(403);
    }
    expect((await service({ ACCESS: "everyone", ALLOWED_ACCOUNTS: "" }).ask(await accountToken({ account: other }))).status).toBe(200);
    expect((await service({ ACCESS: "list", ALLOWED_ACCOUNTS: named }).call(await accountToken({ account: other }), "GET", "/v1/allowance")).status).toBe(403);
  });

  it("nobody while a setting is missing or makes no sense, and the answer says no more than that", async () => {
    for (const missing of [{ UPSTREAM_KEY: "" }, { PERSON_KEY: "" }, { PERSON_KEY: "short" }, { UPSTREAM_URL: "http://elsewhere.test/v1" }, { UPSTREAM_URL: "" }, { PRICE_OUTPUT: "" }, { PRICE_LONG_TIMES: "" }, { MONTH_FOR_ALL: "a lot" }, { MONTH_STARTS_ON: "31" }, { DAY_SPREAD: "0" }, { MAX_EFFORT: "all" }]) {
      const r = await service(missing).ask(await token());
      expect([r.status, errorOf(r).code]).toEqual([503, "not_configured"]);
    }
    expect((await upstream()).sent).toHaveLength(0);
  });
});

describe("the upstream's refusals", () => {
  it("reach MOSS in the service's own words, cost nothing, and say when to ask again", async () => {
    const s = service(), t = await token();
    const secret = "the person wrote this";
    for (const [refusal, status, code] of [
      [{ status: 400, body: `{"error":{"message":"bad message: ${secret}, usage limit"}}` }, 400, "bad_request"],
      [{ status: 400, body: `{"error":{"message":"prompt is too long: 100001 tokens > 100000 maximum"}}` }, 400, "context_length_exceeded"],
      [{ status: 401, body: `{"error":{"message":"key made-up-upstream-key is wrong"}}` }, 503, "model_unavailable"],
      [{ status: 302, headers: { location: "https://elsewhere.test/" } }, 503, "model_unavailable"],
      [{ status: 500, body: secret }, 502, "upstream_error"],
      [{ status: 429, headers: { "retry-after": "7" } }, 429, "rate_limited"],
      [{ status: 429, headers: { "retry-after": "9000" } }, 429, "usage_limit_exceeded"],
    ] as const) {
      await plan(refusal);
      const r = await s.ask(t);
      expect([r.status, errorOf(r).code]).toEqual([status, code]);
      expect(r.text).not.toMatch(/the person wrote|made-up-upstream-key|elsewhere/);
      if (status === 429) expect(r.headers.get("retry-after")).toBe(refusal.headers["retry-after"]);
    }
    expect((await s.allowance(t)).usedPercent).toBe(0);
    expect((await s.status()).lastUpstreamTrouble.status).toBe(429);
  });

  it("rests until the month is new once the upstream's own amount is used up, or until the day it names, and whoever runs the service sees why", async () => {
    const s = service({ MONTH_STARTS_ON: "14" }), t = await token();
    await plan({ status: 400, body: `{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the API."}}` });
    const r = await s.ask(t);
    expect([r.status, errorOf(r).code, errorOf(r).message]).toEqual([429, "usage_limit_exceeded", "MOSS Cloud's free use is used up for this month, by everybody together."]);
    expect(Math.abs(errorOf(r).resets_in_seconds! - (nextMonth(Date.now(), 14) - Date.now()) / 1000)).toBeLessThan(3);
    expect((await s.status()).lastUpstreamTrouble).toMatchObject({ status: 400, why: "the upstream's own amount is used up" });
    const day = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 + 3 * 86_400_000);
    await plan({ status: 400, body: `{"error":{"message":"You have reached your specified API usage limits. You will regain access on ${day.toISOString().slice(0, 10)} at 00:00 UTC."}}` });
    expect(Math.abs(errorOf(await s.ask(t)).resets_in_seconds! - (day.getTime() - Date.now()) / 1000)).toBeLessThan(3);
    expect((await s.allowance(t)).usedPercent).toBe(0);
    // The limit of the workspace, and the one its tier has: the second comes as a 429 with no time to wait.
    for (const [status, said] of [[400, "You have reached your specified workspace API usage limits. You will regain access on"], [429, "You have reached your API usage limits: your organization has crossed its monthly API usage threshold. You will regain access on"]] as const) {
      const other = service({ MONTH_STARTS_ON: "14" });
      await plan({ status, body: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: `${said} ${day.toISOString().slice(0, 10)} at 00:00 UTC.` } }) });
      const e = errorOf(await other.ask(t));
      expect(e.code).toBe("usage_limit_exceeded");
      expect(Math.abs(e.resets_in_seconds! - (day.getTime() - Date.now()) / 1000)).toBeLessThan(3);
    }
  });
});
