// A device's add card on the app's own page: the four words large, numbered 1 to 4, one to a line, under one question, with the other
// device's name and kind in view and nothing behind a control; no "Tool" label. Every other card keeps its page.
import { describe, expect, test } from "bun:test";
import { ADD_CARD_ROW_LABELS, ADD_CARD_WORDS_LEAD } from "@waifucave/moss-protocol";
import { ownCardPage, pairFieldPage } from "../src/main/sealed-pages";

const options = [
  { id: "deny", kind: "deny" as const, label: "Don't add" },
  { id: "approve", kind: "approve" as const, label: "Add" },
];
const base = { cardId: "card_pair", token: "se_1", origin: "user", issuedAt: 0, expiresAt: null, options };
const addCard = (name: string, words = "apple river lantern cobalt") => ({
  title: { type: "text" as const, text: "Add this device?" },
  what: { type: "text" as const, text: `${ADD_CARD_WORDS_LEAD}${words}` },
  detail: { type: "rows" as const, rows: [
    { label: ADD_CARD_ROW_LABELS.name, value: name, name: true as const },
    { label: ADD_CARD_ROW_LABELS.kind, value: "phone" },
    { label: ADD_CARD_ROW_LABELS.joins, value: "Studio Mac", name: true as const },
  ] },
});

describe("a device's add card", () => {
  test("the words are numbered, one to a line, under the question; the device's name and kind show; no Tool label, no control to open", () => {
    const p = ownCardPage({ ...base, fields: addCard("Ana iPhone") });
    for (const [i, w] of ["apple", "river", "lantern", "cobalt"].entries()) expect(p).toContain(`<span class="pair-n" aria-hidden="true">${i + 1}</span><span class="pair-w">${w}</span>`);
    expect(p).toContain(`Do these four words match the ones on <span class="pair-name"><bdi>Ana iPhone</bdi></span>?`);
    expect(p).toContain(`<span class="pair-kind">phone</span>`);
    expect(p).not.toContain(">Tool<");
    expect(p).not.toContain("Show everything this approves");
    expect(p).not.toContain('class="shield"');
    expect(p).not.toContain("Check that these four words");
    expect(p).toContain('data-option="approve"');
    expect(p).toContain('data-option="deny"');
  });

  test("a long name stays in its own element, and markup or a bidirectional mark in it stays text", () => {
    const long = `${"Anastasia ".repeat(12)}<b>x</b>‮`;
    const p = ownCardPage({ ...base, fields: addCard(long) });
    expect(p).not.toContain("<b>x</b>");
    expect(p).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(p).toContain("U+202E");
    expect(p.match(/<section class="pair"/g)?.length).toBe(1);
  });

  test("a card that only looks like it keeps the ordinary page (the sentence with other than four words, or no device rows)", () => {
    const three = ownCardPage({ ...base, fields: addCard("x", "apple river lantern") });
    expect(three).not.toContain('class="pair"');
    const noRows = ownCardPage({ ...base, fields: { title: { type: "text", text: "Add this device?" }, what: { type: "text", text: `${ADD_CARD_WORDS_LEAD}apple river lantern cobalt` } } });
    expect(noRows).not.toContain('class="pair"');
    const other = ownCardPage({ ...base, fields: { title: { type: "text", text: "Run a command?" }, command: { type: "code", code: "ls" } } });
    expect(other).not.toContain('class="pair"');
  });
});

describe("the `what` frame of a device's add card (the one Settings places)", () => {
  test("draws the words block with the device's name and kind; any other card has none", () => {
    const p = pairFieldPage({ cardId: "card_pair", token: "se_1", fields: addCard("Ana iPhone") });
    expect(p).toBeDefined();
    expect(p!).toContain(`<span class="pair-n" aria-hidden="true">3</span><span class="pair-w">lantern</span>`);
    expect(p!).toContain(`<bdi>Ana iPhone</bdi>`);
    expect(p!).not.toContain("<button");
    // Sized to its words alone: no card shell that stretches to the frame (so no dead band above the buttons, which are frames of their own).
    expect(p!).not.toContain('<main class="own"');
    expect(p!).not.toContain('class="own-foot"');
    expect(pairFieldPage({ cardId: "card_x", token: "se_1", fields: { what: { type: "text", text: "Edit" } } })).toBeUndefined();
  });
});
