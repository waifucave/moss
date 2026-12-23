// The sealed frames' pure store (`sealed.ts`): a card with its sealed fields in, its frames' single-use channels bound
// to their own frames, and one answer per button — a `{via:"device", device, at, signature}` proof, marks resolved at
// the core's own answer (spec §5.5).
import { describe, expect, test } from "bun:test";
import { cardAnswerSigningInput } from "@waifucave/moss-protocol";
import { FRESH_MAX_AGE_MS, SealedFrames, type AnswerSigner, type SealedCard } from "../src/main/sealed";

const CARD: SealedCard = {
  id: "card_0a1b2c3d",
  kind: "tool",
  computer: "Studio",
  origin: "user",
  issuedAt: 0,
  expiresAt: null,
  hash: "a".repeat(64),
  fields: { title: { type: "text", text: "Run a command?" } },
  options: [
    { id: "allow_once", kind: "approve", label: "Allow" },
    { id: "deny", kind: "deny", label: "Deny" },
  ],
};

/** The card whose turn wasn't the user's: it rides its expiry (§5.5). */
const TIMED_CARD: SealedCard = { ...CARD, id: "card_timed", origin: "routine", expiresAt: 300_000 };

const signer: AnswerSigner = { sign: (m) => new Uint8Array([9, m.length & 0xff]) };
const doc: { processId: number; routingId: number } = { processId: 100, routingId: 200 };
const parent = { parent: doc };
const main0 = { main: { processId: 1, routingId: 2 } };

describe("two documents placing the same card's button", () => {
  test("each keeps its own token: a mint for one document's frame doesn't kill the other's (the island and the conversation both place a card)", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const island = store.mint(CARD.id, "button:allow_once", parent)!.token;
    const conversation = store.mint(CARD.id, "button:allow_once", { parent: { processId: 100, routingId: 300 } })!.token;
    // A token answers only for the frame it was minted for.
    expect(store.buildAnswer(island, "allow_once", undefined, "p:100:300", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
    expect(store.buildAnswer(conversation, "allow_once", undefined, "p:100:300", signer, "dev_a")).not.toMatchObject({ error: expect.anything() });
    // And the same document asking again still replaces its own older token.
    const again = store.mint(CARD.id, "button:allow_once", parent)!.token;
    expect(store.buildAnswer(island, "allow_once", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
    expect(again).not.toBe(island);
  });
  test("the menu's row that also raises the level stands beside the button of the same option: each keeps its own token", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const button = store.mint(CARD.id, "button:allow_once", parent, undefined, undefined, "key")!.token;
    const row = store.mint(CARD.id, "button:allow_once", parent, undefined, undefined, "next")!.token;
    expect([store.lookOf(button), store.lookOf(row)]).toEqual(["key", "next"]);
    const again = store.mint(CARD.id, "button:allow_once", parent, undefined, undefined, "next")!.token;
    expect([store.lookOf(button), store.lookOf(row), store.lookOf(again)]).toEqual(["key", undefined, "next"]);
  });
  test("a button's look rides its channel, to its page", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "button:allow_once", parent, undefined, undefined, "check")!;
    expect(store.serve(made.token)).toMatchObject({ look: "check" });
  });
});

describe("the sealed frames' store", () => {
  test("a card in, its elements' channels minted and looked up, one each; a mint replaces the element's older token", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    expect(store.size).toMatchObject({ cards: 1, channels: 0 });
    const first = store.mint(CARD.id, "button:allow_once", parent)!.token;
    const again = store.mint(CARD.id, "button:allow_once", parent)!.token;
    expect(first).toMatch(/^se_[0-9a-f]{40}$/);
    expect(store.buildAnswer(first, "allow_once", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
    expect(store.buildAnswer(again, "allow_once", undefined, "p:100:200", signer, "dev_a")).not.toMatchObject({ error: expect.anything() });
  });

  test("a store rejects what a card is not", () => {
    const store = new SealedFrames();
    store.fromCore({ id: "card_x", hash: "b".repeat(64) });
    expect(store.get("card_x")).toBeUndefined();
    store.fromCore({ id: "card_y", hash: "c".repeat(64), options: [{ id: "deny", kind: "deny", label: "Deny" }] });
    expect(store.get("card_y")?.options).toHaveLength(1);
  });

  test("the answer: the {via:'device'} proof, signed over lane B's input, wrong sender refused entirely", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "button:deny", parent)!;
    // Another frame's sender: refused (B4), even with the card's own option.
    expect(store.buildAnswer(made.token, "deny", undefined, "p:999:999", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
    const out = store.buildAnswer(made.token, "deny", undefined, "p:100:200", signer, "dev_aaaatestdev01");
    expect(out).not.toMatchObject({ error: expect.anything() });
    const { proof, card, kids } = out as { proof: { via: string; device: string; at: number; signature: string }; card: SealedCard; kids?: string[] };
    expect(proof).toEqual({ via: "device", device: "dev_aaaatestdev01", at: expect.any(Number), signature: expect.any(String) });
    const sig = Buffer.from(proof.signature, "base64");
    expect([...sig]).toEqual([9, Buffer.byteLength(cardAnswerSigningInput({ id: CARD.id, hash: CARD.hash, option: "deny", at: proof.at, children: undefined }))]);
    expect(card.fields).toEqual(CARD.fields);
    expect(kids).toBeUndefined();
    // The core's own answer closes it: answered already, its next channel's gone.
    store.confirmedAnswer(CARD.id, true);
    expect(store.mint(CARD.id, "button:allow_once", parent)).toBeUndefined();
    expect(store.get(CARD.id)?.hash).toBe(CARD.hash);
  });

  test("the core refused: the card can answer again from this desktop (S6)", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "button:deny", parent)!;
    expect(store.buildAnswer(made.token, "deny", undefined, "p:100:200", signer, "dev_a")).not.toMatchObject({ error: expect.anything() });
    store.confirmedAnswer(CARD.id, false);
    const again = store.mint(CARD.id, "button:allow_once", parent);
    expect(again).not.toBeUndefined();
  });

  test("a refused answer's button answers again on its own channel (\"Couldn't confirm — try again\"); an accepted one doesn't", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "button:allow_once", parent)!;
    expect(store.buildAnswer(made.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).not.toMatchObject({ error: expect.anything() });
    // In flight: the channel is spent, so a second press can't send a second answer.
    expect(store.buildAnswer(made.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: expect.any(String) });
    store.confirmedAnswer(CARD.id, false);
    // Back on the same binding only: another frame still can't use it.
    expect(store.buildAnswer(made.token, "allow_once", undefined, "p:999:999", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
    expect(store.buildAnswer(made.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).not.toMatchObject({ error: expect.anything() });
    store.confirmedAnswer(CARD.id, true);
    expect(store.buildAnswer(made.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
  });

  test("a card is answering from the moment its answer is built until the core's word (the fallback card stays down meanwhile)", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "button:allow_once", parent)!;
    expect(store.isAnswering(CARD.id)).toBe(false);
    expect(store.buildAnswer(made.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).not.toMatchObject({ error: expect.anything() });
    expect(store.isAnswering(CARD.id)).toBe(true);
    store.confirmedAnswer(CARD.id, false);
    expect(store.isAnswering(CARD.id)).toBe(false);
    expect(store.buildAnswer(made.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).not.toMatchObject({ error: expect.anything() });
    store.confirmedAnswer(CARD.id, true);
    expect(store.isAnswering(CARD.id)).toBe(false);
  });

  test("a refused answer's channel isn't put back once the card resolved, or once a newer mint replaced it", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "button:allow_once", parent)!;
    store.buildAnswer(made.token, "allow_once", undefined, "p:100:200", signer, "dev_a");
    store.resolvedOutcome(CARD.id, "withdrawn" as never);
    store.confirmedAnswer(CARD.id, false);
    expect(store.buildAnswer(made.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
    const s2 = new SealedFrames();
    s2.fromCore(CARD);
    const first = s2.mint(CARD.id, "button:allow_once", parent)!;
    s2.buildAnswer(first.token, "allow_once", undefined, "p:100:200", signer, "dev_a");
    const newer = s2.mint(CARD.id, "button:allow_once", parent)!;
    s2.confirmedAnswer(CARD.id, false);
    expect(s2.buildAnswer(first.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
    expect(s2.buildAnswer(newer.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).not.toMatchObject({ error: expect.anything() });
  });

  test("a button answers its own option: named and minted independently", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "button:allow_once", parent)!;
    expect(store.buildAnswer(made.token, "deny", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "a button answers its own option" });
  });

  test("a field's frame answers nothing", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "field:title", parent)!;
    expect(store.buildAnswer(made.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "a field's frame answers nothing" });
  });

  test("a frame's visibility verdict is readable per token: reported, then withdrawn", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "button:allow_once", parent)!;
    expect(store.isTokenVisible(made.token)).toBe(false);
    store.markVisible(made.token, true);
    expect(store.isTokenVisible(made.token)).toBe(true);
    store.markVisible(made.token, false);
    expect(store.isTokenVisible(made.token)).toBe(false);
  });

  test("both buttons visible, anywhere or in one window: which surface shows them", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const island = { parent: { processId: 300, routingId: 7 } };
    const islandApprove = store.mint(CARD.id, "button:allow_once", island, 7)!;
    const islandDeny = store.mint(CARD.id, "button:deny", island, 7)!;
    const mainDeny = store.mint(CARD.id, "button:deny", parent, 1)!;
    expect(store.windowOf(islandApprove.token)).toBe(7);
    store.markVisible(islandApprove.token, true);
    store.markVisible(mainDeny.token, true);
    expect(store.buttonsVisible(CARD.id)).toBe(true);
    expect(store.buttonsVisible(CARD.id, 7)).toBe(false);
    expect(store.buttonsVisible(CARD.id, 1)).toBe(false);
    store.markVisible(islandDeny.token, true);
    expect(store.buttonsVisible(CARD.id, 7)).toBe(true);
  });

  test("each mint is heard (card, element, window), and a token says its element: the app's timing lines", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const heard: [string, string, number | undefined][] = [];
    store.onMinted = (c, e, w) => heard.push([c, e, w]);
    const made = store.mint(CARD.id, "button:deny", parent, 3)!;
    expect(heard).toEqual([[CARD.id, "button:deny", 3]]);
    expect(store.elementOf(made.token)).toBe("button:deny");
  });

  test("the serving: once per token, on an iframe's load, and the ttl is the serve's alone (S5)", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "field:title", parent)!;
    expect(store.serve(made.token)?.element).toBe("field:title");
    expect(store.serve(made.token)).toBeUndefined();
  });

  test("a reader takes their time: the answer's own band runs an hour from the mint, the serve's from the serve", () => {
    let now = 1_000;
    const store = new SealedFrames(() => now);
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "button:deny", parent)!;
    expect(store.serve(made.token)).toBeDefined();
    now += 61_000; // past the serve's ttl, inside the answer's hour: the page's own answer stands.
    expect(store.serve(made.token)).toBeUndefined();
    expect(store.buildAnswer(made.token, "deny", undefined, "p:100:200", signer, "dev_a")).not.toMatchObject({ error: expect.anything() });
    expect(store.serve(made.token)).toBeUndefined();
  });

  test("an expired channel answers nothing", () => {
    let now = 1_000;
    const store = new SealedFrames(() => now);
    store.fromCore(CARD);
    const made = store.mint(CARD.id, "button:deny", parent)!;
    now += 62 * 60_000;
    expect(store.buildAnswer(made.token, "deny", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
  });

  test("a card the core withdrew loses all its channels at once", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const a = store.mint(CARD.id, "button:deny", parent)!;
    const b = store.mint(CARD.id, "field:command", parent)!;
    store.cancelled(CARD.id);
    expect(store.buildAnswer(a.token, "deny", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
    expect(store.buildAnswer(b.token, "allow_once", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
    expect(store.get(CARD.id)).toBeUndefined();
  });

  test("a card past a non-user turn's expiry mints none; the user's own waits", () => {
    const store = new SealedFrames();
    store.fromCore(TIMED_CARD);
    store.fromCore(CARD);
    let now = 400_000;
    expect(store.mint(TIMED_CARD.id, "button:deny", parent)).toBeUndefined();
    now = 500_000;
    expect(store.mint(CARD.id, "button:deny", parent)).not.toBeUndefined();
  });

  test("the app's own fallback card's channel: one token for the whole page, bound to its window's main frame, the pick checked like any button's", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    expect(store.mint(CARD.id, "own", main0)).not.toBeUndefined();
    // The sender must be the window's own main frame (B4).
    const made = store.mint(CARD.id, "own", main0)!;
    expect(store.buildAnswer(made.token, "deny", undefined, "p:100:200", signer, "dev_a")).toMatchObject({ error: "no such sealed button" });
    const out = store.buildAnswer(made.token, "allow_once", undefined, "m:1:2", signer, "dev_aaaatestdev01");
    expect(out).not.toMatchObject({ error: expect.anything() });
  });
});

describe("the fresh report a press asks for", () => {
  const P = { load: "a1b2c3d4e5f60718293a4b5c", n: 1 };
  test("it is single use, covered says covered, a missing report says none", () => {
    let t = 0;
    const f = new SealedFrames(() => t);
    expect(f.takeFresh("tok", P)).toBe("none");
    f.notePress("tok", P);
    f.noteFresh("tok", P, true);
    expect(f.takeFresh("tok", P)).toBe("ok");
    expect(f.takeFresh("tok", P)).toBe("none"); // spent
    const P2 = { ...P, n: 2 };
    f.notePress("tok", P2);
    f.noteFresh("tok", P2, false);
    expect(f.takeFresh("tok", P2)).toBe("covered");
    const P3 = { ...P, n: 3 };
    f.notePress("tok", P3);
    t += FRESH_MAX_AGE_MS + 1;
    expect(f.takeFresh("tok", P3)).toBe("none"); // a press with no report at all, past the bound
  });
});

describe("lane RT, S1: what today's app signs", () => {
  test("its proof names no program and is signed over the single key's input (moss/card-answer/2): the core takes it against the desktop's single key only", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const token = store.mint(CARD.id, "button:allow_once", parent)!.token;
    const seen: string[] = [];
    const out = store.buildAnswer(token, "allow_once", undefined, "p:100:200", { sign: (m) => { seen.push(new TextDecoder().decode(m)); return new Uint8Array([1]); } }, "dev_a", 1234);
    expect("error" in out).toBe(false);
    if ("error" in out) return;
    expect(out.proof).toEqual({ via: "device", device: "dev_a", at: 1234, signature: "AQ==" });
    expect("program" in out.proof).toBe(false);
    expect(seen).toEqual([cardAnswerSigningInput({ id: CARD.id, hash: CARD.hash, option: "allow_once", at: 1234, children: [] })]);
  });
});

describe("a fresh reading that never came in time is 'late', not 'covered' (lane HS's host run: layers loading again around a press)", () => {
  test("late, covered and ok are told apart; a late one is spent like any other", () => {
    let t = 0;
    const store = new SealedFrames(() => t);
    const P = { load: "a1b2c3d4e5f60718293a4b5c", n: 1 };
    for (const tok of ["tok_late", "tok_covered", "tok_ok"]) store.notePress(tok, P);
    store.noteFresh("tok_late", P, false, true);
    store.noteFresh("tok_covered", P, false, false);
    store.noteFresh("tok_ok", P, true, true);
    expect(store.takeFresh("tok_late", P)).toBe("late");
    expect(store.takeFresh("tok_late", P)).toBe("none");
    expect(store.takeFresh("tok_covered", P)).toBe("covered");
    expect(store.takeFresh("tok_ok", P)).toBe("ok");
  });

  test("the page reads a reading that didn't come within the limit as 'late' and shows 'press again', never a cover", async () => {
    const { buttonPage, PRESS_AGAIN_TEXT, FRESH_LIMIT_MS } = await import("../src/main/sealed-pages");
    const b = buttonPage({ cardId: "card_x", token: "t".repeat(43), option: "allow_once", label: "Allow", kind: "approve" });
    expect(b).toContain('say(ok === null ? "late" : "covered")');
    expect(b).toContain(`resolve(null); }, ${FRESH_LIMIT_MS})`);
    expect(b).toContain(JSON.stringify(PRESS_AGAIN_TEXT));
  });
});

describe("a card's place going away (the surface closed, the document loaded again)", () => {
  // Windows: 10 the bundled island, 11 a copy of the island, 12 the pill, 1 the main window.
  const showing = (store: SealedFrames, win: number, bind: { parent: { processId: number; routingId: number } }) => {
    const approve = store.mint(CARD.id, "button:allow_once", bind, win)!.token;
    const deny = store.mint(CARD.id, "button:deny", bind, win)!.token;
    store.markVisible(approve, true);
    store.markVisible(deny, true);
    return { approve, deny };
  };
  const at = (n: number) => ({ parent: { processId: 100, routingId: n } });
  const island = (id: number) => (w: number | undefined) => w === id || w === 10 || w === 11 || w === 12;

  for (const [name, win] of [["the bundled island", 10], ["a copy of the island", 11], ["the pill", 12]] as const) {
    test(`${name} closing: the card's buttons no longer show, the card is named for placing again`, () => {
      const store = new SealedFrames();
      store.fromCore(CARD);
      showing(store, win, at(win));
      expect(store.buttonsVisible(CARD.id, island(win))).toBe(true);
      expect(store.windowGone(win, true)).toEqual([CARD.id]);
      expect(store.buttonsVisible(CARD.id, island(win))).toBe(false);
      // Its frames are gone with it: a press carrying one is nothing.
      expect(store.size.channels).toBe(0);
    });
  }

  test("two surfaces show it and one closes: the other still shows it; two closes in a row name the card each time, the second window's only", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    showing(store, 10, at(10));
    showing(store, 11, at(11));
    expect(store.windowGone(10, true)).toEqual([CARD.id]);
    expect(store.buttonsVisible(CARD.id, island(10))).toBe(true);
    expect(store.windowGone(10, true)).toEqual([]);
    expect(store.windowGone(11, true)).toEqual([CARD.id]);
    expect(store.buttonsVisible(CARD.id)).toBe(false);
  });

  test("a document loaded again: only its own frames' marks clear, the window's other documents keep theirs; a card answered or resolved is not named", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const { approve } = showing(store, 1, at(1));
    const other = store.mint(CARD.id, "button:allow_once", at(2), 1)!.token;
    store.markVisible(other, true);
    expect(store.windowGone(1, false, "p:100:1")).toEqual([CARD.id]);
    expect(store.isTokenVisible(approve)).toBe(false);
    expect(store.isTokenVisible(other)).toBe(true);
    store.resolvedOutcome(CARD.id, "approved");
    expect(store.windowGone(1, true)).toEqual([]);
  });

  test("a press taken as its surface closes: one answer, once; the same token after the close is refused", () => {
    const store = new SealedFrames();
    store.fromCore(CARD);
    const { approve } = showing(store, 10, at(10));
    const first = store.buildAnswer(approve, "allow_once", undefined, "p:100:10", signer, "dev_a");
    expect("error" in first).toBe(false);
    store.windowGone(10, true);
    expect(store.buildAnswer(approve, "allow_once", undefined, "p:100:10", signer, "dev_a")).toMatchObject({ error: expect.anything() });
    const fresh = new SealedFrames();
    fresh.fromCore(CARD);
    const t = showing(fresh, 10, at(10)).approve;
    fresh.windowGone(10, true);
    expect(fresh.buildAnswer(t, "allow_once", undefined, "p:100:10", signer, "dev_a")).toMatchObject({ error: expect.anything() });
  });
});
