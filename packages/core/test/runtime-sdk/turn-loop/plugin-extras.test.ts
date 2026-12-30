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
import { toolSpendRow } from "../../../src/usage/counter";
import { UsageLedger } from "../../../src/usage/ledger";
import { fileById, fileIdsIn, withFileIds } from "../../../src/sessions/file-by-id";
import { replyRefusal } from "../../../src/sessions/reply-files-deps";
import { Listeners } from "../../../src/contracts/common";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import type { McpChannel } from "../../../src/contracts/plugin-host";
import type { Contribution, PluginRecord, RegistryChange } from "../../../src/contracts/plugin-registry";
import { callKey, inputRefs, readSpend, sendsLine, withInputPaths, type ToolSpend } from "../../../src/runtime-sdk/turn-loop/plugin-extras";
import { PluginMcp, type PluginMcpOptions } from "../../../src/runtime-sdk/turn-loop/plugin-mcp";
import { copyInputPictures, INPUT_PICTURES_BYTES, type InputPicturesDeps } from "../../../src/sessions/input-pictures";
import { hostOs } from "../../../src/tree/names";

const temps: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "moss-extras-")); temps.push(d); return d; };
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const SESSION = { kind: "session", sessionId: "s1", sessionKind: "coding" } as Caller;

type Msg = Record<string, unknown>;
/** One plugin's tool server: `Draw`, with every mark, answered by `answer`. */
function server(type: "host" | "stdio", answer: (call: { name: string; args: Msg; meta: Msg; id: unknown; say(m: Msg): void }) => Msg | undefined) {
  const tmp = temp(), out = temp();
  const calls: { name: string; args: Msg; meta: Msg }[] = [];
  const open = async (): Promise<McpChannel> => {
    const heard = new Listeners<Msg>();
    let closed = false;
    const say = (m: Msg) => queueMicrotask(() => { if (!closed) heard.emit({ jsonrpc: "2.0", ...m }); });
    return {
      send(m: Msg) {
        if (m.method === "server/discover") say({ id: m.id, error: { code: -32601, message: "Method not found" } });
        else if (m.method === "initialize") say({ id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "p", version: "1" } } });
        else if (m.method === "tools/list") say({ id: m.id, result: { tools: [{ name: "Draw", inputSchema: { type: "object" }, _meta: { "moss/cardLine": "quote", "moss/inputFiles": ["images"] } }] } });
        else if (m.method === "tools/call") {
          const p = m.params as { name: string; arguments: Msg; _meta?: Msg };
          calls.push({ name: p.name, args: p.arguments, meta: p._meta ?? {} });
          const result = answer({ name: p.name, args: p.arguments, meta: p._meta ?? {}, id: m.id, say });
          if (result !== undefined) say({ id: m.id, result });
        }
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
  const spent: ToolSpend[] = [];
  const make = async (more: Partial<PluginMcpOptions> = {}): Promise<PluginMcp> => {
    const host = { openMcp: open, tempFolderOf: () => tmp };
    const mcp = new PluginMcp({
      registry, host: host as never, stdio: host as never, self: () => "Studio", computers: () => ["Studio"],
      outputs: () => ({ real: out }), preview: async () => "c21hbGw=", spend: (_s, _c, spend) => void spent.push(spend), ...more,
    });
    await mcp.refresh();
    return mcp;
  };
  const handed = (name: string): Msg => {
    const path = join(tmp, `${name}.tmp.png`);
    writeFileSync(path, PNG);
    return { type: "resource_link", uri: pathToFileURL(path).href, name, mimeType: "image/png", _meta: { "moss/output": true } };
  };
  return { make, handed, calls, spent, tmp, out };
}
const run = (mcp: PluginMcp, input: Msg = {}, signal?: AbortSignal) => mcp.call({ server: "acme-p", tool: "Draw", input, as: SESSION, session: "s1", ...(signal ? { signal } : {}) });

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

  test("what a call cost is what its result says, or what it told before a stop; a server that isn't a plugin's own says nothing", async () => {
    const said = server("host", () => ({ content: [], _meta: { "moss/spend": { provider: "google", model: "lite", usd: 0.03 } } }));
    await run(await said.make());
    expect(said.spent).toEqual([{ provider: "google", model: "lite", usd: 0.03 }]);

    const stopped = new AbortController();
    const stop = server("host", ({ id, say }) => {
      say({ method: "notifications/moss/spend", params: { requestId: id, provider: "openai", model: "flare" } });
      setTimeout(() => stopped.abort(), 5);
      return undefined;
    });
    await expect(run(await stop.make(), {}, stopped.signal)).rejects.toThrow("cancelled");
    expect(stop.spent).toEqual([{ provider: "openai", model: "flare" }]);

    const none = server("host", ({ id, say }) => {
      say({ method: "notifications/moss/spend", params: { requestId: id, provider: "openai", model: "flare" } });
      return { content: [], isError: true, _meta: { "moss/spend": { none: true } } };
    });
    await run(await none.make());
    expect(none.spent).toEqual([]);

    const other = server("stdio", () => ({ content: [], _meta: { "moss/spend": { provider: "google", model: "lite", usd: 9 } } }));
    await run(await other.make());
    expect(other.spent).toEqual([]);
  });

  test("the card's rows are the plugin's sentence and who the pictures go to, and what it fixed comes back with the call", async () => {
    const s = server("host", ({ name }) => (name === "quote"
      ? { content: [{ type: "text", text: "Lite from Google · 1 picture · about $0.03" }], _meta: { "moss/fixed": { model: "m" }, "moss/sendsTo": "Google" } }
      : { content: [] }));
    const mcp = await s.make({ inputFiles: async ({ refs, into }) => ({ by: new Map(refs.map((r, i) => { writeFileSync(join(into, `${i}.png`), PNG); return [r, join(into, `${i}.png`)]; })) }) });
    const input = { prompt: "bluer", images: ["file_a", "file_b"] };
    const rows = mcp.cardRows("mcp__acme-p__Draw", input, SESSION)!;
    expect(rows.first).toBe(true);
    expect(await rows.ask()).toEqual([
      { field: "host", label: "Leaves your environment", text: "Two of your pictures go to Google." },
      { field: "source", label: "Acme Pictures says", text: "Lite from Google · 1 picture · about $0.03" },
    ]);
    await run(mcp, input);
    const made = s.calls.at(-1)!;
    expect(made.meta["moss/fixed"]).toEqual({ model: "m" });
    expect((made.args.images as string[]).every((p) => p.startsWith(join(s.tmp, "in-")))).toBe(true);
    expect((made.args.images as string[]).some((p) => existsSync(p))).toBe(false);
    await run(mcp, input);
    expect(s.calls.at(-1)!.meta["moss/fixed"]).toBeUndefined();
  });

  test("a picture that isn't handed over is said, and the tool isn't called", async () => {
    const s = server("host", () => ({ content: [] }));
    const mcp = await s.make({ inputFiles: async () => ({ refused: "Name a picture by its file_… id." }) });
    expect((await run(mcp, { images: ["/a.png"] })).content).toEqual([{ type: "text", text: "Name a picture by its file_… id." }]);
    expect(s.calls).toEqual([]);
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

  test("the small rules: a sum that isn't sane is left out, and a call's key ignores where it was placed", () => {
    expect(readSpend({ provider: "openai", model: "flare", usd: -1 })).toEqual({ provider: "openai", model: "flare" });
    expect(readSpend({ provider: "openai", model: "flare", usd: 1e9 })).toEqual({ provider: "openai", model: "flare" });
    expect([readSpend({ none: true }), readSpend({ provider: "a b", model: "x" })]).toEqual([null, undefined]);
    expect(inputRefs({ images: ["a", ""], mask: "m" }, ["images", "mask"])).toEqual(["a", "m"]);
    expect(withInputPaths({ images: ["a"], mask: "m", p: 1 }, ["images", "mask"], (r) => `/t/${r}`)).toEqual({ images: ["/t/a"], mask: "/t/m", p: 1 });
    expect(callKey("s", "p", "t", { a: 1, b: 2, saveTo: "x" })).toBe(callKey("s", "p", "t", { b: 2, a: 1 }));
    expect([sendsLine(1, "OpenAI"), sendsLine(12, "Google")]).toEqual(["One of your pictures goes to OpenAI.", "12 of your pictures go to Google."]);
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
    expect([sums("session").s2, sums("model").flare, sums("bot")["-"]]).toEqual([undefined, undefined, undefined]);
    // (A private chat's amount still counts for its bot, as its turns do.)
    expect([sums("session").s1, sums("bot").luna]).toEqual([0.03, 0.53]);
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
