// What a connector's tools may do, changed by an agent for the person: the default bot's action and a coding session's `Settings`. Every change
// waits for the person's yes on one card, which names the connector, the tools or the group, and from what to what.
import { expect, test } from "bun:test";
import { settingsCall } from "../../src/agents/bridge/settings";
import type { ApprovalRequest } from "../../src/contracts/approval-broker";
import { ContractError } from "../../src/contracts/common";
import { settingsTools, type SettingsTools } from "../../src/settings-list/bot-tools";
import { toolPermissionTools } from "../../src/settings-list/tool-change";

const ROWS = { plugins: [
  { pluginId: "mcp-notion", name: "Notion", server: "notion", connector: true, tools: [
    { name: "search", title: "Search", permission: "allow", readOnly: true }, { name: "fetch", title: "Fetch", permission: "allow", readOnly: true },
    { name: "create_page", title: "Create a page", permission: "ask", readOnly: false }, { name: "delete_page", title: "Delete a page", permission: "deny", readOnly: false },
  ] },
  { pluginId: "office", name: "Office", server: "office", tools: [{ name: "OfficeExecute", permission: "ask", readOnly: false }] },
] };

function chat(who: "bot" | "agent", yes: boolean, over: Partial<SettingsTools> = {}) {
  const cards: ApprovalRequest[] = [], sent: unknown[] = [];
  const d = {
    home: "/nowhere", ...(who === "bot" ? { bot: "alpha" } : {}), session: "s_1", origin: () => "user", granted: () => true, list: { list: async () => [], choiceList: async () => ({ choices: [] }), set: async () => { throw new Error("no entries"); } },
    routines: () => undefined, step: async () => ({ ok: true }), request: async (r: ApprovalRequest) => { cards.push(r); return yes; },
    dispatch: async (method: string, params: unknown) => { if (method !== "tool.permissions") sent.push([method, params]); return method === "tool.permissions" ? ROWS : { ok: true }; },
    ...over,
  } as unknown as SettingsTools;
  const change = async (params: Record<string, unknown>) => who === "bot"
    ? await settingsTools(d).find((t) => t.name === "SettingsAction")!.run({ action: "tool.setPermission", params }) as { text: string; isError: boolean }
    : await settingsCall({ do: "set_tools", ...params }, { tools: [...settingsTools(d), ...toolPermissionTools(d)], readOnly: false });
  return { cards, sent, change, d };
}
const shown = (card: ApprovalRequest) => [(card.fields.title as { text: string }).text, Object.fromEntries((card.fields.detail as { rows: { label: string; value: string }[] }).rows.map((r) => [r.label, r.value]))];

for (const who of ["bot", "agent"] as const) {
  test(`${who}: every change waits for one card: allow, block and ask; the change is made on a yes and not on a no`, async () => {
    for (const [permission, title, now, to, tool, name] of [
      ["allow", "Always allow these tools?", "Ask", "Always allow", "create_page", "Create a page"], ["deny", "Never allow these tools?", "Always allow", "Always block", "search", "Search"], ["ask", "Ask before these tools?", "Always block", "Ask", "delete_page", "Delete a page"],
    ] as const) for (const yes of [true, false]) {
      const c = chat(who, yes);
      const r = await c.change({ server: "notion", tool, permission });
      expect([permission, yes, r.isError, c.cards.length]).toEqual([permission, yes, !yes, 1]);
      expect(shown(c.cards[0]!)).toEqual([title, { Connector: "Notion", Tools: name, Now: now, To: to }]);
      expect(c.sent).toEqual(yes ? [["tool.setPermission", { server: "notion", tools: [tool], permission }]] : []);
      if (!yes) expect(r.text).toContain("didn't allow");
    }
  });

  test(`${who}: several tools, or a group, are one card, and the connector goes by its name too`, async () => {
    const c = chat(who, true);
    await c.change({ server: "notion", tools: ["create_page", "delete_page"], permission: "allow" });
    expect(shown(c.cards[0]!)[1]).toEqual({ Connector: "Notion", Tools: "Create a page, Delete a page", Now: "Ask (1), Always block (1)", To: "Always allow" });
    await c.change({ server: "Notion", group: "read-only", permission: "ask" });
    expect(shown(c.cards[1]!)[1]).toEqual({ Connector: "Notion", Tools: "Read only (2)", Now: "Always allow", To: "Ask" });
    await c.change({ server: "notion", permission: "deny" });
    expect(shown(c.cards[2]!)[1]).toMatchObject({ Tools: "All 4 tools" });
    await c.change({ server: "office", permission: "allow" });
    expect(shown(c.cards[3]!)[1]).toEqual({ Plugin: "Office", Tools: "OfficeExecute", Now: "Ask", To: "Always allow" });
    expect(c.sent.map((s) => (s as [string, { tools: string[] }])[1].tools)).toEqual([["create_page", "delete_page"], ["search", "fetch"], ["search", "fetch", "create_page", "delete_page"], ["OfficeExecute"]]);
  });

  test(`${who}: what is so already, or names nothing there, raises no card and changes nothing`, async () => {
    const c = chat(who, true);
    expect(await c.change({ server: "notion", tool: "search", permission: "allow" })).toEqual({ text: "Already set to Always allow.", isError: false });
    for (const p of [{ server: "slack", permission: "ask" }, { server: "notion", tool: "gone", permission: "ask" }, { server: "notion", permission: "always" }, { server: "notion", tool: "search", group: "read-only", permission: "ask" }, { server: "notion", permission: "ask", confirmed: true }]) expect((await c.change(p)).isError).toBe(true);
    expect([c.cards.length, c.sent]).toEqual([0, []]);
  });
}

test("the card says who wanted it, where the person's message didn't start the turn", async () => {
  const c = chat("bot", false, { origin: () => "bot", started: () => ({ from: "bot", bot: "luna", session: "s_luna", text: "" }) as never, nameOf: () => "Luna" });
  await c.change({ server: "notion", tool: "search", permission: "ask" });
  expect(c.cards).toHaveLength(1);
  expect(JSON.stringify(c.cards[0]!.fields.reason)).toContain("The bot Luna");
});

test("a coding session's agent reads the tools in their two groups; at read only it changes none", async () => {
  const c = chat("agent", true);
  const tools = [...settingsTools(c.d), ...toolPermissionTools(c.d)];
  const say = (input: unknown, readOnly = false) => settingsCall(input, { tools, readOnly });
  expect(JSON.parse((await say({ do: "tools" })).text)).toEqual([{ server: "notion", name: "Notion", connector: true, tools: 4 }, { server: "office", name: "Office", tools: 1 }]);
  expect(JSON.parse((await say({ do: "tools", server: "notion" }, true)).text)).toEqual({ server: "notion", name: "Notion", "read-only": { search: "allow", fetch: "allow" }, "can-change": { create_page: "ask", delete_page: "deny" } });
  expect((await say({ do: "set_tools", server: "notion", tool: "search", permission: "ask" }, true)).isError).toBe(true);
  expect(c.cards).toHaveLength(0);
});

test("a coding session's agent is told why a change of a connector's tools was refused", async () => {
  const why = "That connector was removed meanwhile.";
  const c = chat("agent", true, { dispatch: async (method: string) => { if (method === "tool.permissions") return ROWS; throw new ContractError("refused", why); } });
  expect(await settingsCall({ do: "set_tools", server: "notion", tool: "search", permission: "ask" }, { tools: [...settingsTools(c.d), ...toolPermissionTools(c.d)], readOnly: false }))
    .toEqual({ isError: true, text: `No change made. ${why}` });
});

test("reading the tools over a link that dropped isn't said to have perhaps done something", async () => {
  const c = chat("agent", true, { dispatch: async () => { throw new ContractError("computer_offline", "Beta can't be reached now.", { lostInFlight: true }); } });
  const read = toolPermissionTools(c.d).find((t) => t.name === "ToolPermissions")!;
  expect(await read.run({})).toEqual({ isError: true, text: "No change made. Beta can't be reached now." });
});
