// The marks a plugin's own `host` tool server may put on a tool (`runtime-sdk/turn-loop/plugin-extras.ts`): the outputs folder, what a call cost, the card's
// rows, and the session's pictures handed to it.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Card, type Caller } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../../src/approvals/broker";
import { handedFile, keepOutputFiles, saveFiles, type McpResult } from "../../../src/computers/mcp";
import { placeHeld, putNew } from "../../../src/computers/held-files";
import { MossFence } from "../../../src/fence/fence";
import { clearPluginTemp } from "../../../src/plugin-host/plugin-tmp-clear";
import { toolSpendRow, toolSpends } from "../../../src/usage/counter";
import { botApprovalCheck } from "../../../src/approvals/bot-check";
import { reviewInputOf } from "../../../src/approvals/request-reviewer";
import { sessionSidePaths } from "../../../src/deletion/session-files";
import { UsageLedger } from "../../../src/usage/ledger";
import { fileById, fileIdsIn, withFileIds } from "../../../src/sessions/file-by-id";
import { replyRefusal } from "../../../src/sessions/reply-files-deps";
import { Listeners } from "../../../src/contracts/common";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import type { McpChannel } from "../../../src/contracts/plugin-host";
import type { Contribution, PluginRecord, RegistryChange } from "../../../src/contracts/plugin-registry";
import { inputRefs, priceLine, readSpend, sendsLine, withInputPaths, type ToolSpend } from "../../../src/runtime-sdk/turn-loop/plugin-extras";
import { PluginMcp, type PluginMcpOptions } from "../../../src/runtime-sdk/turn-loop/plugin-mcp";
import { copyInputPictures, lookAtInputPictures, INPUT_PICTURES_BYTES, type InputPicturesDeps } from "../../../src/sessions/input-pictures";
import { hostOs } from "../../../src/tree/names";

const temps: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "moss-extras-")); temps.push(d); return d; };
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const SESSION = { kind: "session", sessionId: "s1", sessionKind: "coding" } as Caller;

type Msg = Record<string, unknown>;
/** One plugin's tool server: `Draw`, with every mark, answered by `answer`. */
function server(type: "host" | "stdio", answer: (call: { name: string; args: Msg; meta: Msg; id: unknown; say(m: Msg): void; spend(s: Msg): Promise<Msg> }) => Msg | undefined | Promise<Msg | undefined>, marks: Msg = {}) {
  const cancelled = new Listeners<unknown>();
  const tmp = temp(), out = temp();
  const calls: { name: string; args: Msg; meta: Msg }[] = [];
  const open = async (): Promise<McpChannel> => {
    const heard = new Listeners<Msg>();
    let closed = false;
    const written = new Map<string, (m: Msg) => void>();
    const say = (m: Msg) => queueMicrotask(() => { if (!closed) heard.emit({ jsonrpc: "2.0", ...m }); });
    return {
      send(m: Msg) {
        if (m.method === "server/discover") say({ id: m.id, error: { code: -32601, message: "Method not found" } });
        else if (m.method === "initialize") say({ id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "p", version: "1" } } });
        else if (m.method === "tools/list") say({ id: m.id, result: { tools: [{ name: "Draw", inputSchema: { type: "object" }, _meta: { "moss/cardLine": "quote", "moss/inputFiles": ["images"], ...marks } }] } });
        else if (m.method === "tools/call") {
          const p = m.params as { name: string; arguments: Msg; _meta?: Msg };
          calls.push({ name: p.name, args: p.arguments, meta: p._meta ?? {} });
          const spend = (s: Msg) => new Promise<Msg>((resolve) => { const id = `spend-${m.id}`; written.set(id, resolve); say({ id, method: "moss/spend", params: { requestId: m.id, ...s } }); });
          void Promise.resolve(answer({ name: p.name, args: p.arguments, meta: p._meta ?? {}, id: m.id, say, spend })).then((result) => { if (result !== undefined) say({ id: m.id, result }); });
        } else if (m.method === "notifications/cancelled") cancelled.emit(undefined);
        else if (m.method === undefined) written.get(String(m.id))?.(m);
      },
      onMessage: (fn: (m: Msg) => void) => heard.add(fn),
      close() { closed = true; },
      get closed() { return closed; },
    } as McpChannel;
  };
  const entry = { point: "mcpServers", pluginId: "acme", ref: "mcpServers/p", entryId: "p", value: { name: "p", type, tools: { "*": "preload" }, ...(type === "stdio" ? { command: "x" } : {}) }, state: "active" } as Contribution;
  const changes = new Listeners<RegistryChange>();
  const registry = {
    entries: (point: string) => (point === "mcpServers" ? [entry] : []),
    get: (id: string) => ({ id, name: { en: "Acme Pictures" }, source: "user", folder: tmp, enabled: true, state: "running", treeHash: "t", okHash: "t" }) as unknown as PluginRecord,
    watch: (fn: (c: RegistryChange) => void) => changes.add(fn),
  };
  const spent: (ToolSpend & { estimate?: boolean } | null)[] = [];
  const make = async (more: Partial<PluginMcpOptions> = {}): Promise<PluginMcp> => {
    const host = { openMcp: open, tempFolderOf: () => tmp };
    const mcp = new PluginMcp({
      registry, host: host as never, stdio: host as never, self: () => "Studio", computers: () => ["Studio"],
      outputs: () => ({ real: out }), preview: async () => "c21hbGw=", spend: (_s, _c, spend, estimate) => void spent.push(spend === null ? null : { ...spend, ...(estimate ? { estimate } : {}) }), ...more,
    });
    await mcp.refresh();
    return mcp;
  };
  const handed = (name: string): Msg => {
    const path = join(tmp, `${name}.tmp.png`);
    writeFileSync(path, PNG);
    return { type: "resource_link", uri: pathToFileURL(path).href, name, mimeType: "image/png", _meta: { "moss/output": true } };
  };
  return { make, handed, calls, spent, tmp, out, cancelled };
}
const run = (mcp: PluginMcp, input: Msg = {}, signal?: AbortSignal, callId?: string) => mcp.call({ server: "acme-p", tool: "Draw", input, as: SESSION, session: "s1", ...(signal ? { signal } : {}), ...(callId ? { callId } : {}) });

describe("a plugin tool's marks", () => {
  test("a file marked for the outputs goes there under the engine's own name, and the model gets a small copy", async () => {
    const s = server("host", () => ({ content: [s.handed("boat")] }));
    const mcp = await s.make();
    const r = await run(mcp);
    const [name] = readdirSync(s.out);
    expect(name).toEndWith("-0-boat.png");
    expect(r.content).toEqual([{ type: "image", data: "c21hbGw=", mimeType: "image/jpeg" }, { type: "text", text: `Saved a file to ${join(s.out, name!)}` }]);
    expect(readFileSync(join(s.out, name!))).toEqual(PNG);
    expect(readdirSync(s.tmp).filter((f) => f.endsWith(".tmp.png"))).toEqual([]);
  });

  test("a file already there is left as it is", async () => {
    const dir = temp(), from = temp();
    writeFileSync(join(dir, "c-0-boat.png"), "kept");
    writeFileSync(join(from, "x.png"), PNG);
    const link = handedFile({ type: "resource_link", uri: pathToFileURL(join(from, "x.png")).href, name: "boat", mimeType: "image/png", _meta: { "moss/output": true } } as never, from);
    const r = await keepOutputFiles({ content: [link] } as McpResult, { real: dir }, { session: "s1", callId: "c", preview: async () => undefined });
    expect([readFileSync(join(dir, "c-0-boat.png"), "utf8"), existsSync(join(dir, "c-0-boat-2.png")), r.content.length]).toEqual(["kept", true, 1]);
  });

  test("what a call costs is written down before it is spent, as an estimate until its answer; a server that isn't a plugin's own writes nothing", async () => {
    const said = server("host", async ({ spend }) => {
      const yes = await spend({ provider: "google", model: "lite", usd: 0.05 });
      expect([yes.result, said.spent]).toEqual([{}, [{ provider: "google", model: "lite", usd: 0.05, estimate: true }]]);
      return { content: [], _meta: { "moss/spend": { provider: "google", model: "lite", usd: 0.03 } } };
    });
    await run(await said.make());
    await Bun.sleep(1);
    expect(said.spent.at(-1)).toEqual({ provider: "google", model: "lite", usd: 0.03 });

    // Stopped with no answer: the estimate stands.
    const stopped = new AbortController();
    const stop = server("host", async ({ spend }) => { await spend({ provider: "openai", model: "flare" }); setTimeout(() => stopped.abort(), 5); return undefined; });
    await expect(run(await stop.make(), {}, stopped.signal)).rejects.toThrow("cancelled");
    expect(stop.spent).toEqual([{ provider: "openai", model: "flare", estimate: true }]);

    const none = server("host", async ({ spend }) => { await spend({ provider: "openai", model: "flare" }); return { content: [], isError: true, _meta: { "moss/spend": { none: true } } }; });
    await run(await none.make());
    await Bun.sleep(1);
    expect(none.spent).toEqual([{ provider: "openai", model: "flare", estimate: true }, null]);

    // Where it can't be written down, the plugin hears it.
    const full = server("host", async ({ spend }) => ({ content: [{ type: "text", text: (await spend({ provider: "openai", model: "flare" })).error === undefined ? "yes" : "no" }] }));
    expect((await run(await full.make({ spend: async () => { throw new Error("full"); } }))).content).toEqual([{ type: "text", text: "no" }]);

    const other = server("stdio", () => ({ content: [], _meta: { "moss/spend": { provider: "google", model: "lite", usd: 9 } } }));
    await run(await other.make());
    expect(other.spent).toEqual([]);
  });

  test("a call stopped just after the maker's answer keeps what was paid for, and it is shown", async () => {
    const stopped = new AbortController(), shown: string[][] = [];
    const s = server("host", async ({ spend }) => {
      await spend({ provider: "google", model: "lite", usd: 0.03 });
      const over = new Promise<void>((resolve) => s.cancelled.add(() => resolve()));
      stopped.abort();
      await over;
      return { content: [s.handed("boat")], _meta: { "moss/spend": { provider: "google", model: "lite", usd: 0.03 } } };
    });
    const mcp = await s.make({ showLate: async (_session, paths) => void shown.push([...paths]) });
    await expect(run(mcp, {}, stopped.signal)).rejects.toThrow("cancelled");
    for (let i = 0; i < 200 && shown.length === 0; i++) await Bun.sleep(2);
    const [name] = readdirSync(s.out);
    expect(shown).toEqual([[join(s.out, name!)]]);
    expect(readFileSync(join(s.out, name!))).toEqual(PNG);
    expect(s.spent).toEqual([{ provider: "google", model: "lite", usd: 0.03, estimate: true }, { provider: "google", model: "lite", usd: 0.03 }]);
  });

  test("a stop while the picture is being put away shows it too, and with no stop it is shown by its answer alone", async () => {
    for (const stops of [true, false]) {
      const stopped = new AbortController(), shown: string[][] = [];
      const s = server("host", async ({ spend }) => { await spend({ provider: "google", model: "lite", usd: 0.03 }); return { content: [s.handed("boat")] }; });
      const mcp = await s.make({ preview: async () => { if (stops) stopped.abort(); return undefined; }, showLate: async (_session, paths) => void shown.push([...paths]) });
      await run(mcp, {}, stopped.signal);
      expect(shown).toEqual(stops ? [[join(s.out, readdirSync(s.out)[0]!)]] : []);
    }
  });

  test("a chat that was closed while its picture was drawn keeps nothing of it", async () => {
    let there = true;
    const s = server("host", () => { there = false; return { content: [s.handed("boat")] }; });
    const r = await run(await s.make({ has: () => there }));
    expect([r.content, readdirSync(s.out), readdirSync(s.tmp).filter((f) => f.endsWith(".png"))]).toEqual([[], [], []]);
  });

  test("the card's rows are the plugin's sentence and who the pictures go to, and what it fixed comes back with the call", async () => {
    const s = server("host", ({ name }) => (name === "quote"
      ? { content: [{ type: "text", text: "Lite from Google · 1 picture · about $0.03" }], _meta: { "moss/fixed": { model: "m" }, "moss/sendsTo": "Google" } }
      : { content: [] }));
    const mcp = await s.make({ inputFiles: async ({ refs, into }) => ({ by: new Map(refs.map((r, i) => { writeFileSync(join(into, `${i}.png`), PNG); return [r, join(into, `${i}.png`)]; })) }) });
    const input = { prompt: "bluer", images: ["file_a", "file_b"] };
    const rows = mcp.cardRows("mcp__acme-p__Draw", input, SESSION, "c1")!;
    expect(rows.first).toBe(true);
    expect(await rows.ask()).toEqual([
      { field: "host", label: "Leaves your environment", text: "Two of your pictures go to Google." },
      { field: "source", label: "Acme Pictures says", text: "Lite from Google · 1 picture · about $0.03" },
    ]);
    await run(mcp, input, undefined, "c1");
    const made = s.calls.at(-1)!;
    expect(made.meta["moss/fixed"]).toEqual({ model: "m" });
    expect((made.args.images as string[]).every((p) => p.startsWith(join(s.tmp, "in-")))).toBe(true);
    expect((made.args.images as string[]).some((p) => existsSync(p))).toBe(false);
    await run(mcp, input, undefined, "c1");
    expect(s.calls.at(-1)!.meta["moss/fixed"]).toBeUndefined();
  });

  test("each of two equal calls is made with what its own card said, and a refused card's word is used by no other", async () => {
    let model = "first";
    const s = server("host", ({ name }) => (name === "quote" ? { content: [{ type: "text", text: model }], _meta: { "moss/fixed": { model } } } : { content: [] }), { "moss/costs": true });
    const mcp = await s.make(), input = { prompt: "a boat" };
    const ask = (id: string) => mcp.cardRows("mcp__acme-p__Draw", input, SESSION, id)!.ask();
    const drawn = async (id: string) => { await run(mcp, input, undefined, id); return s.calls.at(-1)!.meta["moss/fixed"]; };
    await ask("a");
    // The first card's model has gone when the second is asked.
    model = "second";
    await ask("b");
    expect([await drawn("b"), await drawn("a")]).toEqual([{ model: "second" }, { model: "first" }]);
    await ask("refused");
    expect(await drawn("later")).toBeUndefined();
  });

  test("a tool that costs money has its price on the card, or that it isn't known; with nothing ready its plugin's word stands in for the card", async () => {
    let answer: Msg = { content: [{ type: "text", text: "Lite from Google" }], _meta: { "moss/price": { usd: 0.0336 } } };
    const s = server("host", () => answer, { "moss/costs": true });
    const mcp = await s.make();
    const ask = async () => mcp.cardRows("mcp__acme-p__Draw", { prompt: "x" }, SESSION)!.ask();
    expect(mcp.cardRows("mcp__acme-p__Draw", { prompt: "x" }, SESSION)!.costs).toBe(true);
    expect(await ask()).toEqual([{ field: "source", label: "Price", text: "About $0.034" }, { field: "source", label: "Acme Pictures says", text: "Lite from Google" }]);
    answer = { content: [{ type: "text", text: "Flare from OpenAI" }] };
    expect((await ask() as { text: string }[])[0]!.text).toBe("The price isn't known.");
    answer = { content: [{ type: "text", text: "it broke" }], isError: true };
    expect(await ask()).toEqual([{ field: "source", label: "Price", text: "The price isn't known." }]);
    answer = { content: [{ type: "text", text: "No image model is ready." }], isError: true, _meta: { "moss/refused": true } };
    expect(await ask()).toEqual({ refused: "No image model is ready." });
    expect([priceLine({ usd: 0.004 }), priceLine({ usd: 1e9 }), priceLine({ usd: 0.05, from: true }), priceLine({ from: true })]).toEqual(["About $0.004", "The price isn't known.", "From about $0.05", "The price isn't known."]);
  });

  test("a picture that isn't handed over is said, and the tool isn't called", async () => {
    const s = server("host", () => ({ content: [] }));
    const mcp = await s.make({ inputFiles: async () => ({ refused: "Name a picture by its file_… id." }) });
    expect((await run(mcp, { images: ["/a.png"] })).content).toEqual([{ type: "text", text: "Name a picture by its file_… id." }]);
    expect(s.calls).toEqual([]);
  });

  test("the card's ask and the call both say how large the named pictures are shown; one that can't be had is refused before any card", async () => {
    const s = server("host", ({ name }) => ({ content: name === "quote" ? [{ type: "text", text: "Lite" }] : [] }));
    const sizes = new Map([["file_a", { width: 3, height: 4 }]]);
    let look: () => Promise<{ shown: ReadonlyMap<string, { width: number; height: number }> } | { refused: string }> = async () => ({ shown: sizes });
    const mcp = await s.make({ lookTimeoutMs: 20, inputSizes: () => look(), inputFiles: async ({ refs, into }) => ({ by: new Map(refs.map((r, i) => [r, join(into, `${i}.png`)])), shown: sizes }) });
    const input = { prompt: "bluer", images: ["file_a", "file_b"] }, ask = () => mcp.cardRows("mcp__acme-p__Draw", input, SESSION, "c1")!.ask();
    await ask();
    await run(mcp, input);
    expect(s.calls.map((c) => [c.name, c.meta["moss/inputSizes"]])).toEqual([["quote", [{ width: 3, height: 4 }, null]], ["Draw", [{ width: 3, height: 4 }, null]]]);
    // On an environment that doesn't answer in time, or that goes away: the card comes, with no size known.
    for (const slow of [() => new Promise<never>(() => {}), () => Promise.reject(new Error("link closed"))]) {
      look = slow;
      expect(await ask()).toHaveLength(2);
      expect(s.calls.at(-1)!.meta["moss/inputSizes"]).toEqual([null, null]);
    }
    const before = s.calls.length;
    look = async () => ({ refused: "That picture isn't there." });
    expect([await ask(), s.calls.length]).toEqual([{ refused: "That picture isn't there." }, before]);
  });

  test("pictures whose environment goes away while they are read are refused in plain words, and no copy stays", async () => {
    const s = server("host", () => ({ content: [] }));
    const mcp = await s.make({ inputFiles: async ({ into }) => { writeFileSync(join(into, "1.png"), PNG); throw new Error("Laptop: link closed at 10.0.0.4"); } });
    expect(await run(mcp, { images: ["file_a", "file_b"] })).toEqual({ content: [{ type: "text", text: "That picture couldn't be read." }], isError: true });
    expect([s.calls, readdirSync(s.tmp)]).toEqual([[], []]);
  });

  test("pictures there is no room to copy are refused in plain words, and no copy stays", async () => {
    const s = server("host", () => ({ content: [] }));
    const mcp = await s.make({ inputFiles: async ({ into }) => { throw Object.assign(new Error(`ENOSPC: no space left on device, open '${into}/1.png'`), { code: "ENOSPC" }); } });
    expect(await run(mcp, { images: ["file_a"] })).toEqual({ content: [{ type: "text", text: "That picture couldn't be read." }], isError: true });
    expect([s.calls, readdirSync(s.tmp)]).toEqual([[], []]);
  });

  test("a card shows the rows beside its own words, and without an answer comes without them", async () => {
    const card = async (ask: () => Promise<{ field: "host" | "source"; label: string; text: string }[]>): Promise<Card> => {
      const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "ask" });
      const shown = new Promise<Card>((resolve) => broker.watch((e) => { if (e.type === "requested") resolve(e.card); }));
      const stop = new AbortController();
      const asked = broker.request({ kind: "tool", session: "s1", origin: "user", computers: ["Studio"], effect: "other", says: { first: false, ask }, fields: { title: { type: "text", text: "Use a tool" }, what: { type: "code", code: "mcp__pictures__GenerateImage" }, detail: { type: "code", code: '{"prompt":"a red boat"}', language: "json" } } } as never, { signal: stop.signal });
      const c = await shown;
      stop.abort();
      await asked;
      return c;
    };
    const rowed = await card(async () => [{ field: "host", label: "Leaves your environment", text: "One of your pictures goes to Google." }, { field: "source", label: "MOSS Pictures says", text: "Lite from Google" }]);
    // A card every screen reads: the rows stand in fields it already has.
    expect(Card.safeParse(rowed).success).toBe(true);
    expect(rowed.fields.host).toEqual({ type: "code", code: "One of your pictures goes to Google." });
    expect(rowed.fields.source).toEqual({ type: "rows", rows: [{ label: "MOSS Pictures says", value: "Lite from Google" }] });
    expect(rowed.fields.what).toEqual({ type: "code", code: "mcp__pictures__GenerateImage" });
    expect(rowed.say?.acts).toEqual(expect.arrayContaining(["host", "source", "detail"]));
    expect((await card(async () => { throw new Error("slow"); })).fields.source).toBeUndefined();
  });

  test("a marked tool has no field that would send its call to another environment", async () => {
    const s = server("host", () => ({ content: [] }));
    const mcp = await s.make();
    expect(mcp.servers("agent")[0]!.tools.map((x) => Object.keys(x.inputSchema.properties ?? {}))).toEqual([[]]);
  });

  test("the small rules: a sum that isn't sane is left out, and the pictures of a call are named and counted", () => {
    expect(readSpend({ provider: "openai", model: "flare", usd: -1 })).toEqual({ provider: "openai", model: "flare" });
    expect(readSpend({ provider: "openai", model: "flare", usd: 1e9 })).toEqual({ provider: "openai", model: "flare" });
    expect([readSpend({ none: true }), readSpend({ provider: "a b", model: "x" })]).toEqual([null, undefined]);
    expect(inputRefs({ images: ["a", ""], mask: "m" }, ["images", "mask"])).toEqual(["a", "m"]);
    expect(withInputPaths({ images: ["a"], mask: "m", p: 1 }, ["images", "mask"], (r) => `/t/${r}`)).toEqual({ images: ["/t/a"], mask: "/t/m", p: 1 });
    expect([sendsLine(1, "OpenAI"), sendsLine(12, "Google")]).toEqual(["One of your pictures goes to OpenAI.", "12 of your pictures go to Google."]);
  });
});

describe("a tool that costs money asks as any spending does", () => {
  const TOOL = "mcp__moss__GenerateImage";
  const world = (level: "ask-risky" | "automatic" | "accept-edits" | "read-only", o: { unasked?: boolean; outside?: boolean; always?: boolean; rows?: () => Promise<{ field: "source"; label: string; text: string }[] | { refused: string }> } = {}) => {
    const read: string[] = [], pricing: boolean[] = [];
    // A reviewer that would let everything through: money isn't its to give.
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: "Studio", reviewer: async (r) => { read.push(r.effect); return "safe"; } });
    if (o.unasked === true) broker.setUnasked(() => true);
    const check = botApprovalCheck(broker, {
      localComputer: "Studio", unasked: () => o.unasked === true, spendsNothing: () => o.unasked === true || o.outside === true, ...(o.always === true ? { toolSetting: () => ({ setting: "allow" as const }) as never } : {}), pricing: (_s, _c, on) => void pricing.push(on),
      pluginSays: (_ctx, tool) => (tool !== TOOL ? undefined : { first: false, costs: true, ask: o.rows ?? (async () => [{ field: "source", label: "Price", text: "About $0.03" }]) }),
    })({ kind: "bot", botId: "luna", sessionId: "s1", computer: "Studio", caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" }, paths: { scratch: temp(), root: temp() } } as never, () => (o.unasked === true ? "routine" : o.outside === true ? "plugin" : "user"));
    const harmless = () => check("mcp__moss__Look", {}, { signal: new AbortController().signal, toolUseID: "c2" } as never) as Promise<{ behavior: string }>;
    const ask = () => check(TOOL, { prompt: "a boat" }, { signal: new AbortController().signal, toolUseID: "c1" } as never) as Promise<{ behavior: string; message?: string }>;
    return { broker, ask, harmless, read, pricing };
  };
  const card = async (w: ReturnType<typeof world>): Promise<Card> => { for (let i = 0; i < 200 && w.broker.cards().length === 0; i++) await Bun.sleep(1); return w.broker.cards()[0]!; };

  const answer = (w: ReturnType<typeof world>, c: Card, optionId: string) => w.broker.answer(c.id, { optionId, hash: c.hash, proof: { via: "sealed-frame", frame: w.broker.frameChannel(c.id)!, input: "click", at: 1 } }, { role: "app" });

  test("at ask if risky a card comes with the price, whatever the reviewer would say, and an always holds from then on", async () => {
    for (const level of ["ask-risky", "accept-edits"] as const) {
      const w = world(level), asked = w.ask(), c = await card(w);
      expect([c.fields.source, w.read, w.pricing]).toEqual([{ type: "rows", rows: [{ label: "Price", value: "About $0.03" }] }, [], [true, false]]);
      expect(c.say!.line).toContain("wants to spend money with ");
      expect(c.options.map((x) => x.id)).toContain("always");
      await answer(w, c, "always");
      expect((await asked).behavior).toBe("allow");
      expect([(await w.ask()).behavior, w.broker.cards().length]).toEqual(["allow", 0]);
    }
  });

  test("fully automatic asks nothing for what the person asked for; a turn the bot began by itself doesn't spend, at either level", async () => {
    const w = world("automatic");
    expect([(await w.ask()).behavior, w.broker.cards().length]).toEqual(["allow", 0]);
    for (const level of ["automatic", "ask-risky"] as const) {
      const alone = world(level, { unasked: true });
      const r = await alone.ask();
      expect([r.behavior, r.message, alone.broker.cards().length]).toEqual(["deny", expect.stringContaining("nobody asked for this turn"), 0]);
    }
    expect((await world("read-only").ask()).behavior).toBe("deny");
  });

  test("a turn that a message from outside began doesn't spend at any level, \"Always allow\" or not; a harmless call in it goes as before, and so does spending once the person writes in it", async () => {
    for (const level of ["ask-risky", "accept-edits", "automatic", "read-only"] as const) for (const always of [false, true]) {
      const w = world(level, { outside: true, always }), r = await w.ask();
      expect([level, r.behavior, r.message, w.broker.cards().length, w.pricing]).toEqual([level, "deny", expect.stringContaining("nobody asked for this turn"), 0, []]);
    }
    for (const level of ["ask-risky", "automatic"] as const) expect([(await world(level, { outside: true }).harmless()).behavior, (await world(level).harmless()).behavior]).toEqual(["allow", "allow"]);
    const o = { outside: true, always: false }, w = world("automatic", o);
    expect((await w.ask()).behavior).toBe("deny");
    o.outside = false;
    expect((await w.ask()).behavior).toBe("allow");
  });

  test("the card waits for a slow price; one that never comes is said to be unknown, and with nothing ready no card comes", async () => {
    let come: (v: { field: "source"; label: string; text: string }[]) => void = () => {};
    const slow = world("ask-risky", { rows: () => new Promise((resolve) => { come = resolve; }) }), asked = slow.ask();
    await Bun.sleep(20);
    expect([slow.broker.cards().length, slow.pricing]).toEqual([0, [true]]);
    come([{ field: "source", label: "Price", text: "About $0.24" }]);
    const c = await card(slow);
    expect(c.fields.source).toEqual({ type: "rows", rows: [{ label: "Price", value: "About $0.24" }] });
    await answer(slow, c, "deny");
    expect((await asked).behavior).toBe("deny");

    const lost = world("ask-risky", { rows: async () => { throw new Error("gone"); } });
    void lost.ask();
    expect((await card(lost)).fields.source).toEqual({ type: "rows", rows: [{ label: "Price", value: "The price isn't known." }] });

    const none = world("ask-risky", { rows: async () => ({ refused: "No image model is ready." }) });
    expect([await none.ask(), none.broker.cards().length]).toEqual([{ behavior: "deny", message: "No image model is ready." }, 0]);
  });

  test("a reviewer that reads a purchase reads what it costs first", () => {
    const req = { kind: "tool", session: "s1", bot: "luna", origin: "user", computers: ["Studio"], effect: "purchase", fields: { what: { type: "code", code: TOOL }, detail: { type: "code", code: "x".repeat(900) } } } as never;
    expect((reviewInputOf(req) as { precis: string }).precis).toStartWith("purchase: It spends the user's money (price not known). mcp__moss__GenerateImage");
    const priced = { ...(req as object), fields: { source: { type: "rows", rows: [{ label: "Price", value: "About $0.03" }] } } } as never;
    expect((reviewInputOf(priced) as { precis: string }).precis).toStartWith("purchase: It spends the user's money (About $0.03).");
  });
});

describe("a picture that was paid for is never lost", () => {
  const made = (home: string) => {
    const tmp = join(home, "run", "plugin-tmp", "moss");
    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, "x.png"), PNG);
    const link = handedFile({ type: "resource_link", uri: pathToFileURL(join(tmp, "x.png")).href, name: "boat", mimeType: "image/png", _meta: { "moss/output": true } } as never, tmp);
    return { tmp, link };
  };
  const full = async () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); };

  test("with no room for it, it is kept where it is, said, left by the start's clearing, and put away once there is room", async () => {
    const home = temp(), out = join(home, "outputs", "s1");
    mkdirSync(out, { recursive: true });
    const { tmp, link } = made(home);
    const r = await keepOutputFiles({ content: [link] } as McpResult, { real: out }, { session: "s1", callId: "c", preview: async () => undefined, put: full as never });
    const held = join(tmp, "held~s1~c-0-boat.png");
    expect(r.content).toEqual([{ type: "text", text: `A file was made but couldn't be put in the outputs folder: it couldn't be moved (ENOSPC). It is kept at ${held}, and is moved to the outputs folder once there is room. Don't make it again.` }]);
    // Only the waiting file itself is left: a folder of that name is cleared as any other.
    mkdirSync(join(tmp, "held~folder"), { recursive: true });
    writeFileSync(join(tmp, "held~folder", "x"), "x");
    clearPluginTemp(home);
    expect([readFileSync(held), existsSync(join(tmp, "held~folder"))]).toEqual([PNG, false]);
    expect(await placeHeld(home, { put: full as never })).toBe(0);
    expect(await placeHeld(home)).toBe(1);
    expect([readFileSync(join(out, "c-0-boat.png")), existsSync(held)]).toEqual([PNG, false]);
  });

  test("a deleted chat's waiting file is among what goes with it, and another's isn't", async () => {
    const home = temp(), { tmp, link } = made(home);
    await keepOutputFiles({ content: [link] } as McpResult, { real: join(home, "outputs", "s1") }, { session: "s1", callId: "c", preview: async () => undefined, put: full as never });
    writeFileSync(join(tmp, "held~s10~x.png"), PNG);
    const paths = sessionSidePaths(home, { id: "s1" } as Parameters<typeof sessionSidePaths>[1]);
    expect([paths.includes(join(tmp, "held~s1~c-0-boat.png")), paths.some((p) => p.includes("held~s10~"))]).toEqual([true, false]);
  });

  test("a name already there is never written over, and a copy that fails leaves the first whole", async () => {
    const from = temp(), dir = temp();
    writeFileSync(join(from, "a"), PNG);
    writeFileSync(join(dir, "boat.png"), "kept");
    const refused = async () => { throw Object.assign(new Error("no second names"), { code: "EPERM" }); };
    await expect(putNew(join(from, "a"), dir, "boat.png", { link: refused as never, copy: full as never })).rejects.toThrow("full");
    expect(existsSync(join(from, "a"))).toBe(true);
    expect(await putNew(join(from, "a"), dir, "boat.png")).toBe("boat-2.png");
    expect([readFileSync(join(dir, "boat.png"), "utf8"), existsSync(join(from, "a"))]).toEqual(["kept", false]);
  });
});

describe("what a picture cost stands in the ledger the Usage page reads", () => {
  test("per session and bot, an unknown sum as unknown, a private chat's by its amount alone", () => {
    const ledger = new UsageLedger({ path: join(temp(), "moss.db"), computer: "Studio", timeZone: "UTC" });
    const at = Date.parse("2026-05-02T08:30:00Z");
    ledger.add([toolSpendRow({ bot: "luna" }, "s1", "a", { provider: "google", model: "lite", usd: 0.03 }, at)]);
    ledger.add([toolSpendRow(undefined, "s2", "b", { provider: "openai", model: "flare" }, at)]);
    ledger.add([toolSpendRow({ private: true, bot: "luna" }, "s3", "c", { provider: "google", model: "lite", usd: 0.5 }, at)]);
    const rows = ledger.rows({ since: 0 }).rows.map((r) => [r.session, r.bot, r.model, r.costUsd, r.inputTokens]);
    expect(rows).toContainEqual(["s1", "luna", "lite", 0.03, 0]);
    expect(rows).toContainEqual(["s2", undefined, "flare", undefined, 0]);
    expect(rows.some((r) => r[0] === "s3")).toBe(false);
    // The groups the page reads: a sum nobody knows is no sum, never 0.
    const sums = (groupBy: "session" | "bot" | "model") => Object.fromEntries(ledger.summary({ from: 0, to: at + 1, groupBy }).map((g) => [g.key, g.costUsd]));
    expect([sums("session").s2, sums("model")["unpriced:flare"], sums("bot")["-"]]).toEqual([undefined, undefined, undefined]);
    // (A private chat's amount still counts for its bot, as its turns do.)
    expect([sums("session").s1, sums("bot").luna]).toEqual([0.03, 0.53]);
    ledger.close();
  });
});

describe("a picture's cost from before it is asked for to its answer", () => {
  const at = Date.parse("2026-05-02T08:30:00Z");
  const open = (path = join(temp(), "moss.db")) => ({ path, ledger: new UsageLedger({ path, computer: "Studio", timeZone: "UTC" }) });

  test("it is there after a crash, as an estimate; the answer settles it, and nothing billed takes it out", async () => {
    const { path, ledger } = open();
    const views: Record<string, { bot?: string; private?: boolean } | undefined> = { s1: { bot: "luna" }, p1: { private: true, bot: "luna" } };
    const spend = toolSpends(ledger, (id) => views[id], () => at);
    await spend("s1", "a", { provider: "google", model: "lite", usd: 0.05 }, true);
    // Another opening of the file, as the next start reads it, with nothing closed here.
    const next = new UsageLedger({ path, computer: "Studio", timeZone: "UTC" });
    expect(next.rows({ since: 0 }).rows.map((r) => [r.session, r.bot, r.costUsd, r.estimate])).toEqual([["s1", "luna", 0.05, true]]);
    next.close();
    await spend("s1", "a", { provider: "google", model: "lite", usd: 0.03 }, false);
    expect(ledger.rows({ since: 0 }).rows.map((r) => [r.costUsd, r.estimate])).toEqual([[0.03, undefined]]);
    await spend("s1", "b", { provider: "google", model: "lite", usd: 0.05 }, true);
    await spend("s1", "b", null, false);
    expect(ledger.rows({ since: 0 }).rows.length).toBe(1);
    // A private chat closed before the answer: still its amount alone, once.
    await spend("p1", "c", { provider: "google", model: "lite", usd: 0.5 }, true);
    delete views.p1;
    await spend("p1", "c", { provider: "google", model: "lite", usd: 0.4 }, false);
    expect(ledger.rows({ since: 0 }).rows.map((r) => [r.session, r.costUsd])).toEqual([["private-chats", 0.4], ["s1", 0.03]]);
    ledger.close();
  });

  test("one with no price stands apart in its bot's and its session's line, beside those that have one", () => {
    const { ledger } = open();
    ledger.add([
      toolSpendRow({ bot: "luna" }, "s1", "a", { provider: "google", model: "lite", usd: 0.03 }, at),
      toolSpendRow({ bot: "luna" }, "s1", "b", { provider: "openai", model: "flare" }, at),
    ]);
    for (const of of [{ bot: "luna" }, { session: "s1" }]) {
      expect(ledger.summary({ from: 0, to: at + 1, groupBy: "kind", ...of }).map((g) => [g.key, g.costUsd])).toEqual([["service:lite", 0.03], ["unpriced:flare", undefined]]);
    }
    ledger.close();
  });
});

describe("a bot sends what it drew by its id", () => {
  test("the saved line takes an id, the picture isn't saved twice, and the bot may read the file", async () => {
    const home = realpathSync(temp()), moss = join(home, ".moss"), outputs = join(moss, "outputs", "s1"), from = temp();
    mkdirSync(outputs, { recursive: true });
    writeFileSync(join(from, "x.png"), PNG);
    const link = handedFile({ type: "resource_link", uri: pathToFileURL(join(from, "x.png")).href, name: "boat", mimeType: "image/png", _meta: { "moss/output": true } } as never, from);
    const kept = await keepOutputFiles({ content: [link] } as McpResult, { real: outputs }, { session: "s1", callId: "c", preview: async () => "c21hbGw=" });
    // What a computer's node does with a result: no holder is reached, for there is no file left to save.
    const saved = await saveFiles(undefined as never, kept, () => { throw new Error("no folder is named"); }, "c", { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" } as Caller);
    expect(saved.content).toEqual(kept.content);
    const line = withFileIds(String((saved.content[1] as { text: string }).text));
    const id = fileIdsIn(line)[0]!;
    const records = [{ type: "driver", event: { type: "tool_result", output: line } }];
    const found = await fileById({ kept: { where: async () => ({ none: true }) } as never, session: "s1", records: () => records, real: () => undefined, out: undefined }, id);
    expect(found).toEqual({ path: join(outputs, "c-0-boat.png"), as: id });
    const fence = new MossFence({ os: hostOs(), home, mossHome: moss, temp: join(home, "tmp") });
    const bot = { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" } as Caller;
    const why = await replyRefusal({ fence, mossHome: moss, userHome: home, personReads: () => undefined } as never, bot, "luna", join(outputs, "c-0-boat.png"));
    expect(why).toBeUndefined();
  });
});

describe("the pictures a call names", () => {
  const deps = (over: Partial<InputPicturesDeps> = {}, refused?: string): InputPicturesDeps => ({
    session: "s1",
    readTree: async () => new Uint8Array(),
    files: { locateTree: () => undefined, refusal: () => refused },
    ...over,
  });
  const file = (name: string, bytes: Uint8Array): string => { const p = join(temp(), name); writeFileSync(p, bytes); return p; };

  test("a session's own picture is copied, told by its first bytes", async () => {
    const from = file("a.bin", PNG), into = temp();
    const r = await copyInputPictures(deps(), [from, from], into);
    expect("by" in r && [...r.by]).toEqual([[from, join(into, "1.png")]]);
    expect(readFileSync(join(into, "1.png"))).toEqual(PNG);
  });

  test("a session attached elsewhere reads a full path there", async () => {
    const read: string[] = [];
    const d = deps({
      elsewhere: (p) => `disk/Laptop${p}`,
      files: { locateTree: () => ({ computer: "Laptop", local: false }), refusal: () => undefined, statTree: async () => ({ size: PNG.length }) },
      readTree: async (tree) => { read.push(tree); return PNG; },
    });
    expect("by" in await copyInputPictures(d, ["/pics/a.png"], temp())).toBe(true);
    expect(read).toEqual(["disk/Laptop/pics/a.png"]);
  });

  test("a picture is looked at by its first bytes alone: tall, wide and square, a photo as it is shown, and refused as it would be when copied", async () => {
    const png = (w: number, h: number) => { const b = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
    // A phone's portrait photo: stored lying, with the mark that says it is shown turned.
    const exif = Buffer.concat([Buffer.from("Exif\0\0MM\0*\0\0\0\b\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0", "latin1")]);
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif]);
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xc0, 0, 11, 8, 3024 >> 8, 3024 & 255, 4032 >> 8, 4032 & 255, 1, 1, 0x11, 0])]);
    const refs = [file("tall.png", png(600, 900)), file("wide.png", png(900, 600)), file("square.png", png(500, 500)), file("photo.jpg", photo)];
    const want = [[600, 900], [900, 600], [500, 500], [3024, 4032]].map(([width, height]) => ({ width, height }));
    const looked = await lookAtInputPictures(deps(), refs), copied = await copyInputPictures(deps(), refs, temp());
    for (const r of [looked, copied]) expect("shown" in r ? refs.map((f) => r.shown.get(f)!) : []).toEqual(want as { width: number; height: number }[]);
    // On another environment no more than the first bytes cross the link.
    const asked: number[] = [], big = Buffer.concat([png(600, 900), Buffer.alloc(4 * 1024 * 1024)]);
    const far = deps({ elsewhere: (p) => `disk/Laptop${p}`, files: { locateTree: () => ({ computer: "Laptop", local: false }), refusal: () => undefined, statTree: async () => ({ size: big.length }) }, readTree: async (_t, at, n) => { asked.push(n); return big.subarray(at, at + n); } });
    const there = await lookAtInputPictures(far, ["/pics/a.png"]);
    expect(["shown" in there && there.shown.get("/pics/a.png"), asked]).toEqual([{ width: 600, height: 900 }, [256 * 1024]]);
    const why = async (d: InputPicturesDeps, ref: string): Promise<object[]> => [await lookAtInputPictures(d, [ref]), await copyInputPictures(d, [ref], temp())];
    for (const [d, ref] of [[deps({}, "it is ruled out"), refs[0]!], [deps(), file("a.txt", Buffer.from("hello"))], [deps(), file("big.png", Buffer.concat([PNG, Buffer.alloc(INPUT_PICTURES_BYTES)]))], [deps(), "/none/there.png"]] as const) {
      const [a, b] = await why(d, ref);
      expect(a).toHaveProperty("refused");
      expect(a).toEqual(b!);
    }
  });

  test("what the session may not read, what isn't a picture and what is too big are refused; a bot names ids", async () => {
    const into = temp();
    const why = async (d: InputPicturesDeps, ref: string) => (await copyInputPictures(d, [ref], into) as { refused: string }).refused;
    expect(await why(deps({}, "that file is one the person's read rules keep this session from reading"), file("a.png", PNG))).toBe("It wasn't read: that file is one the person's read rules keep this session from reading.");
    expect(await why(deps(), file("a.txt", Buffer.from("hello")))).toBe("Only pictures can be given here (PNG, JPEG, WebP or GIF).");
    expect(await why(deps(), file("big.png", Buffer.concat([PNG, Buffer.alloc(INPUT_PICTURES_BYTES)])))).toContain("more than 16 MB");
    expect(await why(deps({ bot: "luna" }), file("a.png", PNG))).toBe("Name a picture by its file_… id.");
    expect(await why(deps({ files: { locateTree: () => undefined, refusal: () => undefined, byId: async () => ({ refused: "it isn't a file of this conversation" }) } }), `file_${"0".repeat(32)}`)).toContain("it isn't a file of this conversation");
    expect(readdirSync(into)).toEqual([]);
  });
});
