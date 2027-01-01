// OpenSky's question whether a session may use an app, over the real `PluginMcp` and a server that asks as OpenSky does
// (`opensky/access`): who is told that this side answers, whose question is answered, and that `js` runs without a card of its
// own only where the server confirmed that it asks app by app.
import { showsPages } from "../../src/mcp-apps/resource";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller, Level } from "@waifucave/moss-protocol";
import { ACCESS_META, ACCESS_VERSION, AccessQuestion, AppAccess, phoneAccessLine } from "../../src/approvals/app-access";
import { botApprovalCheck } from "../../src/approvals/bot-check";
import { withCardWaits } from "../../src/approvals/card-waits";
import { MossApprovalBroker } from "../../src/approvals/broker";
import type { BotSessionContext } from "../../src/bots/service";
import { Listeners } from "../../src/contracts/common";
import { FakeClock } from "../../src/contracts/fakes/clock";
import type { McpChannel } from "../../src/contracts/plugin-host";
import type { Contribution, PluginRecord, RegistryChange } from "../../src/contracts/plugin-registry";
import { KeptListings } from "../../src/runtime-sdk/turn-loop/kept-listings";
import { OWN_WINDOW_LINE, PluginMcp, withOwnWindow, withRefusals } from "../../src/runtime-sdk/turn-loop/plugin-mcp";
import { attachedPhoneName, AttachmentBook } from "../../src/tree/computer-tools";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const caller = (session: string, bot = session === "s_beta" ? "beta" : "alpha"): Caller => ({ kind: "session", sessionId: session, sessionKind: "bot", bot }) as unknown as Caller;

/** A server that says it asks (or not), and before it answers a `js` call asks whether the session in the call's input, or the
 *  call's own, may use TextEdit. Its own request ids start at 0 and so meet this side's. */
function skyLike(o: { confirms: boolean; modules?: boolean; locked?: boolean; apart?: boolean }) {
  const hellos: unknown[] = [], cancelled: unknown[] = [];
  /** Calls that ask when the test says so (`later`). */
  const later: (() => void)[] = [];
  /** Says something of its own accord, on the channel opened last. */
  let say: (m: Record<string, unknown>) => void = () => {};
  /** Its process ends: the next thing asked of it starts another. */
  let end = () => {};
  const open = async (): Promise<McpChannel> => {
    let closed = false;
    end = () => { closed = true; };
    const out = new Listeners<Record<string, unknown>>();
    // (`apart`: its words come as another process's do, on a pipe read since it was opened, not as part of the call that asked.)
    const pipe: Record<string, unknown>[] = [];
    if (o.apart === true) (setInterval(() => { for (const m of pipe.splice(0)) out.emit(m); }, 2) as { unref?: () => void }).unref?.();
    const reply = (m: Record<string, unknown>) => { if (o.apart === true) pipe.push(m); else queueMicrotask(() => out.emit(m)); };
    say = reply;
    let next = 0;
    const waiting = new Map<number, (m: Record<string, unknown>) => void>();
    return {
      send(m: Record<string, unknown>) {
        const p = m.params as Record<string, any> | undefined;
        if (m.method === "initialize") {
          hellos.push(p!.capabilities);
          reply({ jsonrpc: "2.0", id: m.id, result: { capabilities: { tools: {}, ...(o.confirms ? { experimental: { [ACCESS_META]: { version: ACCESS_VERSION, modules: o.modules ?? true, ...(o.locked === undefined ? {} : { locked: o.locked }) } } } : {}) }, serverInfo: { name: "opensky", version: "1" } } });
        } else if (m.method === "tools/list") reply({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "js", description: "Runs a script.", inputSchema: { type: "object", properties: {} } }] } });
        else if (m.method === "opensky/question") reply({ jsonrpc: "2.0", id: m.id, result: { heard: m.method, button: p!.button } });
        else if (m.method === "notifications/cancelled") cancelled.push(p!.requestId);
        else if (m.method === "tools/call") {
          // (A script that goes on until it is stopped.)
          if (p!.arguments.goesOn === true) return;
          if (p!.arguments.quick === true) return reply({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "quick" }] } });
          const id = next++;
          waiting.set(id, (a) => reply({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `told ${(a.result as { action: string }).action}` }] } }));
          const session = p!.arguments.as ?? p!._meta?.["moss/session"] ?? null;
          const ask = () => reply({ jsonrpc: "2.0", id, method: "elicitation/create", params: { mode: "form", message: "Allow?", _meta: { [ACCESS_META]: { version: 1, kind: "app", id: "com.apple.TextEdit", name: "TextEdit", system: "mac", action: "click", session } } } });
          if (p!.arguments.later === true) later.push(ask); else ask();
        } else if (m.method === undefined && waiting.has(m.id as number)) { waiting.get(m.id as number)!(m); waiting.delete(m.id as number); }
      },
      onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn),
      close() {},
      get closed() { return closed; },
    } as unknown as McpChannel;
  };
  return { open, hellos, cancelled, later, say: (m: Record<string, unknown>) => say(m), end: () => end() };
}

const PHONES = [{ device: "p".repeat(32), name: "Sam-s-iPhone" }];

async function world(o: { confirms: boolean; modules?: boolean; locked?: boolean; apart?: boolean; waits?: boolean; source?: "bundled" | "user"; /** The home its last answers are kept in, over starts. */ home?: string; before?: (session: string, input: unknown) => string | undefined } = { confirms: true }) {
  const folder = mkdtempSync(join(tmpdir(), "moss-sky-"));
  temps.push(folder);
  const plugin = o.source === "user" ? "acme/opensky" : "moss/opensky";
  const entry = { point: "mcpServers", pluginId: plugin, ref: "mcpServers/opensky", entryId: "opensky", value: { type: "stdio", name: "opensky", command: o.home === undefined ? "x" : "${plugin}/bin/opensky", tools: { "*": "preload" } }, state: "active" } as unknown as Contribution;
  const registry = {
    entries: (point: string) => (point === "mcpServers" ? [entry] : []),
    get: (id: string) => ({ id, source: o.source ?? "bundled", folder, enabled: true, state: "running", treeHash: "t", okHash: "t" }) as unknown as PluginRecord,
    list: () => [] as PluginRecord[], points: () => [], watch: () => () => {},
  } as { watch(fn: (c: RegistryChange) => void): () => void } & Record<string, unknown>;
  const sky = skyLike(o);
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "ask" });
  const book = new AttachmentBook();
  const access = new AppAccess({ store: { load: () => [], save: () => {} }, broker: () => broker, computer: () => "Studio", now: () => 1 });
  const noticed: unknown[] = [], over: string[] = [], asks: ((method: string, params: Record<string, unknown>) => Promise<unknown>)[] = [];
  const kept = o.home === undefined ? undefined : KeptListings.open({ home: o.home, macKey: new Uint8Array(32).fill(7) });
  const mcp = new PluginMcp({
    ...(o.home === undefined ? {} : { kept: async () => kept }),
    registry: registry as never, host: { openMcp: async () => { throw new Error("no host server here"); } } as never, stdio: { openMcp: sky.open } as never, self: () => "Studio", computers: () => ["Studio"],
    appAccess: {
      meta: ACCESS_META, version: ACCESS_VERSION, takes: { blocked: true }, notice: (said) => noticed.push(said), over: (c) => over.push(c.session), before: async (c) => o.before?.(c.session, c.input),
      answer: async (q, c) => {
        const as = c.as as { bot?: string };
        asks.push(c.request);
        const phone = attachedPhoneName(book, PHONES, c.session);
        if (phone !== undefined) return { refused: phoneAccessLine(phone) };
        return access.ask(AccessQuestion.parse(q), { session: c.session, ...(as.bot === undefined ? {} : { bot: as.bot }), waits: o.waits === true });
      },
    },
  });
  await mcp.refresh();
  const server = mcp.servers("bot")[0]!.server;
  const js = async (session: string, input: Record<string, unknown> = {}) => {
    const r = await mcp.call({ server, tool: "js", input, as: caller(session), session });
    return r.content.map((c) => (c as { text: string }).text).join("\n");
  };
  return { mcp, sky, broker, access, server, js, book, noticed, over, asks };
}

/** What every server is told as its tools are listed: that a page of its could be shown (`mcp-apps/resource.ts`). */
const PAGES = { extensions: showsPages() };

describe("the question over MCP", () => {
  test("while the person has its card, the call that asked is told so: a script's clock stands still, and goes on once they answered", async () => {
    const w = await world({ confirms: true, apart: true, waits: true });
    const heard: [string, boolean][] = [];
    const { mcpServers } = withCardWaits({ mcpServers: { sky: { type: "sdk", name: "sky", instance: { listTools: () => [], callTool: () => w.js("s_alpha") } } } } as never, () => "exec_1__n1", (id, open) => { heard.push([id, open]); }) as unknown as { mcpServers: { sky: { instance: { callTool(): Promise<string> } } } };
    const running = mcpServers.sky.instance.callTool();
    for (let i = 0; i < 200 && heard.length === 0; i++) await Bun.sleep(5);
    expect(heard).toEqual([["exec_1__n1", true]]);
    const card = w.broker.cards()[0]!;
    expect(await w.broker.answer(card.id, { optionId: "always", hash: card.hash, proof: { via: "sealed-frame", frame: w.broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" })).toBe("accepted");
    expect(await running).toContain("told accept");
    expect(heard).toEqual([["exec_1__n1", true], ["exec_1__n1", false]]);
  });

  test("two calls of one session at once: a card is for the one that still runs, whichever began last, and for both when it can't be told", async () => {
    const w = await world({ confirms: true, apart: true, waits: true });
    const heard: [string, boolean][] = [];
    const { mcpServers } = withCardWaits({ mcpServers: { sky: { type: "sdk", name: "sky", instance: { listTools: () => [], callTool: (_tool: string, args: Record<string, unknown>) => w.js(args.of as string, args) } } } } as never, (extra) => extra?._meta?.id as string, (id, open) => { heard.push([id, open]); }) as unknown as { mcpServers: { sky: { instance: { callTool(tool: string, args: Record<string, unknown>, extra: unknown): Promise<string> } } } };
    const call = (id: string, args: Record<string, unknown>) => mcpServers.sky.instance.callTool("js", args, { _meta: { id } });
    const answered = async () => {
      for (let i = 0; i < 200 && w.broker.cards().length === 0; i++) await Bun.sleep(5);
      const card = w.broker.cards()[0]!;
      await w.broker.answer(card.id, { optionId: "once", hash: card.hash, proof: { via: "sealed-frame", frame: w.broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" });
    };
    /** Once `n` calls run that ask later, the one that began as `which` asks. */
    const asks = async (n: number, which: number) => { for (let i = 0; i < 200 && w.sky.later.length < n; i++) await Bun.sleep(5); w.sky.later[which]!(); };
    const first = call("first", { of: "s_alpha", later: true });
    expect(await call("second", { of: "s_alpha", quick: true })).toBe("quick");
    await asks(1, 0);
    await answered();
    expect(await first).toContain("told");
    expect(heard).toEqual([["first", true], ["first", false]]);
    heard.length = 0;
    // (Another session: what the first was allowed holds until its turn ends.)
    const third = call("third", { of: "s_beta", later: true });
    void call("fourth", { of: "s_beta", later: true }).catch(() => {});
    await asks(3, 1);
    await answered();
    expect(await third).toContain("told");
    expect(heard.sort()).toEqual([["fourth", false], ["fourth", true], ["third", false], ["third", true]]);
  });

  test("a server of the build's own is told that this side answers; its question reaches the store with the calling session", async () => {
    const w = await world();
    expect(w.sky.hellos).toEqual([{ ...PAGES, experimental: { [ACCESS_META]: { version: 1, blocked: true } } }]);
    expect(await w.js("s_alpha")).toBe("told cancel");
    expect(w.broker.cards().map((c) => [c.session, c.bot, c.access])).toEqual([["s_alpha", "alpha", "app"]]);
  });

  test("this side is asked before a call goes there: its sentence is then the whole result, and the server hears nothing", async () => {
    const seen: unknown[] = [];
    const w = await world({ confirms: true, before: (session, input) => { seen.push([session, input]); return session === "s_beta" ? "Studio is locked." : undefined; } });
    expect([await w.js("s_alpha", { code: "1" }), await w.js("s_beta", { code: "2" })]).toEqual(["told cancel", "Studio is locked."]);
    expect(seen).toEqual([["s_alpha", { code: "1" }], ["s_beta", { code: "2" }]]);
    expect([w.broker.cards().length, w.over.sort()]).toEqual([1, ["s_alpha", "s_beta"]]);
  });

  test("what a session runs there is ended from here: its call answers why, the server is told to stop, and another session's call goes on", async () => {
    const w = await world();
    const mine = w.js("s_alpha", { goesOn: true }), other = w.js("s_beta", { goesOn: true });
    await Bun.sleep(5);
    w.mcp.endOnScreen("s_alpha", "The person took over the screen.");
    expect(await mine).toBe("The person took over the screen.");
    expect([w.sky.cancelled.length, w.over]).toEqual([1, ["s_alpha"]]);
    expect(await Promise.race([other, Bun.sleep(20).then(() => "goes on")])).toBe("goes on");
    w.mcp.endOnScreen("s_beta", "Ended.");
    expect(await other).toBe("Ended.");
    expect(await w.js("s_alpha")).toBe("told cancel");
  });

  test("the end of a session's last call there is told, and nothing of a server that doesn't ask", async () => {
    const w = await world();
    await Promise.all([w.js("s_alpha"), w.js("s_alpha"), w.js("s_beta")]);
    expect(w.over.sort()).toEqual(["s_alpha", "s_beta"]);
    const silent = await world({ confirms: false });
    await silent.js("s_alpha");
    expect(silent.over).toEqual([]);
  });

  test("a word of its own accord under that name is heard; any other notification is left alone", async () => {
    const w = await world();
    const about = { version: 1, id: "com.google.Chrome", name: "Google Chrome", session: "s_alpha" };
    w.sky.say({ jsonrpc: "2.0", method: "notifications/opensky/free", params: { _meta: { [ACCESS_META]: about } } });
    w.sky.say({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } });
    await Bun.sleep(5);
    expect(w.noticed).toEqual([about]);
  });

  test("several calls at once each get their own answer, whatever numbers the server gives its questions", async () => {
    const w = await world();
    await w.js("s_alpha");
    const card = w.broker.cards()[0]!;
    await w.broker.answer(card.id, { optionId: "session", hash: card.hash, proof: { via: "sealed-frame", frame: w.broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" });
    expect(await Promise.all([w.js("s_alpha"), w.js("s_beta"), w.js("s_alpha")])).toEqual(["told accept", "told cancel", "told accept"]);
  });

  test("a question can be answered later too: the same server is asked for something once the call is over", async () => {
    const w = await world({ confirms: true }), asks = w.asks;
    expect(await w.js("s_alpha")).toContain("told cancel");
    expect(await asks[0]!("opensky/question", { button: "Open" })).toEqual({ heard: "opensky/question", button: "Open" });
  });

  test("the server ended meanwhile, and the session with it: what is asked later starts it anew, as the person's answer does once a routine's run is over", async () => {
    const w = await world({ confirms: true });
    await w.js("s_alpha");
    w.mcp.sessionEnded("s_alpha");
    w.sky.end();
    const before = w.sky.hellos.length;
    expect(await w.asks[0]!("opensky/question", { button: "Open" })).toEqual({ heard: "opensky/question", button: "Open" });
    expect(w.sky.hellos.length).toBe(before + 1);
  });

  test("a question for a session with no call running there gets no answer and no card", async () => {
    const w = await world();
    expect(await w.js("s_alpha", { as: "s_other" })).toBe("told cancel");
    expect(w.broker.cards()).toEqual([]);
  });

  test("a plugin that isn't the build's own is not told, and has no say in its own card", async () => {
    const w = await world({ confirms: true, source: "user" });
    expect(w.sky.hellos).toEqual([PAGES]);
    expect(w.mcp.asksPerApp(w.server, "js")).toBeUndefined();
  });
});

describe("resting, listed by what it last said", () => {
  const keptHome = async (first: { confirms: boolean; modules?: boolean; locked?: boolean }): Promise<string> => {
    const home = mkdtempSync(join(tmpdir(), "moss-sky-kept-"));
    temps.push(home);
    const w = await world({ ...first, home });
    for (let i = 0; i < 200 && !existsSync(join(home, "run", "plugins", "kept-listings.json")); i++) await Bun.sleep(10);
    w.mcp.close();
    return home;
  };

  test("the first call of its tool needs no card of its own: that it asks app by app is known without starting it", async () => {
    for (const modules of [true, false]) {
      const w = await world({ confirms: true, modules, home: await keptHome({ confirms: true, modules }) });
      expect([w.mcp.asksPerApp(w.server, "js"), w.sky.hellos]).toEqual([{ modules }, []]);
      expect(await w.js("s_alpha")).toBe("told cancel");
      expect(w.broker.cards().map((c) => c.access)).toEqual(["app"]);
      expect([w.mcp.asksPerApp(w.server, "js"), w.sky.hellos.length]).toEqual([{ modules }, 1]);
      w.mcp.close();
    }
  });

  test("that some of it works while the screen is locked is known from what it says, resting too; one that doesn't say so has none", async () => {
    const w = await world({ confirms: true, locked: true, home: await keptHome({ confirms: true, locked: true }) });
    expect([w.mcp.worksWhileLocked(), w.sky.hellos]).toEqual([true, []]);
    await w.js("s_alpha");
    expect(w.mcp.worksWhileLocked()).toBe(true);
    w.mcp.close();
    expect([(await world({ confirms: true })).mcp.worksWhileLocked(), (await world({ confirms: true, locked: true, source: "user" })).mcp.worksWhileLocked()]).toEqual([false, false]);
  });

  test("one that never said so has its calls asked about, resting or not; one that says otherwise once it runs does nothing", async () => {
    const plain = await world({ confirms: false, home: await keptHome({ confirms: false }) });
    expect([plain.mcp.asksPerApp(plain.server, "js"), plain.sky.hellos]).toEqual([undefined, []]);
    plain.mcp.close();
    for (const now of [{ confirms: false }, { confirms: true, modules: true }]) {
      const w = await world({ ...now, home: await keptHome({ confirms: true, modules: false }) });
      await expect(w.js("s_alpha")).rejects.toThrow("Nothing was done. Call it again: the call itself is asked about now.");
      expect([w.broker.cards(), w.mcp.asksPerApp(w.server, "js")]).toEqual([[], now.confirms ? { modules: true } : undefined]);
      w.mcp.close();
    }
  });
});

describe("attached to a phone", () => {
  const LINE = "Nothing was done: you are attached to Sam-s-iPhone, a phone, whose apps and screen you can't use: to use apps, the screen or the person's own browser, call attach_environment with an environment that can run apps first.";

  test("an app is refused in one plain sentence, with no card and nothing kept; back on an environment the kept answer counts again", async () => {
    const w = await world();
    await w.js("s_alpha");
    const card = w.broker.cards()[0]!;
    await w.broker.answer(card.id, { optionId: "always", hash: card.hash, proof: { via: "sealed-frame", frame: w.broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" });
    expect(await w.js("s_alpha")).toBe("told accept");
    w.book.set("s_alpha", PHONES[0]!.device);
    expect(await w.js("s_alpha")).toBe(`told decline\n${LINE}`);
    expect(w.broker.cards()).toEqual([]);
    expect(w.access.rows().map((r) => [r.id, r.answer])).toEqual([["com.apple.TextEdit", "always"]]);
    // Another session, attached to nothing, is asked as ever.
    expect(await w.js("s_beta")).toBe("told accept");
    w.book.set("s_alpha", "d".repeat(32));
    expect(await w.js("s_alpha")).toBe("told accept");
  });

  test("OpenSky's words for the person's refusal give way to the sentence; anything else in the result stays", () => {
    const sky = (what: string) => `The person does not allow OpenSky to use ${what}. Nothing was done. Go on without it, or tell them; they can change this in settings.`;
    const refusals = new Set([LINE]);
    for (const what of ['"Notes"', '"your own browser"', "the person's mouse and keyboard", 'the person\'s mouse and keyboard in "Notes"']) {
      expect(withRefusals({ content: [{ type: "text", text: `Error: ${sky(what)}\n  at line 2` }], isError: true }, refusals)).toEqual({ content: [{ type: "text", text: `Error: ${LINE}\n  at line 2` }], isError: true });
    }
    // Behind a locked screen, in the words of OpenSky before and since 26 December.
    for (const locked of [
      "The host did not allow this action while the Mac is locked. Nothing was done.",
      "The Mac is locked, and this isn't allowed while it is. Nothing was done. Until it is unlocked you can still look at an app that is allowed then (its window's picture and its menus), press an item in its menus and open it; nothing inside a window can be read, clicked or typed in. For anything else, ask the person to unlock the Mac.",
    ]) expect(withRefusals({ content: [{ type: "text", text: `Error: ${locked}\n  at line 2` }], isError: true }, refusals)).toEqual({ content: [{ type: "text", text: `Error: ${LINE}\n  at line 2` }], isError: true });
    expect(withRefusals({ content: [{ type: "text", text: "done" }] }, refusals).content).toEqual([{ type: "text", text: "done" }, { type: "text", text: LINE }]);
    // No refusal of the engine's: the person's own stays said as theirs.
    expect(withRefusals({ content: [{ type: "text", text: sky('"Notes"') }] }, new Set()).content).toEqual([{ type: "text", text: sky('"Notes"') }]);
  });
});

describe("js without a card of its own", () => {
  const ctx = { botId: "alpha", sessionId: "s_alpha", kind: "bot", computer: "Studio", paths: { scratch: "/tmp" }, caller: caller("s_alpha") } as unknown as BotSessionContext;
  const run = async (w: Awaited<ReturnType<typeof world>>, level: Level, o: { fence?: boolean; setting?: "allow" | "deny" } = {}) => {
    const judged: (Level | undefined)[] = [];
    const cards: string[] = [];
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level });
    broker.watch((e) => { if (e.type === "requested") { cards.push(e.card.kind); broker.withdrawSession("s_alpha"); } });
    const check = botApprovalCheck(broker, {
      localComputer: "Studio", levelOf: () => level,
      askedPerApp: (_c, tool, _input, at) => {
        const asks = w.mcp.asksPerApp(w.server, tool.split("__").at(-1)!);
        if (asks === undefined || (asks.modules && o.fence === false)) return false;
        judged.push(at);
        return true;
      },
      toolSetting: () => (o.setting === undefined ? undefined : o.setting === "allow" ? { setting: "allow" } : { setting: "deny", message: "js is set to always block in Settings." }),
    });
    const r = await check(ctx, () => "user")(`mcp__${w.server}__js`, { code: "1" }, { signal: new AbortController().signal, toolUseID: "t1" } as never);
    return { behavior: r!.behavior, cards: cards.length, judged };
  };

  test("it runs at every level once the server confirmed that it asks, and the level it was judged at goes with it", async () => {
    const w = await world();
    for (const level of ["read-only", "ask", "ask-risky", "accept-edits", "automatic"] as const) {
      expect([level, await run(w, level)]).toEqual([level, { behavior: "allow", cards: 0, judged: [level] }]);
    }
  });

  test("a server that didn't confirm keeps js's own card", async () => {
    const w = await world({ confirms: false });
    expect(w.mcp.asksPerApp(w.server, "js")).toBeUndefined();
    expect(await run(w, "ask")).toEqual({ behavior: "deny", cards: 1, judged: [] });
  });

  test("where no fence holds the plugin, only scripts without modules go without the card", async () => {
    expect(await run(await world({ confirms: true, modules: true }), "ask", { fence: false })).toMatchObject({ behavior: "deny", cards: 1 });
    expect(await run(await world({ confirms: true, modules: false }), "ask", { fence: false })).toMatchObject({ behavior: "allow", cards: 0 });
  });

  test("Always block for js still blocks it, and Always allow leaves the questions about apps", async () => {
    const w = await world();
    expect(await run(w, "automatic", { setting: "deny" })).toMatchObject({ behavior: "deny", cards: 0 });
    expect(await run(w, "ask", { setting: "allow" })).toEqual({ behavior: "allow", cards: 0, judged: ["ask"] });
  });
});

test("an act that would have gone to MOSS's own window says once what to do instead; the system's own prompts keep their words", () => {
  const off = (name: string) => `"${name}" is off limits: only the person works there. Nothing was done.`;
  const said = (text: string) => (withOwnWindow({ content: [{ type: "text", text }], isError: true }).content[0] as { text: string }).text;
  expect(said(`Error: ${off("MOSS Code")}\n  at line 2`)).toBe(`Error: ${off("MOSS Code")} ${OWN_WINDOW_LINE}\n  at line 2`);
  expect(said(`${off("moss-code")} ${off("MOSS")}`)).toBe(`${off("moss-code")} ${OWN_WINDOW_LINE} ${off("MOSS")}`);
  expect(said(off("SecurityAgent"))).toBe(off("SecurityAgent"));
});
