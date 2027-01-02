// A chat with MOSS's coding agent (`agents/chat.ts`): its own folder, what it sees, what it runs. The real runtime against a stand-in for
// Anthropic's address, which makes the tool calls a message names (`CALL Write {…}`).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Options, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { SESSIONS_METHODS, type Caller, type SessionView } from "@waifucave/moss-protocol";
import { darwinTest, onDarwin } from "../../../test/helpers/darwin-only";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { chatFolderOf } from "../../bots/staged-files";
import { runtimeSessionTemp } from "../../fence/runtime-sockets";
import { buildCoreBrand, CORE_BRAND } from "../../runtime-sdk/brand";
import { runtimeModelId } from "../../runtime-sdk/model-tag";
import { DurableSessionHost } from "../../sessions/durable-host";
import { chatFileRefusal, chatReads, chatSendFile, freeInChat } from "../chat";
import { MossFence } from "../../fence/fence";
import { AgentManager } from "../manager";
import { chatTools, MOSS_CODE_ID, MOSS_CODE_QUIRKS, MossCodeBackend, type MossCodeDeps } from "../moss-code/backend";
import { agentMethods } from "../rpc";
import { mayTellPerson } from "../../notify/core-updates";
import { besideCall, Besides } from "../beside";
import { forkSaved } from "../saved-fork";
import { deleteSession } from "../../deletion/session-rpc";
import { SentFiles } from "../sent-files";
import { sessionsMethods } from "../../bots/rpc";
import { bridgeCommand } from "../bridge/main";
import { BridgeTokens } from "../bridge/tokens";
import { StallWatchdog } from "../watchdog";
import { waitFor, World, type WorldOptions } from "./world";
import { projectRecords } from "../../sessions/wire";
import { StepReader } from "../../sessions/work/steps";
import { sessionWork } from "../../sessions/work/rpc";

/** Under the real sandbox: Seatbelt on the macOS job, bubblewrap on Linux. */
const commandTest = onDarwin ? darwinTest : test.if(process.platform === "linux");
const MODEL = "anthropic/claude-opus-5-5";
interface Asked { tools: string[]; system: string; messages: { role: string; content: unknown }[] }
let world: World | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await world?.close(); world = undefined; await server?.stop(true); server = undefined; });

/** `HOLD` in a message: its answer waits for `release`. `afterwards`: what it calls when it hears that a command in the background has ended. */
function anthropic(): { url: string; asked: Asked[]; held: boolean; release(): void; afterwards?: string } {
  const asked: Asked[] = [];
  const gate = Promise.withResolvers<void>();
  let n = 0;
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const body = (await req.json()) as { model: string; system?: unknown; tools?: { name: string }[]; messages: Asked["messages"] };
      asked.push({ system: JSON.stringify(body.system), tools: (body.tools ?? []).map((t) => t.name), messages: body.messages });
      // (At read-only a note of the runtime's own follows the person's words.)
      const { content } = body.messages.findLast((m) => m.role === "user")!;
      const blocks = Array.isArray(content) ? content as { type?: string; text?: string }[] : [{ type: "text", text: String(content) }];
      if (blocks.some((b) => b.text !== undefined && /^HOLD$/m.test(b.text) && !b.text.includes("CALL Agent"))) {
        api.held = true;
        await gate.promise;
        api.held = false;
      }
      const calls = blocks.some((b) => b.type === "tool_result") ? []
        : [...[...blocks.map((b) => b.text ?? ""), ...(blocks.some((b) => b.text?.includes("<task-notification>")) ? [api.afterwards ?? ""] : [])].join("\n").matchAll(/^CALL (\w+) (\{.*\})$/gm)].map((m) => ({ name: m[1]!, input: m[2]! }));
      const said: [string, object][] = calls.length === 0
        ? [["content_block_start", { index: 0, content_block: { type: "text", text: "" } }], ["content_block_delta", { index: 0, delta: { type: "text_delta", text: "done" } }], ["content_block_stop", { index: 0 }]]
        : calls.flatMap((c, index): [string, object][] => [
          ["content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${++n}`, name: c.name, input: {} } }],
          ["content_block_delta", { index, delta: { type: "input_json_delta", partial_json: c.input } }], ["content_block_stop", { index }],
        ]);
      const events: [string, object][] = [
        ["message_start", { message: { id: `msg_${++n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
        ...said,
        ["message_delta", { delta: { stop_reason: calls.length === 0 ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } }], ["message_stop", {}],
      ];
      return new Response(events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  const api: ReturnType<typeof anthropic> = { url: `http://127.0.0.1:${server.port}`, asked, held: false, release: () => gate.resolve() };
  return api;
}

interface More { chatFiles?: MossCodeDeps["chatFiles"]; tasks?: MossCodeDeps["tasks"]; routing?: MossCodeDeps["routing"] }
const mossCode = (spawn: SpawnClaudeCodeProcess, url: string, mossHome: string, wire: MossCodeDeps["wire"], more: More = {}): MossCodeBackend => new MossCodeBackend({
  clock: { now: () => Date.now() } as never, wire, defaultModel: () => MODEL, sandboxReady: () => true, home: mossHome, ...more,
  baseOptions: (x) => ({
    brand: buildCoreBrand(undefined, mossHome), model: x.model, cwd: x.cwd, env: { PATH: "/usr/bin:/bin", MOSS_HOME: join(mossHome, "sdk") },
    spawnClaudeCodeProcess: spawn, settingSources: [],
  }),
  fillProvider: (model, options: Options) => {
    options.model = runtimeModelId(model);
    options.provider = { providerId: "anthropic", authRef: { kind: "inline", value: "dummy" }, connection: { baseUrl: url, endpointOrigin: "user", local: true } } as never;
  },
  pause: { mayAct: () => true },
});

function make(spawn: SpawnClaudeCodeProcess, url: string, o: Partial<WorldOptions> = {}, more: More = {}): World {
  world = new World({ durableHost: true, bridgeServerName: "moss_testbridge", ...o, extraBackends: (wire, self) => [mossCode(spawn, url, self.mossHome, wire, more)] });
  mkdirSync(join(world.mossHome, "sdk"), { recursive: true });
  return world;
}

const put = (path: string, text: string): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
const call = (tool: string, input: object) => `CALL ${tool} ${JSON.stringify(input)}`;
const ends = (w: World, id: string) => w.host.history(id).filter((r) => r.type === "turn_ended").length;
const start = async (w: World, prompt: string): Promise<{ id: string; folder: string }> => {
  const { sessionId: id } = await w.manager.startChat({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, prompt, model: MODEL });
  await waitFor(() => ends(w, id) === 1, "the first turn");
  return { id, folder: chatFolderOf(w.mossHome, id) };
};
const say = async (w: World, id: string, text: string): Promise<void> => {
  const clientMessageId = crypto.randomUUID();
  await w.host.sendUser(id, { text, device: "d_user", clientMessageId, sentAt: w.clock.now() });
  // The end of the turn that has it: the session may take a turn by itself just before or after (something in the background ended).
  await waitFor(() => {
    const log = w.host.history(id), at = log.findIndex((r) => r.type === "input" && (r.input as { clientMessageId?: string }).clientMessageId === clientMessageId);
    return at >= 0 && log.slice(at).some((r) => r.type === "turn_ended") && w.host.get(id)?.status === "idle";
  }, "the turn");
};
/** The message, after the `before` turns that ended, and its turn. */
const turn = async (host: DurableSessionHost, w: World, id: string, before: number, text: string): Promise<void> => {
  const ended = () => host.history(id).filter((r) => r.type === "turn_ended").length;
  await waitFor(() => ended() === before, "the turn before");
  await host.sendUser(id, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
  await waitFor(() => ended() === before + 1, "the turn");
};
/** What the last calls answered. */
const back = (api: { asked: Asked[] }) => JSON.stringify(api.asked.at(-1)!.messages.findLast((m) => JSON.stringify(m.content).includes('"tool_result"')));

describeWithEmbeddedRuntime("a chat with MOSS's coding agent", (spawn) => {
  test("a new coding session shows as much of its work as the person set; a chat is short as ever, and an older session keeps its own", async () => {
    let shows: "short" | "all" | undefined = "all";
    const w = make(spawn, anthropic().url, { transcript: () => shows });
    const caller = () => ({ kind: "user" as const, device: "d_user", clientMessageId: crypto.randomUUID() });
    const coding = async () => (await w.manager.start({ caller: caller(), backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "" })).sessionId;
    const first = await coding(), chat = (await start(w, "hello")).id;
    shows = undefined;
    const second = await coding();
    expect([first, chat, second].map((id) => w.host.get(id)?.transcript)).toEqual(["all", undefined, undefined]);
  }, 60_000);

  test("has a new folder of its own and its own words, and none of a coding session's memory", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    const { id, folder } = await start(w, "hello");
    expect(existsSync(folder)).toBe(true);
    expect(w.host.get(id)).toMatchObject({ kind: "coding", chat: {}, root: `home/Studio/.moss-chats/${id}` });
    expect(w.host.get(id)?.shellMode).toBeUndefined();
    const { system, tools } = api.asked[0]!;
    expect([system.includes("in a chat of its own"), system.includes("# auto memory")]).toEqual([true, false]);
    expect([tools.includes("Read"), tools.includes("EnterPlanMode")]).toEqual([true, false]);
  }, 60_000);

  test("the person's own start makes one, with attaching on for coding sessions: it gets no environment tools, no messages to sessions, but send_file, and a word to the person", async () => {
    const api = anthropic();
    const routed: (string | undefined)[] = [];
    const w = make(spawn, api.url, { shellMode: () => "attached", tellPerson: { may: mayTellPerson, say: () => "Sent to the user's phone." } }, {
      routing: (s) => { routed.push(s.shellMode); return undefined; },
      chatFiles: ({ folder }) => chatSendFile({ folder, checks: {} as Parameters<typeof chatSendFile>[0]["checks"], record: () => true }),
    });
    const methods = agentMethods({ manager: w.manager, backends: () => [], computer: "Studio", localDevice: () => "l".repeat(32) });
    const { session: id } = await methods["agent.start"]!({ backend: MOSS_CODE_ID, computer: "Studio", chat: true, prompt: "hello" }, { caller: { kind: "user", client: "app" } as Caller }) as { session: string };
    await waitFor(() => ends(w, id) === 1, "the first turn");
    expect([w.host.get(id)?.shellMode, ...routed]).toEqual([undefined, undefined]);
    const { tools } = await w.manager.bridgeHandlers().tools(id);
    expect(tools.map((t) => t.name)).toEqual(["Glossary", "NotifyPerson", "WrapUp"]);
    expect(api.asked[0]!.tools.filter((t) => /send_file/.test(t))).toHaveLength(1);
    // A private one is the same agent, known by its id alone, and sends the person no note.
    const { session: own } = await methods["agent.start"]!({ backend: MOSS_CODE_ID, computer: "Studio", chat: true, private: true, prompt: "hello" }, { caller: { kind: "user", client: "app" } as Caller }) as { session: string };
    await waitFor(() => ends(w, own) === 1, "the private chat's first turn");
    expect([w.host.get(own)?.private, w.host.list().some((v) => v.id === own)]).toEqual([true, false]);
    expect((await w.manager.bridgeHandlers().tools(own)).tools.map((t) => t.name)).toEqual(["Glossary"]);
  }, 60_000);

  test("under the engine's real fence, and after a restart: it goes on in its folder, and a file elsewhere in the home is refused", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    const letter = put(join(w.userHome, "Documents", "letter.txt"), "dear-aunt");
    const fence = new MossFence({ home: w.userHome, mossHome: w.mossHome, temp: join(w.root, "fence-temp") });
    /** The engine started again on the same home: its own host, manager and backend. */
    const engine = async (views: readonly SessionView[]) => {
      const host = new DurableSessionHost({ home: w.mossHome, clock: w.clock, approvals: w.approvals });
      let manager!: AgentManager;
      const backend = mossCode(spawn, api.url, w.mossHome, (id) => manager.wire(id));
      manager = new AgentManager({
        home: w.mossHome, userHome: w.userHome, computer: "Studio", host, approvals: w.approvals, tree: w.tree, fence, backends: () => [backend], tokens: new BridgeTokens(),
        bridge: { ...bridgeCommand(), socketPath: w.endpoint.socketPath, serverName: "moss_testbridge" }, watchdog: new StallWatchdog({ clock: w.clock }), clock: w.clock, levelOf: () => w.level,
      });
      await manager.reattachAll(views);
      return { host, manager };
    };
    await w.manager.close();
    const one = await engine([]);
    let id = "";
    let folder = "";
    try {
      id = (await one.manager.startChat({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, prompt: "hello", model: MODEL })).sessionId;
      folder = chatFolderOf(w.mossHome, id);
      await turn(one.host, w, id, 1, call("Write", { file_path: join(folder, "plan.md"), content: "a plan" }));
      expect(readFileSync(join(folder, "plan.md"), "utf8")).toBe("a plan");
    } finally { await one.manager.close(); }
    const two = await engine([one.host.get(id)!]);
    try {
      await turn(two.host, w, id, 2, [call("Read", { file_path: join(folder, "plan.md") }), call("Read", { file_path: letter })].join("\n"));
      expect([back(api).includes("a plan"), back(api).includes("dear-aunt"), back(api).includes("outside this chat's folder")]).toEqual([true, false, true]);
      // Opened again, it goes on by itself too once a command in the background has ended.
      if (process.platform !== "win32") {
        await turn(two.host, w, id, 3, call("Bash", { command: "sleep 1; echo one", run_in_background: true, description: "wait" }));
        await waitFor(() => two.host.history(id).filter((r) => r.type === "turn_ended").length === 5, "the turn that hears of it");
        expect([JSON.stringify(api.asked.at(-1)!.messages.at(-1)).includes("task-notification"), two.host.get(id)!.status]).toEqual([true, "idle"]);
      }
    } finally { await two.manager.close(); }
  }, 60_000);

  test("reads and writes in its folder with no card, and reads what it is sent; a file elsewhere in the home is refused", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "ask";
    const letter = put(join(w.userHome, "Documents", "letter.txt"), "dear-aunt");
    const { id, folder } = await start(w, "hello");
    const files = new SentFiles({ mossHome: w.mossHome, userHome: w.userHome, self: () => "Studio" });
    const { path } = await files.put({ id, name: "notes.txt", dataBase64: Buffer.from("what-was-sent").toString("base64"), last: true });
    const sent = join(w.userHome, ...path!.split("/").slice(2));
    expect(sent.startsWith(folder)).toBe(true);
    await say(w, id, [call("Write", { file_path: join(folder, "plan.md"), content: "a plan" }), call("Read", { file_path: sent }), call("Read", { file_path: letter }), call("Glob", { pattern: "*", path: w.userHome })].join("\n"));
    expect(readFileSync(join(folder, "plan.md"), "utf8")).toBe("a plan");
    expect([back(api).includes("what-was-sent"), back(api).includes("dear-aunt"), back(api).includes("outside this chat's folder")]).toEqual([true, false, true]);
    expect(w.approvals.cards()).toEqual([]);
  }, 60_000);

  test("beside it: a side chat reads its folder and what the side chat is sent, and changes nothing; a new one from its last answer goes on in a copy of the folder, which outlives it", async () => {
    const api = anthropic();
    const w = make(spawn, api.url, { namedHost: true });
    const host = w.host as unknown as DurableSessionHost;
    const { id, folder } = await start(w, "hello");
    await say(w, id, call("Write", { file_path: join(folder, "plan.md"), content: "a plan" }));
    const besides = new Besides({
      host, manager: w.manager, self: () => "Studio", backend: () => ({ quirks: MOSS_CODE_QUIRKS, inProcess: true }), fork: (from, at) => forkSaved(w.mossHome, from, at, join(w.mossHome, "sdk", "projects")),
      folder: (r) => w.manager.startRoot(r), chatFolder: (root, as, how) => w.manager.chatBeside(root, as, how), worktree: { make: async () => { throw new Error("no worktree"); }, drop: async () => {} },
    });
    const side = (await besides.sideChat(id)).id;
    const files = new SentFiles({ mossHome: w.mossHome, userHome: w.userHome, self: () => "Studio" });
    const { path } = await files.put({ id: side, name: "notes.txt", dataBase64: Buffer.from("what-was-sent").toString("base64"), last: true });
    await say(w, side, [call("Read", { file_path: join(folder, "plan.md") }), call("Read", { file_path: join(w.userHome, ...path!.split("/").slice(2)) }), call("Write", { file_path: join(folder, "side.md"), content: "x" })].join("\n"));
    expect([back(api).includes("a plan"), back(api).includes("what-was-sent"), existsSync(join(folder, "side.md"))]).toEqual([true, true, false]);

    expect(await besides.branch(id, { place: "worktree" }).then(() => "", (e: Error) => e.message)).toContain("can't go on in a worktree");
    const next = (await besides.branch(id, { place: "folder" })).id;
    const copy = chatFolderOf(w.mossHome, next);
    expect(host.get(next)).toMatchObject({ chat: {}, root: `home/Studio/.moss-chats/${next}` });
    await say(w, next, [call("Read", { file_path: join(copy, "plan.md") }), call("Write", { file_path: join(copy, "more.md"), content: "more" }), call("Read", { file_path: join(folder, "plan.md") })].join("\n"));
    expect([back(api).includes("a plan"), back(api).includes("outside this chat's folder"), existsSync(join(copy, "more.md")), existsSync(join(folder, "more.md"))]).toEqual([true, true, true, false]);
    await deleteSession({ home: w.mossHome, host, openCard: (() => { throw new Error("not asked"); }) as never }, id);
    expect([existsSync(folder), existsSync(chatFolderOf(w.mossHome, side)), existsSync(join(copy, "plan.md"))]).toEqual([false, false, true]);
  }, 60_000);

  test("a message written anew makes another version of the same chat: what came before is known, what came after stays with the first, and name, pin, archive and deletion are for both", async () => {
    const api = anthropic();
    const w = make(spawn, api.url, { namedHost: true });
    const host = w.host as unknown as DurableSessionHost;
    const { id, folder } = await start(w, "a word: quince");
    await say(w, id, "and a second one");
    await say(w, id, call("Write", { file_path: join(folder, "plan.md"), content: "a plan" }));
    host.organize(id, { title: "Words" });
    const besides = new Besides({
      host, manager: w.manager, self: () => "Studio", backend: () => ({ quirks: MOSS_CODE_QUIRKS, inProcess: true }), fork: (from, at) => forkSaved(w.mossHome, from, at, join(w.mossHome, "sdk", "projects")),
      folder: (r) => w.manager.startRoot(r), chatFolder: (root, as, how) => w.manager.chatBeside(root, as, how), worktree: { make: async () => { throw new Error("no worktree"); }, drop: async () => {} },
    });
    const mine = (of: string) => host.history(of).filter((r) => r.type === "input").map((r) => r.seq);
    const version = async (of: string, n: number) => (await besideCall(besides, "session.branch", { id: of, place: "folder", instead: mine(of)[n] })).id;

    // The second message: the first exchange is known, and the folder is as it is now, which is said.
    const b = await version(id, 1);
    const at = host.get(b)!.chat!.version!.at;
    expect(host.get(b)).toMatchObject({ title: "Words", chat: { version: { root: id, from: id, files: true } } });
    expect([at > mine(id)[0]!, at <= mine(id)[1]!, existsSync(join(chatFolderOf(w.mossHome, b), "plan.md"))]).toEqual([true, true, true]);
    await say(w, b, "another second one");
    const heard = JSON.stringify(api.asked.at(-1)!.messages);
    expect([heard.includes("quince"), heard.includes("and a second one"), heard.includes("writes their message anew"), heard.includes("another second one")]).toEqual([true, false, true, true]);
    expect([mine(id).length, mine(b).length]).toEqual([3, 2]);

    // The same message once more, from the new version: beside the others, not under it. The first message: from the start, with nothing known.
    const c = await version(b, 1);
    expect(host.get(c)!.chat!.version).toMatchObject({ root: id, from: id, at });
    const d = await version(b, 0);
    expect(host.get(d)!.chat!.version).toMatchObject({ root: id, from: id, at: 0 });
    await say(w, d, "a word: medlar");
    expect(JSON.stringify(api.asked.at(-1)!.messages)).not.toContain("quince");

    // One of a version's own is that version's.
    await say(w, b, "a third one");
    expect(host.get(await version(b, 2))!.chat!.version).toMatchObject({ root: id, from: b });
    // Going on from an answer is a chat of its own.
    const apart = (await besides.branch(b, { place: "folder" })).id;
    expect(host.get(apart)!.chat).toEqual({});

    host.organize(c, { title: "Fruit" });
    host.organize(b, { pinned: true });
    host.organize(d, { archived: true });
    expect([id, b, c, d].map((x) => { const v = host.get(x)!; return [v.title, v.pinned, v.archived]; })).toEqual(Array.from({ length: 4 }, () => ["Fruit", true, true]));
    expect(host.get(apart)!.archived).toBeUndefined();
    await deleteSession({ home: w.mossHome, host, openCard: (() => { throw new Error("not asked"); }) as never }, c);
    expect([id, b, c, d].map((x) => [host.get(x), existsSync(chatFolderOf(w.mossHome, x))])).toEqual(Array.from({ length: 4 }, () => [undefined, false]));
    expect([host.get(apart)?.id, existsSync(chatFolderOf(w.mossHome, apart))]).toEqual([apart, true]);
  }, 90_000);

  test("a message is written anew only in a chat that rests, and only the first one after an answer", async () => {
    const api = anthropic();
    const w = make(spawn, api.url, { namedHost: true });
    const { id } = await start(w, "hello");
    const besides = (status: string) => new Besides({
      host: { get: (x: string) => ({ ...w.host.get(x)!, status }), keptHere: () => true, handing: () => undefined, length: (x: string) => w.host.history(x).length, history: (x: string, o: object) => w.host.history(x, o) } as never, manager: w.manager, self: () => "Studio", backend: () => ({ quirks: MOSS_CODE_QUIRKS, inProcess: true }),
      fork: async () => "", folder: async (r) => r, worktree: { make: async () => { throw new Error("no worktree"); }, drop: async () => {} },
    });
    const why = (p: Promise<unknown>) => p.then(() => "", (e: Error) => e.message);
    const seq = w.host.history(id).find((r) => r.type === "input")!.seq;
    expect(await why(besides("running").version(id, seq))).toBe("Write the message anew once the chat has finished its answer.");
    expect(await why(besides("idle").version(id, seq + 1))).toBe("That message isn't in this chat.");
  }, 60_000);

  commandTest("a command in the background: its end begins a turn whose answer is kept, and a message sent then is answered in the same way", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "ask";
    const { id } = await start(w, "hello");
    const wait = (o: string) => call("Bash", { command: `sleep 1; echo ${o}`, run_in_background: true, description: "wait" });
    await say(w, id, wait("one"));
    const before = ends(w, id);
    await waitFor(() => ends(w, id) === before + 1, "the turn that hears of it");
    const last = w.host.history(id).findLast((r) => r.type === "turn_ended");
    expect([JSON.stringify(api.asked.at(-1)!.messages.at(-1)).includes("task-notification"), last?.type === "turn_ended" && last.end.text, w.host.get(id)?.status]).toEqual([true, "done", "idle"]);
    // Nothing was added to it: the runtime's own words were the only ones. The person reads one plain line over it.
    expect(JSON.stringify(api.asked)).not.toContain("Background work finished");
    expect(projectRecords(w.host.history(id), { kind: "coding" } as never).filter((e) => e.type === "note").map((e) => { const n = e as { label?: string; text?: string }; return [n.label, n.text]; })).toEqual([["", "Background work finished"]]);
    await say(w, id, "And now?");
    expect(JSON.stringify(api.asked.at(-1)!.messages.at(-1))).toContain("And now?");
    await say(w, id, wait("two"));
    await waitFor(() => ends(w, id) === before + 4, "the second one's");
    expect(w.host.get(id)?.status).toBe("idle");
  }, 60_000);

  commandTest("in a coding session, a step the agent takes after its background command has ended asks on a card, and runs once it is answered", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "ask";
    const { sessionId: id } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, computer: "Studio", root: "home/Studio/project1", prompt: "hello", model: MODEL });
    await waitFor(() => ends(w, id) === 1, "the first turn");
    const yes = async (what: string) => {
      const card = await waitFor(() => w.approvals.cards()[0], what);
      const frame = w.approvals.frameChannel(card.id)!;
      expect(await w.approvals.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    };
    const file = join(w.project, "after.md");
    api.afterwards = call("Write", { file_path: file, content: "after" });
    await w.host.sendUser(id, { text: call("Bash", { command: "sleep 1; echo built > built.txt", run_in_background: true, description: "build" }), device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    if (await waitFor(() => w.approvals.cards().length > 0 || ends(w, id) === 2, "the command")) if (w.approvals.cards().length > 0) await yes("the command's card");
    await waitFor(() => ends(w, id) === 2, "the turn that began it");
    await yes("the card of the step after it");
    await waitFor(() => ends(w, id) === 3, "the turn that hears of it");
    expect(readFileSync(file, "utf8")).toBe("after");
  }, 60_000);

  commandTest("a message sent as the agent goes on by itself is answered, and nothing is left waiting", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    const { id } = await start(w, "hello");
    await say(w, id, call("Bash", { command: "sleep 1; echo one", run_in_background: true, description: "wait" }));
    await waitFor(() => w.host.get(id)?.waiting === undefined, "the command's end");
    await w.host.sendUser(id, { text: "What about now?", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    const all = () => JSON.stringify(api.asked.at(-1)!.messages);
    await waitFor(() => all().includes("What about now?") && all().includes("task-notification") && w.host.get(id)?.status === "idle", "both answered");
    await say(w, id, "And then?");
    expect(JSON.stringify(api.asked.at(-1)!.messages.at(-1))).toContain("And then?");
  }, 60_000);

  const sendOff = (prompt: string[], o: object = { run_in_background: false }) => call("Agent", { description: "Write the plan", prompt: prompt.join("\n"), subagent_type: "general-purpose", ...o });
  const calls = (w: World, id: string) => w.host.history(id).flatMap((r) => (r.type === "driver" && r.event.type === "agent_tool_call" ? [r.event as unknown as { id: string; title: string; subagent?: string }] : []));

  const rows = (w: World, id: string) => (w.host.get(id)?.subagents ?? []).map((a) => `${a.name} ${a.state}`).sort();
  /** With the session's list of tasks, as the engine has it. */
  const tasked = (url: string): World => {
    const host = () => w.host as unknown as DurableSessionHost;
    const w: World = make(spawn, url, { durableHost: true }, { tasks: { started: (s, t, info) => host().taskStarted(s, t, info), ended: (s, t, failed) => host().taskEnded(s, t, failed), gone: (s) => host().tasksGone(s) } });
    return w;
  };

  test("an agent it sends off keeps to the chat's rules: it writes in the chat's folder with no card, a file elsewhere is refused to it too, and each step says whose it is", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "ask";
    const letter = put(join(w.userHome, "Documents", "letter.txt"), "dear-aunt");
    const { id, folder } = await start(w, "hello");
    // (A copy of a repository is asked for: a chat has none, and the agent works in its folder.)
    await say(w, id, sendOff([call("Write", { file_path: join(folder, "plan.md"), content: "a plan" }), call("Read", { file_path: letter })], { run_in_background: false, isolation: "worktree" }));
    expect(readFileSync(join(folder, "plan.md"), "utf8")).toBe("a plan");
    expect([JSON.stringify(api.asked).includes("dear-aunt"), JSON.stringify(api.asked).includes("outside this chat's folder"), w.approvals.cards().length]).toEqual([false, true, 0]);
    const [sent, wrote, read] = calls(w, id);
    expect([sent!.title, sent!.subagent, wrote!.subagent, read!.subagent]).toEqual(["Agent", undefined, sent!.id, sent!.id]);
    expect(w.host.get(id)?.subagents).toMatchObject([{ id: sent!.id, name: "Write the plan", state: "done" }]);
  }, 60_000);

  test("two the session waits for work at the same time", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    const { id, folder } = await start(w, "hello");
    const one = (name: string) => sendOff(["HOLD", call("Write", { file_path: join(folder, name), content: name })], { run_in_background: false, description: name });
    const before = ends(w, id);
    await w.host.sendUser(id, { text: [one("a.md"), one("b.md")].join("\n"), device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => rows(w, id).length === 2 && api.asked.filter((a) => JSON.stringify(a.messages).includes('"HOLD')).length === 2, "both at work");
    expect([rows(w, id), ends(w, id), w.host.get(id)?.status]).toEqual([["a.md running", "b.md running"], before, "prompting"]);
    api.release();
    await waitFor(() => ends(w, id) === before + 1, "the turn");
    expect([rows(w, id), readFileSync(join(folder, "a.md"), "utf8"), readFileSync(join(folder, "b.md"), "utf8")]).toEqual([["a.md done", "b.md done"], "a.md", "b.md"]);
  }, 60_000);

  test("by itself one works in the background: the person writes on meanwhile and is answered, then the session hears what came of it; its steps stand under it", async () => {
    const api = anthropic();
    const w = tasked(api.url);
    const { id, folder } = await start(w, "hello");
    await say(w, id, sendOff(["HOLD", call("Write", { file_path: join(folder, "plan.md"), content: "a plan" })], {}));
    // Both use the same model. The session can be idle before the worker's first request arrives.
    await waitFor(() => w.host.get(id)?.status === "idle" && api.held, "the session free and the worker waiting for its answer");
    expect([rows(w, id), w.host.get(id)?.waiting?.tasks]).toEqual([["Write the plan running"], 1]);
    const from = w.host.history(id).length;
    await say(w, id, "And meanwhile?");
    expect([JSON.stringify(api.asked.at(-1)!.messages.at(-1)).includes("And meanwhile?"), rows(w, id)]).toEqual([true, ["Write the plan running"]]);
    const answer = projectRecords(w.host.history(id).slice(from), { kind: "coding" } as never);
    expect(answer.filter((e) => e.type === "assistant_message").map((e) => e.text)).toEqual(["done"]);
    const before = ends(w, id);
    api.release();
    await waitFor(() => ends(w, id) === before + 1, "the turn that hears of it");
    expect([readFileSync(join(folder, "plan.md"), "utf8"), rows(w, id), w.host.get(id)?.waiting?.tasks]).toEqual(["a plan", ["Write the plan done"], undefined]);
    const sent = calls(w, id).find((c) => c.title === "Agent")!;
    expect((await new StepReader(w.host as never).of(id, sent.id)).steps.map((s) => [s.title.split(" ")[0], s.state])).toEqual([["Write", "done"]]);
    const drawn = projectRecords(w.host.history(id), { kind: "coding" } as never) as { type: string; callId?: string; parentCallId?: string }[];
    expect(drawn.filter((e) => e.type === "tool_call").map((e) => e.parentCallId)).toEqual([undefined, sent.id]);
    // The line over that turn says which one ended, and how long it took.
    expect(drawn.filter((e) => e.type === "note").map((e) => (e as { text?: string }).text?.replace(/\([^)]*s\)/, "(1s)"))).toEqual(["Background work finished: Write the plan (1s)"]);
  }, 60_000);

  /** What the model has been told of ended work, in the conversation as it last got it, and what the person sees of it. */
  const told = (api: ReturnType<typeof anthropic>, w: World, id: string) => [
    JSON.stringify(api.asked.at(-1)!.messages).split("<task-notification>").length - 1,
    projectRecords(w.host.history(id), { kind: "coding" } as never).filter((e) => e.type === "note" && (e as { text?: string }).text?.startsWith("Background work finished") === true).length,
  ];
  const quiet = () => new Promise((r) => setTimeout(r, 1_500));

  test("one that ends after the turn is told once: one turn of its own, one line over it, and the next message brings it no second time", async () => {
    const api = anthropic();
    const w = tasked(api.url);
    const { id } = await start(w, "hello");
    await say(w, id, sendOff(["HOLD", "Look around."], {}));
    const before = ends(w, id);
    api.release();
    await waitFor(() => ends(w, id) === before + 1 && w.host.get(id)?.status === "idle", "the turn that hears of it");
    await quiet();
    expect([ends(w, id), told(api, w, id)]).toEqual([before + 1, [1, 1]]);
    await say(w, id, "And now?");
    await quiet();
    expect([ends(w, id), told(api, w, id)]).toEqual([before + 2, [1, 1]]);
  }, 60_000);

  commandTest("one that ends while a turn runs is told once: within that turn, with no turn after it", async () => {
    const api = anthropic();
    const w = tasked(api.url);
    const { id } = await start(w, "hello");
    await say(w, id, sendOff(["HOLD", "Look around."], {}));
    const before = ends(w, id);
    await w.host.sendUser(id, { text: call("Bash", { command: "sleep 5", description: "Wait a little" }), device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => calls(w, id).some((c) => c.title.startsWith("Bash") || c.title.includes("sleep")), "the command at work");
    api.release();
    await waitFor(() => rows(w, id)[0] === "Write the plan done", "the agent's end");
    expect(ends(w, id)).toBe(before);
    await waitFor(() => ends(w, id) > before && w.host.get(id)?.status === "idle", "the turn's end", 20_000);
    await quiet();
    expect([ends(w, id), told(api, w, id)]).toEqual([before + 1, [1, 0]]);
    await say(w, id, "And now?");
    await quiet();
    expect([ends(w, id), told(api, w, id)]).toEqual([before + 2, [1, 0]]);
  }, 60_000);

  test("one in the background is stopped by itself, from the list of tasks: it does nothing more, and the session goes on", async () => {
    const api = anthropic();
    const w = tasked(api.url);
    const { id, folder } = await start(w, "hello");
    await say(w, id, sendOff(["HOLD", call("Write", { file_path: join(folder, "plan.md"), content: "no" })], {}));
    await waitFor(() => rows(w, id)[0] === "Write the plan running", "the agent at work");
    const work = sessionWork({ view: (x) => w.host.get(x), localFolder: () => ({ reason: "not looked at" }), host: w.host as never }).handlers as never as Record<string, (p: unknown, ctx: unknown) => Promise<never>>;
    const list = async () => ((await work["session.tasks"]!({ id }, { caller: { kind: "user", client: "app" } })) as { tasks: { id: string; kind: string; title: string; state: string; canStop: boolean }[] }).tasks;
    const [one, ...others] = await list();
    expect([one, others]).toMatchObject([{ kind: "agent", title: "Write the plan", state: "running", canStop: true }, []]);
    await work["session.stopTask"]!({ id, task: one!.id }, { caller: { kind: "user", client: "app" } });
    await waitFor(() => rows(w, id)[0] === "Write the plan failed", "it stopped");
    api.release();
    await waitFor(() => w.host.get(id)?.status === "idle", "the session at rest");
    await say(w, id, "And now?");
    expect([existsSync(join(folder, "plan.md")), (await list())[0]!.canStop]).toEqual([false, false]);
  }, 60_000);

  test("the person's stop ends the turn they stopped, and the agent in the background goes on; an engine that starts anew says it didn't finish", async () => {
    const api = anthropic();
    const w = tasked(api.url);
    const { id } = await start(w, "hello");
    await say(w, id, sendOff(["HOLD", "Look around."], {}));
    await waitFor(() => rows(w, id)[0] === "Write the plan running", "the agent at work");
    const before = ends(w, id);
    await w.host.sendUser(id, { text: "HOLD\nAnd meanwhile?", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => api.asked.some((a) => JSON.stringify(a.messages).includes("And meanwhile?")), "the message at the model");
    await w.host.interrupt(id);
    await waitFor(() => ends(w, id) === before + 1 && w.host.get(id)?.status === "idle", "the stopped turn");
    expect(rows(w, id)).toEqual(["Write the plan running"]);
    const again = new DurableSessionHost({ home: w.mossHome, clock: w.clock as never } as never);
    try {
      expect(again.get(id)!.subagents!.map((a) => [a.name, a.state])).toEqual([["Write the plan", "failed"]]);
    } finally { await again.close(); }
    // The session is ended with its agent still at work: nobody waits for that one.
    const from = Date.now();
    await w.host.stop(id);
    expect([Date.now() - from < 10_000, rows(w, id)]).toEqual([true, ["Write the plan failed"]]);
    api.release();
  }, 60_000);

  test("one in the background asks on a card of the session once its turn is over, and goes on with the answer", async () => {
    const api = anthropic();
    const w = tasked(api.url);
    w.level = "ask";
    const { sessionId: id } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, computer: "Studio", root: "home/Studio/project1", prompt: "hello", model: MODEL });
    await waitFor(() => ends(w, id) === 1, "the first turn");
    await w.host.sendUser(id, { text: sendOff(["HOLD", call("Write", { file_path: join(w.project, "plan.md"), content: "a plan" })], {}), device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => ends(w, id) === 2 && w.host.get(id)?.status === "idle", "the turn that sent it off");
    api.release();
    const card = await waitFor(() => w.approvals.cards()[0], "the card");
    expect([card.session, w.host.get(id)?.status, existsSync(join(w.project, "plan.md"))]).toEqual([id, "idle", false]);
    const frame = w.approvals.frameChannel(card.id)!;
    await w.approvals.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" });
    await waitFor(() => ends(w, id) === 3, "the turn that hears of it");
    expect([readFileSync(join(w.project, "plan.md"), "utf8"), rows(w, id)]).toEqual(["a plan", ["Write the plan done"]]);
  }, 60_000);

  test("the person stops the session: its agent stops with it, and does nothing more", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    const { id, folder } = await start(w, "hello");
    await w.host.sendUser(id, { text: sendOff(["HOLD", call("Write", { file_path: join(folder, "plan.md"), content: "no" })]), device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => w.host.get(id)?.subagents?.[0]?.state === "running", "the agent at work");
    await w.host.interrupt(id);
    await waitFor(() => w.host.get(id)?.status === "idle", "the session at rest");
    api.release();
    await say(w, id, "And now?");
    expect([existsSync(join(folder, "plan.md")), w.host.get(id)?.subagents?.[0]?.state]).toEqual([false, "failed"]);
  }, 60_000);

  test("at read-only its agents change nothing either", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "read-only";
    const { id, folder } = await start(w, "hello");
    await say(w, id, sendOff([call("Write", { file_path: join(folder, "plan.md"), content: "a plan" })]));
    expect([calls(w, id).map((c) => c.title.split(" ")[0]), existsSync(join(folder, "plan.md"))]).toEqual([["Agent", "Write"], false]);
  }, 60_000);

  commandTest("its agent's command runs in the chat's folder with no card, and reads no other file of the person's", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "ask";
    const letter = put(join(w.userHome, "Documents", "letter.txt"), "dear-aunt");
    const { id, folder } = await start(w, "hello");
    await say(w, id, sendOff([call("Bash", { command: `echo here > made.txt; cat '${letter}'; true` })]));
    expect([readFileSync(join(folder, "made.txt"), "utf8"), JSON.stringify(api.asked).includes("dear-aunt"), w.approvals.cards().length]).toEqual(["here\n", false, 0]);
  }, 60_000);

  test("in a coding session at ask, its agent's change asks on a card of that session", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "ask";
    const { sessionId: id } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, computer: "Studio", root: "home/Studio/project1", prompt: "hello", model: MODEL });
    await waitFor(() => ends(w, id) === 1, "the first turn");
    await w.host.sendUser(id, { text: sendOff([call("Write", { file_path: join(w.project, "plan.md"), content: "a plan" })]), device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    const card = await waitFor(() => w.approvals.cards()[0], "the card");
    expect([card.session, existsSync(join(w.project, "plan.md"))]).toEqual([id, false]);
    const frame = w.approvals.frameChannel(card.id)!;
    await w.approvals.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" });
    await waitFor(() => ends(w, id) === 2, "the turn");
    expect(readFileSync(join(w.project, "plan.md"), "utf8")).toBe("a plan");
  }, 60_000);

  test("at read-only it changes nothing", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "read-only";
    const { id, folder } = await start(w, "hello");
    await say(w, id, call("Write", { file_path: join(folder, "plan.md"), content: "a plan" }));
    // It tried, and was refused.
    const tried = w.host.history(id).some((r) => r.type === "driver" && r.event.type.startsWith("agent_tool"));
    expect([tried, existsSync(join(folder, "plan.md"))]).toEqual([true, false]);
  }, 60_000);

  test("a folder the person adds: its files are read and changed with no card at ask; what is removed goes to the trash, and deleting for good asks once", async () => {
    const api = anthropic();
    const trashed: string[] = [];
    const w = make(spawn, api.url, { trash: async (path) => { trashed.push(path); renameSync(path, join(w.root, `trashed-${trashed.length}`)); } });
    w.level = "ask";
    const file = (name: string) => join(w.project, name);
    for (const name of ["a.txt", "b.txt", "c.txt", "d.txt"]) put(file(name), `first ${name}`);
    const { id } = await start(w, "hello");
    await say(w, id, call("Read", { file_path: file("a.txt") }));
    expect(back(api)).toContain("outside this chat's folder");
    await w.manager.setFolder(id, "home/Studio/project1", true);
    await say(w, id, call("Read", { file_path: file("a.txt") }));
    expect(back(api)).toContain("first a.txt");
    await say(w, id, call("Edit", { file_path: file("a.txt"), old_string: "first", new_string: "second" }));
    expect(readFileSync(file("a.txt"), "utf8")).toBe("second a.txt");
    const remove = api.asked.at(-1)!.tools.find((t) => /delete_file/.test(t))!;
    await say(w, id, call(remove, { paths: [file("b.txt"), join(w.userHome, "x.txt")] }));
    expect([trashed, back(api).includes("outside this chat's folders")]).toEqual([[file("b.txt")], true]);
    expect(w.approvals.cards()).toEqual([]);
    // For good: asked, and the yes counts for the folder.
    const before = ends(w, id);
    await w.host.sendUser(id, { text: call(remove, { paths: [file("c.txt")], for_good: true }), device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => w.approvals.cards().length === 1, "the card");
    expect(existsSync(file("c.txt"))).toBe(true);
    const card = w.approvals.cards()[0]!;
    const frame = w.approvals.frameChannel(card.id)!;
    expect(await w.approvals.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    await waitFor(() => ends(w, id) === before + 1, "the turn");
    expect(existsSync(file("c.txt"))).toBe(false);
    await say(w, id, call(remove, { paths: [file("d.txt")], for_good: true }));
    expect([existsSync(file("d.txt")), trashed.length]).toEqual([false, 1]);
    // Taken back: out of reach again.
    await w.manager.setFolder(id, "home/Studio/project1", false);
    await say(w, id, call("Read", { file_path: file("a.txt") }));
    expect(back(api)).toContain("outside this chat's folder");
  }, 60_000);

  test("at fully automatic it works without a card, and deleting for good in an added folder still asks", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "automatic";
    put(join(w.project, "a.txt"), "first a.txt");
    const { id } = await start(w, "hello");
    await w.manager.setFolder(id, "home/Studio/project1", true);
    await say(w, id, call("Read", { file_path: join(w.project, "a.txt") }));
    await say(w, id, call("Edit", { file_path: join(w.project, "a.txt"), old_string: "first", new_string: "second" }));
    expect([readFileSync(join(w.project, "a.txt"), "utf8"), w.approvals.cards().length]).toEqual(["second a.txt", 0]);
    const remove = api.asked.at(-1)!.tools.find((t) => /delete_file/.test(t))!;
    // (The broker makes a card of one that says so at every level; the stand-in of it here knows the levels alone.)
    const seen: { effect: string; cardAlways?: boolean }[] = [];
    (w.approvals as { request: unknown }).request = async (r: { effect: string; cardAlways?: boolean }) => { seen.push(r); return { allowed: false, by: "card" }; };
    await say(w, id, call(remove, { paths: [join(w.project, "a.txt")], for_good: true }));
    expect(seen.map((r) => [r.effect, r.cardAlways])).toEqual([["delete", true]]);
    expect(existsSync(join(w.project, "a.txt"))).toBe(true);
  }, 60_000);

  test("a folder added from a paired phone is read by the chat; removed from the phone, it isn't any more", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    put(join(w.project, "a.txt"), "first a.txt");
    const { id } = await start(w, "hello");
    const doors = sessionsMethods({
      home: w.mossHome, computer: "Studio", host: w.host, clock: w.clock, localDevice: "studio0000000000000", bots: undefined as never, phoneMay: (device: string) => device === "phone00000000000000",
      setAgentFolder: (session: string, folder: string, on: boolean) => w.manager.setFolder(session, folder, on),
    } as unknown as Parameters<typeof sessionsMethods>[0]);
    const press = async (spec: { name: string }) => { await doors[spec.name]!({ id, folder: "home/Studio/project1" }, { caller: { kind: "user", client: "ios", device: "phone00000000000000" } }); };
    await press(SESSIONS_METHODS.sessionAddFolder);
    await say(w, id, call("Read", { file_path: join(w.project, "a.txt") }));
    expect(back(api)).toContain("first a.txt");
    await press(SESSIONS_METHODS.sessionRemoveFolder);
    await say(w, id, call("Read", { file_path: join(w.project, "a.txt") }));
    expect(back(api)).toContain("outside this chat's folder");
  }, 60_000);

  commandTest("a command reads a folder the person added, and changes nothing there", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "ask";
    put(join(w.project, "a.txt"), "first a.txt");
    const { id, folder } = await start(w, "hello");
    await w.manager.setFolder(id, "home/Studio/project1", true);
    await say(w, id, call("Bash", { command: `cp '${join(w.project, "a.txt")}' copy.txt; echo x > '${join(w.project, "new.txt")}'; rm '${join(w.project, "a.txt")}'; true` }));
    expect(readFileSync(join(folder, "copy.txt"), "utf8")).toBe("first a.txt");
    expect([existsSync(join(w.project, "new.txt")), existsSync(join(w.project, "a.txt"))]).toEqual([false, true]);
  }, 60_000);

  commandTest("a command runs in its folder with no card at ask; it reads no other file of the person's, and a program installed in their home runs", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "ask";
    put(join(w.userHome, "Documents", "letter.txt"), "dear-aunt");
    const tool = put(join(w.userHome, ".cargo", "bin", "greet"), "#!/bin/sh\necho greetings\n");
    Bun.spawnSync(["/bin/chmod", "+x", tool]);
    const { id, folder } = await start(w, "hello");
    await say(w, id, call("Bash", { command: `echo made > made.txt; cat made.txt; pwd; '${tool}'; cat '${join(w.userHome, "Documents", "letter.txt")}'` }));
    // (What the command answered, when it didn't run.)
    expect(back(api)).toContain("greetings");
    expect(readFileSync(join(folder, "made.txt"), "utf8")).toBe("made\n");
    expect([back(api).includes("greetings"), back(api).includes(folder), back(api).includes("dear-aunt")]).toEqual([true, true, false]);
    expect(w.approvals.cards()).toEqual([]);
  }, 60_000);

  commandTest("a command's TMPDIR is the very folder MOSS names for its session, and it can write there", async () => {
    const api = anthropic();
    const w = make(spawn, api.url);
    w.level = "ask";
    const { id, folder } = await start(w, "hello");
    await say(w, id, call("Bash", { command: `echo kept > "$TMPDIR/kept.txt"; cat "$TMPDIR/kept.txt"; echo "at=$TMPDIR=" > where.txt` }));
    const said = /at=(.*)=/.exec(readFileSync(join(folder, "where.txt"), "utf8"))![1]!;
    expect(said).toBe(runtimeSessionTemp({ cwd: folder, sessionId: w.manager.movable(id)!.agentSession!, brand: CORE_BRAND })!);
    expect(readFileSync(join(said, "kept.txt"), "utf8")).toBe("kept\n");
  }, 60_000);
});

describe("starting a chat", () => {
  test("it is with MOSS's own agent, on this environment, with no folder named", async () => {
    const w = world = new World({ otherComputers: { Laptop: "/Users/x" } });
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "l".repeat(32) });
    const why = (params: object) => methods["agent.start"]!({ backend: MOSS_CODE_ID, computer: "Studio", chat: true, prompt: "hi", ...params }, { caller: { kind: "user", client: "app" } as Caller }).then(() => "", (e: Error) => e.message);
    expect(await why({ backend: "fake" })).toBe("Chats are with MOSS's own agent.");
    expect(await why({ root: "home/Studio/project1" })).toBe("A chat has a folder of its own.");
    expect(await why({ computer: "Laptop" })).toBe("A chat runs on the environment it is started on.");
    expect(await why({ chat: undefined })).toBe("Choose a folder for the session.");
    // A private one (`SessionView.private`): in MOSS Code's window, here, as a chat.
    const refusal = "A private chat is started in MOSS Code's own window, on this environment.";
    expect([await why({ private: true, chat: undefined }), await why({ private: true, computer: "Laptop" })]).toEqual([refusal, refusal]);
    const fromTerminal = await methods["agent.start"]!({ backend: MOSS_CODE_ID, computer: "Studio", chat: true, private: true, prompt: "hi" }, { caller: { kind: "user", client: "cli" } as Caller }).then(() => "", (e: Error) => e.message);
    expect(fromTerminal).toBe(refusal);
    // One that didn't start leaves no folder.
    expect(await why({})).not.toBe("");
    expect([...new Bun.Glob("*").scanSync({ cwd: join(w.userHome, ".moss-chats"), onlyFiles: false })]).toEqual([]);
  });

  test("its tools leave out plan mode, and on Windows the commands", () => {
    expect([chatTools("macos").includes("Bash"), chatTools("macos").includes("EnterPlanMode")]).toEqual([true, false]);
    expect(chatTools("windows").filter((t) => /Bash|PowerShell|Monitor|Task(Output|Stop)/.test(t))).toEqual([]);
  });

  test("a file tool stays in the chat's folder, and a change elsewhere isn't free of a card", () => {
    const w = world = new World({});
    const folder = join(w.userHome, ".moss-chats", "c1");
    mkdirSync(folder, { recursive: true });
    const refused = (tool_name: string, tool_input: object) => chatFileRefusal({ tool_name, tool_input }, [folder], folder) !== undefined;
    expect([refused("Read", { file_path: join(folder, "a.txt") }), refused("Grep", { pattern: "x" }), refused("Glob", { pattern: "src/**" }), refused("WebFetch", { url: "https://example.com" })]).toEqual([false, false, false, false]);
    expect([refused("Read", { file_path: join(w.project, "a.txt") }), refused("Glob", { pattern: "../**" }), refused("Edit", { file_path: "~/a.txt" })]).toEqual([true, true, true]);
    expect([freeInChat("execute", [], folder), freeInChat("edit", [join(folder, "a.txt")], folder), freeInChat("edit", [join(w.project, "a.txt")], folder), freeInChat("other", [], folder)]).toEqual([true, true, false, false]);
  });

  test("send_file shows a file of the chat's folder, and none from elsewhere", async () => {
    const w = world = new World({});
    const folder = join(w.userHome, ".moss-chats", "c1");
    put(join(folder, "plan.md"), "a plan");
    const other = put(join(w.project, "a.txt"), "x");
    const shown: string[] = [];
    const tool = chatSendFile({
      folder, record: (files) => { shown.push(...files.map((f) => f.name)); return true; },
      checks: { locateTree: () => undefined, treePathOf: (p) => `home/Studio/${p.slice(w.userHome.length + 1)}`, refusal: () => undefined } as Parameters<typeof chatSendFile>[0]["checks"],
    });
    const { text } = await tool.run({ files: ["plan.md", other] }, {} as never) as { text: string };
    expect([shown, text.includes("outside this chat's folder")]).toEqual([["plan.md"], true]);
  });

  test("on Linux its commands see the person's places as empty but for its folder", () => {
    expect(chatReads("linux", "/home/me", ["/home/me/.moss-chats/c1", "/tmp/moss-1/c1", "/usr/local/x"])).toEqual({
      denyRead: ["/home", "/root", "/mnt", "/media", "/run/media", "/tmp", "/var/tmp"], allowRead: ["/home/me/.moss-chats/c1", "/tmp/moss-1/c1"],
    });
  });
});
