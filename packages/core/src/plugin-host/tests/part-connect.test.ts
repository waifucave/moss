// "Connect" on one of the person's own apps on a Mac: the card, and what macOS is asked at the yes, over a helper made here.
import { describe, expect, test } from "bun:test";
import type { ApprovalDecision, ApprovalRequest } from "../../contracts/approval-broker";
import { MAC_PARTS } from "../../registry/connector-list";
import { partCard, PartConnects, type PartEnd } from "../part-connect";

type World = { states: string[]; asked?: string };
function setUp(w: World) {
  const asked: string[] = [], ends: [string, PartEnd][] = [], record = { id: "moss/mac-calendar", state: "off", enabled: false, manifest: { helper: { of: "moss/mac-connect", asks: "calendar" } } };
  let answer!: (d: Partial<ApprovalDecision>) => void, shown: ApprovalRequest | undefined, leases = 0, cards = 0;
  const p = new PartConnects({
    registry: { get: (id: string) => (id === record.id ? record : undefined), setEnabled: async (_: string, on: boolean) => { record.enabled = on; return { applied: true }; } } as never,
    helper: () => ({ owner: "moss/mac-connect", socket: "s", data: "d", name: "MOSS Connect", acquire: () => { leases++; return { ready: Promise.resolve(true), release: () => { leases--; } }; } }),
    broker: { request: (req: ApprovalRequest, o: { onCard: (id: string) => void }) => { shown = req; o.onCard(`card_${++cards}`); return new Promise((r) => { answer = (d) => r({ by: "card", ...d } as ApprovalDecision); }); }, get: () => undefined } as never,
    computer: () => "Studio", pause: async () => {},
    talk: async (_s, q) => { const op = (q as { op: string }).op; asked.push(op); return { ok: true, result: { state: op === "ask" ? w.asked ?? "no" : w.states.shift() ?? "no" } }; },
  });
  const end = new Promise<PartEnd>((r) => p.onEnd((id, e) => { ends.push([id, e]); r(e); }));
  return { p, record, asked, ends, end, leases: () => leases, yes: (allowed: boolean) => answer({ allowed }), shown: () => shown! };
}

describe("connecting one of the person's own apps", () => {
  test("nothing is switched on and macOS isn't asked before the yes; a no leaves it all as it was", async () => {
    const s = setUp({ states: [] });
    expect(await s.p.card("moss/mac-calendar")).toBe("card_1");
    // Asked for again while it waits, it is the same card.
    expect(await s.p.card("moss/mac-calendar")).toBe("card_1");
    expect([s.record.enabled, s.asked]).toEqual([false, []]);
    s.yes(false);
    expect(await s.end).toBe("refused");
    expect([s.record.enabled, s.asked]).toEqual([false, []]);
  });
  test("on the yes macOS asks once, for it alone, and the part goes on once that is allowed", async () => {
    const s = setUp({ states: ["unasked"], asked: "yes" });
    await s.p.card("moss/mac-calendar"); s.yes(true);
    expect(await s.end).toBe("connected");
    expect([s.record.enabled, s.asked, s.leases()]).toEqual([true, ["status", "ask"], 0]);
  });
  test("what macOS allows already isn't asked again", async () => {
    const s = setUp({ states: ["yes"] });
    await s.p.card("moss/mac-calendar"); s.yes(true);
    expect([await s.end, s.asked]).toEqual(["connected", ["status"]]);
  });
  test("a no to macOS's question ends it, and the part stays off", async () => {
    const s = setUp({ states: ["unasked"], asked: "no" });
    await s.p.card("moss/mac-calendar"); s.yes(true);
    expect([await s.end, s.asked, s.record.enabled]).toEqual(["not-allowed", ["status", "ask"], false]);
  });
  test("where the person turns a switch in System Settings, MOSS notices by itself", async () => {
    const s = setUp({ states: ["no", "no", "no", "yes"], asked: "no" });
    await s.p.card("moss/mac-calendar"); s.yes(true);
    expect([await s.end, s.asked]).toEqual(["connected", ["status", "ask", "status", "status", "status"]]);
  });
  test("an app MOSS has no part for is refused", async () => {
    await expect(setUp({ states: [] }).p.card("moss/web")).rejects.toThrow("isn't one of the apps");
  });
  test("the card: the question with its picture, one sentence, the one line to know before the press, Connect and Not now; all else in its details", () => {
    const text = (f: unknown) => (f as { text: string } | undefined)?.text;
    for (const p of MAC_PARTS) {
      const c = partCard(p.plugin, "Studio", undefined);
      expect([c.access?.title, c.access?.row, c.options?.map((o) => o.label)]).toEqual([`Connect ${p.name}?`, `connector:${p.id}`, ["Connect", "Not now"]]);
      expect([c.words?.title, c.words?.does?.startsWith("let your bots "), c.words?.acts]).toEqual([`Connect ${p.name}?`, true, ["reason"]]);
      expect([text(c.fields.reason)!.length < 60, text(c.fields.what)!.startsWith(p.about), text(c.fields.what)!.includes("MOSS Connect"), text(c.fields.computer)]).toEqual([true, true, true, "Studio"]);
    }
    const c = partCard("moss/mac-calendar", "Studio", { by: "The bot Luna", why: "To find an evening when you are free.", session: "s_1", bot: "luna" });
    expect([c.session, c.bot, text(c.fields.reason), c.words?.described, c.words?.by, c.fields.detail]).toEqual(["s_1", "luna", "macOS asks next. Choose Allow Full Access.", { text: "To find an evening when you are free." }, undefined, undefined]);
    // Words that make no sentence after "Luna wants to" stand in the details.
    expect(partCard("moss/mac-calendar", "Studio", { by: "The bot Luna", why: "Your calendar. I need it.", bot: "luna" }).fields.detail).toEqual({ type: "rows", rows: [{ label: "What for", value: "Your calendar. I need it.", name: true }] });
    // Full Disk Access reaches further than the messages, and the card says so before the press.
    expect(text(partCard("moss/mac-message-history", "Studio", undefined).fields.reason)).toBe("This switch lets MOSS Connect read your whole disk.");
  });

  test("one the person sets up by hand has no card: its Connect says where, and it stays off", async () => {
    const on: string[] = [];
    const parts = new PartConnects({
      registry: { get: (id: string) => ({ id, state: "off", enabled: false }), setEnabled: async (id: string) => void on.push(id) } as never,
      helper: () => undefined, broker: { request: () => { throw new Error("a card was raised"); } } as never, computer: () => "Studio",
    });
    await expect(parts.card("moss/google")).rejects.toThrow("Google has to be set up first: open Google on the Plugins page and follow its steps.");
    expect(on).toEqual([]);
  });
});
