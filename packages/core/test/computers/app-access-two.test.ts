// The whole way of a bot's OpenSky call to another environment (computers/mcp.ts to tree/service.ts), with the real node on both ends
// and a stand-in for OpenSky that asks before it acts: no card for the call, one for the app, where the bot is; with an older MOSS on
// either end, the call's own card as before.
import { afterEach, describe, expect, test } from "bun:test";
import { LINK_FEATURE_APP_ACCESS, type Caller, type Card, type Level } from "@waifucave/moss-protocol";
import { AccessLink, callRunsOn, peerSession } from "../../src/approvals/app-access-link";
import { AccessQuestion, AppAccess, type AccessRow } from "../../src/approvals/app-access";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { withCardWaits } from "../../src/approvals/card-waits";
import { FileMcpTicks, mcpTicksPath } from "../../src/computers/mcp-ticks";
import { parseMcpToolName, type McpResult, type McpServerPlacement } from "../../src/computers/mcp";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answersFor, makePhone } from "../tree/answer-support";
import { Cluster, until, type TestComputer } from "../tree/cluster-support";

const BOT: Caller = { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" };
type Name = "Studio" | "Laptop";

let cluster: Cluster | undefined;
const closing: (() => void)[] = [];
afterEach(() => { for (const c of closing.splice(0)) c(); cluster?.close(); });

/** Studio and Laptop, each with OpenSky; `o.features`: what each names on its link. */
async function world(o: { features?: Partial<Record<Name, readonly string[]>>; asks?: boolean; level?: Level; blocked?: boolean } = {}) {
  const phone = await makePhone();
  const c = cluster = new Cluster();
  const cards: Record<Name, Card[]> = { Studio: [], Laptop: [] };
  /** The cards for a call itself, which the calling side shows and signs. */
  const callCards: string[] = [];
  const acted: string[] = [];
  const by: Partial<Record<Name, { access: AppAccess; link: AccessLink; broker: MossApprovalBroker; pc: TestComputer }>> = {};
  const homes = { Studio: mkdtempSync(join(tmpdir(), "two-studio-")), Laptop: mkdtempSync(join(tmpdir(), "two-laptop-")) };
  for (const n of ["Studio", "Laptop"] as const) {
    mkdirSync(join(homes[n], "levels"), { recursive: true });
    writeFileSync(mcpTicksPath(homes[n]), JSON.stringify({ plugins: {}, servers: {} }));
    const ticks = new FileMcpTicks(mcpTicksPath(homes[n]));
    ticks.installed("moss/opensky");
    const listed = { server: "opensky", plugin: "moss/opensky", name: "opensky", tools: [{ name: "js", inputSchema: { type: "object" as const } }], scope: "both" as const, ...(o.asks === false ? {} : { asksPerApp: ["js"] }) };
    const pc = await c.add(n, {
      answers: () => answersFor(phone),
      askUser: () => async (need, ctx) => { callCards.push(`${n}: ${need.method} on ${need.computer}`); return phone.ask(need, ctx); },
      mcp: () => ({
        placement: (s: string): McpServerPlacement | undefined => (s === "opensky" ? { name: s, kind: "local", computers: [] } : undefined),
        fields: () => ({}), scratch: () => `home/${n}`, ticks,
        localServers: () => [{ server: "opensky", plugin: "moss/opensky", bundled: true }],
        listing: () => [listed], known: (plugin: string, name: string) => (plugin === "moss/opensky" ? { server: name } : undefined),
        ...(o.blocked === true ? { setting: () => ({ setting: "deny" as const, message: "js is blocked in Settings" }) } : {}),
        // As the daemon answers it: the tool asks, and the calling side shows the questions.
        perApp: ({ tool, device, session, level }: { tool: string; device: string; session: string; level: Level }) => {
          if (o.asks === false || parseMcpToolName(tool)?.server !== "opensky" || by[n]?.link.with(device) !== true) return false;
          by[n]!.access.judged(peerSession(device, session), level);
          return true;
        },
        // OpenSky: it asks whether the calling session may use TextEdit, and acts only then.
        call: async (call: { as: Caller; session: string; input: Record<string, unknown> }): Promise<McpResult> => {
          const me = by[n]!;
          const who = call.as.kind === "peer" ? await me.link.asker(call.as.device, call.session) : undefined;
          const q = AccessQuestion.parse({ version: 1, kind: "app", id: "com.apple.TextEdit", name: "TextEdit", system: "mac", action: call.input.action ?? "click", session: call.session });
          const said = await me.access.ask(q, who ?? { session: call.session, agent: "an agent elsewhere", waits: false });
          if (said === "accept") acted.push(n);
          return { content: [{ type: "text", text: said }] };
        },
      }),
    });
    await pc.node.registry.setLevel(n, o.level ?? "ask", { via: "terminal" });
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "ask" });
    broker.setBotNames((id) => (id === "alpha" ? "Alpha" : undefined));
    broker.watch((e) => { if (e.type === "requested") cards[n].push(e.card); });
    let rows: AccessRow[] = [];
    const access = new AppAccess({ store: { load: () => rows, save: (r) => { rows = [...r]; } }, broker: () => broker, computer: () => n, now: () => 1 });
    const nameOf = (device: string) => [...c.computers.values()].find((x) => x.device === device)?.name as Name | undefined;
    const link = new AccessLink({
      transport: c.net.endpoint(pc.device), mayCall: () => true, features: (d) => o.features?.[nameOf(d)!] ?? [LINK_FEATURE_APP_ACCESS], access,
      conversation: (s) => (n === "Studio" && s === "s_alpha" ? { bot: "alpha", waits: false } : undefined), nameOf, broker: () => broker, tell: () => {},
      // As the engine joins them.
      holds: (device, session) => pc.node.mcp!.cardFor(device, session),
    });
    closing.push(() => link.close());
    by[n] = { access, link, broker, pc };
  }
  await c.join();
  const studio = by.Studio!.pc;
  await until(() => studio.node.mcpComputers("opensky").includes("Laptop"), 5000, "Studio to hear of Laptop's OpenSky");
  if (o.asks !== false) await until(() => studio.node.mcpAsksPerApp("Laptop", "opensky", "js"), 5000, "Laptop's listing");
  let n = 0;
  const js = async (input: Record<string, unknown> = {}, level?: Level) => {
    const r = await studio.node.mcp!.run("opensky", "js", input, { session: "s_alpha", as: BOT, callId: `c${++n}`, at: "Laptop", ...(level === undefined ? {} : { level }) });
    return `${r.computer} ${(r.result.content[0] as { text: string }).text}`;
  };
  const press = (card: Card, optionId: string) => by.Studio!.broker.answer(card.id, { optionId, hash: card.hash, proof: { via: "sealed-frame", frame: by.Studio!.broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" });
  return { studio, js, cards, callCards, acted, press };
}

describe("a bot on Studio uses an app on Laptop", () => {
  test("one question, on Studio: none for the call, none on Laptop; once it is answered the next call acts", async () => {
    const w = await world();
    expect(await w.js()).toBe("Laptop cancel");
    expect(w.callCards).toEqual([]);
    expect(w.cards.Laptop).toEqual([]);
    expect(w.cards.Studio.map((c) => (c.fields.title as { text: string }).text)).toEqual(["Allow Alpha to use TextEdit on Laptop?"]);
    expect(w.acted).toEqual([]);
    expect(await w.press(w.cards.Studio[0]!, "always")).toBe("accepted");
    await until(async () => (await w.js()) === "Laptop accept", 3000, "the kept answer");
    expect(w.acted.length).toBeGreaterThan(0);
    expect(w.cards.Studio).toHaveLength(1);
    expect(w.callCards).toEqual([]);
  }, 30_000);

  test("a script's call that runs there is held while its question shows here, and is held no longer once it is over", async () => {
    const w = await world();
    const heard: [string, boolean][] = [];
    const { mcpServers } = withCardWaits({ mcpServers: { sky: { type: "sdk", name: "sky", instance: { callTool: () => w.js() } } } } as never, () => "exec_1__n1", (id, open) => { heard.push([id, open]); }) as unknown as { mcpServers: { sky: { instance: { callTool(): Promise<string> } } } };
    // (A bot's call is told at once that the person hasn't answered yet: the card stays, the call is over.)
    expect(await mcpServers.sky.instance.callTool()).toBe("Laptop cancel");
    expect(heard).toEqual([["exec_1__n1", true], ["exec_1__n1", false]]);
    expect(w.cards.Studio).toHaveLength(1);
    await w.press(w.cards.Studio[0]!, "always");
    expect(heard).toHaveLength(2);
  }, 30_000);

  test("read-only on either side leaves looking: an act is refused with no card", async () => {
    const w = await world();
    expect(await w.js({ action: "click" }, "read-only")).toBe("Laptop decline");
    expect(w.cards.Studio).toEqual([]);
    expect(await w.js({ action: "get_app_state" }, "read-only")).toBe("Laptop cancel");
    expect(w.cards.Studio).toHaveLength(1);
  }, 30_000);

  test("Always block on Laptop refuses the call, and nobody is asked", async () => {
    const w = await world({ blocked: true });
    await expect(w.js()).rejects.toThrow("js is blocked in Settings");
    expect([w.cards.Studio, w.cards.Laptop, w.callCards]).toEqual([[], [], []]);
  }, 30_000);
});

describe("with an older MOSS on one end", () => {
  test("the call has its own card as before, and Laptop asks about the app itself", async () => {
    const w = await world({ features: { Studio: ["settings-1"] } });
    expect(await w.js()).toBe("Laptop cancel");
    expect(w.callCards).toEqual(["Studio: tool.run on Laptop"]);
    expect(w.cards.Studio).toEqual([]);
    expect(w.cards.Laptop).toHaveLength(1);
  }, 30_000);

  test("a Laptop that doesn't say its OpenSky asks is not taken to ask", async () => {
    const w = await world({ asks: false });
    expect(w.studio.node.mcpAsksPerApp("Laptop", "opensky", "js")).toBe(false);
    await w.js();
    expect(w.callCards).toEqual(["Studio: tool.run on Laptop"]);
  }, 30_000);
});

test("where a session's call runs: an attached one follows its environment, a named environment, else the first that has it", () => {
  const computers = ["Studio", "Laptop"];
  expect(callRunsOn({ self: "Studio", attached: { name: "Laptop", follows: true }, computers })).toBe("Laptop");
  expect(callRunsOn({ self: "Studio", attached: { name: "Laptop", follows: false }, computers })).toBe("Laptop");
  // Attached to a phone, whatever name it goes by: at home.
  expect(callRunsOn({ self: "Studio", attached: { name: "p".repeat(32), follows: true, phone: true }, computers })).toBe("Studio");
  expect(callRunsOn({ self: "Studio", named: "Laptop", computers })).toBe("Laptop");
  expect(callRunsOn({ self: "Studio", computers })).toBe("Studio");
  expect(callRunsOn({ self: "Studio", computers: ["Laptop"] })).toBe("Laptop");
  expect(callRunsOn({ self: "Studio", computers: [] })).toBeUndefined();
});
