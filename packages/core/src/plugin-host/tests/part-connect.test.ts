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
  test("the card: its name and picture, what it does, what macOS will ask and on which Mac, Connect and Not now, in the conversation that wanted it", () => {
    for (const p of MAC_PARTS) {
      const c = partCard(p.plugin, "Studio", undefined), note = (c.fields.reason as { text: string }).text;
      expect([c.access?.title, c.access?.row, c.options?.map((o) => o.label)]).toEqual([`Connect ${p.name}?`, `connector:${p.id}`, ["Connect", "Not now"]]);
      expect(note).toContain("MOSS Connect");
      expect(note.startsWith(p.about)).toBe(true);
    }
    const c = partCard("moss/mac-calendar", "Studio", { by: "The bot Luna", why: "To look when you are free.", session: "s_1", bot: "luna" });
    expect([c.session, c.bot, (c.fields.reason as { text: string }).text]).toEqual(["s_1", "luna",
      "Looks up, adds and changes your appointments, in every account your Mac has: Google, Outlook, iCloud. macOS asks next on Studio: choose Allow Full Access for MOSS Connect."]);
    // What for is on the card all the same, behind what it shows first.
    expect(c.fields.detail).toEqual({ type: "rows", rows: [{ label: "Wanted by", value: "The bot Luna", name: true }, { label: "What for", value: "To look when you are free.", name: true }] });
    // Full Disk Access reaches further than the messages, and the card says so.
    expect((partCard("moss/mac-message-history", "Studio", undefined).fields.reason as { text: string }).text).toContain("reaches further than messages, to all your files");
  });
});
