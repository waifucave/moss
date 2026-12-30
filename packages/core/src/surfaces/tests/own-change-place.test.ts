// A card goes to a window that is open, in front or not, else it waits: what the person started themselves (a plugin, a setting, a device)
// and what a session asks in its work alike.
import { describe, expect, test } from "bun:test";
import { FakeClock } from "../../contracts/fakes/clock";
import { EngineCardRouter } from "../card-router";
import { routeBrokerCards } from "../routing";

const open = (focused: boolean) => ({ windows: [{ window: "main", focused, visible: true, showing: null }] });

describe("where a card is drawn", () => {
  test("no window open: it waits, the person's and an agent's alike", () => {
    const router = new EngineCardRouter({ clock: new FakeClock() });
    expect(router.pending({ id: "card_own111", own: true })).toEqual({ kind: "elsewhere", tells: "host" });
    expect(router.pending({ id: "card_ask111", session: "s_1" })).toEqual({ kind: "elsewhere", tells: "host" });
  });

  test("an open window that is not in front draws it in its strip, and it follows the window coming and going", () => {
    const router = new EngineCardRouter({ clock: new FakeClock() });
    router.report({ connId: 1, program: "code" }, open(false));
    expect(router.pending({ id: "card_own111", own: true })).toEqual({ kind: "strip", program: "code", window: "main" });
    expect(router.pending({ id: "card_ask111", session: "s_1" })).toEqual({ kind: "strip", program: "code", window: "main" });
    router.report({ connId: 1, program: "code" }, { windows: [] });
    expect(router.placementOf("card_own111")).toEqual({ kind: "elsewhere", tells: "host" });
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
    router.pending({ id: "pair", own: true, pairing: true });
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

  test("with both apps open and neither in front it stays where it is; it follows the one that comes to the front, and waits in the last of them", () => {
    const router = new EngineCardRouter({ clock: new FakeClock() });
    const moss = { connId: 1, program: "moss" as const }, code = { connId: 2, program: "code" as const };
    router.report(code, open(true));
    router.report(code, open(false));
    router.report(moss, open(false));
    // MOSS Code was in front last.
    expect(router.pending({ id: "card_own1", own: true })).toEqual({ kind: "strip", program: "code", window: "main" });
    const moves: string[] = [];
    router.watch(({ place }) => moves.push("program" in place ? place.program : place.kind));
    for (let i = 0; i < 5; i++) { router.report(moss, open(false)); router.report(code, open(false)); }
    expect(moves).toEqual([]);
    router.report(moss, open(true));
    router.report(moss, open(false));
    expect(moves).toEqual(["moss"]);
    router.dropped(1);
    router.dropped(2);
    expect(moves).toEqual(["moss", "code", "elsewhere"]);
  });

  test("no background host, both apps open, a plugin added in a terminal (neither is in front): in the window that was in front last, never nowhere, also as a host comes and goes", () => {
    for (const last of ["moss", "code"] as const) {
      const router = new EngineCardRouter({ clock: new FakeClock(), hostLive: false });
      const conns = { moss: { connId: 1, program: "moss" as const }, code: { connId: 2, program: "code" as const } };
      router.report(conns.moss, open(false));
      router.report(conns.code, open(false));
      router.report(conns[last], open(true));
      router.report(conns[last], open(false));
      const there = { kind: "strip" as const, program: last, window: "main" };
      expect(router.pending({ id: "card_plug", own: true })).toEqual(there);
      const moves: unknown[] = [];
      router.watch((m) => moves.push(m.place));
      router.hostLive(true);
      router.hostLive(false);
      expect([router.placementOf("card_plug"), moves]).toEqual([there, []]);
      // The other app's window can't answer it.
      expect(router.mayPress("card_plug", { kind: "window", program: last === "moss" ? "code" : "moss", window: "main" })).toBe(false);
    }
  });

  test("with no window open one program is named to say that it waits: the background host, without one MOSS while it runs, else MOSS Code; it is named anew as they come and go", () => {
    const router = new EngineCardRouter({ clock: new FakeClock(), hostLive: false });
    const minimised = { windows: [{ window: "main", focused: false, visible: false, showing: null }] };
    const told = () => { const p = router.placementOf("card_plug")!; return p.kind === "elsewhere" ? p.tells : p.kind; };
    // Only MOSS Code, minimised, and no host: a plugin added in a terminal.
    router.report({ connId: 2, program: "code" }, minimised);
    expect(router.pending({ id: "card_plug", own: true })).toEqual({ kind: "elsewhere", tells: "code" });
    const moves: unknown[] = [];
    router.watch(({ place }) => moves.push(place.kind === "elsewhere" ? place.tells : place.kind));
    router.report({ connId: 1, program: "moss" }, minimised);
    router.report({ connId: 1, program: "moss" }, minimised);
    router.hostLive(true);
    router.hostLive(false);
    router.dropped(1);
    router.dropped(2);
    expect([moves, told()]).toEqual([["moss", "host", "moss", "code", undefined], undefined]);
    // What an agent asks is told as the person's own is.
    router.hostLive(true);
    expect(router.pending({ id: "card_ask", session: "s_1" })).toEqual({ kind: "elsewhere", tells: "host" });
  });

  test("what a bot asks with no background host and no window in front: one of the two apps says it, MOSS Code where it runs as the card comes (the engine's own notification goes there), else MOSS", () => {
    const behind = { windows: [{ window: "main", focused: false, visible: false, showing: null }] };
    const router = new EngineCardRouter({ clock: new FakeClock(), hostLive: false });
    const tells = (id: string) => { const p = router.placementOf(id)!; return p.kind === "elsewhere" ? p.tells : p.kind; };
    router.report({ connId: 1, program: "moss" }, behind);
    // Only MOSS runs: it says so, and goes on when MOSS Code opens later.
    expect(router.pending({ id: "card_first", bot: "alpha", session: "b_alpha" })).toEqual({ kind: "elsewhere", tells: "moss" });
    router.report({ connId: 2, program: "code" }, behind);
    expect(tells("card_first")).toBe("moss");
    // Both run: MOSS Code alone; once it has gone, MOSS.
    expect(router.pending({ id: "card_both", bot: "alpha", session: "b_alpha" })).toEqual({ kind: "elsewhere", tells: "code" });
    router.dropped(2);
    expect([tells("card_first"), tells("card_both")]).toEqual(["moss", "moss"]);
    // One the background host had told, which is gone since: MOSS, as MOSS Code never got its notification.
    router.report({ connId: 2, program: "code" }, behind);
    router.hostLive(true);
    expect(router.pending({ id: "card_host", bot: "alpha", session: "b_alpha" })).toEqual({ kind: "elsewhere", tells: "host" });
    router.hostLive(false);
    expect(tells("card_host")).toBe("moss");
    // The same in MOSS's window behind another app, which has the card: MOSS says it where nobody else does.
    router.report({ connId: 1, program: "moss" }, { windows: [{ window: "main", focused: false, visible: true, showing: null }] });
    const there = { kind: "strip" as const, program: "moss" as const, window: "main" };
    expect(router.pending({ id: "card_late", bot: "alpha", session: "b_alpha" })).toEqual(there);
    router.dropped(2);
    expect([router.placementOf("card_late"), router.placementOf("card_host")]).toEqual([{ ...there, tells: "moss" }, { ...there, tells: "moss" }]);
    router.hostLive(true);
    expect(router.placementOf("card_late")).toEqual(there);
  });

  test("in the conversation it belongs to when the window shows that, in front or not", () => {
    const router = new EngineCardRouter({ clock: new FakeClock() });
    router.report({ connId: 1, program: "moss" }, { windows: [{ window: "main", focused: false, visible: true, showing: { kind: "bot", id: "luna" } }] });
    expect(router.pending({ id: "card_own1", bot: "luna", own: true })).toEqual({ kind: "conversation", program: "moss", window: "main" });
    expect(router.pending({ id: "card_own2", own: true })).toEqual({ kind: "strip", program: "moss", window: "main" });
  });

  test("the broker's cards: what the person started is their own, a device's add card kept steady; a session's asking is not", () => {
    const placed: unknown[] = [];
    let watcher: ((e: { type: "requested"; card: unknown } | { type: "resolved"; cardId: string }) => void) | undefined;
    const broker = { watch: (fn: typeof watcher) => { watcher = fn; return () => undefined; }, cards: () => [] } as never;
    routeBrokerCards(broker, { pending: (c) => { placed.push(c); return { kind: "elsewhere" }; }, resolved: () => undefined });
    for (const card of [
      { id: "card_a", kind: "change", change: "device-add", origin: "user" }, { id: "card_b", kind: "change", origin: "routine" }, { id: "card_c", kind: "tool", origin: "user", session: "s_1" },
      { id: "card_d", kind: "change", origin: "user", change: "plugin-load" }, { id: "card_e", kind: "plugin-ok", origin: "user" }, { id: "card_f", kind: "something-new", origin: "bot", bot: "luna" },
    ]) watcher!({ type: "requested", card });
    expect(placed).toEqual([{ id: "card_a", own: true, pairing: true }, { id: "card_b" }, { id: "card_c", session: "s_1" }, { id: "card_d", own: true }, { id: "card_e", own: true }, { id: "card_f", bot: "luna", own: true }]);
  });
});
