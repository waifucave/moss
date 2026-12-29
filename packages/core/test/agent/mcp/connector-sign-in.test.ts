// A connector (a plugin's remote MCP server) that asks for an OAuth sign-in, end to end in one process: the real plugin registry and
// host, the engine's own client (`HttpMcpOpener`), the sessions' tool door (`PluginMcp`), the one set of sign-in doors
// (`McpOAuthDoors`), the plugins' sign-ins (`plugin.auth.*`) and the session's card, against a made-up connector and sign-in service on
// this computer, shown under the made-up name `notes.example`. Dummy values only; the "browser" is the fixture's own.
import { ConnectorTasks } from "../../../src/runtime-sdk/turn-loop/connector-tasks";
import { startCurrentServer, type CurrentServer } from "../../fixtures/current-mcp-server";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryMcpOAuthStore, mcpOAuthTokenAccount, refreshMcpOAuthToken } from "@waifucave/clover-agent-runtime/mcp-auth";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import type { Caller, PluginAuthView } from "@waifucave/moss-protocol";
import { ConnectorSignIns } from "../../../src/agent/mcp/connector-sign-in";
import { MOSS_MCP_CLIENT_DOCUMENT, MOSS_MCP_CLIENT_METADATA_URL } from "../../../src/agent/mcp/client-document";
import { McpOAuthDoors } from "../../../src/agent/mcp/oauth-doors";
import { MossApprovalBroker } from "../../../src/approvals/broker";
import { ConnectorSignInCards } from "../../../src/approvals/connector-sign-in-card";
import { HttpMcpOpener } from "../../../src/computers/http-mcp";
import { FakeApprovalBroker } from "../../../src/contracts/fakes/approval-broker";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import { MemorySecretStore } from "../../../src/contracts/fakes/secret-store";
import { Secret } from "../../../src/contracts/secret-store";
import { filePluginSettings } from "../../../src/plugin-host/api/settings";
import { startPluginHost } from "../../../src/plugin-host/daemon-host";
import { openPluginRegistry } from "../../../src/registry/open";
import { createPluginAuth } from "../../../src/runtime-sdk/plugin-auth";
import { PluginMcp } from "../../../src/runtime-sdk/turn-loop/plugin-mcp";
import { startFixtureAs, type FixtureAsOptions } from "../../fixtures/mcp-oauth-fixture-as";

const PLUGIN = "notes-tools", ID = PLUGIN, SITE = "https://notes.example", URL_ = `${SITE}/mcp`;
const BOT: Caller = { kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" } as Caller;

const ends: (() => Promise<void> | void)[] = [];
afterAll(async () => { for (const end of ends.reverse()) await end(); });

async function until<T>(what: string, f: () => T | undefined | Promise<T | undefined>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`${what}: not within ${ms} ms`);
    await Bun.sleep(20);
  }
}

/** `open`: this many methods answer without a bearer (a connector that lets anybody say hello). `key`: the only bearer it takes. */
async function world(o: { as?: FixtureAsOptions; /** One of MOSS's own parts with a sign-in for a person's own app, and what they filled in. */ own?: { appId?: string; secret?: string; port: number; issuer?: string; host?: "localhost" }; headers?: Record<string, string>; open?: readonly string[]; key?: string; addedFrom?: string; current?: CurrentServer; /** The kept sign-ins can't be read. */ unread?: boolean; /** The tools it has now, for one that takes a key, and how it says one isn't there. */ has?: () => { tools: string[]; gone: "error" | "result" } } = {}) {
  const service = startFixtureAs(o.as);
  const requests: { method?: string; auth: string | null }[] = [];
  const here = (s: string) => s.replaceAll(SITE, service.origin).replaceAll(encodeURIComponent(SITE), encodeURIComponent(service.origin)), there = (s: string) => s.replaceAll(service.origin, SITE).replaceAll(encodeURIComponent(service.origin), encodeURIComponent(SITE));
  /** The world outside: `notes.example` is the fixture. */
  const outside = async (raw: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(raw instanceof Request ? raw.url : raw);
    if (!url.startsWith(SITE)) throw new Error(`nothing else is reached: ${new URL(url).host}`);
    const auth = new Headers(init?.headers).get("authorization");
    if (url === URL_ && init?.method !== "DELETE") {
      const m = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: { protocolVersion?: string; name?: string } };
      requests.push({ method: m.method, auth });
      const answer = (result: unknown) => m.id === undefined ? new Response(null, { status: 202 }) : Response.json({ jsonrpc: "2.0", id: m.id, result });
      if (auth === null ? o.open?.includes(m.method) : auth === o.key) {
        const has = o.has?.();
        if (has !== undefined && m.method === "tools/list") return answer({ tools: has.tools.map((name) => ({ name, inputSchema: { type: "object" } })) });
        if (has !== undefined && m.method === "tools/call" && !has.tools.includes(m.params!.name!)) {
          return has.gone === "result" ? answer({ isError: true, content: [{ type: "text", text: `MCP error -32602: Tool ${m.params!.name} not found` }] })
            : Response.json({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: `Unknown tool: ${m.params!.name}` } });
        }
        return answer(m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" } } : m.method === "tools/list" ? { tools: [{ name: "whoami", inputSchema: { type: "object" } }] } : { content: [{ type: "text", text: "by key" }] });
      }
      if (o.key !== undefined) return new Response("no", { status: 401 });
      // A server of the current protocol behind the same sign-in: whoever the fixture lets in is answered by that one.
      if (o.current !== undefined && auth !== null) {
        const asked = await fetch(here(url), { method: "POST", headers: { authorization: auth, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
        if (asked.status !== 401) return fetch(o.current.url, init);
      }
    }
    const body = typeof init?.body === "string" ? here(init.body) : init?.body instanceof URLSearchParams ? new URLSearchParams([...init.body].map(([k, v]) => [k, here(v)])) : init?.body;
    const res = await fetch(here(url), { ...init, ...(body === undefined || body === null ? {} : { body }) });
    const headers = new Headers([...res.headers].map(([k, v]) => [k, there(v)] as [string, string]));
    headers.delete("content-length");
    return new Response(res.status === 202 || res.status === 204 ? null : there(await res.text()), { status: res.status, headers });
  };

  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-connector-")));
  const part = o.own !== undefined, ID = part ? "moss/notes-tools" : PLUGIN, bundled = join(home, "bundled");
  const folder = part ? join(bundled, "moss", "plugins", PLUGIN) : join(home, "plugins", PLUGIN);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "moss.json"), JSON.stringify({
    manifest: 1, ...(part ? {} : { id: PLUGIN, version: "1.0.0" }), name: "Notes", engines: { moss: `^${PLUGIN_API_VERSION}` },
    contributes: { mcpServers: { notes: { type: "http", url: URL_, ...(o.headers === undefined ? {} : { headers: o.headers }),
      ...(part ? { oauth: { clientId: "${setting:appId}", clientSecret: "${secret:appSecret}", scopes: ["read"], issuer: o.own!.issuer ?? SITE, callbackPort: o.own!.port, ...(o.own!.host === undefined ? {} : { callbackHost: o.own!.host }) } } : {}) } } },
    ...(part ? { settings: { appId: { type: "string", title: "App id", required: true }, appSecret: { type: "secret", title: "App secret" } } } : {}),
  }));
  if (part) writeFileSync(join(bundled, "moss", "moss.json"), JSON.stringify({ manifest: 1, id: "moss", name: "MOSS", version: "1.0.0" }));
  const secrets = new MemorySecretStore();
  if (o.own?.appId !== undefined) filePluginSettings(home).write(ID, { account: { appId: o.own.appId }, device: {}, bot: {} });
  if (o.own?.secret !== undefined) await secrets.set({ owner: { kind: "plugin", pluginId: ID }, name: "appSecret" }, new Secret(o.own.secret));
  const registry = (await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, settleMs: 50, ...(part ? { bundledDirs: [bundled] } : {}) })).registry;
  const host = await startPluginHost({ home, computer: "Studio", registry, secrets });

  const lines: string[] = [];
  const log = (l: string) => void lines.push(l);
  const events: PluginAuthView[] = [];
  const opened: string[] = [];
  const kept = createMemoryMcpOAuthStore();
  let unread = o.unread === true;
  const store: typeof kept = { ...kept, read: async (account) => { if (unread) throw new Error("the keychain didn't answer"); return kept.read(account); } };
  let mcp: PluginMcp | undefined;
  const signIns: ConnectorSignIns = new ConnectorSignIns({
    doors: () => doors, store, refresh: (r) => refreshMcpOAuthToken({ ...r, fetch: outside as typeof fetch }), nameOf: () => "Notes",
    changed: (id, server) => { void auth.announceConnector(id, server); cards.asks(id, server); }, relist: (id, servers) => void mcp?.relist(id, servers),
    ended: (id, server, why) => cards.ended(id, server, why),
    dropped: (id, server) => cards.dropped(id, server),
  });
  const doors = new McpOAuthDoors({
    home, store: () => store, fetch: outside as typeof fetch, log,
    onSignInChanged: (url) => signIns.signInChanged(url), onLoginEnded: (url, how) => signIns.loginEnded(url, how),
  });
  const auth = createPluginAuth({
    registry, secrets: {} as never, pluginSecrets: secrets, modelProviders: () => [], changed: (_id, view) => void events.push(view), log,
    connectors: { servers: () => ["notes"], signIns },
  });
  const clock = new FakeClock();
  const broker = new MossApprovalBroker({ clock, levels: () => "ask-risky" });
  const cards = new ConnectorSignInCards({
    broker: () => broker, sessionOf: (id) => (id === "b_alpha" ? { bot: "alpha" } : undefined), log,
    waiting: (id, server) => (signIns.waits(id, server) === undefined ? undefined : { name: "Notes", site: signIns.siteOf(id, server)! }),
    signIn: async (_session, id, server) => { opened.push((await signIns.signIn(id, server)).authorizeUrl); },
  });
  const settings = filePluginSettings(home);
  const http = new HttpMcpOpener({ registry, settings: (id) => settings.read(id), secrets: (id) => host.pluginSecrets.forPlugin(id), fetch: outside as never, localFetch: outside as never, signIns, log });
  const told: string[] = [];
  const tasks = new ConnectorTasks({
    file: join(home, "run", "connector-tasks.json"), now: Date.now, nameOf: () => "Notes", log, ask: (q) => mcp!.askAbout(q), card: () => undefined, withdraw: () => {}, openPage: async () => {},
    host: () => ({ get: (id: string) => ({ id, kind: "bot", status: "idle" }), list: () => [], openQuestions: () => [], runsNowHere: () => true, watch: () => () => {}, recordCore: () => {}, taskEnded: () => {},
      taskStarted: (_s: string, _t: string, info: { note?: () => string | undefined }) => { note = info.note!; }, deliver: async (_id: string, input: { text: string }) => void told.push(input.text) }) as never,
  });
  let note: () => string | undefined = () => undefined;
  mcp = new PluginMcp({
    tasks: () => tasks, registry, host: host.host, http, self: () => "Studio", log, signInNeeded: (id, server) => signIns.waits(id, server),
    onSignInNeeded: ({ pluginId, server, as }) => (as.kind === "session" ? cards.missed(as.sessionId, pluginId, server) : undefined),
  });
  ends.push(async () => { tasks.close(); mcp!.close(); doors.dispose(); await host.close(); service.close(); rmSync(home, { recursive: true, force: true }); });
  await mcp.refresh();
  const before = requests.length;
  if (o.addedFrom !== undefined) cards.addedFrom(o.addedFrom, ID);
  if (!part) await registry.approve(ID, registry.get(ID)!.treeHash!);
  await until("running", () => (registry.get(ID)?.state === "running" ? true : undefined));
  await mcp.refresh();
  const mcpNow = mcp;
  const browser = async (url: string) => {
    expect(url.startsWith(`${SITE}/authorize?`)).toBe(true);
    const page = await fetch(here(url), { redirect: "manual" });
    expect((await fetch(there(page.headers.get("location")!), { redirect: "manual" })).status).toBe(200);
  };
  return {
    id: ID, service, requests, before, lines, events, opened, store, signIns, doors, auth, clock, broker, cards, mcp: mcpNow, registry,
    told, note: () => note(), readable: (v: boolean) => { unread = !v; },
    tools: () => mcpNow.servers("bot").find((s) => s.plugin === ID)?.tools.map((t) => t.name),
    call: (tool = "whoami") => mcpNow.call({ server: mcpNow.servers("bot").find((s) => s.plugin === ID)?.server ?? "notes-tools-notes", tool, input: {}, as: BOT, session: "b_alpha" } as never),
    /** The person's browser: the sign-in page says yes. */
    browser,
    /** The person's browser, where they say no on the page. */
    refuses: async (url: string) => {
      const back = new URL(there((await fetch(here(url), { redirect: "manual" })).headers.get("location")!));
      back.searchParams.delete("code");
      back.searchParams.set("error", "access_denied");
      await fetch(back, { redirect: "manual" });
    },
    card: () => broker.cards()[0],
    signedIn: async () => browser((await signIns.signIn(ID, "notes")).authorizeUrl),
    /** Every token and code of the run stays out of what was logged and told. */
    quiet: async () => {
      const raw = await store.read(mcpOAuthTokenAccount(URL_));
      const said = JSON.stringify([lines, events]);
      const kept = raw === null ? [] : [...raw.matchAll(/(?:at|rt)-[\w-]{10,}/g)].map((m) => m[0]);
      return [...kept, "code_challenge", "state="].every((x) => !said.includes(x));
    },
  };
}

describe("a connector that asks for a sign-in", () => {
  test("nothing reaches it before the yes; then it waits as a sign-in, and after the sign-in its tools are there", async () => {
    const w = await world();
    expect(w.before).toBe(0);
    expect(w.tools()).toBeUndefined();
    expect(await w.auth.list(ID)).toEqual([{ index: 0, method: "oauth-pkce", state: "signed-out" }]);
    expect(w.events.at(-1)?.state).toBe("signed-out");
    expect(w.mcp.signInsNeeded("bot")).toEqual([{ plugin: ID, server: "notes" }]);
    expect(w.mcp.signInsNeeded("coding", "moss-code")).toEqual([{ plugin: ID, server: "notes" }]);
    expect(w.mcp.waitsFor(ID)).toEqual({ why: "sign-in", server: "notes" });

    const started = await w.auth.signIn(ID, 0);
    expect(started.state).toBe("refreshing");
    expect((await w.auth.list(ID))[0]!.state).toBe("refreshing");
    await w.browser(started.authorizeUrl!);
    expect(await until("its tools", () => w.tools())).toEqual(["whoami", "step_up"]);
    expect(await w.auth.list(ID)).toEqual([{ index: 0, method: "oauth-pkce", state: "signed-in" }]);
    expect(w.mcp.signInsNeeded("bot")).toEqual([]);
    expect(w.mcp.waitsFor(ID)).toBeUndefined();
    expect((await w.call()).content).toEqual([{ type: "text", text: "PONG-ok-read" }]);
    expect(await w.quiet()).toBe(true);
  }, 60_000);

  test("a no on the sign-in's own page is said as a no, and the next press signs in", async () => {
    const w = await world();
    const { authorizeUrl } = await w.auth.signIn(w.id, 0);
    await w.refuses(authorizeUrl!);
    await until("the refusal", async () => ((await w.auth.list(w.id))[0]?.state === "failed" ? true : undefined));
    expect((await w.auth.list(w.id))[0]!.reason).toBe("The sign-in was refused on its page.");
    await w.signedIn();
    await until("its tools", () => w.tools());
  }, 60_000);

  test("a token that ended is renewed by itself, once; a sign-in that ended is said as such, and signing in again brings it back", async () => {
    const w = await world();
    await w.signedIn();
    await until("its tools", () => w.tools());
    w.service.expireAllAccessTokens();
    const posts = w.service.tokenPosts.length;
    expect((await w.call()).content).toEqual([{ type: "text", text: "PONG-ok-read" }]);
    expect(w.service.tokenPosts.slice(posts)).toEqual(["refresh_token"]);

    // The service knows neither the token nor its registration any more.
    w.service.expireAllAccessTokens();
    w.service.forgetRegistrations();
    await expect(w.call()).rejects.toThrow("Notes needs the person to sign in again");
    expect(await w.auth.list(ID)).toEqual([{ index: 0, method: "oauth-pkce", state: "expired", reason: "The sign-in ended." }]);
    // Its tools stay known, so the agent hears why, and the session shows it.
    expect(w.tools()).toEqual(["whoami", "step_up"]);
    expect(w.card()?.fields?.title).toEqual({ type: "text", text: "Sign in to this connector?" });
    expect(await w.quiet()).toBe(true);
  }, 60_000);

  test("signing out takes the sign-in back here and at the service; it waits for one again", async () => {
    const w = await world();
    await w.signedIn();
    await until("its tools", () => w.tools());
    await w.auth.signOut(ID, 0);
    expect(await w.store.read(mcpOAuthTokenAccount(URL_))).toBeNull();
    expect(w.service.revokedViaEndpoint.length).toBeGreaterThan(0);
    await until("signed out", async () => ((await w.auth.list(ID))[0]?.state === "signed-out" ? true : undefined));
    await expect(w.call()).rejects.toThrow("Notes needs the person to sign in first");
  }, 60_000);

  test("one that speaks the current protocol does so once signed in; a sign-in that ends while it works is asked for once, and the work goes on after it", async () => {
    const current = startCurrentServer();
    ends.push(async () => current.close());
    const w = await world({ current });
    expect(w.tools()).toBeUndefined();
    await w.signedIn();
    await until("its tools", () => (w.tools()?.includes("slow") ? true : undefined));
    expect(current.seen.map((s) => s.method)).toEqual(["server/discover", "tools/list"]);
    expect((await w.call("slow")).content).toMatchObject([{ text: expect.stringContaining("in the background") }]);
    await until("asked on", () => (current.seen.some((s) => s.method === "tasks/get") ? true : undefined));

    w.service.expireAllAccessTokens();
    w.service.forgetRegistrations();
    await until("its card", () => w.card());
    await until("said on its row", () => (w.note() === "Waits for your sign-in" ? true : undefined));
    const refused = w.requests.length;
    await until("asked again meanwhile", () => (w.note() === "Waits for your sign-in" && w.requests.length >= refused ? true : undefined));
    await Bun.sleep(2_500);
    expect(w.broker.cards()).toHaveLength(1);
    await w.signedIn();
    current.tasks.set([...current.tasks.keys()][0]!, { status: "completed", result: { content: [{ type: "text", text: "All of it is in." }] } });
    await until("the end", () => w.told[0], 30_000);
    expect(w.told).toEqual(["Notes: All of it is in."]);
    expect(await w.quiet()).toBe(true);
  }, 60_000);

  test("one that lets anybody say hello and list is asked at the call", async () => {
    const w = await world({ open: ["initialize", "notifications/initialized", "tools/list"] });
    expect(w.tools()).toEqual(["whoami"]);
    expect(await w.auth.list(ID)).toEqual([]);
    await expect(w.call()).rejects.toThrow("Notes needs the person to sign in first");
    expect((await w.auth.list(ID))[0]!.state).toBe("signed-out");
    await w.signedIn();
    await until("a call answers", async () => ((await w.call().catch(() => undefined))?.content[0] as { text?: string } | undefined)?.text === "PONG-ok-read" ? true : undefined);
  }, 60_000);

  test("where the kept sign-ins can't be read, one that needs none is listed and used as ever; one that needs one says so, and nobody is asked to sign in again", async () => {
    const open = await world({ open: ["initialize", "notifications/initialized", "tools/list"], unread: true });
    expect(open.tools()).toEqual(["whoami"]);
    await expect(open.call()).rejects.toThrow("Notes's sign-in couldn't be read just now. Try again later.");
    expect(await open.auth.list(ID)).toEqual([]);
    open.readable(true);
    await open.signedIn();
    await until("a call answers", async () => ((await open.call().catch(() => undefined))?.content[0] as { text?: string } | undefined)?.text === "PONG-ok-read" ? true : undefined);
    open.readable(false);
    await expect(open.call()).rejects.toThrow("couldn't be read just now");
    expect(open.signIns.waitingOf(ID)).toEqual([]);
    open.readable(true);
    expect((await open.call()).content).toEqual([{ type: "text", text: "PONG-ok-read" }]);
    const key = await world({ headers: { Authorization: "Bearer dummy-key" }, key: "Bearer dummy-key", unread: true });
    expect((await key.call()).content).toEqual([{ type: "text", text: "by key" }]);
  }, 60_000);

  // A connector is listed once and the engine runs for weeks: a maker's change would otherwise stand until the next start.
  test("a tool its maker renamed since: the old name is answered as gone, and the server is listed again", async () => {
    let has: { tools: string[]; gone: "error" | "result" } = { tools: ["whoami"], gone: "error" };
    const w = await world({ key: "Bearer k", headers: { Authorization: "Bearer k" }, has: () => has });
    expect(w.tools()).toEqual(["whoami"]);
    has = { tools: ["who_am_i"], gone: "error" };
    await expect(w.call("whoami")).rejects.toThrow("Unknown tool: whoami");
    await until("the new list", () => (w.tools()?.join() === "who_am_i" ? true : undefined), 5_000);
    // And where the server says it in the tool's own answer.
    has = { tools: ["me"], gone: "result" };
    expect((await w.call("who_am_i")).isError).toBe(true);
    await until("the list after that", () => (w.tools()?.join() === "me" ? true : undefined), 5_000);
    expect((await w.call("me")).content).toEqual([{ type: "text", text: "by key" }]);
  }, 60_000);

  test("one that takes a plain key goes on as it was: no sign-in, and a wrong key is said to be one", async () => {
    const good = await world({ headers: { Authorization: "Bearer dummy-key" }, key: "Bearer dummy-key" });
    expect(good.tools()).toEqual(["whoami"]);
    expect((await good.call()).content).toEqual([{ type: "text", text: "by key" }]);
    expect(await good.auth.list(ID)).toEqual([]);
    const wrong = await world({ headers: { Authorization: "Bearer dummy-wrong" }, key: "Bearer dummy-key" });
    expect(wrong.tools()).toBeUndefined();
    expect(await wrong.auth.list(ID)).toEqual([]);
    expect(wrong.requests.every((r) => r.auth === "Bearer dummy-wrong")).toBe(true);
  }, 60_000);

  test("a call that needs a wider sign-in says so", async () => {
    const w = await world();
    await w.signedIn();
    await until("its tools", () => w.tools());
    await expect(w.call("step_up")).rejects.toThrow("the person's sign-in doesn't cover it");
    expect((await w.auth.list(ID))[0]!.state).toBe("signed-in");
  }, 60_000);

  test("one that takes no app it doesn't know says what to do instead", async () => {
    const w = await world({ as: { dcr: false } });
    await expect(w.auth.signIn(ID, 0)).rejects.toThrow("add the connector again with that");
  }, 60_000);

  test("removing it takes its sign-in away, unless another server uses the same one", async () => {
    const w = await world();
    await w.signedIn();
    await until("its tools", () => w.tools());
    await w.signIns.removed(ID, () => true);
    expect(await w.store.read(mcpOAuthTokenAccount(URL_))).not.toBeNull();
    w.signIns.auth(ID, "notes", URL_, {});
    await w.signIns.removed(ID, () => false);
    expect(await w.store.read(mcpOAuthTokenAccount(URL_))).toBeNull();
  }, 60_000);
});

describe("the session's card", () => {
  const press = async (w: Awaited<ReturnType<typeof world>>, option: string) => { const c = w.card()!; expect(await w.broker.answer(c.id, { optionId: option, hash: c.hash, proof: { via: "sealed-frame", frame: w.broker.frameChannel(c.id)!, input: "click", at: w.clock.now() } } as never, { role: "app" })).toBe("accepted"); };

  test("a call asks once; Sign in opens the page, and the card goes once it is done", async () => {
    const w = await world({ open: ["initialize", "notifications/initialized", "tools/list"] });
    await w.call().catch(() => undefined);
    await w.call().catch(() => undefined);
    expect(w.broker.cards()).toHaveLength(1);
    const card = w.card()!;
    expect(card).toMatchObject({ kind: "change", change: "connector-sign-in", session: "b_alpha", bot: "alpha" });
    expect(card.fields.source).toEqual({ type: "rows", rows: [{ label: "Connector", value: "Notes", name: true }, { label: "Address", value: "notes.example" }] });
    expect(card.options.map((x) => x.label)).toEqual(["Not now", "Sign in"]);
    await press(w, "sign-in");
    await w.browser(await until("the page opened", () => w.opened[0]));
    await until("signed in", async () => ((await w.auth.list(ID))[0]?.state === "signed-in" ? true : undefined));
    expect(w.broker.cards()).toHaveLength(0);
  }, 60_000);

  test("one added from a session is asked for there as soon as its server wants a sign-in; one added elsewhere is not", async () => {
    const here = await world({ addedFrom: "b_alpha" });
    expect(here.broker.cards().map((c) => c.session)).toEqual(["b_alpha"]);
    expect((await world()).broker.cards()).toHaveLength(0);
  }, 60_000);

  test("Not now is kept for that session until it was signed in once", async () => {
    const w = await world({ open: ["initialize", "notifications/initialized", "tools/list"] });
    await w.call().catch(() => undefined);
    await press(w, "later");
    const again = await w.call().then(() => "", (e: Error) => e.message);
    expect(w.broker.cards()).toHaveLength(0);
    // With no card, the call doesn't say one is shown.
    expect(again).toContain("They sign in under Settings, Keys and sign-ins.");
    expect(again).not.toContain("MOSS shows them");
    expect(w.opened).toEqual([]);
    await w.signedIn();
    await until("signed in", async () => ((await w.auth.list(ID))[0]?.state === "signed-in" ? true : undefined));
    await w.auth.signOut(ID, 0);
    await until("asked again", async () => { await w.call().catch(() => undefined); return w.card(); });
  }, 60_000);

  test("signed out while the page it opened still waits, the next call asks again", async () => {
    const w = await world({ open: ["initialize", "notifications/initialized", "tools/list"] });
    await w.call().catch(() => undefined);
    await press(w, "sign-in");
    await until("its page", () => w.opened[0]);
    await w.auth.signOut(w.id, 0);
    await Bun.sleep(100);
    expect(w.card()).toBeUndefined();
    await w.call().catch(() => undefined);
    await until("asked again", () => w.card(), 3_000);
  }, 60_000);

  test("a sign-in that can't start is said on the next card", async () => {
    const w = await world({ as: { dcr: false }, open: ["initialize", "notifications/initialized", "tools/list"] });
    await w.call().catch(() => undefined);
    const first = w.card()!.id;
    await press(w, "sign-in");
    const next = await until("the next card", () => (w.card() !== undefined && w.card()!.id !== first ? w.card() : undefined));
    expect(JSON.stringify(next.fields.what)).toContain("If it gives out a key or token");
  }, 60_000);
});

describe("a service that lets only registered apps in, reached with the person's own app", () => {
  const secret = "dummy-secret-1";
  const ready = async (own: { appId?: string; secret?: string; issuer?: string; host?: "localhost" }, holds: string | undefined = own.secret) => {
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    return world({ own: { ...own, port }, as: { dcr: false, preregistered: [{ clientId: "own-app", ...(holds === undefined ? {} : { clientSecret: holds }), redirectUris: [`http://${own.host ?? "127.0.0.1"}:${port}/callback`] }] } });
  };

  test("its page's id and secret sign it in, the token is renewed with them, and the secret is said nowhere", async () => {
    const w = await ready({ appId: " own-app ", secret });
    const { authorizeUrl } = await w.signIns.signIn(w.id, "notes");
    expect([new URL(authorizeUrl).searchParams.get("client_id"), new URL(authorizeUrl).searchParams.get("scope")]).toEqual(["own-app", "read"]);
    await w.browser(authorizeUrl);
    expect(await until("its tools", () => w.tools())).toEqual(["whoami", "step_up"]);
    w.service.expireAllAccessTokens();
    const posts = w.service.tokenPosts.length;
    expect((await w.call()).content).toEqual([{ type: "text", text: "PONG-ok-read" }]);
    expect(w.service.tokenPosts.slice(posts)).toEqual(["refresh_token"]);
    expect([await w.quiet(), JSON.stringify([w.lines, w.events]).includes(secret)]).toEqual([true, false]);
  }, 60_000);

  // Google's servers are such: they greet and list for anybody. The setup's last step is "sign in under Sign-ins", so one has to be there.
  test("one that greets and lists for anybody still offers Sign in once it is on, and says signed in once that is done", async () => {
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const w = await world({ own: { appId: "own-app", secret, port }, open: ["initialize", "notifications/initialized", "tools/list"],
      as: { dcr: false, preregistered: [{ clientId: "own-app", clientSecret: secret, redirectUris: [`http://127.0.0.1:${port}/callback`] }] } });
    expect(await until("its sign-in", async () => { const rows = await w.auth.list(w.id); return rows.length > 0 ? rows : undefined; }, 5_000)).toEqual([{ index: 0, method: "oauth-pkce", state: "signed-out" }]);
    expect(w.mcp.signInsNeeded("bot")).toEqual([{ plugin: w.id, server: "notes" }]);
    await w.signedIn();
    await until("signed in", async () => ((await w.auth.list(w.id))[0]?.state === "signed-in" ? true : undefined));
    expect(w.mcp.signInsNeeded("bot")).toEqual([]);
    expect((await w.call()).content).toEqual([{ type: "text", text: "PONG-ok-read" }]);
  }, 60_000);

  // Slack, Canva and Meta give one port to the way back. A person who closed the page and presses again gets a new page.
  test("one broken off in the browser is started again at once, on its app's one port, and the second page signs in", async () => {
    const w = await ready({ appId: "own-app", secret });
    await until("its sign-in", async () => ((await w.auth.list(w.id)).length > 0 ? true : undefined));
    await w.auth.signIn(w.id, 0);
    const second = await w.auth.signIn(w.id, 0);
    // The first one's end is not the second's: the row waits on, and nothing says it failed.
    await Bun.sleep(100);
    expect(await w.auth.list(w.id)).toEqual([{ index: 0, method: "oauth-pkce", state: "refreshing" }]);
    expect(w.events.filter((e) => e.state === "failed")).toEqual([]);
    await w.browser(second.authorizeUrl!);
    expect(await until("its tools", () => w.tools())).toEqual(["whoami", "step_up"]);
    expect(await w.auth.list(w.id)).toEqual([{ index: 0, method: "oauth-pkce", state: "signed-in" }]);
  }, 60_000);

  test("signing out while its page is still open leaves it waiting, with no failure said", async () => {
    const w = await ready({ appId: "own-app", secret });
    await until("its sign-in", async () => ((await w.auth.list(w.id)).length > 0 ? true : undefined));
    await w.auth.signIn(w.id, 0);
    await w.auth.signOut(w.id, 0);
    await Bun.sleep(100);
    expect(await w.auth.list(w.id)).toEqual([{ index: 0, method: "oauth-pkce", state: "signed-out" }]);
    expect(w.events.filter((e) => e.state === "failed")).toEqual([]);
  }, 60_000);

  test("a service that takes no way back but localhost is given that one", async () => {
    const w = await ready({ appId: "own-app", secret, host: "localhost" });
    const { authorizeUrl } = await w.signIns.signIn(w.id, "notes");
    expect(new URL(new URL(authorizeUrl).searchParams.get("redirect_uri")!).hostname).toBe("localhost");
    await w.browser(authorizeUrl);
    expect(await until("its tools", () => w.tools())).toEqual(["whoami", "step_up"]);
  }, 60_000);

  test("an app without a secret signs in with its id alone", async () => {
    const w = await ready({ appId: "own-app" });
    await w.browser((await w.signIns.signIn(w.id, "notes")).authorizeUrl);
    expect(await until("its tools", () => w.tools())).toEqual(["whoami", "step_up"]);
  }, 60_000);

  test("without an id nothing is asked of the service", async () => {
    const w = await ready({ secret });
    expect([w.tools(), w.signIns.waits(w.id, "notes"), w.requests, w.service.tokenPosts]).toEqual([undefined, undefined, [], []]);
    expect(w.lines.join("\n")).toContain("App id");
    // It waits for the person's value, not for a listing MOSS would try again by itself.
    expect(w.mcp.waitsFor(w.id)).toEqual({ why: "value", name: "appId" });
  }, 60_000);

  test("a sign-in service that isn't the one the plugin names gets no secret", async () => {
    const w = await ready({ appId: "own-app", secret, issuer: "https://elsewhere.example" });
    await expect(w.signIns.signIn(w.id, "notes")).rejects.toThrow("couldn't start");
    expect(w.service.tokenPosts).toEqual([]);
  }, 60_000);
});

test("a service that reads who asks at an address is given MOSS's own, whose way back it takes with any port", async () => {
  const w = await world({ as: { cimd: true, dcr: false, cimdDocuments: { [MOSS_MCP_CLIENT_METADATA_URL]: { ...MOSS_MCP_CLIENT_DOCUMENT, redirect_uris: [...MOSS_MCP_CLIENT_DOCUMENT.redirect_uris] } } } });
  const { authorizeUrl } = await w.signIns.signIn(ID, "notes");
  expect(new URL(authorizeUrl).searchParams.get("client_id")).toBe("https://moss.waifucave.com/oauth-client.json");
  await w.browser(authorizeUrl);
  expect(await until("its tools", () => w.tools())).toEqual(["whoami", "step_up"]);
}, 60_000);
