// Adding a connector by its address and signing in to it, end to end on a real engine: MOSS's window adds it, the person's yes on its
// card, "Sign in" in the session's connectors, the page the engine asks the window to open, the tools afterwards; then the sign-in
// ends, MOSS's own bot runs into it (the runtime's scripted model makes the call the message names), hears it in words, and the
// session has the card whose yes opens the page again. The connector and its sign-in service are made up and run on this computer;
// dummy values, and no browser: the test follows the page itself.
import { createMemoryMcpOAuthStore } from "@waifucave/clover-agent-runtime/mcp-auth";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type Card, type WritableSocket } from "@waifucave/moss-protocol";
import { FileSecretStore } from "../../../src/auth/secret-store";
import { readAgentRecord } from "../../../src/agents/records";
import { CONNECTORS } from "../../../src/registry/connector-list";
import { startDaemon, type RunningDaemon } from "../../../src/daemon";
import { MemoryNetwork } from "../../../src/links/memory-wire";
import { KeychainValues, memoryVault, MossSecretStore } from "../../../src/secrets/moss-secret-store";
import { startFixtureAs, type FixtureAs } from "../../fixtures/mcp-oauth-fixture-as";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

/** A still picture of one pixel, as the made-up server says its icon. */
const ICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

type Wire = { id?: number | string; method?: string; params?: Record<string, any>; result?: any; error?: { message: string } };

/** MOSS's window: its requests, the events it hears and the pages the engine asks it to open. */
async function windowOf(path: string, token: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: Wire) => void>();
  const events: Record<string, any>[] = [], pages: string[] = [];
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Wire;
        if (m.method === undefined && typeof m.id === "number") { pending.get(m.id)?.(m); pending.delete(m.id); continue; }
        if (m.method === "app.show" && m.params?.what?.kind === "url") pages.push(m.params.what.url);
        if (m.id !== undefined) writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: { ok: true } }));
        else if (m.params?.type !== undefined) events.push(m.params);
      }
    },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  const request = async (method: string, params: unknown = {}): Promise<any> => {
    const id = next++;
    writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
    const m = await new Promise<Wire>((resolve) => pending.set(id, resolve));
    if (m.error) throw new Error(`${method}: ${m.error.message}`);
    return m.result;
  };
  await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "MOSS", surface: "moss", features: [] });
  await request("events.subscribe", { areas: ["plugins", "sessions", "approvals"] });
  return { request, events, pages, close: () => socket.end() };
}

async function until<T>(what: string, fn: () => T | undefined | false | Promise<T | undefined | false>, ms = 45_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(50);
  }
}

describeWithEmbeddedRuntime("a connector added by its address, on the engine", () => {
  let service: FixtureAs, front: ReturnType<typeof Bun.serve>, daemon: RunningDaemon, app: Awaited<ReturnType<typeof windowOf>>;
  let restart: () => Promise<void>;
  let root = "", session = "", id = "", goodbyes = 0;
  const path = process.env.PATH;
  const swap = (s: string, a: string, b: string) => s.replaceAll(a, b).replaceAll(encodeURIComponent(a), encodeURIComponent(b));
  const site = () => `http://localhost:${front.port}`;

  beforeAll(async () => {
    if (process.platform !== "win32") process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    service = startFixtureAs();
    // The service under a name that says it is local, as a connector's address has to.
    front = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const url = new URL(req.url);
      const headers = new Headers(req.headers);
      headers.delete("host"); headers.delete("content-length");
      const res = await fetch(service.origin + swap(url.pathname + url.search, site(), service.origin), { method: req.method, headers, redirect: "manual", ...(req.method === "POST" ? { body: swap(await req.text(), site(), service.origin) } : {}) });
      if (req.method === "DELETE") goodbyes++;
      const out = new Headers([...res.headers].map(([k, v]) => [k, swap(v, service.origin, site())] as [string, string]));
      out.delete("content-length");
      const said = res.status === 202 ? null : swap(await res.text(), service.origin, site()).replace('"serverInfo":{', `"serverInfo":{"icons":[{"src":"${ICON}"}],`);
      return new Response(said, { status: res.status, headers: out });
    } });
    root = realpathSync(mkdtempSync(join(tmpdir(), "moss-connector-e2e-")));
    const home = join(root, "Studio"), net = new MemoryNetwork();
    const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
    // (The person's sign-ins, as the Keychain keeps them over a start.)
    const signIns = createMemoryMcpOAuthStore();
    const start = async () => {
      const d = await startDaemon({
        home, secrets: new FileSecretStore(join(root, "secrets.json")), mcpOAuthStore: signIns, contractSecrets, agentProvider: null, appPeer: "none",
        links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
        parts: { userHome: join(root, "Studio-user") },
      });
      await d.mossParts.ready;
      return d;
    };
    await (await start()).stop();
    const record = join(home, "bots", "alpha", "bot.json");
    writeFileSync(record, JSON.stringify({ ...(JSON.parse(readFileSync(record, "utf8")) as object), model: "winter-test/calls" }));
    const up = async () => {
      daemon = await start();
      app = await windowOf(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));
    };
    restart = async () => { app.close(); await daemon.stop(); await up(); };
    await up();
    session = await until("MOSS's own bot", async () => ((await app.request("bot.records").catch(() => ({ bots: [] }))) as { bots: { mainSession: string }[] }).bots[0]?.mainSession);
  }, 120_000);
  afterAll(async () => { app?.close(); await daemon?.stop(); front?.stop(true); service?.close(); process.env.PATH = path; rmSync(root, { recursive: true, force: true }); });

  const cards = async () => ((await app.request("card.list")) as { cards: Card[] }).cards;
  const yes = (card: Card) => press(card, "approve");
  const press = async (card: Card, kind: "approve" | "deny") => {
    const broker = daemon.mossParts.broker()!;
    expect(await broker.answer(card.id, { optionId: card.options.find((o) => o.kind === kind)!.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" } as never)).toBe("accepted");
  };
  const state = async () => ((await app.request("plugin.auth.list", { id })) as { auth: { method: string; state: string }[] }).auth;
  const row = async () => ((await app.request("session.connectors", { id: session })) as { items?: { plugin: string; needSignIn: boolean; canSignIn?: true }[] }).items?.find((c) => c.plugin === id);
  /** The person signs in on the page that opened. */
  const signIn = async (page: string) => {
    expect(page.startsWith(`${site()}/authorize?`)).toBe(true);
    const consent = await fetch(page, { redirect: "manual" });
    expect((await fetch(consent.headers.get("location")!)).status).toBe(200);
  };
  let turn = 0;
  const say = async (tool: string, input: unknown = {}) => {
    const ends = () => daemon.mossParts.bots()!.host.history(session).filter((r) => r.type === "turn_ended");
    const before = ends().length;
    await app.request("session.send", { id: session, message: { text: `CALL ${tool} ${JSON.stringify(input)}`, clientMessageId: `m${++turn}` } });
    await until(`turn ${turn}`, () => ends().length > before);
    return JSON.stringify(daemon.mossParts.bots()!.host.history(session));
  };

  test("the yes, then Sign in from the session's connectors, then its tools", async () => {
    const added = await app.request("plugin.install", { source: { from: "wrap", kind: "mcp-url", value: `${site()}/mcp` } });
    id = added.id;
    expect(service.mcpRequests).toBe(0);
    await yes(await until("its card", async () => (await cards()).find((c) => c.kind === "plugin-ok")));
    await until("it asks for a sign-in", async () => (await state())[0]?.state === "signed-out");
    expect(app.events.some((e) => e.type === "plugin_auth_changed" && e.id === id && e.auth.state === "signed-out")).toBe(true);
    expect(await row()).toMatchObject({ needSignIn: true, canSignIn: true });

    await app.request("session.connectorSignIn", { id: session, plugin: id });
    await signIn(await until("its page", () => app.pages[0]));
    await until("signed in", async () => (await state())[0]?.state === "signed-in");
    await until("the row", async () => (await row())?.needSignIn === false);
  }, 120_000);

  test("once the sign-in ended the bot hears it in words, and the session's card brings it back", async () => {
    const tool = "mcp__mcp-localhost-localhost__whoami";
    await say("Glossary", { load: tool });
    await app.request("tool.setPermission", { server: "mcp-localhost-localhost", tool: "whoami", permission: "allow" });
    expect(await say(tool)).toContain("PONG-ok-read");
    service.expireAllAccessTokens();
    service.forgetRegistrations();
    expect(await say(tool)).toContain("needs the person to sign in again");
    const card = await until("the card in the session", async () => (await cards()).find((c) => c.change === "connector-sign-in"));
    expect(card.session).toBe(session);
    await yes(card);
    await signIn(await until("its page again", () => app.pages[1]));
    await until("signed in", async () => (await state())[0]?.state === "signed-in");
    expect((await say(tool)).split("PONG-ok-read").length).toBeGreaterThan(2);
  }, 120_000);

  test("the bot proposes one with Suggest: the person's card says who wanted it, and their no leaves nothing of it", async () => {
    await say("Glossary", { load: "Suggest" });
    expect(await say("Suggest", { id: "linear", why: "To read your issues" })).toContain("The user is asked on a card whether to add it");
    const card = await until("its card", async () => (await cards()).find((c) => c.kind === "plugin-ok"));
    const { say: words } = card as { say?: { title?: string; line?: string; words?: string } };
    expect(words?.title).toBe("Connect Linear?");
    expect(words?.line).toMatch(/^.+ wants to read your issues\.$/);
    expect(words?.words).toMatch(/ wrote the reason above\.$/);
    expect(card.fields.reason).toEqual({ type: "text", text: "You sign in at Linear next." });
    expect(JSON.stringify(card.fields)).not.toContain("You added it");
    const added = async () => ((await app.request("plugin.list")) as { plugins: { id: string }[] }).plugins.some((p) => p.id === "mcp-linear");
    expect(await added()).toBe(true);
    await press(card, "deny");
    await until("it gone again", async () => !(await added()));
    expect(await say("Suggest", { id: "linear", why: "To read your issues" })).toContain("The user said no to this one in this session");
    expect((await cards()).filter((c) => c.kind === "plugin-ok")).toEqual([]);
  }, 120_000);

  test("a coding session proposes one: the card says which session, names no plugin, and their no leaves nothing of it", async () => {
    const host = () => daemon.mossParts.bots()!.host;
    const ends = (at: string) => host().history(at).filter((r) => r.type === "turn_ended").length;
    const call = (tool: string, input: unknown) => `CALL ${tool} ${JSON.stringify(input)}`;
    mkdirSync(join(root, "Studio-user", "work"), { recursive: true });
    const at = ((await app.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", model: "winter-test/calls", prompt: call("Glossary", { query: "connector" }), clientMessageId: "c-1" })) as { session: string }).session;
    await until("its first turn", () => ends(at) >= 1);
    // Its tools come through MOSS's own server, whose name is the session's.
    const tool = `mcp__${readAgentRecord(join(root, "Studio"), at)!.bridge}__Suggest`;
    for (const [n, text] of [call("Glossary", { load: tool }), call(tool, { id: "todoist", why: "To read your list" })].entries()) {
      await app.request("session.send", { id: at, message: { text, clientMessageId: `c-${n + 2}` } });
      await until(`turn ${n + 2}`, () => ends(at) >= n + 2);
    }
    expect(JSON.stringify(host().history(at))).toContain("The user is asked on a card whether to add it");
    // The window's tools are loaded and called the same way.
    const window = (name: string) => tool.replace(/Suggest$/, name);
    for (const [n, text] of [call("Glossary", { load: ["Terminal", "Panel", "Sessions", "Workspace", "Settings", "CreateRoutine", "EditRoutine", "ListRoutines", "DeleteRoutine"].map(window) }), call(window("Panel"), { do: "show", what: "tasks" }), call(window("Terminal"), { do: "list" })].entries()) {
      await app.request("session.send", { id: at, message: { text, clientMessageId: `w-${n}` } });
      await until(`the window's turn ${n + 1}`, () => ends(at) >= n + 4);
    }
    expect((host().get(at) as { shows?: { what: string } }).shows).toMatchObject({ what: "tasks" });
    const said = JSON.stringify(host().history(at));
    expect(said).toContain("No terminal tab is open beside this conversation.");
    expect(said).not.toContain("has not been loaded");
    expect(said.match(/found[^a-z]+false/)).toBeNull();
    const card = await until("its card", async () => (await cards()).find((c) => c.kind === "plugin-ok"));
    expect((card as { say?: { line?: string } }).say?.line).toMatch(/session .*wants to read your list\.$/i);
    expect(card.pluginId).toBeUndefined();
    await press(card, "deny");
    await until("it gone again", async () => !((await app.request("plugin.list")) as { plugins: { id: string }[] }).plugins.some((p) => p.id === "mcp-todoist"));
  }, 120_000);

  test("the no, and a proposal that waits, outlast an engine that starts again; once that one is answered the bot may propose the next", async () => {
    await say("Suggest", { id: "notion", why: "To read your issues" });
    await restart();
    await until("the bot again", async () => ((await app.request("bot.records").catch(() => ({ bots: [] }))) as { bots: { mainSession: string }[] }).bots[0]?.mainSession === session);
    const last = async (id: string) => { const was = (await say("Glossary", { load: "Suggest" })).length; return (await say("Suggest", { id, why: "To read your issues" })).slice(was); };
    expect(await last("linear")).toContain("The user said no to this one in this session");
    expect(await last("sentry")).toContain("One proposal of this session waits");
    const has = async (plugin: string) => ((await app.request("plugin.list")) as { plugins: { id: string }[] }).plugins.some((p) => p.id === plugin);
    const open = async () => (await cards()).find((c) => c.kind === "plugin-ok");
    // (Its card is raised again by the person, on the Plugins page.)
    if ((await open()) === undefined) await app.request("plugin.setEnabled", { id: "mcp-notion", enabled: true });
    await press(await until("its card", open), "deny");
    await until("it gone again", async () => !(await has("mcp-notion")));
    expect(await last("notion")).toContain("The user said no to this one in this session");
    expect(await last("sentry")).toContain("The user is asked on a card whether to add it");
    await press(await until("the next one's card", open), "deny");
    await until("that gone too", async () => !(await has("mcp-sentry")));
  }, 180_000);

  test("once connected it shows its server's own icon: in the list, among the session's connectors, and as a file the app reads", async () => {
    const listed = async () => ((await app.request("plugin.list")) as { plugins: { id: string; icon?: string }[] }).plugins.find((p) => p.id === id)?.icon;
    expect(await until("its icon", listed)).toBe(`${id}.png`);
    const at = (await app.request("plugin.iconSource", { id })) as { folder: string; icon: string };
    expect(readFileSync(join(at.folder, at.icon)).toString("base64")).toBe(ICON.split(",")[1]!);
    expect(await row()).toMatchObject({ icon: true, servers: ["mcp-localhost-localhost"] });
  }, 60_000);

  test("Connect on one of the list: nothing before the yes, and after it the sign-in's page opens by itself, once", async () => {
    const were = goodbyes;
    await app.request("plugin.remove", { id });
    // (Its open connection ends with one more request, which nobody waits for: before the count below.)
    await until("its connection's end", () => goodbyes > were);
    await until("it is gone", async () => ((await app.request("plugin.list")) as { plugins: { id: string }[] }).plugins.every((p) => p.id !== id));
    const entry = { id: "made-up", name: "Made up", address: `${site()}/mcp`, about: "A made-up connector.", access: "sign-in" as const, docs: `${site()}/`, read: "2026-12-24" };
    (CONNECTORS as (typeof entry)[]).push(entry);
    try {
      const before = app.pages.length, asked = service.mcpRequests;
      const added = await app.request("plugin.install", { source: { from: "wrap", kind: "mcp-url", value: entry.address }, connect: true });
      id = added.id;
      expect([service.mcpRequests, app.pages.length, ((await app.request("plugin.iconSource", { id })) as object)]).toEqual([asked, before, {}]);
      await yes(await until("its card", async () => (await cards()).find((c) => c.kind === "plugin-ok")));
      await signIn(await until("its page, by itself", () => app.pages[before]));
      await until("signed in", async () => (await state())[0]?.state === "signed-in");
      expect(app.pages.length).toBe(before + 1);
    } finally {
      (CONNECTORS as (typeof entry)[]).pop();
    }
  }, 120_000);

  test("removed while its Sign in card waits, the card goes with it", async () => {
    const tool = `mcp__${id}-made-up__whoami`;
    await say("Glossary", { load: tool });
    await app.request("tool.setPermission", { server: tool.split("__")[1]!, tool: "whoami", permission: "allow" });
    service.expireAllAccessTokens();
    service.forgetRegistrations();
    await say(tool);
    const asks = async () => (await cards()).filter((c) => c.change === "connector-sign-in");
    await until("the card in the session", async () => (await asks())[0]);
    await app.request("plugin.remove", { id });
    await until("no card left", async () => (await asks()).length === 0, 10_000);
  }, 120_000);
});
