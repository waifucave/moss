// The small card for a service the person sets up by hand: what it says, and that its yes only leads to the steps.
import { expect, test } from "bun:test";
import type { ApprovalDecision, ApprovalRequest } from "../../contracts/approval-broker";
import type { MossApprovalRequest } from "../../approvals/broker";
import { SetUpCards, type SetUpAnswer } from "../set-up-cards";

function world() {
  const ends: [string, SetUpAnswer][] = [];
  let answer!: (d: Partial<ApprovalDecision>) => void, shown: MossApprovalRequest | undefined, cards = 0;
  const c = new SetUpCards({
    registry: { get: (id: string) => (id === "moss/google" ? { id, state: "off", enabled: false } : undefined) } as never, computer: () => "Studio",
    broker: { request: (req: ApprovalRequest, o: { onCard: (id: string) => void }) => { shown = req; o.onCard(`card_${++cards}`); return new Promise((r) => { answer = (d) => r({ by: "card", ...d } as ApprovalDecision); }); }, get: () => undefined } as never,
  });
  const end = new Promise<void>((r) => c.onEnd((id, a) => { ends.push([id, a]); r(); }));
  return { c, ends, end, answer: (allowed: boolean, elsewhere?: true) => answer({ allowed, ...(elsewhere ? { elsewhere } : {}) }), shown: () => shown! };
}

test("it asks to set the service up, says where the steps are, and tells a yes on this computer from one on a phone", async () => {
  const w = world();
  expect(await w.c.card("moss/google")).toBe("card_1");
  // Asked for again while it waits, it is the same card.
  expect(await w.c.card("moss/google")).toBe("card_1");
  const { access, fields, options, words } = w.shown();
  expect([access?.title, access?.row, words?.title]).toEqual(["Set up Google?", "connector:google", "Set up Google?"]);
  expect(fields.reason).toEqual({ type: "text", text: "The steps are on Studio: MOSS, Settings, Plugins, Google." });
  expect(options?.map((o) => o.label)).toEqual(["Set up", "Not now"]);
  w.answer(true); await w.end;
  expect(w.ends).toEqual([["moss/google", { yes: true, here: true }]]);
  const phone = world();
  await phone.c.card("moss/google"); phone.answer(true, true); await phone.end;
  expect(phone.ends).toEqual([["moss/google", { yes: true, here: false }]]);
});

test("Not now is a no; anything that isn't one of those services is refused", async () => {
  const w = world();
  await w.c.card("moss/google"); w.answer(false); await w.end;
  expect(w.ends).toEqual([["moss/google", { yes: false, here: true }]]);
  await expect(w.c.card("moss/web")).rejects.toThrow("isn't one of the services");
});
