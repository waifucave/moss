// What goes in, what goes on to the upstream and what comes back.
import { beforeEach, describe, expect, it } from "vitest";
import { accountToken, chat, errorOf, forget, frames, plan, said, service, uniqueAccount, upstream } from "./helpers";

beforeEach(forget);
const token = () => accountToken({ account: uniqueAccount() });
const PICTURE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";

describe("a request", () => {
  it("is answered as a stream by the upstream's model, under the name MOSS asked for", async () => {
    await plan({ text: ["Good ", "morning."], usage: { prompt: 120, completion: 6, cached: 100 } });
    const r = await service().ask(await token());
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    expect(said(r)).toBe("Good morning.");
    expect(r.text.trimEnd().endsWith("data: [DONE]")).toBe(true);
    expect(new Set(frames(r).map((f) => f.model))).toEqual(new Set(["muse-ember-1.1"]));
    // Its use, in tokens; neither the seller's name nor what it cost.
    expect(frames(r).at(-1).usage).toEqual({ prompt_tokens: 120, completion_tokens: 6, total_tokens: 126, prompt_tokens_details: { cached_tokens: 100 } });
    expect(r.text).not.toMatch(/vendor|someone|cost/);
  });

  it("goes to the one address with the service's own key and the upstream's own model id, and carries only what a turn needs", async () => {
    const mine = await token();
    await service().ask(mine, { user: "somebody", metadata: { a: 1 }, plugins: [{ id: "web" }], models: ["another/model"], n: 5, provider: { order: ["x"] }, base_url: "https://elsewhere.test" }, { "x-moss-session": "b_alpha", "x-other": "1" });
    const { sent } = await upstream();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://upstream.test/v1/chat/completions");
    expect(sent[0]!.headers.authorization).toBe("Bearer made-up-upstream-key");
    expect(sent[0]!.body).toEqual({ model: "vendor/ember", messages: chat().messages, stream: true, stream_options: { include_usage: true }, reasoning_effort: "medium", max_completion_tokens: 16_384 });
    expect(sent[0]!.headers["x-other"]).toBeUndefined();
    expect(JSON.stringify(sent[0])).not.toContain(mine);
  });

  it("keeps a conversation's requests together there: the same number each time, another for another conversation and another account, never MOSS's own id", async () => {
    const s = service(), a = await token(), b = await token();
    for (const [t, session] of [[a, "b_alpha"], [a, "b_alpha"], [a, "b_luna"], [b, "b_alpha"]] as const) await s.ask(t, {}, { "x-moss-session": session });
    const ids = (await upstream()).sent.map((x) => x.headers["x-vendor-session"]!);
    expect(ids[0]).toMatch(/^[\w-]{32}$/);
    expect(ids[1]).toBe(ids[0]!);
    expect(new Set(ids).size).toBe(3);
  });

  it("leaves its beginning as it came, so that the upstream's cache holds: the messages and tools of a second request start with the first's, byte for byte", async () => {
    const s = service(), t = await token();
    const tools = [{ type: "function", function: { name: "Read", description: "Reads a file.", parameters: { type: "object", properties: { b: { type: "string" }, a: { type: "string" } } } } }];
    const first = [...(chat().messages as unknown[]), { role: "assistant", content: "Hello." }];
    await s.ask(t, { messages: first, tools });
    await s.ask(t, { messages: [...first, { role: "user", content: "and now?" }], tools });
    const [one, two] = (await upstream()).sent.map((x) => x.body);
    const head = JSON.stringify(one!.messages).slice(0, -1);
    expect(JSON.stringify(two!.messages).startsWith(head)).toBe(true);
    expect(JSON.stringify(two!.tools)).toBe(JSON.stringify(tools));
  });

  it("may hold MOSS's tools, a tool's call and its result, and a picture that came with it", async () => {
    await plan({ text: [], toolCall: { id: "call_1", name: "Read", arguments: "{\"path\":\"a.txt\"}" } });
    const s = service(), t = await token();
    const tools = [{ type: "function", function: { name: "Read", description: "Reads.", parameters: { type: "object" } } }];
    const asked = await s.ask(t, { tools, tool_choice: "auto", messages: [{ role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: PICTURE, detail: "high" } }] }] });
    expect(frames(asked)[0].choices[0].delta.tool_calls[0].function).toEqual({ name: "Read", arguments: "{\"path\":\"a.txt\"}" });
    const messages = [{ role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "Read", arguments: "{\"path\":\"a.txt\"}" } }] }, { role: "tool", tool_call_id: "call_1", content: "it says hi" }];
    expect((await s.ask(t, { tools, messages })).status).toBe(200);
    const { sent } = await upstream();
    expect(sent[0]!.body.tools).toEqual(tools);
    expect((sent[0]!.body.messages as any)[0].content[1]).toEqual({ type: "image_url", image_url: { url: PICTURE } });
    expect(sent[1]!.body.messages).toEqual(messages);
  });

  it("is refused for another model, a picture behind a link, a tool that isn't MOSS's own, no stream, or something that isn't a request", async () => {
    const s = service(), t = await token();
    const another = await s.ask(t, { model: "gpt-6.2-sol" });
    expect([another.status, errorOf(another).code]).toEqual([404, "model_not_found"]);
    for (const body of [
      { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://elsewhere.test/a.png" } }] }] },
      { messages: [{ role: "user", content: [{ type: "file", file: { file_data: "x" } }] }] },
      { tools: [{ type: "web_search" }] },
      { stream: false }, { messages: [] }, { messages: [{ role: "robot", content: "x" }] },
    ]) {
      const r = await s.ask(t, body);
      expect([r.status, errorOf(r).code]).toEqual([400, "bad_request"]);
    }
    expect((await s.call(t, "POST", "/v1/chat/completions", "not json")).status).toBe(400);
    expect((await upstream()).sent).toHaveLength(0);
  });

  it("asks for no more output and effort than is served, and for less where MOSS does", async () => {
    const s = service(), t = await token();
    await s.ask(t, { reasoning_effort: "max", max_completion_tokens: 900_000 });
    await s.ask(t, { reasoning_effort: "low", max_tokens: 200 });
    const bodies = (await upstream()).sent.map((x) => [x.body.reasoning_effort, x.body.max_completion_tokens]);
    expect(bodies).toEqual([["medium", 16_384], ["low", 200]]);
  });

  it("that is longer than the service reads at once is refused so that MOSS makes the conversation shorter", async () => {
    const s = service({ MAX_INPUT_TOKENS: "1000" });
    const r = await s.ask(await token(), chat("word ".repeat(2_000)));
    expect([r.status, errorOf(r).code]).toEqual([400, "context_length_exceeded"]);
    expect((await upstream()).sent).toHaveLength(0);
  });
});

describe("who is served", () => {
  it("nobody without a MOSS account, or with a token for another service", async () => {
    const s = service();
    expect((await s.ask("nonsense")).status).toBe(401);
    expect((await s.call(null, "POST", "/v1/chat/completions", chat())).status).toBe(401);
    expect((await s.ask(await accountToken({ account: "a", aud: "push.waifucave.com" }))).status).toBe(401);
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
    for (const missing of [{ UPSTREAM_KEY: "" }, { UPSTREAM_URL: "http://elsewhere.test/v1" }, { UPSTREAM_URL: "" }, { UPSTREAM_DIALECT: "something" }, { PRICE_OUTPUT: "" }, { MONTH_FOR_ALL: "a lot" }, { DAY_SPREAD: "0" }, { MAX_EFFORT: "all" }]) {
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
      [{ status: 400, body: `{"error":{"message":"bad message: ${secret}"}}` }, 400, "bad_request"],
      [{ status: 400, body: `{"error":{"code":"context_length_exceeded","message":"${secret}"}}` }, 400, "context_length_exceeded"],
      [{ status: 401, body: `{"error":{"message":"key made-up-upstream-key is wrong"}}` }, 503, "model_unavailable"],
      [{ status: 402, body: "pay" }, 503, "model_unavailable"],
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
});
