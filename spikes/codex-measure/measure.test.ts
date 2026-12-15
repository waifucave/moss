import { describe, expect, test } from "bun:test";
import { startFakeResponses, capture, declaredOf, replyBody } from "./fake-responses";
import { attribute, placementOf, rerouteScript, verdictOf, stepsOf, type Served } from "./measure";
import { startExecStandIn } from "./exec-stand-in";
import { answer, TOOLS } from "./mcp-stand-in";
import { AcpClient } from "./acp-client";
import { answerSummary, firstRequestOf, reachOf } from "./q7";

const post = (url: string, body: unknown) => fetch(`${url}/responses`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.text());

describe("the Responses stand-in", () => {
  test("records declared tools (functions and groups), answers a scripted call as server-sent events", async () => {
    const fake = startFakeResponses((req) => req.outputs === 0 ? { kind: "call", call: { type: "function_call", name: "exec_command", arguments: "{}", label: "x" } } : { kind: "text", text: "done" });
    const tools = [{ type: "function", name: "exec_command" }, { type: "namespace", name: "mcp__moss_m1__", tools: [{ name: "Bash" }, { name: "Agent" }] }, { type: "custom", name: "exec", description: "tools.mcp__moss_m1__Bash(...)" }];
    const first = await post(fake.url, { model: "m", tools, input: [{ type: "message" }] });
    expect(first).toContain("event: response.output_item.done");
    expect(first).toContain('"type":"function_call"');
    expect(first).toContain("response.completed");
    const second = await post(fake.url, { model: "m", tools, input: [{ type: "function_call_output", call_id: "call_1", output: "hi" }] });
    expect(second).toContain('"output_text"');
    expect(fake.requests.map((r) => r.outputs)).toEqual([0, 1]);
    expect(fake.requests[1]!.lastOutput).toBe("hi");
    expect(fake.requests[0]!.tools.map((t) => t.name)).toEqual(["exec_command", "mcp__moss_m1__", "exec"]);
    expect((await fetch(`${fake.url}/models`)).status).toBe(404);
    expect(fake.other).toEqual(["GET /v1/models"]);
    fake.stop();
  });

  test("a namespace's inner names are kept; a non-array is no tools", () => {
    expect(declaredOf([{ type: "namespace", name: "g", tools: [{ name: "a" }] }])[0]!.tools).toEqual(["a"]);
    expect(declaredOf(undefined)).toEqual([]);
    expect(capture("/v1/responses", { input: [] }).outputs).toBe(0);
    expect(replyBody({ kind: "text", text: "t" }, 1)).toContain("response.created");
  });
});

describe("placement and verdict", () => {
  test("top level, nested only, both, absent", () => {
    const top = placementOf(declaredOf([{ type: "namespace", name: "mcp__moss_m1__", tools: [{ name: "Bash" }] }, { type: "custom", name: "exec", description: "plain" }]), "moss_m1");
    expect(verdictOf(top)).toBe("top-level");
    const nested = placementOf(declaredOf([{ type: "custom", name: "exec", description: "declare const tools: { mcp__moss_m1__Bash(): void }" }]), "moss_m1");
    expect(verdictOf(nested)).toBe("nested-only");
    expect(nested.execMention).toContain("moss_m1");
    const both = placementOf(declaredOf([{ type: "function", name: "mcp__moss_m1__Bash" }, { type: "custom", name: "exec", description: "mcp__moss_m1__Bash" }]), "moss_m1");
    expect(verdictOf(both)).toBe("both");
    expect(verdictOf(placementOf([], "moss_m1"))).toBe("absent");
  });
});

describe("the scripted calls and their attribution", () => {
  test("a step whose tool isn't declared is left out; the script ends in text", () => {
    const served: Served[] = [];
    const script = rerouteScript("/w", "/", served);
    const tools = declaredOf([{ type: "function", name: "exec_command" }, { type: "custom", name: "apply_patch" }]);
    const r0 = script({ at: 1, path: "", tools, outputs: 0, guardian: false, keys: {}, has: { tools: false, instructions: false, input: false } });
    const r1 = script({ at: 2, path: "", tools, outputs: 1, guardian: false, keys: {}, has: { tools: false, instructions: false, input: false } });
    const r2 = script({ at: 3, path: "", tools, outputs: 2, guardian: false, keys: {}, has: { tools: false, instructions: false, input: false } });
    const r3 = script({ at: 4, path: "", tools, outputs: 3, guardian: false, keys: {}, has: { tools: false, instructions: false, input: false } });
    expect([r0, r1, r2].map((r) => (r.kind === "call" ? (r.call as { name?: string }).name : "text"))).toEqual(["exec_command", "exec_command", "apply_patch"]);
    expect(r3.kind).toBe("text");
    expect(served.map((s) => s.label)).toEqual(["exec_command", "exec_command (long)", "apply_patch"]);
    const patch = r2.kind === "call" && r2.call.type === "custom_tool_call" ? r2.call.input : "";
    expect(patch).toContain("*** Add File: patched.txt");
  });

  test("write_stdin takes the session id the long command answered with", () => {
    const script = rerouteScript("/w", "/", []);
    const tools = declaredOf([{ type: "function", name: "exec_command" }, { type: "function", name: "write_stdin" }]);
    const r = script({ at: 1, path: "", tools, outputs: 2, lastOutput: '{"session_id": 4242, "output": ""}', guardian: false, keys: {}, has: { tools: false, instructions: false, input: false } });
    expect(r.kind === "call" ? r.call : undefined).toMatchObject({ name: "write_stdin" });
    expect(r.kind === "call" && r.call.type === "function_call" ? JSON.parse(r.call.arguments).session_id : 0).toBe(4242);
    expect(stepsOf("C:\\w", "\\")[0]!.call(declaredOf([{ type: "function", name: "exec_command" }])[0]!, { at: 0, path: "", tools: [], outputs: 0, guardian: false, keys: {}, has: { tools: false, instructions: false, input: false } })).toMatchObject({ name: "exec_command" });
  });

  test("each step takes the exec-server methods between its call and the next", () => {
    const log = [
      { at: 10, dir: "c2s" as const, method: "process/start" },
      { at: 11, dir: "s2c" as const, method: undefined },
      { at: 25, dir: "c2s" as const, method: "fs/readFile" },
    ];
    const r = attribute([{ label: "a", at: 5 }, { label: "b", at: 20 }, { label: "c", at: 30 }], log, 40, ["ok"]);
    expect(r.map((x) => x.execServerMethods)).toEqual([["process/start"], ["fs/readFile"], []]);
    expect(r[0]!.answer).toBe("ok");
  });
});

describe("the exec-server stand-in", () => {
  const talk = (url: string, msgs: unknown[], wait = 200) => new Promise<string[]>((resolve) => {
    const got: string[] = [];
    const ws = new WebSocket(url);
    ws.onopen = () => { for (const m of msgs) ws.send(JSON.stringify(m)); setTimeout(() => { ws.close(); resolve(got); }, wait); };
    ws.onmessage = (e) => got.push(String(e.data));
  });

  test("deny: answers initialize far enough, refuses the rest, logs every method", async () => {
    const s = startExecStandIn({ mode: "deny", cwd: process.cwd() });
    const got = await talk(s.url, [{ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientName: "t" } }, { jsonrpc: "2.0", method: "initialized", params: {} }, { jsonrpc: "2.0", id: 2, method: "process/start", params: { argv: ["bash", "-lc", "echo hi"] } }, { jsonrpc: "2.0", id: 3, method: "fs/readFile", params: {} }]);
    expect(JSON.parse(got[0]!).result.sessionId).toBeTruthy();
    expect(JSON.parse(got[1]!).error.code).toBe(-32601);
    expect(s.log.filter((e) => e.dir === "c2s").map((e) => e.method)).toEqual(["initialize", "initialized", "process/start", "fs/readFile"]);
    expect(s.log.find((e) => e.method === "process/start")?.note).toBe("echo hi");
    expect(s.connections).toBe(1);
    s.stop();
  });

  test("forward: relays both ways verbatim and logs what passes", async () => {
    const up = Bun.serve<undefined>({ port: 0, hostname: "127.0.0.1", fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no")), websocket: { message(ws, m) { const q = JSON.parse(String(m)); ws.send(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: { echoed: q.method } })); } } });
    const s = startExecStandIn({ mode: "forward", upstream: `ws://127.0.0.1:${up.port}`, cwd: process.cwd() });
    const got = await talk(s.url, [{ jsonrpc: "2.0", id: 7, method: "fs/readFile", params: {} }], 400);
    expect(JSON.parse(got[0]!).result.echoed).toBe("fs/readFile");
    expect(s.log.map((e) => `${e.dir}:${e.method ?? "reply"}`)).toEqual(["c2s:fs/readFile", "s2c:reply"]);
    s.stop();
    void up.stop(true);
  });
});

describe("guardian requests, switching and dropping", () => {
  test("the marker's place in a request, and a long picture-carrying output's size", () => {
    const c = capture("/v1/responses", { instructions: "see MARK-1", input: [{ role: "user", type: "message", content: "x" }, { type: "function_call_output", output: [{ type: "input_image", image_url: "data:x" }] }], tools: [] }, 1, "moss_m1", "MARK-1");
    expect(c.markerAt).toEqual(["instructions"]);
    expect(c.lastOutputHasImage).toBe(true);
    expect(capture("/v1/responses", { input: [{ role: "developer", type: "message", content: "MARK-1" }] }, 1, "m", "MARK-1").markerAt).toEqual(["input[0]:developer"]);
  });

  test("a request asking for structured JSON is a guardian's; keys and mentions are recorded", () => {
    const c = capture("/v1/responses", { model: "m", instructions: "x", text: { format: { type: "json_schema" } }, tools: [{ name: "mcp__moss_m1__Bash" }], input: [] });
    expect(c.guardian).toBe(true);
    expect(c.has).toEqual({ tools: true, instructions: false, input: false });
    expect(c.keys.input).toBe("array(0)");
    expect(capture("/v1/responses", { instructions: "You are the Guardian reviewer" }).guardian).toBe(true);
    expect(capture("/v1/responses", { instructions: "hello" }).guardian).toBe(false);
  });

  const echo = (tag: string) => Bun.serve<undefined>({ port: 0, hostname: "127.0.0.1", fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no")), websocket: { message(ws, m) { const q = JSON.parse(String(m)); ws.send(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: { tag, method: q.method } })); } } });

  test("switchTo moves an open connection to another server, replaying the handshake, and tags the log", async () => {
    const a = echo("A"), b = echo("B");
    const s = startExecStandIn({ mode: "forward", upstream: `ws://127.0.0.1:${a.port}`, cwd: process.cwd() });
    const got: string[] = [];
    const ws = new WebSocket(s.url);
    ws.onmessage = (e) => got.push(JSON.parse(String(e.data)).result?.tag + ":" + JSON.parse(String(e.data)).result?.method);
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
    ws.send(JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }));
    await new Promise((r) => setTimeout(r, 200));
    s.switchTo(`ws://127.0.0.1:${b.port}`, "B");
    await new Promise((r) => setTimeout(r, 200));
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "process/start", params: {} }));
    await new Promise((r) => setTimeout(r, 300));
    expect(got.filter((g) => !g.endsWith(":initialized"))).toEqual(["A:initialize", "B:process/start"]);
    expect(s.log.filter((e) => e.method === "process/start").map((e) => e.target)).toEqual(["B"]);
    expect(s.connections).toBe(1);
    ws.close(); s.stop(); void a.stop(true); void b.stop(true);
  });

  test("rewrite changes an upstream answer's result; holdAnswer keeps an answer from the client before the drop", async () => {
    const a = echo("A");
    const s = startExecStandIn({ mode: "forward", upstream: `ws://127.0.0.1:${a.port}`, cwd: process.cwd() });
    s.rewrite({ "environment/info": (r) => ({ ...r, cwd: "file:///elsewhere" }) });
    s.dropOn({ method: "process/start", before: false, afterMs: 150, holdAnswer: true });
    const got: string[] = [];
    const ws = new WebSocket(s.url);
    ws.onmessage = (e) => got.push(String(e.data));
    const closed = new Promise<boolean>((r) => (ws.onclose = () => r(true)));
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "environment/info", params: {} }));
    await new Promise((r) => setTimeout(r, 150));
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "process/start", params: { processId: "p" } }));
    expect(await closed).toBe(true);
    expect(got).toHaveLength(1);
    expect(JSON.parse(got[0]!).result.cwd).toBe("file:///elsewhere");
    expect(s.log.some((e) => e.note === "answer held back")).toBe(true);
    s.stop(); void a.stop(true);
  });

  test("dropOn ends the connection before forwarding, once", async () => {
    const a = echo("A");
    const s = startExecStandIn({ mode: "forward", upstream: `ws://127.0.0.1:${a.port}`, cwd: process.cwd() });
    s.dropOn({ method: "fs/writeFile", before: true });
    const ws = new WebSocket(s.url);
    const closed = new Promise<boolean>((r) => (ws.onclose = () => r(true)));
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "fs/writeFile", params: { env: { SECRET: "x" } } }));
    expect(await closed).toBe(true);
    expect(s.events.map((e) => e.what)).toEqual(["dropped the connection before forwarding fs/writeFile"]);
    expect(s.raw[0]!.text).toContain("<redacted>");
    expect(s.raw[0]!.text).not.toContain('"x"');
    s.stop(); void a.stop(true);
  });
});

describe("round 6: reaching our tools, and what the first request shows", () => {
  const S = "moss_m1";
  const req = (tools: unknown[], input = false) => capture("/v1/responses", { tools, input: input ? [{ role: "developer", content: "mcp__moss_m1" }] : [] }, 5, S);
  test("a tool of ours is reached top level, in a group, nested in exec, or only behind tool_search", () => {
    const flat = declaredOf([{ type: "function", name: "mcp__moss_m1__Bash" }]);
    expect(reachOf(flat, "Bash", {}, S, { namedInInput: false })).toMatchObject({ route: "top-level function", call: { name: "mcp__moss_m1__Bash" } });
    const group = declaredOf([{ type: "namespace", name: "mcp__moss_m1__", tools: [{ name: "Bash" }] }]);
    expect(reachOf(group, "Bash", {}, S, { namedInInput: false })).toMatchObject({ route: "top-level group", call: { name: "Bash", namespace: "mcp__moss_m1__" } });
    const nested = declaredOf([{ type: "custom", name: "exec", description: "tools.mcp__moss_m1__Bash(args)" }]);
    const n = reachOf(nested, "Bash", { command: "x" }, S, { namedInInput: false });
    expect(n.route).toBe("nested in exec");
    expect(n.call).toMatchObject({ type: "custom_tool_call", name: "exec" });
    expect((n.call as { input: string }).input).toContain("tools.mcp__moss_m1__Bash(");
    const deferred = declaredOf([{ type: "tool_search", execution: "client" }]);
    expect(reachOf(deferred, "Bash", {}, S, { namedInInput: true }).route).toBe("behind tool_search");
    expect(reachOf(deferred, "Bash", {}, S, { namedInInput: true, searchedNs: "mcp__moss_m1__" }).call).toMatchObject({ namespace: "mcp__moss_m1__" });
    expect(reachOf([], "Bash", {}, S, { namedInInput: false }).route).toBe("not found");
  });

  test("exec holding only our tools is flagged; Codex's own names inside it are not ours", () => {
    const only = req([{ type: "custom", name: "exec", description: "tools.mcp__moss_m1__Bash tools.mcp__moss_m1__Long" }]);
    expect(firstRequestOf(only, S, false, false)).toMatchObject({ execDeclared: true, execHoldsOnlyOurs: true, execMentionsOwn: [] });
    const mixed = req([{ type: "custom", name: "exec", description: "tools.mcp__moss_m1__Bash tools.exec_command tools.apply_patch" }]);
    const m = firstRequestOf(mixed, S, false, false);
    expect(m.execHoldsOnlyOurs).toBe(false);
    expect(m.execMentionsOwn).toEqual(["exec_command", "apply_patch"]);
    const plain = req([{ type: "custom", name: "exec", description: "tools.exec_command tools.apply_patch" }]);
    expect(firstRequestOf(plain, S, true, true)).toMatchObject({ execMentionsOurs: ["exec_command", "apply_patch"], execMentionsOwn: [], execHoldsOnlyOurs: true });
    expect(firstRequestOf(req([], true), S, false, false).deferredGroupNamed).toBe(true);
  });

  test("a code-mode model's tools ride in an additional_tools input item; the functions namespace is the top level", () => {
    const body = { input: [{ type: "additional_tools", role: "developer", tools: [{ type: "namespace", name: "functions", tools: [{ type: "custom", name: "exec", description: "declare const tools: { mcp__moss_m1__Bash(args: {}): Promise<CallToolResult>; };" }, { type: "function", name: "wait" }] }, { type: "namespace", name: "clock", tools: [{ name: "sleep" }] }] }, { type: "message", role: "user", content: "go" }] };
    const c = capture("/v1/responses", body, 1, "moss_m1");
    expect(c.tools.map((t) => t.name)).toEqual(["exec", "wait", "clock"]);
    expect(c.has).toEqual({ tools: true, instructions: false, input: false });
    const f = firstRequestOf(c, "moss_m1", false, false);
    expect(f).toMatchObject({ execDeclared: true, execMentionsOurs: ["Bash"], execHoldsOnlyOurs: true, deferredGroupNamed: false });
    expect(reachOf(c.tools, "Bash", { command: "x" }, "moss_m1", { namedInInput: false })).toMatchObject({ route: "nested in exec", call: { type: "custom_tool_call", name: "exec" } });
  });

  test("a cut tool output is noted where Codex says it truncated", () => {
    const c = capture("/v1/responses", { input: [{ type: "function_call_output", output: `${"x".repeat(100)}…12000 tokens truncated…${"y".repeat(100)}END` }] }, 1, "m");
    expect(c.lastOutputCutNote).toContain("tokens truncated");
    expect(c.lastOutputTail).toContain("END");
  });

  test("an answer's size, tail, picture and time are read from the request that carried it", () => {
    const next = capture("/v1/responses", { input: [{ type: "function_call_output", output: `${"x".repeat(5000)}END` }] }, 12_000, S);
    expect(answerSummary(next, 2000)).toEqual({ chars: 5003, tail: expect.stringContaining("END"), hasImage: false, seconds: 10 });
    expect(answerSummary(undefined, 1)).toEqual({});
  });
});

describe("the MCP stand-in and the ACP client", () => {
  test("lists its tools and answers a call", async () => {
    const slow = await (answer({ id: 5, method: "tools/call", params: { name: "Slow" } }, undefined, false, 20) as Promise<unknown>);
    expect(JSON.stringify(slow)).toContain("slow done");
    expect(TOOLS.map((t) => t.name)).toEqual(["Bash", "Agent", "TaskStop", "AskUserQuestion"]);
    expect((answer({ id: 1, method: "tools/list" }) as { result: { tools: unknown[] } }).result.tools).toHaveLength(7);
    expect((answer({ id: 1, method: "tools/list" }, undefined, true) as { result: { tools: { name: string }[] } }).result.tools.map((x) => x.name)).toContain("apply_patch");
    expect(JSON.stringify(answer({ id: 3, method: "tools/call", params: { name: "Shot" } }))).toContain("image/png");
    expect(JSON.stringify(answer({ id: 4, method: "tools/call", params: { name: "Long" } })).length).toBeGreaterThan(200_000);
    expect(answer({ method: "notifications/initialized" })).toBeUndefined();
    expect(JSON.stringify(answer({ id: 2, method: "tools/call", params: { name: "Bash" } }))).toContain("stand-in ran Bash");
  });

  test("a client talks to a child agent, allows its permission request and refuses other requests", async () => {
    const agent = `process.stdin.on("data",d=>{for(const l of String(d).split("\\n").filter(Boolean)){const m=JSON.parse(l);if(m.method==="initialize")console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{authMethods:[]}}));if(m.method==="session/prompt"){console.log(JSON.stringify({jsonrpc:"2.0",id:90,method:"session/request_permission",params:{options:[{optionId:"no",kind:"reject_once"},{optionId:"yes",kind:"allow_once"}]}}));console.log(JSON.stringify({jsonrpc:"2.0",id:91,method:"fs/read_text_file",params:{}}));}if(m.id===90)console.log(JSON.stringify({jsonrpc:"2.0",id:1000,result:null}),"x");if(m.id===91&&m.error)console.log(JSON.stringify({jsonrpc:"2.0",id:2,result:{stopReason:"end_turn"}}));}});`;
    const lines: string[] = [];
    const c = new AcpClient({ command: process.execPath, args: ["-e", agent], env: process.env as Record<string, string>, cwd: process.cwd(), onLine: (d, t) => { if (d === "out") lines.push(t); } });
    await c.request("initialize", {});
    const r = c.request("session/prompt", {}, 5000);
    const prompt = r.catch((e: Error) => e);
    await new Promise((x) => setTimeout(x, 500));
    expect(lines.some((l) => l.includes('"optionId":"yes"'))).toBe(true);
    expect(lines.some((l) => l.includes("serves nothing"))).toBe(true);
    c.close();
    await prompt;
  });
});
