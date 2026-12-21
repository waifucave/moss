// A change the person made themselves (a device added, the main computer, a plugin's removal) is never placed on the island: with no
// window focused it goes to an open window's strip, else it waits where no island draws it.
import { describe, expect, test } from "bun:test";
import { FakeClock } from "../../contracts/fakes/clock";
import { EngineCardRouter } from "../card-router";
import { routeBrokerCards } from "../routing";

const open = (focused: boolean) => ({ windows: [{ window: "main", focused, visible: true, showing: null }] });

describe("where a change the person made is drawn", () => {
  test("no window open: it waits, never on the island; an agent's card still goes to the island", () => {
    const router = new EngineCardRouter({ clock: new FakeClock() });
    expect(router.pending({ id: "card_own111", own: true })).toEqual({ kind: "elsewhere" });
    expect(router.pending({ id: "card_ask111", session: "s_1" })).toEqual({ kind: "island" });
  });

  test("an open window that is not in front draws it in its strip, and it follows the window coming and going", () => {
    const router = new EngineCardRouter({ clock: new FakeClock() });
    router.report({ connId: 1, program: "code" }, open(false));
    expect(router.pending({ id: "card_own111", own: true })).toEqual({ kind: "strip", program: "code", window: "main" });
    expect(router.pending({ id: "card_ask111", session: "s_1" })).toEqual({ kind: "island" });
    router.report({ connId: 1, program: "code" }, { windows: [] });
    expect(router.placementOf("card_own111")).toEqual({ kind: "elsewhere" });
    router.report({ connId: 1, program: "code" }, open(true));
    expect(router.placementOf("card_own111")).toEqual({ kind: "strip", program: "code", window: "main" });
  });

  test("alternating program heartbeats keep one device confirmation mounted until the window closes", () => {
    const clock = new FakeClock();
    const router = new EngineCardRouter({ clock });
    const moss = { connId: 1, program: "moss" as const };
    const code = { connId: 2, program: "code" as const };
    router.report(moss, open(false));
    router.report(code, open(false));
    const moves: string[] = [];
    router.watch(({ place }) => moves.push("program" in place ? place.program : place.kind));
    router.pending({ id: "pair", own: true });
    for (let tick = 0; tick < 40; tick++) {
      clock.advance(3000);
      router.report(moss, open(tick > 20));
      router.report(code, open(tick === 10));
      expect(router.placementOf("pair")).toEqual({ kind: "strip", program: "moss", window: "main" });
    }
    expect(moves).toEqual(["moss"]);
    expect(router.mayPress("pair", { kind: "window", program: "moss", window: "main" })).toBe(true);
    router.dropped(1);
    expect(moves).toEqual(["moss", "code"]);
    router.dropped(2);
    expect(moves).toEqual(["moss", "code", "elsewhere"]);
  });

  test("the broker's cards are routed as own only for device pairing", () => {
    const placed: unknown[] = [];
    let watcher: ((e: { type: "requested"; card: unknown } | { type: "resolved"; cardId: string }) => void) | undefined;
    const broker = { watch: (fn: typeof watcher) => { watcher = fn; return () => undefined; }, cards: () => [] } as never;
    routeBrokerCards(broker, { pending: (c) => { placed.push(c); return { kind: "elsewhere" }; }, resolved: () => undefined });
    watcher!({ type: "requested", card: { id: "card_a", kind: "change", change: "device-add", origin: "user" } });
    watcher!({ type: "requested", card: { id: "card_b", kind: "change", origin: "routine" } });
    watcher!({ type: "requested", card: { id: "card_c", kind: "tool", origin: "user", session: "s_1" } });
    watcher!({ type: "requested", card: { id: "card_d", kind: "change", origin: "user", change: "plugin-load" } });
    expect(placed).toEqual([{ id: "card_a", own: true }, { id: "card_b" }, { id: "card_c", session: "s_1" }, { id: "card_d" }]);
  });
});
