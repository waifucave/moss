// A small made-up plugin, Letters, that keeps a letterbox in a folder of its own beside MOSS (`~/.letters`): it is used at home only, has one process for
// each session, brings letters in and takes letters out. The real registry, plugin host, server launcher, router and session host run it, on two
// environments of which one has it. The engine knows nothing of it: only what its manifest says. (On Linux and on a Mac, where a plugin has a sandbox.)
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import type { Caller } from "@waifucave/moss-protocol";
import { onDarwin } from "../../../test/helpers/darwin-only";
import { Cluster, until } from "../../../test/tree/cluster-support";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir, type Boot } from "../../bots/tests/fixtures";
import { botToolDefs } from "../../bots/tools";
import type { BotSide } from "../../bots/wiring";
import { pluginStdioPrepare, StdioMcpLauncher } from "../../computers/stdio-mcp";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { openPluginRegistry } from "../../registry/open";
import { ensurePluginRunFiles } from "../../registry/plugin-run";
import { PluginSecretFiles } from "../../registry/secret-files";
import { PluginMcp } from "../../runtime-sdk/turn-loop/plugin-mcp";
import { PluginContacts } from "../../sessions/plugin-contacts";
import { pluginPlace } from "../../tree/route";
import { startPluginHost } from "../daemon-host";

const temps: string[] = [];
const letters = join(homedir(), ".letters");
afterAll(() => { for (const d of [...temps, letters]) rmSync(d, { recursive: true, force: true }); removeTemps(); });

const MANIFEST = {
  manifest: 1, id: "letters", name: "Letters", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` },
  place: "home",
  host: { entry: "host/index.js", process: "own", start: "each", outside: { write: ["~/.letters"] } },
  capabilities: ["conversation.post", "sessions.names"],
  contributes: {
    mcpServers: { box: { type: "stdio", command: "bun", args: ["${plugin}/server.js"], process: "session", outside: { write: ["~/.letters"] } } },
    "session.contacts": [{ id: "pals", handler: "contacts" }],
  },
};

/** One process for a session: it takes the session's name from the folder, or the next free one, and counts what it was asked. */
const SERVER = `
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs"), { join } = require("node:path");
const root = join(process.env.HOME, ".letters"), book = join(root, "names.json"), me = process.env.MOSS_SESSION;
let asked = 0, buf = "";
const nameOf = () => {
  mkdirSync(root, { recursive: true });
  const names = existsSync(book) ? JSON.parse(readFileSync(book, "utf8")) : {};
  if (names[me] === undefined) { names[me] = ["wren", "finch", "lark"][Object.keys(names).length]; writeFileSync(book, JSON.stringify(names)); }
  return names[me];
};
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "box", version: "1" } } });
    else if (m.method === "tools/list") out({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "whoami", inputSchema: { type: "object" } }] } });
    else if (m.method === "tools/call") out({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ name: nameOf(), asked: ++asked, told: m.params._meta["moss/session"] === me }) }] } });
  }
});
`;

/** The running half: it watches the letterbox and hands each letter to the session of that name; what a session sends goes into the other box. */
const HOST = `
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const root = join(process.env.HOME, ".letters"), names = () => (existsSync(join(root, "names.json")) ? JSON.parse(readFileSync(join(root, "names.json"), "utf8")) : {});
const note = (what) => appendFileSync(join(root, "sessions.log"), JSON.stringify(what) + "\\n");
let timer, off;
export const start = async (api) => {
  for (const box of ["in", "out"]) mkdirSync(join(root, box), { recursive: true });
  off = api.sessions.watchNames((news) => note(news));
  note({ now: await api.sessions.names() });
  const had = new Set();
  timer = setInterval(() => {
    for (const file of readdirSync(join(root, "in")).filter((f) => f.endsWith(".json"))) {
      if (had.has(file)) continue;
      const letter = JSON.parse(readFileSync(join(root, "in", file), "utf8")), to = Object.entries(names()).find(([, name]) => name === letter.to)?.[0];
      if (to === undefined) continue;
      had.add(file);
      void api.conversation.send(to, letter.text, { sender: letter.from, id: file }).catch((e) => writeFileSync(join(root, "failed"), e.message));
    }
  }, 20);
};
export const stop = () => { clearInterval(timer); off?.(); };
export const contacts = {
  list: ({ session }) => [{ address: "pen-pal", name: "Pen pal", status: "writing", about: "Answers " + (names()[session.id] ?? "nobody yet") }],
  send: async ({ session, address, text, id }) => {
    // One that is in the middle of something: it takes a letter once it is free.
    if (address === "busy-pal") { while (!existsSync(join(root, "free"))) await new Promise((r) => setTimeout(r, 20)); return { said: "taken" }; }
    if (address !== "pen-pal") return { refused: "nobody of that name" };
    writeFileSync(join(root, "out", id + ".json"), JSON.stringify({ from: names()[session.id], to: address, text }));
    return { said: "posted" };
  },
};
`;

/** One engine's plugins on \`home\`, with the servers it runs for \`side\`'s sessions. */
async function plugins(home: string, computer: string, side: () => BotSide | undefined, secrets: MemorySecretStore, ok: boolean) {
  const broker = new FakeApprovalBroker({ clock: new FakeClock() }), logs: string[] = [];
  const opened = await openPluginRegistry({ mossHome: home, os: "linux", broker, secrets, settleMs: 50 });
  const ph = await startPluginHost({ home, computer, registry: opened.registry, secrets, userHome: homedir(), areas: { bots: side, node: () => undefined, links: () => undefined }, log: (l) => logs.push(l) });
  let card: ReturnType<FakeApprovalBroker["cards"]>[number] | undefined;
  if (ok) {
    const asked = await opened.registry.installed("letters", "app");
    card = broker.cards().find((c) => c.id === asked.card)!;
    await broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" });
  }
  if (opened.registry.get("letters") !== undefined) await until(() => opened.registry.get("letters")?.state === "running", 10_000, "Letters to run");
  // Its server runs as the engine starts one: in the sandbox where the system has one.
  const prepare = pluginStdioPrepare({
    registry: opened.registry, guard: { files: ensurePluginRunFiles(join(home, "run", "plugin-host"), { mossHome: home }), shared: [], fence: { userHome: homedir() } }, secretFiles: new PluginSecretFiles(home),
    dataDir: (id) => join(home, "plugin-data", id), settings: () => ({ account: {}, device: {} }), secrets: () => ({ get: async () => null }),
  });
  const said: string[] = [], sandboxed: boolean[] = [];
  const launcher = new StdioMcpLauncher({
    prepare: async (...a) => { const r = await prepare(...a); sandboxed.push((r.config.args ?? []).includes("/usr/bin/sandbox-exec")); return r; },
    stderr: (_plugin, _server, line) => said.push(line), stopGraceMs: 500,
  });
  const mcp = new PluginMcp({ registry: opened.registry, host: ph.host, stdio: launcher, self: () => computer, computers: () => [computer], log: (l) => logs.push(l) });
  await mcp.refresh();
  return {
    registry: opened.registry, ph, mcp, launcher, card, logs, said, sandboxed,
    close: async () => { mcp.close?.(); await launcher.close(); await ph.close(); opened.close(); },
  };
}

const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

// (Windows: a plugin's run folder isn't made there yet, so no plugin process starts; see stdio-mcp.test.ts.)
describe.skipIf(process.platform === "win32")("Letters, a plugin that keeps an identity and a letterbox", () => {
  test("two sessions keep two names, one of them attached elsewhere; a letter in wakes the right one; an answer goes out; the environment without it has none of it", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-letters-"))), bare = realpathSync(mkdtempSync(join(tmpdir(), "moss-letters-bare-")));
    temps.push(home, bare);
    const folder = join(home, "plugins", "letters");
    mkdirSync(join(folder, "host"), { recursive: true });
    writeFileSync(join(folder, "moss.json"), JSON.stringify(MANIFEST));
    writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "commonjs" }));
    writeFileSync(join(folder, "server.js"), SERVER);
    writeFileSync(join(folder, "host", "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(folder, "host", "index.js"), HOST);

    // Studio runs a bot and a coding session, and has Letters; Laptop doesn't.
    const b: Boot & { side: BotSide; shutdown(): Promise<void> } = await boot({ home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
    const alpha = b.bots.mainSession("alpha"), work = "c_work0001", driver = new FakeSessionDriver();
    b.host.open({ id: work, kind: "coding", computer: "Studio", title: "Work" }, driver);
    const kept = new MemorySecretStore();
    let studio = await plugins(home, "Studio", () => b.side, kept, true);
    const laptop = await plugins(bare, "Laptop", () => undefined, new MemorySecretStore(), false);
    const cluster = new Cluster();
    try {
      // The person was shown the folder when they added it.
      expect(JSON.stringify(studio.card!.fields)).toContain("~/.letters");

      const hostFor = (mcp: () => PluginMcp, name: string) => ({
        placement: (s: string, t?: string) => mcp().placement(s, t), fields: (s: string, _id: string, t: string) => mcp().fields(s, t), call: (c: Parameters<PluginMcp["call"]>[0]) => mcp().call(c),
        scratch: () => `home/${name}`, localServers: () => mcp().localServers(), listing: () => mcp().listing(), known: (p: string, n: string) => mcp().known(p, n),
      });
      const at = { Studio: await cluster.add("Studio", { mcp: () => hostFor(() => studio.mcp, "Studio") }), Laptop: await cluster.add("Laptop", { mcp: () => hostFor(() => laptop.mcp, "Laptop") }) };
      for (const [name, c] of Object.entries(at)) await c.node.registry.setLevel(name, "automatic", { via: "terminal" });
      await cluster.join();

      // Its tools are the sessions' that live on Studio. Laptop's have none, and hear of none on Studio.
      const served = studio.mcp.servers("bot", undefined, "alpha", { oneHome: true }).find((s) => s.plugin === "letters")!;
      expect(served).toMatchObject({ atHome: true, tools: [{ name: "whoami" }] });
      expect(laptop.mcp.servers("bot").concat(laptop.mcp.servers("coding"))).toEqual([]);
      expect([...at.Laptop.node.mcpRemoteServers("bot"), ...at.Laptop.node.mcpRemoteServers("coding", undefined, { raw: true })]).toEqual([]);

      // The bot is attached to Laptop, the coding session to nothing: both calls run on Studio, each in the session's own process.
      const place = (attached: string) => pluginPlace({ self: "Studio", attached, computers: served.computers ?? [], directory: undefined }, false, served.atHome === true);
      const who = async (session: string, as: Caller, attached: string) => {
        const p = place(attached) as { at: string; ran?: string };
        const r = await at.Studio.node.mcp!.run(served.server, "whoami", {}, { session, as, callId: crypto.randomUUID(), at: p.at });
        return { on: r.computer, ran: p.ran, ...(JSON.parse(text(r.result)) as { name: string; asked: number; told: boolean }) };
      };
      const asAlpha: Caller = { kind: "session", sessionId: alpha, sessionKind: "bot", bot: "alpha" }, asWork: Caller = { kind: "session", sessionId: work, sessionKind: "coding" };
      const elsewhere = await who(alpha, asAlpha, "Laptop");
      expect(elsewhere).toMatchObject({ on: "Studio", name: "wren", asked: 1, told: true });
      // The answer names the environment it ran on, since that isn't the one in use.
      expect(elsewhere.ran).toContain("ran on Studio");
      expect(await who(work, asWork, "Studio")).toEqual({ on: "Studio", ran: undefined, name: "finch", asked: 1, told: true });
      expect(await who(alpha, asAlpha, "Laptop")).toMatchObject({ name: "wren", asked: 2 });

      // A letter for finch wakes the coding session alone, as the plugin's and its sender's, once.
      const post = (file: string, letter: Record<string, string>) => writeFileSync(join(letters, "in", file), JSON.stringify(letter));
      post("1.json", { to: "finch", from: "Pen pal", text: "The tests are green" });
      await until(() => driver.turns.length === 1, 10_000, "the letter to start a turn");
      expect(driver.turns[0]!.input).toMatchObject({ from: "plugin", pluginId: "letters", sender: "Pen pal", text: "The tests are green" });
      expect(driver.turns[0]!.origin).toBe("plugin");
      const inputs = (id: string) => b.host.history(id).filter((r) => r.type === "input");
      expect([inputs(work).length, inputs(alpha).length]).toEqual([1, 0]);

      // Whom it can reach stands in ListAgents, marked with its name, and SendMessage takes the address.
      const contacts = (elsewhereNow: string[] = []) => new PluginContacts({
        registry: () => studio.registry, session: (id) => (id === alpha ? { id, kind: "bot", bot: "alpha" } : { id, kind: "coding", backend: "moss-code" }), attachedElsewhere: (id) => elsewhereNow.includes(id),
        call: (e, method, args, o) => studio.ph.host.invoke({ pluginId: e.plugin, handler: e.handler, method, args, caller: { kind: "core" }, session: o.session, timeoutMs: o.timeoutMs }),
      });
      const tools = botToolDefs({ host: b.host, bots: b.bots, contacts: contacts([alpha]) }, alpha), tool = (name: string) => tools.find((t) => t.name === name)!;
      expect((await tool("ListAgents").run({})).text).toContain('- letters:pen-pal · Letters · "Pen pal" · "writing" · "Answers wren"');
      const sent = await tool("SendMessage").run({ to: "letters:pen-pal", message: "Thank you" });
      expect(sent).toEqual({ isError: false, text: 'Sent to letters:pen-pal through Letters. It says: "posted". An answer, if any, comes to you as a message of its own.' });
      const out = readdirSync(join(letters, "out"));
      expect(out.map((f) => JSON.parse(readFileSync(join(letters, "out", f), "utf8")))).toEqual([{ from: "wren", to: "pen-pal", text: "Thank you" }]);

      // One it writes to is busy. That call waits; a letter for the same session comes in meanwhile, and another session's goes out.
      const both = contacts([alpha]), waiting = both.send(alpha, "letters:busy-pal", "When you have a minute");
      post("wait.json", { to: "wren", from: "Pen pal", text: "Meanwhile" });
      await until(() => inputs(alpha).length === 1, 10_000, "the letter to the session that waits");
      expect(await both.send(work, "letters:pen-pal", "Hello")).toMatchObject({ said: expect.stringContaining("Sent to letters:pen-pal") });
      expect(await Promise.race([waiting, Promise.resolve("still waiting")])).toBe("still waiting");
      writeFileSync(join(letters, "free"), "");
      expect(await waiting).toMatchObject({ said: expect.stringContaining('"taken"') });

      // It knows which sessions there are, by name alone, and hears one begin and end. One the person turned it off for is over for it, and is sent nothing.
      const heard = () => readFileSync(join(letters, "sessions.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { now?: unknown[]; event?: string; session?: { id: string } });
      expect(heard()[0]!.now).toEqual(expect.arrayContaining([{ id: alpha, kind: "bot", name: "Alpha", bot: "alpha", state: "idle", usedAt: expect.any(Number) }, { id: work, kind: "coding", name: "Work", state: "idle", usedAt: expect.any(Number) }]));
      const extra = "c_extra001";
      b.host.open({ id: extra, kind: "coding", computer: "Studio", title: "Extra" }, new FakeSessionDriver());
      const news = (id: string) => heard().filter((n) => n.session?.id === id).map((n) => n.event);
      await until(() => news(extra).length === 1, 10_000, "the session that began");
      b.host.setOwn(extra, { plugin: { id: "letters", on: false } });
      await until(() => news(extra).length === 2, 10_000, "the session it is turned off for");
      expect(news(extra)).toEqual(["began", "ended"]);
      writeFileSync(join(letters, "names.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(letters, "names.json"), "utf8")), [extra]: "robin" }));
      post("off.json", { to: "robin", from: "Pen pal", text: "Are you there?" });
      // (The file is there a moment before its words are.)
      await until(() => existsSync(join(letters, "failed")) && readFileSync(join(letters, "failed"), "utf8") !== "", 10_000, "the refusal");
      expect(readFileSync(join(letters, "failed"), "utf8")).toBe(`${extra} has letters turned off, so nothing was sent`);
      expect(inputs(extra)).toEqual([]);
      for (const f of ["failed", join("in", "off.json")]) rmSync(join(letters, f));

      // The engine stops and starts again: the same sessions, so the same names; the letter that was read isn't brought again.
      await studio.close();
      studio = await plugins(home, "Studio", () => b.side, kept, false);
      expect((await who(work, asWork, "Studio")).name).toBe("finch");
      expect((await who(alpha, asAlpha, "Laptop")).name).toBe("wren");
      post("2.json", { to: "finch", from: "Pen pal", text: "And one more" });
      await until(() => inputs(work).length === 2, 10_000, "the second letter");
      await flush();
      expect(inputs(work).map((r) => (r as unknown as { input: { text: string } }).input.text)).toEqual(["The tests are green", "And one more"]);
      expect(existsSync(join(letters, "failed"))).toBe(false);

      // Its server ran in the sandbox where there is one, and nothing but its own words would stand in its log.
      expect([new Set(studio.sandboxed), studio.said]).toEqual([new Set([onDarwin]), []]);

      // A session that ended takes its process with it; the other's goes on.
      studio.mcp.sessionEnded(work);
      await until(() => studio.launcher.running().every((r) => r.session !== work), 5_000, "its process to end");
      expect(await who(alpha, asAlpha, "Laptop")).toMatchObject({ name: "wren", asked: 2 });
    } finally {
      await cluster.close();
      await studio.close();
      await laptop.close();
      await b.shutdown();
    }
  }, 60_000);
});
