// A connector's long work: the current MCP protocol with the servers that speak it and the older one with all others, a call answered with
// a task, the engine asking on at the server's pace, the end told once, a restart in between, the person's stop, a question that becomes
// one of the session's, and what the small file holds. The engine's own client over http, a made-up server on this computer, dummy values.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { HttpMcpOpener } from "../../../src/computers/http-mcp";
import { pinnedFetch } from "../../../src/plugin-host/pinned-fetch";
import { ConnectorTasks } from "../../../src/runtime-sdk/turn-loop/connector-tasks";
import { formQuestions } from "../../../src/runtime-sdk/turn-loop/connector-form";
import { PluginMcp } from "../../../src/runtime-sdk/turn-loop/plugin-mcp";
import { headerValue, headerParams } from "../../../src/agent/mcp/current-protocol";
import { startCurrentServer, type CurrentServer } from "../../fixtures/current-mcp-server";

const ends: (() => void)[] = [];
afterAll(() => { for (const end of ends.reverse()) end(); });

async function until<T>(what: string, f: () => T | undefined | false, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`);
    await Bun.sleep(10);
  }
}

const as: Caller = { kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" } as Caller;

/** One engine: its client, the tasks it holds and a session that keeps what it is told. `home` again: a restart. */
async function engine(server: CurrentServer, o: { home?: string; kind?: string; session?: boolean; unread?: boolean; now?: () => number } = {}) {
  const home = o.home ?? realpathSync(mkdtempSync(join(tmpdir(), "moss-connector-tasks-")));
  if (o.home === undefined) ends.push(() => rmSync(home, { recursive: true, force: true }));
  const entry = { point: "mcpServers", pluginId: "notes-tools", ref: "mcpServers/notes", entryId: "notes", state: "active", value: { type: "http", name: "notes", url: server.url } };
  const registry = { entries: () => [entry], get: () => ({ id: "notes-tools", name: "Notes", source: "local", enabled: true, state: "running", manifest: {} }), watch: () => () => {} } as never;
  const lines: string[] = [], told: Record<string, any>[] = [], events: Record<string, any>[] = [], running = new Map<string, any>(), ended: string[] = [], pages: string[] = [];
  const cards: { req: any; answered: (d: any) => void }[] = [];
  const open = new Map<string, any>();
  let whenBack: (() => void) | undefined;
  let alive = o.session !== false, here = true, up = true;
  const watchers = new Set<(v: { id: string; status: string }) => void>();
  const host = {
    ...(o.unread === true ? { unsure: () => !alive, whenRead: (_id: string, then: () => void) => { whenBack = then; } } : {}),
    get: (id: string) => (alive && id === "b_alpha" ? { id, kind: o.kind ?? "bot", bot: "alpha", status: "idle" } : undefined), list: () => (alive ? [{ id: "b_alpha" }] : []),
    deliver: async (_id: string, input: Record<string, any>) => { if (!told.some((t) => t.deliveryId === input.deliveryId)) told.push(input); return { disposition: "turn", seq: 1 }; },
    recordCore: (_id: string, e: Record<string, any>) => { events.push(e); if (e.type === "question_asked") open.set(e.callId, e); else open.delete(e.callId); },
    openQuestions: () => [...open.values()], runsNowHere: () => here, watch: (fn: (v: { id: string; status: string }) => void) => { watchers.add(fn); return () => watchers.delete(fn); },
    taskStarted: (_s: string, id: string, info: any) => void running.set(id, info), taskEnded: (_s: string, id: string) => { running.delete(id); ended.push(id); },
  };
  let mcp: PluginMcp | undefined;
  const introduced: { pluginId: string; server: string; info: unknown }[] = [];
  const file = join(home, "run", "connector-tasks.json");
  const tasks = new ConnectorTasks({
    file, now: o.now ?? Date.now, host: () => (up ? host as never : undefined), nameOf: () => "Notes", log: (l) => void lines.push(l), ask: (q) => mcp!.askAbout(q),
    card: (req, answered) => `card_${cards.push({ req, answered })}`, withdraw: () => {}, openPage: async (_s, url) => void pages.push(url),
  });
  const http = new HttpMcpOpener({ registry, settings: () => ({ account: {}, device: {} }), secrets: () => ({ get: async () => null }), fetch: pinnedFetch(), localFetch: pinnedFetch({}, { localNames: true }), log: (l) => void lines.push(l) });
  mcp = new PluginMcp({ registry, host: { openMcp: async () => { throw new Error("no host servers"); } } as never, http, self: () => "Studio", log: (l) => void lines.push(l), tasks: () => tasks, onIntroduced: (at) => void introduced.push(at) });
  const client = mcp;
  const close = () => { tasks.close(); client.close(); };
  ends.push(close);
  await client.refresh();
  return {
    introduced, home, file, tasks, mcp: client, lines, told, events, running, ended, pages, cards, open, close, gone: () => { alive = false; }, back: () => { alive = true; whenBack?.(); }, away: (v: boolean) => { here = !v; }, down: (v: boolean) => { up = !v; }, stopped: () => watchers.forEach((fn) => fn({ id: "b_alpha", status: "stopped" })),
    tools: () => client.servers("bot")[0]?.tools.map((t) => t.name),
    call: async (tool: string, input: Record<string, unknown> = {}) => (await client.call({ server: "notes-tools-notes", tool, input, as, session: "b_alpha" } as never)).content.map((c) => (c as { text?: string }).text).join("\n"),
    kept: () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as { v: number; tasks: Record<string, unknown>[] } : { v: 1, tasks: [] }),
  };
}
const serve = (o: Parameters<typeof startCurrentServer>[0] = {}) => { const s = startCurrentServer(o); ends.push(() => s.close()); return s; };
const only = (s: CurrentServer) => [...s.tasks.keys()][0]!;

describe("which protocol a server is spoken to in", () => {
  test("the current one with a server that speaks it: no handshake, and each request says what the protocol asks", async () => {
    const s = serve();
    const e = await engine(s);
    // A tool that asks for a header in a way the protocol doesn't allow is left out.
    expect(e.tools()).toEqual(["quick", "slow", "ask"]);
    expect(await e.call("quick", { where: "Zürich" })).toBe("quick Zürich");
    expect(s.seen.map((x) => x.method)).toEqual(["server/discover", "tools/list", "tools/call"]);
    expect(s.refused).toEqual([]);
  });

  test("the older one with a server that knows no other, all as before", async () => {
    const s = serve({ speaks: "older" });
    const e = await engine(s);
    expect(e.tools()).toEqual(["quick", "slow", "ask"]);
    expect(await e.call("slow")).toBe("the older way");
    expect(s.seen.map((x) => x.method)).toEqual(["server/discover", "initialize", "notifications/initialized", "tools/list", "tools/call"]);
    expect(s.seen.slice(1).every((x) => x.params._meta?.["io.modelcontextprotocol/protocolVersion"] === undefined && x.headers["mcp-method"] === undefined)).toBe(true);
  });

  test("a server that speaks both is spoken to in the current one", async () => {
    const s = serve({ speaks: "both" });
    const e = await engine(s);
    expect(await e.call("quick")).toBe("quick here");
    expect(s.seen.some((x) => x.method === "initialize")).toBe(false);
  });

  test("each says who it is, in its own protocol's place, once it is listed", async () => {
    for (const speaks of ["current", "older"] as const) {
      const e = await engine(serve({ speaks }));
      expect(e.introduced).toEqual([{ pluginId: "notes-tools", server: "notes", info: { name: speaks, version: "1", icons: [{ src: `https://${speaks}.example/icon.png` }] } }]);
    }
  });

  test("header values: plain text as it is, anything else encoded; wrongly named ones are no tool", () => {
    expect(headerValue("us-west1")).toBe("us-west1");
    expect(headerValue(" padded ")).toBe("=?base64?IHBhZGRlZCA=?=");
    expect(headerValue("line1\nline2")).toBe("=?base64?bGluZTEKbGluZTI=?=");
    expect(headerParams({ type: "object", properties: { a: { type: "object", properties: { b: { type: "boolean", "x-mcp-header": "B" } } } } })).toEqual([{ name: "B", path: ["a", "b"] }]);
    for (const wrong of [{ type: "number", "x-mcp-header": "N" }, { type: "string", "x-mcp-header": "" }, { type: "string", "x-mcp-header": "a b" }, { type: "array", items: { type: "string", "x-mcp-header": "I" } }]) expect(headerParams({ type: "object", properties: { x: wrong } })).toBeUndefined();
  });
});

describe("a call the server answers with a task", () => {
  test("the agent hears at once that it runs; it stands in the background tasks with the server's words, and its end is told once", async () => {
    const s = serve();
    const e = await engine(s);
    const said = await e.call("slow");
    const id = /task (connector-[0-9a-f]+)/.exec(said)![1]!;
    expect(said).toContain("Notes works on this in the background");
    expect(e.running.get(id)).toMatchObject({ title: "Notes", kind: "command", connector: true });
    s.tasks.set(only(s), { status: "working", statusMessage: "3 of 10 pages" });
    await until("its words", () => e.running.get(id)?.note() === "3 of 10 pages");
    s.tasks.set(only(s), { status: "completed", result: { content: [{ type: "text", text: "All 10 pages are in." }] } });
    expect(await until("the end", () => e.told[0])).toEqual({ from: "task", task: id, status: "completed", text: "Notes: All 10 pages are in.", deliveryId: `connector-task:${id}` });
    await until("let go", () => e.kept().tasks.length === 0);
    expect(e.ended).toContain(id);
    await Bun.sleep(100);
    expect(e.told).toHaveLength(1);
  });

  test("the small file: only the session, plugin, server, task and start, for the person's account alone; its id is nowhere else", async () => {
    const s = serve();
    const e = await engine(s);
    const said = await e.call("slow");
    const task = only(s);
    expect(e.kept()).toEqual({ v: 1, tasks: [{ session: "b_alpha", plugin: "notes-tools", server: "notes", task, startedAt: expect.any(Number) }] });
    if (process.platform !== "win32") expect(statSync(e.file).mode & 0o777).toBe(0o600);
    s.tasks.set(task, { status: "failed", error: { code: -32603, message: `${task} broke` } });
    await until("the end", () => e.told[0]);
    expect(e.told[0]).toMatchObject({ status: "failed", text: "Notes: Notes couldn't finish it: … broke" });
    expect([said, ...e.lines, JSON.stringify(e.told), JSON.stringify(e.events)].some((x) => x.includes(task))).toBe(false);
  });

  test("a restart in between goes on, and tells the end", async () => {
    const s = serve();
    const first = await engine(s);
    await first.call("slow");
    first.close();
    const second = await engine(s, { home: first.home });
    second.tasks.restore();
    expect([...second.running.values()]).toMatchObject([{ title: "Notes", connector: true, startedAt: first.kept().tasks[0]!.startedAt }]);
    s.tasks.set(only(s), { status: "completed", result: { content: [{ type: "text", text: "Done meanwhile." }] } });
    expect((await until("the end", () => second.told[0])).text).toBe("Notes: Done meanwhile.");
    await until("let go", () => second.kept().tasks.length === 0);
  });

  test("the work goes on while the sessions aren't up", async () => {
    const s = serve();
    const e = await engine(s);
    await e.call("slow");
    const looks = () => s.seen.filter((q) => q.method === "tasks/get").length;
    await until("a look", () => looks() > 0);
    e.down(true);
    await Bun.sleep(1_500);
    expect([s.cancelled, e.kept().tasks.length]).toEqual([[], 1]);
    e.down(false);
    const before = looks();
    await until("looked at again", () => looks() > before);
  });

  test("a session that can't be read after a restart: the work goes on there and stays in the file, and its end is told once the session is back", async () => {
    const s = serve();
    const first = await engine(s);
    await first.call("slow");
    first.close();
    const second = await engine(s, { home: first.home, session: false, unread: true });
    second.tasks.restore();
    await Bun.sleep(100);
    expect([s.cancelled, second.kept().tasks.length, second.running.size]).toEqual([[], 1, 0]);
    second.back();
    expect(second.running.size).toBe(1);
    s.tasks.set(only(s), { status: "completed", result: { content: [{ type: "text", text: "Done meanwhile." }] } });
    expect((await until("the end", () => second.told[0])).text).toBe("Notes: Done meanwhile.");
    await until("let go", () => second.kept().tasks.length === 0);
  });

  test("a session deleted meanwhile: the server is asked to stop, and nothing is kept", async () => {
    const s = serve();
    const first = await engine(s);
    await first.call("slow");
    first.close();
    const second = await engine(s, { home: first.home, session: false });
    second.tasks.restore();
    await until("asked to stop", () => s.cancelled.length === 1);
    expect(second.kept().tasks).toEqual([]);
    const third = await engine(serve(), {});
    await third.call("slow");
    third.gone();
    await until("let go", () => third.kept().tasks.length === 0);
    expect(third.told).toEqual([]);
  });

  test("the person's stop asks the server to stop and tells the agent", async () => {
    const s = serve();
    const e = await engine(s);
    await e.call("slow");
    await [...e.running.values()][0].stop();
    expect((await until("told", () => e.told[0]))).toMatchObject({ status: "stopped", text: "Notes: The person stopped it." });
    await until("asked to stop", () => s.cancelled[0] === only(s));
    await until("let go", () => e.kept().tasks.length === 0);
  });

  test("the bot's own stop is answered at once and told once; a session's stop ends its work", async () => {
    const s = serve();
    const e = await engine(s);
    await e.call("slow");
    const id = [...e.running.keys()][0]!;
    expect(e.tasks.stopFor("b_other", id)).toBeNull();
    expect(e.tasks.stopFor("b_alpha", id)).toEqual({ text: "Notes was asked to stop, and what it still does isn't waited for.", isError: false });
    await until("asked to stop", () => s.cancelled.length === 1);
    expect([e.kept().tasks, e.told, [...e.running.keys()]]).toEqual([[], [], []]);
    await e.call("slow");
    e.stopped();
    await until("asked to stop too", () => s.cancelled.length === 2);
    expect([e.kept().tasks, e.told]).toEqual([[], []]);
  });

  test("a task the server no longer knows is said to be lost", async () => {
    const s = serve();
    const e = await engine(s);
    await e.call("slow");
    s.tasks.clear();
    expect((await until("told", () => e.told[0]))).toMatchObject({ status: "failed", text: "Notes: Notes doesn't know this task any more, so how it ended can't be said." });
  });

  test("one that never ends is asked less and less often", async () => {
    let now = 1_000_000;
    const waits: number[] = [];
    const runs: (() => void)[] = [];
    const host = { get: () => ({ id: "b_alpha", kind: "bot", status: "idle" }), list: () => [], openQuestions: () => [], taskStarted: () => {}, taskEnded: () => {}, recordCore: () => {}, deliver: async () => ({}), runsNowHere: () => true, watch: () => () => {} };
    const home = mkdtempSync(join(tmpdir(), "moss-connector-pace-"));
    ends.push(() => rmSync(home, { recursive: true, force: true }));
    const t = new ConnectorTasks({
      file: join(home, "tasks.json"), now: () => now, host: () => host as never, nameOf: () => "Notes", ask: async () => ({ status: "working", pollIntervalMs: 5_000 }), card: () => undefined, withdraw: () => {}, openPage: async () => {},
      wait: (ms, run) => { waits.push(ms); runs.push(run); return () => {}; },
    });
    t.hold({ session: "b_alpha", plugin: "p", server: "s", params: {}, result: { resultType: "task", taskId: "dummy", status: "working", pollIntervalMs: 5_000 } });
    for (const later of [60_000, 10 * 60_000, 60 * 60_000, 24 * 60 * 60_000]) {
      now = 1_000_000 + later;
      const n = waits.length;
      runs.at(-1)!();
      await until("asked again", () => waits.length > n);
    }
    expect(waits).toEqual([5_000, 5_000, 30_000, 180_000, 600_000]);
    t.close();
  });
});

describe("a question of the server's", () => {
  const form = { method: "elicitation/create", params: { mode: "form", message: "Which size?", requestedSchema: { type: "object", properties: { size: { type: "string", title: "Size", enum: ["small", "large"] }, copies: { type: "integer", title: "Copies" } }, required: ["size"] } } };

  test("in a task it is one of the session's questions, asked once; the answer goes back and the work goes on", async () => {
    const s = serve();
    const e = await engine(s);
    await e.call("slow");
    s.tasks.set(only(s), { status: "input_required", inputRequests: { size: form } });
    const asked = await until("the question", () => [...e.open.values()][0]);
    expect(asked.questions).toEqual([
      { question: "Notes: Which size?\nSize", header: "Notes", options: [{ label: "small" }, { label: "large" }], multiSelect: false },
      { question: "Notes: Copies (optional)", header: "Notes", options: [], multiSelect: false },
    ]);
    await Bun.sleep(100);
    expect(e.events.filter((x) => x.type === "question_asked")).toHaveLength(1);
    expect(e.tasks.answer("b_alpha", asked.callId, { answers: { "nothing asked": "x" }, skipped: false })).toMatchObject({ ok: false, code: "invalid" });
    expect(e.tasks.answer("b_alpha", asked.callId, { answers: { [asked.questions[0].question]: "large", [asked.questions[1].question]: "2" }, skipped: false })).toEqual({ ok: true });
    await until("the answer there", () => s.updates[0]);
    expect(s.updates).toEqual([{ size: { action: "accept", content: { size: "large", copies: 2 } } }]);
    expect(e.open.size).toBe(0);
    expect(e.tasks.answer("b_alpha", asked.callId, { answers: {}, skipped: true })).toMatchObject({ ok: false, code: "not_found" });
    // Any other question is not this part's.
    expect(e.tasks.answer("b_alpha", "toolu_1", { answers: {}, skipped: true })).toBeUndefined();
  });

  test("a coding session's question closed with its turn is put again while the server still waits for it", async () => {
    const s = serve();
    const e = await engine(s, { kind: "coding" });
    await e.call("slow");
    s.tasks.set(only(s), { status: "input_required", inputRequests: { size: form } });
    const asked = await until("the question", () => [...e.open.values()][0]);
    e.open.clear();
    expect((await until("put again", () => [...e.open.values()][0])).callId).toBe(asked.callId);
    expect(e.tasks.answer("b_alpha", asked.callId, { answers: { [asked.questions[0].question]: "small" }, skipped: false })).toEqual({ ok: true });
    await until("the answer there", () => s.updates[0]);
    expect(s.updates).toEqual([{ size: { action: "accept", content: { size: "small" } } }]);
  });

  test("skipped, the server hears a no; the task's end closes one still open", async () => {
    const s = serve();
    const e = await engine(s);
    await e.call("slow");
    s.tasks.set(only(s), { status: "input_required", inputRequests: { size: form } });
    const asked = await until("the question", () => [...e.open.values()][0]);
    e.tasks.answer("b_alpha", asked.callId, { answers: {}, skipped: true });
    await until("the no", () => s.updates[0]);
    expect(s.updates).toEqual([{ size: { action: "decline" } }]);
    s.tasks.set(only(s), { status: "input_required", inputRequests: { again: form } });
    await until("the second", () => e.open.size === 1);
    s.tasks.set(only(s), { status: "completed", result: { content: [{ type: "text", text: "Went on without." }] } });
    await until("the end", () => e.told[0]);
    expect(e.open.size).toBe(0);
  });

  test("while another environment runs the conversation, the question waits; back here, it is asked", async () => {
    const s = serve();
    const e = await engine(s);
    await e.call("slow");
    e.away(true);
    s.tasks.set(only(s), { status: "input_required", inputRequests: { size: form } });
    await until("said on its row", () => [...e.running.values()][0].note()?.startsWith("Has a question"));
    expect([e.open.size, s.updates]).toEqual([0, []]);
    e.away(false);
    await until("the question", () => e.open.size === 1);
  });

  test("before a call is answered at all: the agent isn't held up, and hears what came of it", async () => {
    const s = serve();
    const e = await engine(s);
    expect(await e.call("ask")).toContain("Notes asked the person something first");
    expect(e.kept().tasks).toEqual([]);
    const asked = [...e.open.values()][0];
    e.tasks.answer("b_alpha", asked.callId, { answers: { [asked.questions[0].question]: "Ada" }, skipped: false });
    expect(await until("the end", () => e.told[0])).toMatchObject({ status: "completed", text: "Notes: for Ada" });
    expect(s.refused).toEqual([]);
  });

  test("a page: a card names its site, the yes opens it; one that isn't https is refused", async () => {
    const s = serve();
    const e = await engine(s);
    await e.call("slow");
    const page = (url: string) => ({ method: "elicitation/create", params: { mode: "url", message: "Confirm there", url } });
    s.tasks.set(only(s), { status: "input_required", inputRequests: { plain: page("http://pay.example/x"), good: page("https://pay.example/x?ref=1") } });
    const card = await until("the card", () => e.cards[0]);
    await until("the refusal", () => s.updates.some((u) => u.plain?.action === "decline"));
    expect(card.req).toMatchObject({ kind: "elicitation", session: "b_alpha", fields: { host: { text: "pay.example" } } });
    card.answered({ allowed: true, by: "card" });
    await until("accepted", () => s.updates.some((u) => u.good?.action === "accept"));
    expect(e.pages).toEqual(["https://pay.example/x?ref=1"]);
    expect(e.cards).toHaveLength(1);
  });

  test("a form's fields as questions, and their answers as its values", () => {
    const q = formQuestions("Notes", "", { type: "object", properties: { ok: { type: "boolean", title: "Go on?" }, n: { type: "number" }, day: { type: "string", oneOf: ["Mon", "Tue", "Wed", "Thu", "Fri"].map((t) => ({ const: t.toLowerCase(), title: t })) }, tags: { type: "array", items: { enum: ["a", "b", "c"] } } } });
    expect(q.map((x) => [x.field, x.options.map((o) => o.label), x.multiSelect])).toEqual([["ok", ["Yes", "No"], false], ["n", [], false], ["day", [], false], ["tags", ["a", "b", "c"], true]]);
    expect(q[2]!.question).toContain("One of: Mon, Tue, Wed, Thu, Fri");
    expect([q[0]!.read("No"), q[1]!.read("2.5"), q[1]!.read("many"), q[2]!.read("wed"), q[3]!.read("a, c"), q[0]!.read(undefined)]).toEqual([false, 2.5, undefined, "wed", ["a", "c"], undefined]);
  });
});
