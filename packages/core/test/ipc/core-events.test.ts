import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Caller, MossRole } from "@waifucave/moss-protocol";
import { OWNER_SCOPED_EVENTS, sendCoreEvent } from "../../src/ipc/core-events";
import type { MossConn } from "../../src/ipc/moss";
import { approvalCoreEvents } from "../../src/approvals/core-events";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { registerBotOwnership } from "../../src/runtime-sdk/turn-loop/only-backends";

// Whose bot a bot is, for these rows: its id's own plugin. An engine that another file of this process hasn't ended yet still answers for the bots it doesn't know.
let offOwnership: () => void = () => {};
beforeAll(() => { offOwnership = registerBotOwnership((bot) => ({ known: true, plugin: bot })); });
afterAll(() => offOwnership());

// C-M3 item 2: the `core.event` sender's routing, and the broker's cards as core events.

let seq = 0;
function conn(role: MossRole, areas: string[], extra: { caller?: Caller; hostProcess?: MossConn["hostProcess"]; throws?: boolean } = {}) {
  const got: unknown[] = [];
  const c = {
    connId: ++seq, role, caller: extra.caller ?? { kind: "user", client: "app" }, features: [], clientName: role,
    ...(extra.hostProcess ? { hostProcess: extra.hostProcess } : {}),
    areas: new Set(areas), follows: new Map(), send: () => "x",
    notify: (method: string, params: unknown) => { if (extra.throws) throw new Error("closed"); got.push([method, params]); },
  } as unknown as MossConn;
  return { c, got };
}

const resolved = { type: "card_resolved", ts: 5, id: "card_0a1b2c3d", outcome: "approved", option: "approve" };

describe("the core.event sender", () => {
  test("by role and subscribed area; what parsed is what's sent", () => {
    const app = conn("app", ["approvals"]), quiet = conn("app", []), remote = conn("remote", ["approvals", "devices"]), cli = conn("cli", ["approvals"]);
    const n = sendCoreEvent({ connections: () => [app.c, quiet.c, remote.c, cli.c] }, { ...resolved, secret: "never sent" });
    expect(n).toBe(2);
    expect(app.got).toEqual([["core.event", resolved]]);
    expect(remote.got).toEqual([["core.event", resolved]]);
    expect(quiet.got).toEqual([]);
    expect(cli.got).toEqual([]); // card_resolved isn't the CLI's
  });

  test("a plugin's connection needs the event's capability; a shared host gets none of those", () => {
    const layer = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "luna" } });
    const other = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "noisy" } });
    const shared = conn("plugin-host", ["approvals"], { caller: { kind: "plugin", pluginId: "luna" }, hostProcess: { hostProcess: "shared" } });
    const caps = (id: string) => (id === "luna" ? ["approvals"] : []);
    const pending = { type: "card_pending", ts: 1, card: { id: "card_0a1b2c3d", kind: "tool", computer: "Studio", origin: "user", issuedAt: 1, expiresAt: null, options: [{ id: "approve", kind: "approve" }] } };
    expect(sendCoreEvent({ connections: () => [layer.c, other.c, shared.c], pluginCapabilities: caps }, pending)).toBe(1);
    expect(layer.got).toHaveLength(1);
    expect(sendCoreEvent({ connections: () => [layer.c] }, pending)).toBe(0); // no registry: no capability
  });

  test("the pairing's four words reach the user's terminal only: the app, a plugin's layer and every other role hear the step and the name", () => {
    const words = ["maple", "orbit", "velvet", "canyon"];
    const app = conn("app", ["devices"]), cli = conn("cli", ["devices"], { caller: { kind: "user", client: "cli" } });
    // A CLI a bot's or an agent's session runs is role `cli` too (its caller is that session): it is no one's terminal.
    const botCli = conn("cli", ["devices"], { caller: { kind: "session", sessionId: "ses_abcdef12", sessionKind: "bot" } });
    const agentCli = conn("cli", ["devices"], { caller: { kind: "session", sessionId: "ses_abcdef34", sessionKind: "coding" } });
    const layer = conn("layer", ["devices"], { caller: { kind: "plugin", pluginId: "luna" } });
    const remote = conn("remote", ["devices"]), host = conn("plugin-host", ["devices"], { caller: { kind: "plugin", pluginId: "luna" }, hostProcess: { hostProcess: "own", pluginId: "luna" } as never });
    const step = { type: "pairing_changed", ts: 3, pairingId: "pair_1", step: "words", peerName: "Pixel", words };
    sendCoreEvent({ connections: () => [app.c, cli.c, botCli.c, agentCli.c, layer.c, remote.c, host.c], pluginCapabilities: () => ["devices.manage"] }, step);
    const sent = (x: { got: unknown[] }) => (x.got[0] as [string, Record<string, unknown>] | undefined)?.[1];
    expect(sent(cli)).toEqual(step);
    for (const other of [app, layer, botCli, agentCli]) {
      expect(sent(other)).toEqual({ type: "pairing_changed", ts: 3, pairingId: "pair_1", step: "words", peerName: "Pixel" });
      expect(JSON.stringify(other.got)).not.toContain("maple");
    }
    // Whoever else is let through (the schema's roles are app, cli and layer) never gets them either.
    for (const other of [remote, host]) expect(JSON.stringify(other.got)).not.toContain("maple");
    // The caller's object is not changed by the cut.
    expect(step.words).toEqual(words);
  });

  test("a plugin's own events (its host half's ui.send, its store's changes) reach only that plugin's own layer", () => {
    const luna = conn("layer", ["plugins"], { caller: { kind: "plugin", pluginId: "luna" } });
    const sol = conn("layer", ["plugins"], { caller: { kind: "plugin", pluginId: "sol" } });
    const child = conn("layer", ["plugins"], { caller: { kind: "plugin", pluginId: "luna/extra" } });
    const app = conn("app", ["plugins"]);
    const host = conn("plugin-host", ["plugins"], { caller: { kind: "plugin", pluginId: "luna" }, hostProcess: { hostProcess: "own", pluginId: "luna" } as never });
    const all = { connections: () => [luna.c, sol.c, child.c, app.c, host.c] };
    const message = { type: "plugin_ui_message", ts: 1, pluginId: "luna", event: "stage", value: { v: 1 } };
    expect(sendCoreEvent(all, message)).toBe(1);
    expect(luna.got).toEqual([["core.event", message]]);
    const changed = { type: "plugin_store_changed", ts: 2, pluginId: "luna", key: "stage" };
    expect(sendCoreEvent(all, changed)).toBe(1);
    expect(luna.got).toHaveLength(2);
    for (const other of [sol, child, app, host]) expect(other.got).toEqual([]);
  });

  test("unknown, session-scoped and malformed events aren't sent, with fixed log lines; a closed connection doesn't stop the rest", () => {
    const lines: string[] = [];
    const bad = conn("app", ["approvals"], { throws: true }), app = conn("app", ["approvals"]);
    const r = { connections: () => [bad.c, app.c], log: (l: string) => lines.push(l), now: () => 77 };
    expect(sendCoreEvent(r, { type: "made_up" })).toBe(0);
    expect(sendCoreEvent(r, { type: "card_resolved", id: "card_0a1b2c3d", outcome: "nope" })).toBe(0);
    expect(lines).toEqual(['[core.event] not a core event, not sent: "made_up"', "[core.event] a card_resolved event didn't parse; not sent"]);
    expect(sendCoreEvent(r, { type: "card_resolved", id: "card_0a1b2c3d", outcome: "denied" })).toBe(1);
    expect(app.got).toEqual([["core.event", { type: "card_resolved", ts: 77, id: "card_0a1b2c3d", outcome: "denied" }]]);
  });

  test("an owner-scoped event is refused without a `to`; a plugin never learns which device answered a card", () => {
    const lines: string[] = [];
    const app = conn("app", ["computers", "browser", "approvals"]);
    const layer = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "luna" } });
    const r = { connections: () => [app.c, layer.c], log: (l: string) => lines.push(l), pluginCapabilities: () => ["approvals"] };
    const out = { type: "terminal_output", ts: 1, terminalId: "t1", data: "hi" };
    expect(sendCoreEvent(r, out)).toBe(0);
    expect(lines).toEqual(["[core.event] a terminal_output event belongs to its owner and came with no `to`; not sent"]);
    for (const t of ["terminal_output", "tab_changed", "tab_closed", "cdp_event", "tool_output", "tree_changed"]) expect(OWNER_SCOPED_EVENTS.has(t)).toBe(true);
    expect(sendCoreEvent(r, { type: "tab_closed", ts: 1 } as never, {})).toBe(0);
    const answered = { ...resolved, device: "f".repeat(32) };
    expect(sendCoreEvent(r, answered)).toBe(2);
    expect(app.got.at(-1)).toEqual(["core.event", answered]);
    expect(layer.got.at(-1)).toEqual(["core.event", resolved]);
  });

  test("only the connections the caller names", () => {
    const a = conn("app", ["approvals"]), b = conn("app", ["approvals"]);
    expect(sendCoreEvent({ connections: () => [a.c, b.c] }, resolved, { to: (c) => c === b.c })).toBe(1);
    expect(a.got).toEqual([]);
  });
});

describe("the broker's cards as core events", () => {
  test("requested: the sealed card to the app, its meta to plugins with approvals; resolved to every one", async () => {
    const clock = new FakeClock();
    const broker = new MossApprovalBroker({ clock, levels: () => "ask" });
    const app = conn("app", ["approvals"]), layer = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "luna" } });
    const r = { connections: () => [app.c, layer.c], pluginCapabilities: () => ["approvals"] };
    const off = approvalCoreEvents(broker, (e, o) => sendCoreEvent(r, e, o), () => clock.now());
    const pending = broker.request({
      kind: "tool", session: "s1", origin: "user", bot: "luna", computers: ["Studio"], effect: "execute",
      fields: { title: { type: "text", text: "Run a command" }, command: { type: "code", code: "make", language: "sh" } },
    });
    await Bun.sleep(0);
    const [[, requested]] = app.got as [[string, { type: string; card: { id: string; hash: string; fields: unknown } }]];
    expect(requested.type).toBe("card_requested");
    expect(requested.card.fields).toMatchObject({ command: { code: "make" } });
    const [[, meta]] = layer.got as [[string, { type: string; card: Record<string, unknown> }]];
    expect(meta.type).toBe("card_pending");
    expect(meta.card.fields).toBeUndefined();
    broker.cancelSession("s1");
    await pending;
    expect(app.got.at(-1)).toEqual(["core.event", { type: "card_resolved", ts: clock.now(), id: requested.card.id, outcome: "cancelled" }]);
    expect(layer.got.at(-1)).toEqual(app.got.at(-1));
    off();
  });
});

describe("a card is heard by its own bot's plugin and any plugin with approvals.all, no other (no id decides it)", () => {
  const raise = (bot: string | undefined) => ({
    kind: "tool" as const, session: "s1", origin: "user" as const, ...(bot === undefined ? {} : { bot }), computers: ["Studio"], effect: "execute" as const,
    fields: { title: { type: "text" as const, text: "Run a command" } },
  });
  function setup() {
    const clock = new FakeClock();
    const broker = new MossApprovalBroker({ clock, levels: () => "ask" });
    const luna = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "luna" } });
    const lunaPart = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "luna/extra" } });
    const sol = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "sol" } });
    // Any plugin with `approvals.all` hears every card, the bundled island or a copy of it under another id; the tree's name alone is no key.
    const tree = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "moss/island" } });
    const copy = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "mirror-island" } });
    const treeWithout = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "moss/other" } });
    const allAlone = conn("layer", ["approvals"], { caller: { kind: "plugin", pluginId: "all-alone" } });
    const app = conn("app", ["approvals"]);
    const holds: Record<string, string[]> = { "all-alone": ["approvals.all"], "moss/island": ["approvals", "approvals.all"], "mirror-island": ["approvals", "approvals.all"] };
    const r = { connections: () => [luna.c, lunaPart.c, sol.c, tree.c, copy.c, treeWithout.c, allAlone.c, app.c], pluginCapabilities: (id: string) => holds[id] ?? ["approvals"] };
    const off = approvalCoreEvents(broker, (e, o) => sendCoreEvent(r, e, o), () => clock.now());
    return { broker, luna, lunaPart, sol, tree, copy, treeWithout, allAlone, app, off };
  }
  const types = (got: unknown[]) => (got as [string, { type: string }][]).map(([, e]) => e.type);

  test("luna's bot's card: luna's layers and the tree hear it pending and resolved; sol does not", async () => {
    const w = setup();
    const p = w.broker.request(raise("luna"));
    await Bun.sleep(0);
    expect(types(w.luna.got)).toEqual(["card_pending"]);
    expect(types(w.lunaPart.got)).toEqual(["card_pending"]);
    expect(types(w.tree.got)).toEqual(["card_pending"]);
    expect(types(w.copy.got)).toEqual(["card_pending"]);
    expect(types(w.treeWithout.got)).toEqual([]);
    expect(types(w.allAlone.got)).toEqual([]); // approvals.all without approvals hears nothing of it
    expect(types(w.sol.got)).toEqual([]);
    expect(types(w.app.got)).toEqual(["card_requested"]); // the sealed card to the app is unchanged
    w.broker.cancelSession("s1");
    await p;
    expect(types(w.luna.got)).toEqual(["card_pending", "card_resolved"]);
    expect(types(w.tree.got)).toEqual(["card_pending", "card_resolved"]);
    expect(types(w.sol.got)).toEqual([]);
    w.off();
  });

  test("a plugin's bot is `<plugin>/<name>`: its card reaches that plugin's tree, matched on top-level ids", async () => {
    const w = setup();
    const p = w.broker.request(raise("luna/bot"));
    await Bun.sleep(0);
    expect(types(w.luna.got)).toEqual(["card_pending"]);
    expect(types(w.lunaPart.got)).toEqual(["card_pending"]);
    expect(types(w.sol.got)).toEqual([]);
    w.broker.cancelSession("s1");
    await p;
    w.off();
  });

  test("a card with no bot (the user's own session) reaches the tree alone", async () => {
    const w = setup();
    const p = w.broker.request(raise(undefined));
    await Bun.sleep(0);
    expect(types(w.tree.got)).toEqual(["card_pending"]);
    expect(types(w.luna.got)).toEqual([]);
    expect(types(w.sol.got)).toEqual([]);
    w.broker.cancelSession("s1");
    await p;
    w.off();
  });
});
