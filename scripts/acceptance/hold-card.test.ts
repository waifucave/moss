import { expect, test } from "bun:test";
import { holdCard, type HoldCdp } from "./hold-card";

function fake(where: () => string) {
  const sent: { type: string; x: number; y: number; session?: string }[] = [];
  const cdp: HoldCdp = {
    frames: new Map([["s1", { session: "s1", type: "iframe", url: "moss-plugin://mirror-island/?mount=x" }], ["s2", { session: "s2", type: "service_worker", url: "x" }]]),
    evaluate: async () => where(),
    send: async (_m, p, session) => { sent.push({ type: String(p.type), x: Number(p.x), y: Number(p.y), ...(session !== undefined ? { session } : {}) }); return {}; },
  };
  return { cdp, sent };
}

test("a card shown late is found, hovered, and let go when the last holder stops; two holders share one pointer", async () => {
  let shown = false;
  const { cdp, sent } = fake(() => (shown ? JSON.stringify({ x: 200, y: 20 }) : ""));
  const a = holdCard(cdp, "c1", 5);
  const b = holdCard(cdp, "c1", 5);
  await new Promise((r) => setTimeout(r, 30));
  expect(a.state()).toBe("not yet found");
  shown = true;
  await new Promise((r) => setTimeout(r, 40));
  expect(a.state()).toBe("holding at 200,20");
  expect(sent.some((m) => m.x === 200 && m.y === 20 && m.session === "s1")).toBe(true);
  await a.stop();
  expect(sent.some((m) => m.x === 1 && m.y === 1)).toBe(false); // b still holds it
  await b.stop();
  expect(sent.at(-1)).toMatchObject({ x: 1, y: 1, session: "s1" });
  expect(b.state()).toBe("let go");
});

test("a card that is hidden or in the conversation is not hovered", async () => {
  const { cdp, sent } = fake(() => "");
  const h = holdCard(cdp, "c2", 5);
  await new Promise((r) => setTimeout(r, 30));
  await h.stop();
  expect(sent).toEqual([]);
});
