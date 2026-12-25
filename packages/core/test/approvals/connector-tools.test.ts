// A connector's tools: which servers are connectors, what each tool starts at by its server's mark, what the person set over it, and what a
// call does with it at every level, for a bot and for a coding session's agent.
import { describe, expect, test } from "bun:test";
import { type Card, MOSS_METHODS, paramsFor } from "@waifucave/moss-protocol";
import { agentToolJudge } from "../../src/agents/plugin-reach";
import type { AgentSessionFacts } from "../../src/agents/bridge/tools";
import type { ConnectorPermissionSource } from "../../src/agent/mcp/connector-permissions";
import { botApprovalCheck } from "../../src/approvals/bot-check";
import { MossApprovalBroker, type StoredRule } from "../../src/approvals/broker";
import { connectorsWithoutTools, isConnectorServer, startPermission } from "../../src/approvals/connector-tools";
import { ruleKeyHash } from "../../src/approvals/strings";
import { dropPluginServers, noteFirstListing, pluginToolName, pruneDroppedTools, toolPermissionMethods, toolSettingFor } from "../../src/approvals/tool-permissions";
import { EngineToolSettings } from "../../src/approvals/tool-settings";
import { FakeClock } from "../../src/contracts/fakes/clock";
import type { BotSessionContext } from "../../src/bots/service";
import { MAC_PARTS } from "../../src/registry/connector-list";
import type { MethodContext } from "../../src/rpc/handler";
import { connectorPermissionTable, type Settings } from "../../src/settings";

const USER: MethodContext = { caller: { kind: "user", client: "app" } };
const NOTION = "notion", EDITOR = "office";
type Listed = { name: string; title?: string; readOnly?: boolean };
const PAGES: Listed[] = [{ name: "search", title: "Search", readOnly: true }, { name: "fetch", readOnly: true }, { name: "create_page" }, { name: "delete_page" }];

function world(rules: StoredRule[] = [], start: Settings = {} as Settings) {
  let settings = start, tools = PAGES, unmarked = false;
  const listing = () => [
    { server: NOTION, plugin: "mcp-notion", name: "notion", connector: true, ...(unmarked ? { unmarked } : {}), tools },
    { server: EDITOR, plugin: "office", name: "office", tools: [{ name: "OfficeStatus", readOnly: true }, { name: "OfficeExecute" }] },
  ];
  const save = (next: Settings) => { settings = next; };
  const toolSettings = new EngineToolSettings({ read: () => settings, load: () => settings, save, listing });
  const saved = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "ask", rules: { load: () => rules, save: (r) => { rules.length = 0; rules.push(...r); } } });
  const methods = toolPermissionMethods({
    listing, toolSettings, pluginName: (id) => (id === "office" ? "Office" : "Notion"), loadSettings: () => settings, saveSettings: save,
    savedFor: (h) => saved.savedFor(h), forgetSaved: (h, b) => saved.forgetSaved(h, b), unconnected: () => [{ pluginId: "moss/slack", name: "Slack" }],
  });
  const source: ConnectorPermissionSource = { table: () => connectorPermissionTable(settings), readOnly: () => undefined };
  const read = async () => await methods["tool.permissions"]!({}, USER) as { plugins: { server: string; connector?: boolean; tools: { name: string; permission: string; readOnly?: boolean; isNew?: boolean; cardRules: { bot?: string }[] }[] }[]; unconnected: unknown };
  const row = async (server = NOTION) => (await read()).plugins.find((p) => p.server === server)!;
  return {
    methods, listing, read, row, rules,
    settings: () => settings, put: save, list: (t: Listed[], none = false) => { tools = t; unmarked = none; },
    set: (p: Record<string, unknown>) => methods["tool.setPermission"]!({ server: NOTION, ...p }, USER),
    values: async (server = NOTION) => Object.fromEntries((await row(server)).tools.map((t) => [t.name, t.permission])),
    setting: (tool: string) => toolSettingFor(source, listing(), tool),
  };
}

describe("which servers are connectors", () => {
  const record = (id: string, wrapped?: string) => ({ id, provenance: { by: "bundled", at: 1, ...(wrapped === undefined ? {} : { wrapped: { from: wrapped } }) } }) as never;
  test("a service on the web, a server the person brought and their own apps on a Mac are; a plugin's own program is not", () => {
    expect(isConnectorServer(record("moss/google"), { type: "http", url: "https://example.com/mcp" })).toBe(true);
    expect(isConnectorServer(record("acme/crm"), { type: "http", url: "https://example.com/mcp" })).toBe(true);
    expect(isConnectorServer(record("mcp-blender", "mcp-config"), { type: "stdio", command: "blender-mcp" })).toBe(true);
    for (const part of MAC_PARTS) expect([part.plugin, isConnectorServer(record(part.plugin), { type: "stdio", command: "bun" })]).toEqual([part.plugin, true]);
    for (const [id, entry] of [["office", { type: "host" }], ["moss/opensky", { type: "stdio", command: "opensky" }], ["preview", { type: "host" }], ["acme/clock", { type: "stdio", command: "bun" }]] as const) expect([id, isConnectorServer(record(id), entry)]).toEqual([id, false]);
  });

  test("one with no tools listed is said, by its service's name where its plugin has several", () => {
    const http = { type: "http", url: "https://example.com/mcp" };
    const records = [
      { ...record("moss/google") as object, name: "Google", manifest: { contributes: { mcpServers: { gmail: http, "google-calendar": http } } } },
      { ...record("moss/slack") as object, name: { en: "Slack" }, manifest: { contributes: { mcpServers: { slack: http } } } },
      { ...record("office") as object, name: "Office", manifest: { contributes: { mcpServers: { office: { type: "host" } } } } },
    ] as never;
    expect(connectorsWithoutTools(records, [{ plugin: "moss/google", name: "gmail", tools: [{}] }])).toEqual([{ pluginId: "moss/google", name: "Google Calendar" }, { pluginId: "moss/slack", name: "Slack" }]);
  });
});

describe("what a tool starts at, and what the person set", () => {
  test("read only starts at Always allow and the rest at Ask; a plugin's own tools start at Ask whatever their mark", async () => {
    const w = world();
    expect([startPermission(true, true), startPermission(true, undefined), startPermission(undefined, true)]).toEqual(["allow", "ask", "ask"]);
    expect(await w.values()).toEqual({ search: "allow", fetch: "allow", create_page: "ask", delete_page: "ask" });
    expect(await w.values(EDITOR)).toEqual({ OfficeStatus: "ask", OfficeExecute: "ask" });
    expect([(await w.row()).connector, (await w.row(EDITOR)).connector, (await w.row()).tools.map((t) => t.readOnly)]).toEqual([true, undefined, [true, true, false, false]]);
    expect((await w.read()).unconnected).toEqual([{ pluginId: "moss/slack", name: "Slack" }]);
    // Nothing is written for a start value.
    expect(connectorPermissionTable(w.settings())).toEqual({});
  });

  test("Ask on a read-only tool is stored and stays, and is read as Ask wherever the store is read", async () => {
    const w = world();
    await w.set({ tool: "search", permission: "ask" });
    expect(connectorPermissionTable(w.settings())).toEqual({ [NOTION]: { search: "ask" } });
    expect((await w.values()).search).toBe("ask");
    expect(w.setting(pluginToolName(NOTION, "search"))).toEqual({ setting: "ask", readOnly: true });
    await w.set({ tool: "search", permission: "allow" });
    expect((await w.values()).search).toBe("allow");
    // A plugin's own tool keeps its rule: Ask is no value.
    await w.methods["tool.setPermission"]!({ server: EDITOR, tool: "OfficeStatus", permission: "deny" }, USER);
    await w.methods["tool.setPermission"]!({ server: EDITOR, tool: "OfficeStatus", permission: "ask" }, USER);
    expect(connectorPermissionTable(w.settings())[EDITOR]).toBeUndefined();
  });

  test("a tool whose mark goes is Ask by itself where the person set nothing, and stays as they set it where they did", async () => {
    const w = world();
    await w.set({ tool: "fetch", permission: "allow" });
    w.list(PAGES.map(({ name }) => ({ name })));
    expect(await w.values()).toMatchObject({ search: "ask", fetch: "allow" });
    expect(w.setting(pluginToolName(NOTION, "search"))).toEqual({ setting: "ask", readOnly: false });
  });

  test("several tools are set at once; one it doesn't give, or a name beside them, sets none", async () => {
    const w = world();
    await w.set({ tools: ["create_page", "delete_page"], permission: "deny" });
    expect(await w.values()).toEqual({ search: "allow", fetch: "allow", create_page: "deny", delete_page: "deny" });
    for (const p of [{ tools: ["search", "nope"] }, { tools: ["*"] }, { tools: ["search"], tool: "fetch" }]) await expect((async () => w.set({ ...p, permission: "deny" }))()).rejects.toThrow();
    expect((await w.values()).search).toBe("allow");
  });

  test("a phone's call for a group sets those tools and no other, and its rows say which only read", async () => {
    const w = world(), spec = (name: string) => MOSS_METHODS.get(name)!;
    const sent = paramsFor(spec("tool.setPermission"), "remote").parse({ server: NOTION, tools: ["create_page", "delete_page"], permission: "deny" });
    await w.methods["tool.setPermission"]!(sent as never, USER);
    expect(await w.values()).toEqual({ search: "allow", fetch: "allow", create_page: "deny", delete_page: "deny" });
    expect(paramsFor(spec("tool.takeBackRule"), "remote").parse({ server: NOTION, tool: "search" })).toEqual({ server: NOTION, tool: "search" });
    const answer = spec("tool.permissions").result.parse(await w.read()) as { plugins: { connector?: boolean; tools: { readOnly?: boolean }[] }[]; unconnected?: unknown[] };
    expect([answer.plugins[0]!.connector, answer.plugins[0]!.tools.map((t) => t.readOnly), answer.unconnected]).toEqual([true, [true, true, false, false], [{ pluginId: "moss/slack", name: "Slack" }]]);
  });

  test("one that marks none of its tools has them all at Ask, and its row says that it marks none", async () => {
    const w = world();
    expect((await w.row() as { unmarked?: boolean }).unmarked).toBeUndefined();
    w.list(PAGES.map(({ readOnly: _said, ...t }) => t), true);
    expect(await w.values()).toEqual({ search: "ask", fetch: "ask", create_page: "ask", delete_page: "ask" });
    const answer = MOSS_METHODS.get("tool.permissions")!.result.parse(await w.read()) as { plugins: { unmarked?: boolean }[] };
    expect(answer.plugins.map((p) => p.unmarked)).toEqual([true, undefined]);
    await w.set({ tools: PAGES.map((t) => t.name), permission: "allow" });
    expect(new Set(Object.values(await w.values()))).toEqual(new Set(["allow"]));
  });

  test("one that lists nothing for a while and then all its tools again marks none new", async () => {
    const w = world();
    w.put(noteFirstListing(w.settings(), w.listing())!);
    expect(pruneDroppedTools(w.settings(), [{ server: NOTION, tools: [] }])).toBeUndefined();
    expect((await w.row()).tools.some((t) => t.isNew)).toBe(false);
  });

  test("its first listing marks nothing new; a tool it adds is marked new and starts by the rule; the record goes with the plugin", async () => {
    const w = world();
    w.put(noteFirstListing(w.settings(), w.listing())!);
    expect(noteFirstListing(w.settings(), w.listing())).toBeUndefined();
    expect((w.settings().mcp as { toolsListed?: object }).toolsListed).toEqual({ [NOTION]: PAGES.map((t) => t.name) });
    expect((await w.row()).tools.some((t) => t.isNew)).toBe(false);
    w.list([...PAGES, { name: "list_users", readOnly: true }, { name: "move_page" }]);
    expect((await w.row()).tools.filter((t) => t.isNew).map((t) => [t.name, t.permission])).toEqual([["list_users", "allow"], ["move_page", "ask"]]);
    // One it drops, and lists again, is new again.
    w.put(pruneDroppedTools(w.settings(), [{ server: NOTION, tools: PAGES.slice(1) }])!);
    w.list(PAGES);
    expect((await w.row()).tools.filter((t) => t.isNew).map((t) => t.name)).toEqual(["search"]);
    const gone = dropPluginServers(w.settings(), "mcp-notion")!;
    expect(gone.mcp).toMatchObject({ toolsListed: {}, toolsOwner: {} });
  });

  test("a card's Always allow shows on the tool's row, a bot's and the coding sessions' own, and each is taken back there", async () => {
    const rule = (bot?: string): StoredRule => ({ keyHash: ruleKeyHash(`tool:${pluginToolName(NOTION, "create_page")}`), display: "x", computers: ["Studio"], cardId: "c", savedAt: 1, ...(bot === undefined ? {} : { bot }) });
    const w = world([rule("alpha"), rule()]);
    const rules = async () => (await w.row()).tools.find((t) => t.name === "create_page")!.cardRules;
    expect(await rules()).toEqual([{ bot: "alpha", computers: ["Studio"] }, { computers: ["Studio"] }] as never);
    await w.methods["tool.takeBackRule"]!({ server: NOTION, tool: "create_page" }, USER);
    expect((await rules()).map((r) => r.bot)).toEqual(["alpha"]);
  });
});

describe("a call, at every level, by a bot and by a coding session's agent", () => {
  const LEVELS = ["read-only", "ask", "ask-risky", "accept-edits", "automatic"] as const;
  const CODE: AgentSessionFacts = { id: "code_1", kind: "coding", backend: "moss-code", computer: "Studio", root: "/work/shop" };
  const BOT = { botId: "luna", sessionId: "s_luna", kind: "bot", computer: "Studio", offersAlways: true, paths: { scratch: "/tmp" }, caller: { kind: "session", sessionId: "s_luna", sessionKind: "bot", bot: "luna" } } as unknown as BotSessionContext;

  /** One call: whether it ran, how many cards and how often the reviewer was asked. The card is answered with `answer`, or withdrawn. */
  async function call(who: "bot" | "agent", level: (typeof LEVELS)[number], w: ReturnType<typeof world>, tool: string, answer?: "once" | "always", rules: StoredRule[] = []) {
    let reviewed = 0;
    const cards: Card[] = [];
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, reviewer: async () => { reviewed++; return "safe"; }, rules: { load: () => rules, save: (r) => { rules.length = 0; rules.push(...r); } } });
    broker.watch((e) => {
      if (e.type !== "requested") return;
      cards.push(e.card);
      const option = e.card.options.find((o) => o.kind === "approve" && (o.remember === "always") === (answer === "always"));
      if (answer === undefined || option === undefined) broker.cancelSession(e.card.session!);
      else void broker.answer(e.card.id, { optionId: option.id, hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
    });
    const check = botApprovalCheck(broker, { levelOf: () => level, toolSetting: (_c, name) => w.setting(name) });
    const served = pluginToolName(tool.startsWith("Office") ? EDITOR : NOTION, tool);
    let ran: boolean, said = "";
    if (who === "agent") {
      const r = await agentToolJudge(check)(CODE, { computer: "Studio", origin: "user", session: CODE }, { served, input: { query: "lamps" }, callId: "c1" });
      ran = r.allowed; if (!r.allowed) said = r.message;
    } else {
      const r = await check(BOT, () => "user")(served, { query: "lamps" }, { signal: new AbortController().signal, toolUseID: "t", requestId: "r" } as never);
      ran = r?.behavior === "allow"; if (r?.behavior === "deny") said = r.message;
    }
    return { ran, cards: cards.length, reviewed, said, card: cards[0] };
  }

  for (const who of ["bot", "agent"] as const) {
    test(`${who}: a read-only tool runs with no card, one that can change things asks with no reviewer first, and at fully automatic nothing asks`, async () => {
      for (const level of LEVELS) {
        const reads = await call(who, level, world(), "search");
        expect([level, reads.ran, reads.cards]).toEqual([level, true, 0]);
        const changes = await call(who, level, world(), "create_page");
        // Read only changes nothing: refused there, with no card.
        expect([level, changes.ran, changes.cards, changes.reviewed]).toEqual([level, level === "automatic", level === "automatic" || level === "read-only" ? 0 : 1, 0]);
      }
    });

    test(`${who}: a read-only tool the person set to Ask asks at every level below fully automatic; Always allow on one that changes things runs`, async () => {
      const w = world();
      await w.set({ tool: "search", permission: "ask" });
      await w.set({ tool: "create_page", permission: "allow" });
      for (const level of LEVELS) {
        const asks = await call(who, level, w, "search");
        expect([level, asks.ran, asks.cards, asks.reviewed]).toEqual([level, level === "automatic", level === "automatic" ? 0 : 1, 0]);
        const runs = await call(who, level, w, "create_page");
        expect([level, runs.ran, runs.cards]).toEqual([level, true, 0]);
      }
    });

    test(`${who}: a blocked tool is refused at every level, with no card, and it is told that the person blocked it`, async () => {
      const w = world();
      await w.set({ tools: ["search", "create_page"], permission: "deny" });
      for (const level of LEVELS) for (const tool of ["search", "create_page"]) {
        const r = await call(who, level, w, tool);
        expect([level, tool, r.ran, r.cards]).toEqual([level, tool, false, 0]);
        expect(r.said).toContain("blocked this tool in Settings");
      }
    });

    test(`${who}: the card keeps its Always allow, and what it saved answers the next call`, async () => {
      const rules: StoredRule[] = [];
      expect(await call(who, "ask-risky", world(), "create_page", "always", rules)).toMatchObject({ ran: true, cards: 1 });
      expect(rules.map((r) => [r.keyHash, r.bot])).toEqual([[ruleKeyHash(`tool:${pluginToolName(NOTION, "create_page")}`), who === "bot" ? "luna" : undefined]]);
      expect(await call(who, "ask-risky", world(), "create_page", undefined, rules)).toMatchObject({ ran: true, cards: 0 });
    });

    test(`${who}: a plugin's own tool is judged at the level as before, the reviewer included`, async () => {
      expect(await call(who, "ask-risky", world(), "OfficeExecute")).toMatchObject({ ran: true, cards: 0, reviewed: 1 });
      expect(await call(who, "ask", world(), "OfficeExecute")).toMatchObject({ ran: false, cards: 1 });
    });
  }

  test("a tool the connector doesn't list now counts as one that can change things", async () => {
    expect(await call("bot", "ask-risky", world(), "gone_tool")).toMatchObject({ ran: false, cards: 1, reviewed: 0 });
  });
});
