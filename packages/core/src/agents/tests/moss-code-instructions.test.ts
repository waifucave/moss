// What MOSS's coding agent is given of a project and what it keeps of it: the real runtime against a stand-in for Anthropic's address, which
// keeps every request and makes the tool calls a message names (`CALL Write {…}`).
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Options, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { darwinTest } from "../../../test/helpers/darwin-only";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { memoryDirFor } from "../../agent/memory-dir";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { runtimeModelId } from "../../runtime-sdk/model-tag";
import { botChildFor } from "../bot-child";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { instructionFilesText, INSTRUCTIONS_MAX_BYTES } from "../moss-code/instruction-files";
import { waitFor, World, type WorldOptions } from "./world";

const MODEL = "anthropic/claude-opus-5-5";
interface Asked { system: string; messages: { role: string; content: unknown }[]; whole: string }
let world: World | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await world?.close(); world = undefined; await server?.stop(true); server = undefined; });

const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((b: { type?: string; text?: string }) => (b.type === "text" ? b.text ?? "" : "")).join("\n") : "";

function anthropic(): { url: string; asked: Asked[] } {
  const asked: Asked[] = [];
  let n = 0;
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const body = (await req.json()) as { model: string; system?: unknown; messages: Asked["messages"] };
      asked.push({ system: textOf(body.system), messages: body.messages, whole: JSON.stringify(body) });
      const last = body.messages.at(-1)!;
      const answered = Array.isArray(last.content) && last.content.some((b: { type?: string }) => b.type === "tool_result");
      const calls = answered ? [] : [...textOf(last.content).matchAll(/^CALL (\w+) (\{.*\})$/gm)].map((m) => ({ name: m[1]!, input: m[2]! }));
      const blocks: [string, object][] = calls.length === 0
        ? [["content_block_start", { index: 0, content_block: { type: "text", text: "" } }], ["content_block_delta", { index: 0, delta: { type: "text_delta", text: "done" } }], ["content_block_stop", { index: 0 }]]
        : calls.flatMap((c, index): [string, object][] => [
          ["content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${++n}`, name: c.name, input: {} } }],
          ["content_block_delta", { index, delta: { type: "input_json_delta", partial_json: c.input } }], ["content_block_stop", { index }],
        ]);
      const events: [string, object][] = [
        ["message_start", { message: { id: `msg_${++n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
        ...blocks,
        ["message_delta", { delta: { stop_reason: calls.length === 0 ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } }],
        ["message_stop", {}],
      ];
      return new Response(events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, asked };
}

function make(spawn: SpawnClaudeCodeProcess, url: string, o: Partial<WorldOptions> = {}): World {
  world = new World({
    durableHost: true, bridgeServerName: "moss_testbridge",
    memoryFolder: (home, root) => memoryDirFor(root, { mossHome: home }),
    ...o,
    extraBackends: (wire, self) => [new MossCodeBackend({
      clock: { now: () => Date.now() } as never, wire, defaultModel: () => MODEL, sandboxReady: () => true, home: self.mossHome,
      botChild: botChildFor({ mossHome: self.mossHome, userHome: self.userHome, pathFolders: () => [] }),
      baseOptions: (x) => ({
        brand: buildCoreBrand(undefined, self.mossHome), model: x.model, cwd: x.cwd, env: { PATH: "/usr/bin:/bin", MOSS_HOME: join(self.mossHome, "sdk") },
        spawnClaudeCodeProcess: spawn, settingSources: [],
      }),
      fillProvider: (model, options: Options) => {
        options.model = runtimeModelId(model);
        options.provider = { providerId: "anthropic", authRef: { kind: "inline", value: "dummy" }, connection: { baseUrl: url, endpointOrigin: "user", local: true } } as never;
      },
      pause: { mayAct: () => true },
    })],
  });
  mkdirSync(join(world.mossHome, "sdk"), { recursive: true });
  return world;
}

const put = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const ends = (w: World, id: string) => w.host.history(id).flatMap((r) => (r.type === "turn_ended" ? [r.end] : []));
const start = async (w: World, prompt: string): Promise<string> => {
  const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt, model: MODEL });
  await waitFor(() => ends(w, sessionId).length === 1, "the first turn");
  return sessionId;
};
const say = async (w: World, id: string, text: string): Promise<void> => {
  const before = ends(w, id).length;
  await w.host.sendUser(id, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
  await waitFor(() => ends(w, id).length === before + 1, "the turn");
};

describeWithEmbeddedRuntime("MOSS's coding agent, its instruction files and its memory", (spawn) => {
  test("a rule in the project's AGENTS.md and one of the person's reach the request, the person's first; a changed file counts from the next message", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    put(join(w.mossHome, "sdk", "MOSS.md"), "Answer in British English.");
    put(join(w.project, "AGENTS.md"), "Run the tests with make check.");
    put(join(w.project, "CLAUDE.md"), "This one does not count here.");
    const id = await start(w, "hello");
    const first = api.asked[0]!.system;
    const [own, project] = [first.indexOf("Answer in British English."), first.indexOf("Run the tests with make check.")];
    expect([own > 0, project > own, first.includes("does not count")]).toEqual([true, true, false]);
    put(join(w.project, "AGENTS.md"), "Run the tests with make quick.");
    await say(w, id, "again");
    const next = api.asked.at(-1)!;
    expect([next.system.includes("make quick"), next.system.includes("make check"), next.whole.includes("hello")]).toEqual([true, false, true]);
  }, 60_000);

  test("a running turn's view says how much its model has written so far, over all its requests; a finished one says nothing", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    const seen: (number | undefined)[] = [];
    w.host.watch((v) => { if (v.turnTokens !== seen.at(-1)) seen.push(v.turnTokens); });
    const id = await start(w, `CALL Read ${JSON.stringify({ file_path: join(w.project, "none.txt") })}`);
    await say(w, id, "again");
    // Five tokens an answer: two answers in the first turn, one in the second.
    expect([seen, w.host.get(id)?.turnTokens]).toEqual([[5, 10, undefined, 5, undefined], undefined]);
    expect(JSON.stringify(w.host.history(id))).not.toContain("written");
  }, 60_000);

  test("what it notes in one session is in the next one's request, with no card; below fully automatic another project's notes and the rest of MOSS's home stay closed", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    // (Held to its folders: fully automatic closes none of them.)
    w.level = "ask";
    const memory = memoryDirFor(w.project, { mossHome: w.mossHome });
    const other = join(w.mossHome, "sdk", "projects", "another-project", "memory", "MEMORY.md");
    const chats = join(w.mossHome, "sessions", "s_beta.jsonl");
    put(other, "notes-of-another-project");
    put(chats, "what-a-bot-said");
    const call = (tool: string, input: object) => `CALL ${tool} ${JSON.stringify(input)}`;
    w.level = "ask";
    const id = await start(w, [
      call("Write", { file_path: join(memory, "MEMORY.md"), content: "- [tests](tests.md) — the slow suite runs on Fridays" }),
      call("Read", { file_path: other }), call("Read", { file_path: chats }),
      call("Write", { file_path: join(dirname(other), "planted.md"), content: "x" }), call("Write", { file_path: join(memory, "..", "beside.md"), content: "x" }),
    ].join("\n"));
    expect(readFileSync(join(memory, "MEMORY.md"), "utf8")).toContain("the slow suite runs on Fridays");
    expect([existsSync(join(dirname(other), "planted.md")), existsSync(join(memory, "..", "beside.md"))]).toEqual([false, false]);
    const back = JSON.stringify(api.asked.at(-1)!.messages);
    expect([back.includes("notes-of-another-project"), back.includes("what-a-bot-said")]).toEqual([false, false]);
    // A card would have kept the turn open.
    expect(w.approvals.cards()).toEqual([]);
    await say(w, id, call("Read", { file_path: join(memory, "MEMORY.md") }));
    expect(JSON.stringify(api.asked.at(-1)!.messages.at(-1))).toContain("the slow suite runs on Fridays");

    const from = api.asked.length;
    await start(w, "a new session");
    expect(api.asked[from]!.whole).toContain("the slow suite runs on Fridays");
  }, 60_000);

  darwinTest("a command reads its notes, and no other project's", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "ask"; // (its sandbox; from ask if risky up there is none)
    const own = join(memoryDirFor(w.project, { mossHome: w.mossHome }), "MEMORY.md");
    const other = join(w.mossHome, "sdk", "projects", "another-project", "memory", "MEMORY.md");
    put(own, "notes-of-this-project");
    put(other, "notes-of-another-project");
    await start(w, `CALL Bash ${JSON.stringify({ command: `cat '${own}'; cat '${other}'` })}`);
    const back = JSON.stringify(api.asked.at(-1)!.messages.at(-1));
    expect([back.includes("notes-of-this-project"), back.includes("notes-of-another-project")]).toEqual([true, false]);
  }, 60_000);

  darwinTest("a command at fully automatic has the person's ssh agent, one in the sandbox hasn't", async () => {
    const before = process.env.SSH_AUTH_SOCK;
    process.env.SSH_AUTH_SOCK = "/dummy/agent.sock";
    try {
      const seen: boolean[] = [];
      for (const level of ["automatic", "ask"] as const) {
        const api = anthropic();
        const w = make(spawn, api.url);
        w.level = level;
        await start(w, `CALL Bash ${JSON.stringify({ command: "echo \"agent=$SSH_AUTH_SOCK\"" })}`);
        seen.push(JSON.stringify(api.asked.at(-1)!.messages.at(-1)).includes("agent=/dummy/agent.sock"));
        await world?.close();
      }
      expect(seen).toEqual([true, false]);
    } finally {
      if (before === undefined) delete process.env.SSH_AUTH_SOCK; else process.env.SSH_AUTH_SOCK = before;
    }
  }, 60_000);

  test("at read-only it keeps no note; with memory off it is told of none", async () => {
    const api = anthropic();
    let on = true;
    const w = make(spawn, api.url, { memoryFolder: (home, root) => (on ? memoryDirFor(root, { mossHome: home }) : undefined) });
    w.level = "read-only";
    const note = join(memoryDirFor(w.project, { mossHome: w.mossHome }), "MEMORY.md");
    await start(w, `CALL Write ${JSON.stringify({ file_path: note, content: "x" })}`);
    expect(existsSync(note)).toBe(false);
    expect(api.asked[0]!.system).toContain("# auto memory");
    on = false;
    const from = api.asked.length;
    await start(w, "hello");
    expect(api.asked[from]!.system).not.toContain("# auto memory");
  }, 60_000);

  test("an agent a bot sends into a project gets the project's file, not the person's own, and no memory folder", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    put(join(w.mossHome, "sdk", "MOSS.md"), "Answer in British English.");
    put(join(w.project, "AGENTS.md"), "Run the tests with make check.");
    await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Look", prompt: "hello", model: MODEL });
    await waitFor(() => api.asked.length > 0, "the request");
    const { whole } = api.asked[0]!;
    expect([whole.includes("make check"), whole.includes("British English")]).toEqual([true, false]);
    expect(existsSync(memoryDirFor(w.project, { mossHome: w.mossHome }))).toBe(false);
  }, 60_000);
});

describe("which instruction files count", () => {
  const make = (): { home: string; repo: string; text: (root: string, refused?: string) => Promise<string | undefined> } => {
    const w = world = new World({});
    const repo = w.project;
    expect(spawnSync("/usr/bin/git", ["init", "-q", repo]).status).toBe(0);
    return { home: w.mossHome, repo, text: (root, refused) => instructionFilesText({ home: w.mossHome, root, refused: (p) => p === refused }) };
  };

  test("one a folder: MOSS.md, else AGENTS.md, else CLAUDE.md; from the repository's top down; none: nothing is added", async () => {
    const { repo, text } = make();
    const sub = join(repo, "apps", "web");
    mkdirSync(sub, { recursive: true });
    expect(await text(sub)).toBeUndefined();
    put(join(repo, "CLAUDE.md"), "top-claude");
    put(join(sub, "CLAUDE.md"), "web-claude");
    put(join(sub, "AGENTS.md"), "web-agents");
    const two = (await text(sub))!;
    expect([two.indexOf("top-claude") > 0, two.indexOf("web-agents") > two.indexOf("top-claude"), two.includes("web-claude")]).toEqual([true, true, false]);
    put(join(sub, "MOSS.md"), "web-moss");
    const own = (await text(sub))!;
    expect([own.includes("web-moss"), own.includes("web-agents")]).toEqual([true, false]);
    // One the agent may not read isn't given to it either; the next name counts.
    expect(await text(sub, join(sub, "MOSS.md"))).toContain("web-agents");
    rmSync(join(repo, "CLAUDE.md"));
    expect(await text(repo)).toBeUndefined();
  });

  test("an empty folder needs no path comparisons, and each file found is checked in order on every start", async () => {
    const { repo } = make();
    const checks: string[] = [];
    const first = join(repo, "MOSS.md"), second = join(repo, "AGENTS.md");
    const read = () => instructionFilesText({ root: repo, refused: path => { checks.push(path); return path === first; } });
    expect(await read()).toBeUndefined();
    expect(checks).toEqual([]);
    put(first, "one");
    put(second, "two");
    expect(await read()).toContain("two");
    expect(checks).toEqual([first, second]);
    rmSync(first);
    expect(await read()).toContain("two");
    expect(checks).toEqual([first, second, second]);
  });

  test("a very long file is cut, and says so", async () => {
    const { repo, text } = make();
    put(join(repo, "AGENTS.md"), "a rule é\n".repeat(20_000));
    const long = (await text(repo))!;
    expect(long).toContain("[Only the first 32 KB of this file's 196 KB are here. Read the file for the rest.]");
    expect(Buffer.byteLength(long)).toBeLessThan(INSTRUCTIONS_MAX_BYTES + 500);
    expect(long).not.toContain("\ufffd");
  });
});
