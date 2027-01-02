// The question whether a bot may use an app, from the REAL OpenSky at this plugin's pin to MOSS's answers and back: the runtime's
// server behind the real `PluginMcp`, its question on the real broker's card, and each answer's effect on the next script. The
// apps are OpenSky's in-memory ones (`--backend memory`), so nothing on this machine is looked at or touched. It needs the runtime
// (scripts/fetch-runtime.ts, or `--from <checkout>`); CI fetches it, so there a missing one is a failing row (server.test.ts).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNTIME_DIR } from "../scripts/fetch-runtime";
import { QUESTION_REQUEST, QUESTIONS_META, QuestionAsked } from "../../../../../packages/core/src/approvals/system-question";
import { ACCESS_META, ACCESS_VERSION, AccessQuestion, AppAccess } from "../../../../../packages/core/src/approvals/app-access";
import { ASIDE_TAKES } from "../../../../../packages/core/src/approvals/screen-use";
import { BROWSER_CHOICE_TAKES, BlockedQuestion, BrowserChoice, BusyQuestion, FreeNotice, type ScreenAccess } from "../../../../../packages/core/src/approvals/browser-choice";
import { MossApprovalBroker } from "../../../../../packages/core/src/approvals/broker";
import { LOOK_TAKES } from "../../../../../packages/core/src/screen/bot-screen";
import { Listeners } from "../../../../../packages/core/src/contracts/common";
import { FakeClock } from "../../../../../packages/core/src/contracts/fakes/clock";
import type { McpChannel } from "../../../../../packages/core/src/contracts/plugin-host";
import { PluginMcp } from "../../../../../packages/core/src/runtime-sdk/turn-loop/plugin-mcp";

setDefaultTimeout(60_000);
const present = existsSync(join(RUNTIME_DIR, "src", "cli.mjs"));
if (!present) console.log("SKIPPED: runtime not fetched (run scripts/fetch-runtime.ts, or with --from <an OpenSky checkout>)");
const row = present ? test : test.skip;
const children: ChildProcessWithoutNullStreams[] = [];
const temp = mkdtempSync(join(tmpdir(), "opensky-access-"));
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
  rmSync(temp, { recursive: true, force: true });
});

function openServer(env: Record<string, string>, backend: string): McpChannel {
  const child = spawn(process.execPath, [join(RUNTIME_DIR, "src", "cli.mjs"), "repl", "--host", "moss", "--backend", backend], {
    cwd: temp, env: { PATH: process.env.PATH ?? "", HOME: temp, TMPDIR: temp, OPENSKY_HOST: "moss", ...env }, stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  child.stderr.resume();
  const out = new Listeners<Record<string, unknown>>();
  let closed = false, buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d: string) => {
    buf += d;
    for (let i: number; (i = buf.indexOf("\n")) >= 0;) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim() !== "") out.emit(JSON.parse(line) as Record<string, unknown>);
    }
  });
  child.on("exit", () => { closed = true; });
  return {
    send(m: Record<string, unknown>) { child.stdin.write(`${JSON.stringify(m)}\n`); },
    onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn),
    close() { closed = true; child.kill("SIGKILL"); },
    get closed() { return closed; },
  } as unknown as McpChannel;
}

async function world(env: Record<string, string> = {}, backend = "memory") {
  const entry = { point: "mcpServers", pluginId: "moss/opensky", ref: "mcpServers/opensky", entryId: "opensky", value: { type: "stdio", name: "opensky", command: "x", tools: { "*": "preload" } }, state: "active" };
  const registry = {
    entries: (point: string) => (point === "mcpServers" ? [entry] : []), get: (id: string) => ({ id, source: "bundled", folder: temp, enabled: true, state: "running" }),
    list: () => [], points: () => [], watch: () => () => {},
  };
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic" });
  broker.setBotNames(() => "Alpha");
  const told: string[] = [];
  const access = new AppAccess({ store: { load: () => [], save: () => {} }, broker: () => broker, computer: () => "Studio", now: () => 1, agentWaitMs: 5_000, tell: (_s, text) => told.push(text) });
  const mac = { access: "missing" as ScreenAccess, guides: 0, closed: (_open: boolean) => {} };
  const choice = new BrowserChoice({
    broker: () => broker, computer: () => "Studio", readOnly: (s) => access.readOnly(s), tell: (_s, text) => told.push(text), agentWaitMs: 5_000,
    screen: () => ({ access: async () => mac.access, guide: async () => { mac.guides++; }, watch: (fn) => { mac.closed = fn; return () => {}; } }),
  });
  const mcp = new PluginMcp({
    registry: registry as never, host: {} as never, stdio: { openMcp: async () => openServer(env, backend) } as never, self: () => "Studio", computers: () => ["Studio"],
    appAccess: {
      meta: ACCESS_META, version: ACCESS_VERSION, takes: BROWSER_CHOICE_TAKES,
      notice: (said) => choice.free(FreeNotice.parse(said)),
      answer: async (q, c) => BlockedQuestion.safeParse(q).success ? choice.blocked(BlockedQuestion.parse(q), { session: c.session, bot: "alpha", waits: c.session === "s_code" })
        : BusyQuestion.safeParse(q).success ? choice.busy(BusyQuestion.parse(q), { session: c.session, bot: "alpha", waits: false }, true) : access.ask(AccessQuestion.parse(q), { session: c.session, bot: "alpha", waits: c.session === "s_code" }),
    },
  });
  await mcp.refresh();
  const server = mcp.servers("bot")[0]!.server;
  const js = async (code: string, session = "b_alpha") => {
    const r = await mcp.call({ server, tool: "js", input: { code }, as: { kind: "session", sessionId: session, sessionKind: "bot", bot: "alpha" } as never, session });
    return { error: r.isError === true, text: (r.content as { text?: string }[]).map((c) => c.text ?? "").join("\n") };
  };
  const answer = async (option: string) => {
    const c = broker.cards()[0]!;
    expect(await broker.answer(c.id, { optionId: option, hash: c.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(c.id)!, input: "click", at: 1 } }, { role: "app" })).toBe("accepted");
    await Bun.sleep(0);
  };
  return { mcp, server, broker, access, choice, mac, told, js, answer, title: () => (broker.cards()[0]?.fields.title as { text: string } | undefined)?.text };
}

describe("OpenSky's question, through MOSS", () => {
  row("a bot's first use of an app raises one card and does nothing; after Allow once the next script works, and Refuse ends it", async () => {
    const w = await world();
    expect(w.mcp.asksPerApp(w.server, "js")).toEqual({ modules: true });
    const first = await w.js("const app = await cua.getApp('Notes')");
    expect(first.error).toBe(true);
    expect(first.text).toContain("has not answered yet");
    expect(w.title()).toBe("Allow Alpha to use Notes?");
    await w.js("await cua.getApp('Notes')");
    expect(w.broker.cards()).toHaveLength(1);
    await w.answer("once");
    expect(w.told).toHaveLength(1);
    const again = await w.js("const app = await cua.getApp('Notes');\nawait app.click(2);\nnodeRepl.write('acted')");
    expect([again.error, again.text.includes("acted")]).toEqual([false, true]);
    expect(w.broker.cards()).toHaveLength(0);
    w.access.setRow(w.access.settingRows().find((r) => r.name === "Notes")!.row, "refuse");
    const refused = await w.js("await cua.getApp('Notes')");
    expect(refused.text).toContain("does not allow");
    expect(w.broker.cards()).toHaveLength(0);
  });

  row("a coding agent's script waits for the answer and goes on with it", async () => {
    const w = await world();
    const running = w.js("const app = await cua.getApp('Notes'); nodeRepl.write('opened')", "s_code");
    for (let i = 0; i < 200 && w.broker.cards().length === 0; i++) await Bun.sleep(10);
    await w.answer("session");
    expect((await running).text).toContain("opened");
    expect(w.told).toEqual([]);
  });

  row("\"use my Chrome\": the tool's own words lead to it as an app, one card, and the direct connection isn't spoken of", async () => {
    const w = await world();
    const said = JSON.stringify(w.mcp.servers("bot"));
    expect(said).toContain('cua.getApp(\\"Google Chrome\\")');
    const looked = await w.js("await cua.browsers.get('extension')");
    expect(looked.text).toContain('open it with cua.getApp("Google Chrome")');
    expect(looked.text).toContain("give them no steps");
    for (const text of [said.replace(/mcp__opensky__\w+|"(server|plugin|name|exposed)":"[^"]*"/g, ""), looked.text]) expect(text).not.toMatch(/browser-host|native messaging|popup|terminal command/i);
  });

  row("a Mac where MOSS Screen isn't running: the browser's one card is about macOS's permissions, or has MOSS's browser where it can't run; the agent is told not to go on trying", async () => {
    // Nothing listens at this socket, and OpenSky starts no helper of its own in MOSS.
    const env = { OPENSKY_HELPER_SOCKET: join(temp, "nobody.sock"), OPENSKY_HELPER_NAME: "MOSS Screen" };
    const chrome = "await cua.getApp('Google Chrome')";
    const w = await world(env, "macos");
    const first = await w.js(chrome);
    expect([w.title(), w.broker.cards().length]).toEqual(["Allow MOSS to use Google Chrome?", 1]);
    expect([first.error, first.text]).toEqual([true, expect.stringContaining("wait for their choice")]);
    await w.answer("setup");
    expect(w.mac.guides).toBe(1);
    w.mac.access = "given";
    w.mac.closed(false);
    for (let i = 0; i < 200 && w.told.length === 0; i++) await Bun.sleep(10);
    expect(w.told).toEqual(["Google Chrome can be used now. Go on with what you needed it for."]);

    const none = await world(env, "macos");
    none.mac.access = "none";
    await none.js(chrome);
    expect([none.title(), none.broker.cards().length]).toEqual(["Use MOSS's browser instead?", 1]);
    await none.answer("no");
    const again = await none.js(chrome);
    expect(none.broker.cards()).toHaveLength(0);
    expect(again.text).toContain("trying further changes nothing");
    // An app that is no browser has no card here: the permission window is MOSS Screen's, and the words are the same.
    expect((await none.js("await cua.getApp('Notes')")).text).toContain("trying further changes nothing");
    expect(none.broker.cards()).toHaveLength(0);
  });

  row("what OpenSky says of a question of macOS is what MOSS reads, and OpenSky takes both of MOSS's answers", async () => {
    const access = await import(join(RUNTIME_DIR, "src", "access.mjs")) as Record<string, any>;
    expect([access.QUESTION_REQUEST, access.QUESTIONS_META]).toEqual([QUESTION_REQUEST, QUESTIONS_META]);
    expect(access.hostTakes({ experimental: { [ACCESS_META]: { version: ACCESS_VERSION, question: true } } })).toMatchObject({ question: true });
    const question = { id: 33, pid: 41, program: "com.apple.coreservices.uiagent", words: "“claude” is an app downloaded from the Internet.", buttons: ["Cancel", "Open"] };
    const sent = access.accessElicitation(access.accessRequest({ kind: "question", id: "system-question", name: "a question of the system", system: "mac", action: "answer_question", session: "b_alpha", question, wants: "Open", why: "I need it." }))._meta[ACCESS_META];
    expect(QuestionAsked.parse(sent)).toMatchObject({ session: "b_alpha", question, wants: "Open", why: "I need it." });
    expect(access.questionAnswer({ result: { action: "accept", content: { press: true } } })).toMatchObject({ press: true });
    expect(access.questionAnswer({ result: { action: "accept", content: { say: "The person has a card." } } })).toMatchObject({ say: "The person has a card." });
  });

  row("what OpenSky says of a browser that can't be used, and of a person at it, is what MOSS reads", async () => {
    const { ACCESS_META: theirs, FREE_NOTICE, accessElicitation, accessRequest, hostTakes } = await import(join(RUNTIME_DIR, "src", "access.mjs")) as Record<string, any>;
    expect(theirs).toBe(ACCESS_META);
    expect(hostTakes({ experimental: { [ACCESS_META]: { version: ACCESS_VERSION, ...BROWSER_CHOICE_TAKES, ...ASIDE_TAKES, ...LOOK_TAKES } } })).toEqual({ blocked: true, busy: true, aside: true, stopped: true, look: true, connect: false, question: false });
    const about = { id: "com.google.Chrome", name: "Google Chrome", system: "mac", action: "", session: "b_alpha" };
    const sent = (o: object) => accessElicitation(accessRequest({ ...about, ...o }))._meta[ACCESS_META];
    for (const why of ["refused", "permissions", "reopen", "unavailable"]) expect(BlockedQuestion.parse(sent({ kind: "blocked", why }))).toMatchObject({ why, session: "b_alpha", name: "Google Chrome" });
    expect(BusyQuestion.parse(sent({ kind: "busy" }))).toMatchObject({ id: "com.google.Chrome" });
    expect(AccessQuestion.parse(sent({ kind: "app", also: ["browser-extension"] })).also).toEqual(["browser-extension"]);
    expect(FREE_NOTICE).toStartWith("notifications/");
  });

  row("read-only: a script may look at an allowed app and is refused an act, with no card", async () => {
    const w = await world();
    w.access.judged("b_alpha", "read-only");
    await w.js("await cua.getApp('Notes')");
    expect(w.broker.cards()).toHaveLength(1);
    await w.answer("always");
    expect((await w.js("const app = await cua.getApp('Notes'); nodeRepl.write('looked')")).text).toContain("looked");
    const act = await w.js("await app.click(2)");
    expect([act.error, w.broker.cards().length]).toEqual([true, 0]);
  });

  row("code that uses no app asks nothing", async () => {
    const w = await world();
    expect((await w.js("nodeRepl.write(String(6 * 7))")).text).toContain("42");
    expect(w.broker.cards()).toHaveLength(0);
  });

  row("on a system with no fence around the plugin the switch is on, and OpenSky says so", async () => {
    const w = await world({ OPENSKY_MODULES: "off", OPENSKY_BROWSER_ONLY: "1" });
    expect(w.mcp.asksPerApp(w.server, "js")).toEqual({ modules: false });
    expect((await w.js("await import('node:fs')")).text).toContain("not allowed in this runtime");
  });
});
