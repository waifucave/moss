// The acceptance fake's documented rules (`requestRefusal`): what the real API refuses with a 400 is refused, what its
// docs accept is accepted. Each case names the rule in fake-anthropic.ts it exercises.
import { notInACopy } from "../../packages/core/src/runtime-sdk/turn-loop/copied-chat";
import { describe, expect, test } from "bun:test";
import { TITLE_INSTRUCTION } from "../../packages/core/src/agent/titles";
import { answersTo, netCommand, netCommandCall, newestDirective, repeatsExpanded, requestRefusal, startFakeAnthropic, withoutNotifications } from "./fake-anthropic";

const BETA = "mid-conversation-output-config-2026-07-01";
const effort = { role: "system", content: [], output_config: { effort: "high" } };
const u = (text = "hi") => ({ role: "user", content: [{ type: "text", text }] });
const a = (text = "ok") => ({ role: "assistant", content: [{ type: "text", text }] });
const added = (tool: Record<string, unknown> = { type: "tool_definition", definition: { name: "Echo", input_schema: { type: "object" } } }) => ({ role: "system", content: [{ type: "tool_addition", tool }] });
const ask = (model: string, messages: unknown[], beta: string | null = BETA, tools: unknown[] = []) => requestRefusal({ model, messages, tools } as never, beta);

describe("the strict fake's per-message effort rule", () => {
  test("the leading effort marker on a per-message-effort model, with its beta, is accepted", () => {
    expect(ask("claude-sonnet-5-5", [effort, u()])).toBeUndefined();
    expect(ask("claude-opus-5-5", [effort, u(), a(), effort, u()])).toBeUndefined();
  });
  test("an empty system message (no content, no effort) is refused", () => {
    expect(ask("claude-sonnet-5-5", [{ role: "system", content: [] }, u()])).toContain("no output_config.effort");
    expect(ask("claude-sonnet-5-5", [{ role: "system", content: "" }, u()])).toContain("no output_config.effort");
  });
  test("an effort marker without its beta, or on a model without per-message effort, is refused", () => {
    expect(ask("claude-sonnet-5-5", [effort, u()], null)).toContain(BETA);
    expect(ask("claude-sonnet-5-5", [effort, u()], "inline-tools-2026-09-15")).toContain(BETA);
    expect(ask("claude-fable-5", [effort, u()])).toContain("no per-message effort");
    expect(ask("claude-sonnet-5", [effort, u()])).toContain("no per-message effort");
  });
  test("a request with no system message needs no beta", () => {
    expect(ask("claude-sonnet-5", [u(), a(), u()], null)).toBeUndefined();
  });
  test("an unknown role is refused", () => {
    expect(ask("claude-sonnet-5-5", [{ role: "developer", content: "x" }, u()])).toContain("role must be");
  });
});

describe("the strict fake's mid-conversation system message rules", () => {
  test("a tool_addition after the user's turn, last or before an assistant turn, is accepted", () => {
    expect(ask("claude-sonnet-5-5", [effort, u(), a(), u(), added()])).toBeUndefined();
    expect(ask("claude-sonnet-5-5", [effort, u(), a(), u(), added(), a(), u()])).toBeUndefined();
  });
  test("a model the docs don't list for mid-conversation system messages refuses one with content", () => {
    expect(ask("claude-sonnet-5", [u(), added()], null)).toContain("takes no mid-conversation system messages");
  });
  test("Haiku 5.5 takes mid-conversation tool additions and still checks their placement", () => {
    expect(ask("claude-haiku-5-5", [effort, u(), added()])).toBeUndefined();
    expect(ask("claude-haiku-5-5", [effort, u(), a(), added()])).toContain("immediately follow a user turn");
  });
  test("one with content that doesn't follow a user turn, or that a user turn follows, is refused", () => {
    expect(ask("claude-sonnet-5-5", [effort, u(), a(), added()])).toContain("immediately follow a user turn");
    expect(ask("claude-sonnet-5-5", [effort, u(), added(), u()])).toContain("precede an assistant turn");
  });
  test("an effort marker next to one with content makes the run follow the content rule", () => {
    // Leading marker then a text system message: the run has no user turn before it.
    expect(ask("claude-sonnet-5-5", [effort, added(), u()])).toContain("immediately follow a user turn");
    // After the user's turn, marker and content together, then the assistant: accepted.
    expect(ask("claude-sonnet-5-5", [effort, u(), effort, added(), a()])).toBeUndefined();
  });
  test("a tool_reference must name a tools entry declared with defer_loading", () => {
    const ref = added({ type: "tool_reference", name: "Echo" });
    expect(ask("claude-sonnet-5-5", [effort, u(), ref])).toContain("tool_reference_unresolved");
    expect(ask("claude-sonnet-5-5", [effort, u(), ref], BETA, [{ name: "Echo" }])).toContain("tool_reference_unresolved");
    expect(ask("claude-sonnet-5-5", [effort, u(), ref], BETA, [{ name: "Echo", defer_loading: true }])).toBeUndefined();
  });
});

describe("what the fake records as offered", () => {
  test("over the wire: a tool_removal takes a tool off the offer (the cached `tools` keep it), a later tool_addition brings it back", async () => {
    const fake = startFakeAnthropic({ key: "dummy-key", writePath: "/nonexistent/lane-b", writeContent: "x" });
    try {
      const ref = (type: string, name: string) => ({ type, tool: { type: "tool_reference", name } });
      const send = (system: unknown[]) => fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json", "anthropic-beta": BETA },
        body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 10, tools: [{ name: "mcp__a__Stage", input_schema: { type: "object" } }, { name: "mcp__a__Notes", input_schema: { type: "object" }, defer_loading: true }], messages: [
          effort, u("ACCEPTANCE-REPLY: first"), a(), u("ACCEPTANCE-REPLY: again"), ...system,
        ] }),
      });
      await (await send([{ role: "system", content: [ref("tool_removal", "mcp__a__Notes")] }])).text();
      expect(fake.requests.at(-1)!.tools).toEqual(["mcp__a__Stage"]);
      await (await send([{ role: "system", content: [ref("tool_removal", "mcp__a__Notes")] }, a(), u("ACCEPTANCE-REPLY: back"), { role: "system", content: [ref("tool_addition", "mcp__a__Notes")] }])).text();
      expect(fake.requests.at(-1)!.tools).toEqual(["mcp__a__Stage", "mcp__a__Notes"]);
    } finally {
      fake.close();
    }
  });
});

test("a wordless turn is an empty text block, whatever an earlier message asked for; what 0.0.174 sent after one is refused, and with the change after the next message it isn't", async () => {
  const fake = startFakeAnthropic({ key: "dummy-key", writePath: "/nonexistent/lane-b", writeContent: "x" });
  try {
    const send = async (...messages: unknown[]) => {
      const r = await fetch(`${fake.url}/v1/messages`, { method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json", "anthropic-beta": BETA }, body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 10, messages }) });
      return { status: r.status, body: await r.json() as { content?: unknown; error?: { message: string } } };
    };
    const before = [effort, u("ACCEPTANCE-TAG-FIRST"), a()];
    const quiet = await send(...before, u("ACCEPTANCE-WORDLESS"), added());
    expect([quiet.status, quiet.body.content]).toEqual([200, [{ type: "text", text: "" }]]);
    const refused = await send(...before, u("ACCEPTANCE-WORDLESS"), added(), u("ACCEPTANCE-TAG-NEXT"));
    expect([refused.status, refused.body.error?.message]).toEqual([400, expect.stringContaining("precede an assistant turn")]);
    const next = await send(...before, u("ACCEPTANCE-WORDLESS"), u("ACCEPTANCE-TAG-NEXT"), added());
    expect([next.status, JSON.stringify(next.body.content)]).toEqual([200, expect.stringContaining("ACCEPTANCE-TAG-NEXT")]);
  } finally {
    fake.close();
  }
});

describe("what the fake records as new", () => {
  test("a note beside the answer to a load, one beside a tool's result and one before the message are each in `news`; what the model read before isn't", async () => {
    const fake = startFakeAnthropic({ key: "dummy-key", writePath: "/nonexistent/lane-b", writeContent: "x" });
    try {
      const brought = async (...messages: unknown[]) => {
        await (await fetch(`${fake.url}/v1/messages`, { method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" }, body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 10, messages }) })).text();
        return fake.requests.at(-1)!.news;
      };
      const used = (id: string) => ({ role: "assistant", content: [{ type: "tool_use", id, name: "Echo", input: {} }] });
      const back = (id: string, note: string) => ({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "loaded" }, { type: "text", text: note }] });
      for (const id of ["toolu_acceptance_load_1", "toolu_1"]) {
        const news = await brought(u("ACCEPTANCE-REPLY: first"), used(id), back(id, "A NOTE"));
        expect(news).toContain("A NOTE");
        expect(news).not.toContain("first");
      }
      expect(await brought(u("old"), a(), u("A NOTE"), u("ACCEPTANCE-REPLY: next"))).toMatch(/^A NOTE\nACCEPTANCE-REPLY: next$/);
      // In the result of the message the bot sent its person: the runtime puts a note that waited there.
      const sent = { role: "assistant", content: [{ type: "tool_use", id: "toolu_acceptance_say_1", name: "MessagePerson", input: { text: "hi" } }] };
      expect(await brought(u("ACCEPTANCE-REPLY: first"), sent, { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_acceptance_say_1", content: [{ type: "text", text: "Sent: message m3-abcde" }, { type: "text", text: "A NOTE" }] }] })).toContain("A NOTE");
    } finally {
      fake.close();
    }
  });
});

describe("what the fake acts on: the newest directive in the user text", () => {
  test("a rejected history and a temporary conflict have distinct remedies", async () => {
    const fake = startFakeAnthropic({ key: "dummy-key", writePath: "/nonexistent/moss", writeContent: "x" });
    try {
      const send = (id: string) => fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 10, messages: [u("ACCEPTANCE-FAIL-" + id)] }),
      });
      const history = await send("HISTORY123");
      expect(history.status).toBe(400);
      expect(await history.text()).toContain("messages.84.content.0.tool_result");
      expect((await send("CONFLICT123")).status).toBe(409);
      fake.heal("CONFLICT123");
      expect(await (await send("CONFLICT123")).text()).toContain("ACCEPTANCE-REPLY-OK ACCEPTANCE-FAIL-CONFLICT123");
      expect((await send("123")).status).toBe(400);
    } finally { fake.close(); }
  });

  test("an unanswered message before the newest one doesn't steer it", () => {
    expect(newestDirective("ACCEPTANCE-SLOW-AB12CD keep going\n\nACCEPTANCE-TAG-0F1E2D3C say hello after the upgrade")).toBe("ACCEPTANCE-TAG-0F1E2D3C say hello after the upgrade");
    expect(newestDirective("ACCEPTANCE-TAG-0F1E2D3C say hi\nACCEPTANCE-SLOW-AB12CD keep going")).toBe("ACCEPTANCE-SLOW-AB12CD keep going");
    expect(newestDirective("ACCEPTANCE-REPLY: say hello")).toBe("ACCEPTANCE-REPLY: say hello");
    expect(newestDirective("no directive here")).toBe("no directive here");
  });

  test("over the wire: a tag after an interrupted slow message gets its own reply, and a slow one alone is held (and recorded so)", async () => {
    const fake = startFakeAnthropic({ key: "dummy-key", writePath: "/nonexistent/lane-int", writeContent: "x" });
    try {
      const send = (text: string, signal?: AbortSignal) => fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" }, ...(signal ? { signal } : {}),
        body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 10, messages: [{ role: "user", content: [{ type: "text", text }] }] }),
      });
      // The runtime's own result for a call a stop cut off, sent with the next message: the message is answered.
      const both = await fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 10, messages: [
          { role: "user", content: [{ type: "text", text: "ACCEPTANCE-HOLDTOOL-AB12CD keep going" }] },
          { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "mcp__echo__Echo", input: { text: "acceptance-hold" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Interrupted", is_error: true }, { type: "text", text: "ACCEPTANCE-TAG-11223344 are you back?" }] },
        ] }),
      });
      expect(JSON.stringify(await both.json())).toContain("ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-11223344");
      // The result the runtime really writes for a call a stop cut off ("[interrupted]"), then words with no directive word in them
      // (a call line): a new message, so the call is made, not the stop's result answered back as a continuation.
      const cutOff = await fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 10, tools: [{ name: "mcp__echo__Echo", input_schema: { type: "object" } }], messages: [
          { role: "user", content: [{ type: "text", text: "ACCEPTANCE-HOLDTOOL-AB12CD keep going" }] },
          { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "mcp__echo__Echo", input: { text: "acceptance-hold" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "[interrupted]" }, { type: "text", text: 'ACCEPTANCE-CALL Echo {"text":"after the stop"}' }] },
        ] }),
      });
      expect(JSON.stringify(await cutOff.json())).toContain('"tool_use"');
      // A message folded into a running turn (a push the child took in at its next request): the result of the tool just run, then the
      // person's call line. The message is what the request asks, as a real model reads it: a call is made, the result is not answered back.
      const folded = await fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 10, tools: [{ name: "mcp__echo__Echo", input_schema: { type: "object" } }], messages: [
          { role: "user", content: [{ type: "text", text: "ACCEPTANCE-HOLDTOOL-AB12CD keep going" }] },
          { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "mcp__echo__Echo", input: { text: "acceptance-hold" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }, { type: "text", text: 'ACCEPTANCE-CALL Echo {"text":"folded in"}' }] },
        ] }),
      });
      expect(JSON.stringify(await folded.json())).toContain('"tool_use"');
      // A load's result holds its references alone; what Glossary said of it comes after the results, and is that call's answer.
      const load = await fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 10, tools: [{ name: "Glossary", input_schema: { type: "object" } }, { name: "mcp__echo__Echo", input_schema: { type: "object" }, defer_loading: true }], messages: [
          { role: "user", content: [{ type: "text", text: "load it" }] },
          { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Glossary", input: { load: "echo" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "tool_reference", tool_name: "mcp__echo__Echo" }] }, { type: "text", text: "Plugin echo, running." }] },
        ] }),
      });
      expect(JSON.stringify(await load.json())).toContain("ACCEPTANCE-DONE: Plugin echo, running.");
      // Any other text after a result is the runtime's own: still a continuation.
      const note = await fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 10, tools: [{ name: "mcp__echo__Echo", input_schema: { type: "object" } }], messages: [
          { role: "user", content: [{ type: "text", text: "ACCEPTANCE-HOLDTOOL-AB12CD keep going" }] },
          { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "mcp__echo__Echo", input: { text: "acceptance-hold" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }, { type: "text", text: "a note the runtime added" }] },
        ] }),
      });
      expect(JSON.stringify(await note.json())).toContain("ACCEPTANCE-DONE");
      // The same with the runtime's tool changes after it (a `system` message last): still the message, never the call again.
      const trailing = await fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 10, messages: [
          { role: "user", content: [{ type: "text", text: "ACCEPTANCE-HOLDTOOL-AB12CD keep going" }] },
          { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "mcp__echo__Echo", input: { text: "acceptance-hold" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "[interrupted]", is_error: false }, { type: "text", text: "ACCEPTANCE-TAG-55667788 are you back?" }] },
          { role: "system", content: [{ type: "tool_addition", tool: { definition: { name: "mcp__echo__Echo", input_schema: { type: "object" } } } }] },
        ] }),
      });
      const trailingBody = JSON.stringify(await trailing.json());
      expect(trailingBody).toContain("ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-55667788");
      expect(trailingBody).not.toContain("tool_use");
      const r = await send("ACCEPTANCE-SLOW-AB12CD keep going\n\nACCEPTANCE-TAG-0F1E2D3C say hello");
      expect(JSON.stringify(await r.json())).toContain("ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-0F1E2D3C");
      expect(fake.requests.at(-1)!.answered).toBe("text");
      const abort = new AbortController();
      const held = send("ACCEPTANCE-SLOW-AB12CD keep going", abort.signal).catch(() => undefined);
      for (let i = 0; i < 50 && fake.requests.length < 8; i++) await Bun.sleep(20);
      expect(fake.requests.at(-1)!.answered).toBe("slow");
      abort.abort();
      await held;
    } finally {
      fake.close();
    }
  });
});

describe("the outside-the-sandbox step's scripted calls", () => {
  const url = "http://127.0.0.1:4321/moss-outside-probe";
  test("a command that needs the network, in the sandbox and flagged to leave it", () => {
    expect(netCommandCall(`ACCEPTANCE-NETCMD ${url}`)).toEqual({ tool: "Bash", input: { command: netCommand(url), description: "Fetch the probe page" } });
    expect(netCommandCall(`ACCEPTANCE-NETCMD-OUTSIDE ${url}`)).toEqual({ tool: "Bash", input: { command: netCommand(url), description: "Fetch the probe page", dangerouslyDisableSandbox: true } });
  });
  test("a routine and a child agent whose own turn makes the flagged call, even inside the wrapper their input comes in", () => {
    const routine = netCommandCall(`ACCEPTANCE-ROUTINE-NETCMD ${url}`)!;
    expect(routine.tool).toBe("CreateRoutine");
    expect(netCommandCall(`<routine name="Outside probe" id="r_1">\n${String(routine.input.instructions)}\n</routine>`)?.input.dangerouslyDisableSandbox).toBe(true);
    const agent = netCommandCall(`ACCEPTANCE-AGENT-NETCMD home/mac/agent-notes ${url}`)!;
    expect(agent).toMatchObject({ tool: "Agent", input: { worker: "moss-code", root: "home/mac/agent-notes" } });
    expect(netCommandCall(String(agent.input.prompt))?.input.dangerouslyDisableSandbox).toBe(true);
  });
  test("each is the newest directive in its text, and other text calls nothing", () => {
    expect(newestDirective(`ACCEPTANCE-TAG-1 then ACCEPTANCE-ROUTINE-NETCMD ${url}`)).toBe(`ACCEPTANCE-ROUTINE-NETCMD ${url}`);
    expect(netCommandCall("ACCEPTANCE-REPLY-OK")).toBeUndefined();
  });
});

describe("the agent row's echo probe (row 1.93): an agent calls the echo plugin's tool through its bridge", () => {
  test("Alpha's Agent carries the child brief; the child calls only the bridge's echo tool, never a bot's own", async () => {
    const fake = startFakeAnthropic({ key: "dummy-key", writePath: "/nonexistent/lane-b", writeContent: "x" });
    try {
      const send = async (text: string, tools: string[]) => (await (await fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 10, tools: tools.map((name) => ({ name, input_schema: { type: "object" } })), messages: [{ role: "user", content: [{ type: "text", text }] }] }),
      })).json()) as { content: { type: string; name?: string; input?: Record<string, unknown>; text?: string }[] };
      const agent = await send("ACCEPTANCE-AGENT-ECHO home/mac/agent-echo", ["Agent", "Glossary"]);
      expect(agent.content[0]).toMatchObject({ type: "tool_use", name: "Agent", input: { worker: "moss-code", root: "home/mac/agent-echo" } });
      const brief = String(agent.content[0]!.input!.prompt);
      expect(brief).toStartWith("ACCEPTANCE-CHILD-ECHO");
      const bridged = "mcp__moss_0123456789abcdef__acceptance-echo-echo__Echo";
      const child = await send(brief, ["mcp__acceptance-echo-echo__Echo", bridged]);
      expect(child.content[0]).toMatchObject({ type: "tool_use", name: bridged, input: { text: "acceptance-child-ping" } });
      // Only a bot's own Echo offered: no call, and the tools it was offered are said.
      const none = await send(brief, ["mcp__acceptance-echo-echo__Echo"]);
      expect(none.content[0]).toMatchObject({ type: "text", text: "ACCEPTANCE-CHILD-NO-ECHO mcp__acceptance-echo-echo__Echo" });
    } finally {
      fake.close();
    }
  });
});

describe("toolNamed: the tool a call line names, among the offered names", () => {
  test("by name, by the end of an MCP name, and a code session's bridge short form; never another tool", async () => {
    const { toolNamed } = await import("./fake-anthropic");
    expect(toolNamed("save_place", "save_place")).toBe(true);
    expect(toolNamed("mcp__moss_0123456789abcdef__example-weather-forecast__forecast", "forecast")).toBe(true);
    expect(toolNamed("mcp__moss_0123456789abcdef__example-weather__save_place_290261", "save_place")).toBe(true);
    expect(toolNamed("mcp__x__save_place_extra", "save_place")).toBe(false);
    expect(toolNamed("mcp__x__unsave_place", "save_place")).toBe(false);
    expect(toolNamed("mcp__x__forecast2", "forecast")).toBe(false);
  });
});

describe("a folded background-agent report", () => {
  test("is not a directive for the turn it lands in", () => {
    const folded = "Loaded, callable now: mcp__figure__set_expression <system-reminder>The user sent a new message while you were working: <task-notification agent=\"agent_x\">ACCEPTANCE-CHILD done</task-notification></system-reminder>";
    expect(withoutNotifications(folded)).not.toContain("ACCEPTANCE-CHILD");
    expect(withoutNotifications("ACCEPTANCE-TAG-AB12 hello")).toBe("ACCEPTANCE-TAG-AB12 hello");
    expect(withoutNotifications("x <task-notification agent=\"a\">ACCEPTANCE-REPLY y")).toBe("x ");
    expect(withoutNotifications("Loaded <system-reminder>The user sent a new message: ACCEPTANCE-CHILD</system-reminder> ok")).toBe("Loaded  ok");
  });
});

describe("a round's repeated input (ACCEPTANCE-REPEAT)", () => {
  test("a top-level string is expanded; anything else is left as it is", () => {
    expect(repeatsExpanded({ file_path: "a", content: "ACCEPTANCE-REPEAT:5:x" })).toEqual({ file_path: "a", content: "xxxxx" });
    expect(repeatsExpanded({ content: "ACCEPTANCE-REPEAT:5:xy", n: 3 })).toEqual({ content: "ACCEPTANCE-REPEAT:5:xy", n: 3 });
    expect(repeatsExpanded({ content: `ACCEPTANCE-REPEAT:${32 * 1024 * 1024 + 1}:x` }).content).toBe(`ACCEPTANCE-REPEAT:${32 * 1024 * 1024 + 1}:x`);
  });
});

test("the project provider uses both reports from this conversation before summarizing", async () => {
  const fake = startFakeAnthropic({ key: "dummy-key", writePath: "/nonexistent/store", writeContent: "" });
  try {
    const tool = "mcp__lead__ProjectCreate";
    const send = async (...messages: unknown[]) => (await (await fetch(`${fake.url}/v1/messages`, {
      method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 100, messages, tools: [{ name: tool, input_schema: { type: "object" } }] }),
    })).json()) as { content: { name?: string; text?: string }[] };
    const calls = ["STORE-CHECK-LAYOUT", "STORE-CHECK-CATALOG"].map((brief) => ({ tool: "ProjectCreate", input: { role: brief, brief } }));
    const first = await send(u(`ACCEPTANCE-CALLS ${JSON.stringify(calls)}`));
    expect(first.content.map((c) => c.name)).toEqual([tool, tool]);
    const one = (await send(u("STORE-CHECK-LAYOUT"))).content[0]!.text!;
    const two = (await send(u("STORE-CHECK-CATALOG"))).content[0]!.text!;
    expect((await send(u(two))).content[0]!.text).toBe("One check is still running.");
    expect((await send(u(two), a(), u(one))).content[0]!.text).toBe("Both checks passed. The layout fits and the catalog loads.");
  } finally { fake.close(); }
});

test("to a bot's person it sends its words with the tool, and reads what it sent as its words", async () => {
  const fake = startFakeAnthropic({ key: "k", writePath: "/tmp/x", writeContent: "x" });
  try {
    const ask = async (messages: unknown[], tools = [{ name: "MessagePerson" }]) => (await (await fetch(`${fake.url}/v1/messages`, { method: "POST", headers: { "x-api-key": "k" }, body: JSON.stringify({ model: "claude-opus-5-5", tools, messages }) })).json()) as { content: { type: string; id?: string; name?: string; input?: unknown; text?: string }[]; stop_reason: string };
    const first = { role: "user", content: "ACCEPTANCE-TAG-ONE" }, sent = await ask([first]);
    expect(sent.content[0]).toMatchObject({ type: "tool_use", name: "MessagePerson", input: { text: "ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-ONE" } });
    const over = [first, { role: "assistant", content: sent.content }], result = { type: "tool_result", tool_use_id: sent.content[0]!.id, content: "Sent." };
    // Asked again all the same: nothing more. With the person's next words beside the answer: those.
    expect((await ask([...over, { role: "user", content: [result] }])).content[0]).toMatchObject({ type: "text", text: "Nothing to add." });
    expect((await ask([...over, { role: "user", content: [result, { type: "text", text: "and now?" }] }])).content[0]).toMatchObject({ name: "MessagePerson", input: { text: "ACCEPTANCE-REPLY-OK" } });
    // Refused in a routine's run, in MOSS's own words: what it wanted to send is the report it ends with.
    expect((await ask([...over, { role: "user", content: [{ ...result, is_error: true, content: notInACopy("run").MessagePerson }] }])).content[0]).toMatchObject({ type: "text", text: "REPORT: ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-ONE" });
    expect((await ask([first], [])).content[0]).toMatchObject({ type: "text", text: "ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-ONE" });
  } finally { fake.close(); }
});

test("a message a row gave an answer for gets it word for word, its conversation the name that goes with it, and any other message the usual reply", async () => {
  const fake = startFakeAnthropic({ key: "dummy-key", writePath: "/nonexistent/lane-int", writeContent: "x" });
  const words = 'Run it:\n\n```sh\necho "a \\ b"\n```\n';
  answersTo("How do I start the shop here?", words, "Starting the shop");
  const ask = async (text: string, system?: string) => ((await (await fetch(`${fake.url}/v1/messages`, { method: "POST", headers: { "x-api-key": "dummy-key", "content-type": "application/json" }, body: JSON.stringify({ model: "claude-sonnet-5", max_tokens: 10, ...(system === undefined ? {} : { system }), messages: [{ role: "user", content: [{ type: "text", text }] }] }) })).json()) as { content: { text: string }[] }).content[0]!.text;
  try {
    expect(await ask("How do I start the shop here?")).toBe(words);
    expect(await ask("PERSON: How do I start the shop here?", TITLE_INSTRUCTION)).toBe("Starting the shop");
    expect(await ask("How do I stop it?")).toBe("ACCEPTANCE-REPLY-OK");
  } finally { fake.close(); }
});
