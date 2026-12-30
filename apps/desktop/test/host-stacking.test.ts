import { expect, test } from "bun:test";
import { overlayStandsDown, surfacesReport } from "../src/main/host-stacking";
import { SealedFrames } from "../src/main/sealed";

test("R12: while any card is pending every third-party on-screen part stands down, floating or not; the tree's never does", () => {
  expect(overlayStandsDown({ pluginId: "acceptance-hold" }, true)).toBe(true);
  expect(overlayStandsDown({ pluginId: "acceptance-tab" }, true)).toBe(true);
  expect(overlayStandsDown({ pluginId: "acceptance-hold" }, false)).toBe(false);
  expect(overlayStandsDown({ pluginId: "moss" }, true)).toBe(false);
  // The pill comes when it is called, also while a card waits somewhere; a plugin whose name only begins alike is no part of the tree.
  expect(overlayStandsDown({ pluginId: "moss/pill" }, true)).toBe(false);
  expect(overlayStandsDown({ pluginId: "moss-like" }, true)).toBe(true);
});

test("the surfaces report lists the visible ones only, bounded", () => {
  const wins = Array.from({ length: 70 }, (_, i) => ({ id: `s${i}`, visible: i !== 0, bounds: { x: i, y: 0, width: 10, height: 5 } }));
  const r = surfacesReport(wins);
  expect(r.length).toBe(64);
  expect(r[0]).toEqual({ id: "s1", x: 1, y: 0, width: 10, height: 5 });
});

// The reviewer's point 1: the stand-down holds for a card pending ANYWHERE on this computer. The host's store takes every
// `card_requested` the engine sends it (the engine sends each card to every app connection, wherever the router places it:
// packages/core/src/host/tests/door.test.ts), with no placement in it; the host restacks as the card arrives, before its
// buttons can show in any program, and its parts come back on `card_resolved`, however the card was answered.
test("R12 across programs: a card placed in MOSS Code's window or MOSS's hides the host's third-party parts until it is answered there", () => {
  for (const placed of ["code", "moss"]) {
    const store = new SealedFrames(() => 1_000);
    const overlay = { pluginId: "acme-overlay" };
    expect(overlayStandsDown(overlay, store.anyPending())).toBe(false);
    store.fromCore({ id: `card_${placed}`, kind: "tool", hash: "h", options: [{ id: "approve", kind: "approve" }, { id: "deny", kind: "deny" }], fields: {}, issuedAt: 1, expiresAt: null });
    expect(overlayStandsDown(overlay, store.anyPending())).toBe(true);
    store.resolvedOutcome(`card_${placed}`, "approved");
    expect(overlayStandsDown(overlay, store.anyPending())).toBe(false);
    store.fromCore({ id: `card_${placed}_2`, kind: "tool", hash: "h", options: [{ id: "approve", kind: "approve" }], fields: {}, issuedAt: 1, expiresAt: null });
    store.resolvedOutcome(`card_${placed}_2`, "withdrawn");
    expect(store.anyPending()).toBe(false);
  }
});

const card = (id: string) => ({ id, kind: "tool", hash: "h", options: [{ id: "approve", kind: "approve" }, { id: "deny", kind: "deny" }], fields: {}, issuedAt: 1, expiresAt: null });
const otherPart = { pluginId: "acme-overlay" };

test("R12: a part that holds the card's own frames stands down as any other does: cards are drawn in the apps' windows", () => {
  const store = new SealedFrames(() => 1_000), drawer = { pluginId: "acme-drawer" };
  store.fromCore(card("card_ok"));
  store.mint("card_ok", "button:approve", undefined, 7);
  expect(overlayStandsDown(drawer, store.anyPending())).toBe(true);
  store.resolvedOutcome("card_ok", "approved");
  expect(overlayStandsDown(drawer, store.anyPending())).toBe(false);
});

test("S: a card resolved while the connection was down is dropped after the reconnect's list, and the parts come back", () => {
  const store = new SealedFrames(() => 1_000), down = (part: { pluginId: string }) => overlayStandsDown(part, store.anyPending());
  store.fromCore(card("card_gone"));
  expect(down(otherPart)).toBe(true);
  // The socket dropped; the card was answered elsewhere meanwhile (its card_resolved reached no one). On the reconnect:
  const before = store.pendingIds();
  // A card raised during the connect (heard before the list's answer was handled) is not in `before`: never dropped.
  store.fromCore(card("card_new"));
  expect(store.dropUnlisted(before, [])).toEqual(["card_gone"]);
  expect(store.isPending("card_new")).toBe(true);
  store.resolvedOutcome("card_new", "approved");
  expect(down(otherPart)).toBe(false);
  // A list that names the card keeps it.
  store.fromCore(card("card_kept"));
  expect(store.dropUnlisted(["card_kept"], ["card_kept"])).toEqual([]);
  expect(down(otherPart)).toBe(true);
});

test("S: the stand-down is decided again at the earliest expiry (no event comes when a card expires)", () => {
  let now = 1_000;
  const store = new SealedFrames(() => now);
  store.fromCore({ ...card("card_a"), expiresAt: 5_000 });
  store.fromCore({ ...card("card_b"), expiresAt: 3_000 });
  store.fromCore(card("card_c"));
  expect(store.nextExpiry()).toBe(3_000);
  store.resolvedOutcome("card_c", "approved");
  now = 3_000;
  expect(store.nextExpiry()).toBe(5_000);
  now = 5_000;
  expect(store.nextExpiry()).toBeUndefined();
  expect(overlayStandsDown(otherPart, store.anyPending())).toBe(false);
});
