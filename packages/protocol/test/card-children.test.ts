// A card's boxes as the windows draw and answer them: the iPhone's rules (`drawnWhole`, `cutFields`) kept once for both
// desktop apps.
import { describe, expect, test } from "bun:test";
import { CHILDREN_CUT_ITEMS, CHILDREN_LABEL_MAX, KeptTicks, checkTicks, childLine, drawChildren, oneLine } from "../src/card-children";

const kid = (id: string, label: unknown = id, checked = true) => ({ id, label, checked });

describe("a label as one line", () => {
  test("every kind of line break shows as a visible ⏎, so a label can't draw a second box", () => {
    expect(oneLine("Calendar\n☐ Send email as you")).toBe("Calendar ⏎ ☐ Send email as you");
    for (const br of ["\r\n", "\r", "\v", "\f", "\u0085", " ", " "]) expect(oneLine(`a${br}b`)).toBe("a ⏎ b");
    expect(childLine("a‮b\nc")).toBe("aU+202Eb ⏎ c");
  });
  test("a protocol Text is read by its English line; one with none has no words", () => {
    expect(childLine({ en: "Mail" })).toBe("Mail");
    expect(drawChildren([kid("a", { fr: "Courrier" })])).toMatchObject({ drawn: true, children: [{ line: "a" }] });
  });
});

describe("what is drawn", () => {
  test("no boxes is nothing to draw; boxes keep the engine's own ticks and their order", () => {
    expect(drawChildren(undefined)).toEqual({ drawn: true, children: [], cut: false });
    expect(drawChildren([kid("a", "A", true), kid("b", "B", false)])).toEqual({ drawn: true, children: [{ id: "a", line: "A", checked: true }, { id: "b", line: "B", checked: false }], cut: false });
  });
  test("names that differ only in the spaces around or between words read the same: their ids tell them apart", () => {
    expect(drawChildren([kid("a", "Mail"), kid("b", "  Mail ")])).toMatchObject({ drawn: true, children: [{ line: "Mail (a)" }, { line: "  Mail  (b)" }] });
    expect(drawChildren([kid("a", "Send mail"), kid("b", "Send   mail"), kid("c", "Read")])).toMatchObject({ drawn: true, children: [{ line: "Send mail (a)" }, { line: "Send   mail (b)" }, { line: "Read" }] });
    expect(drawChildren([kid("a", "Send mail"), kid("b", "Send male")])).toMatchObject({ drawn: true });
  });
  test("a name too long to be on screen whole is not drawn; one at the cap is", () => {
    expect(drawChildren([kid("a", "x".repeat(CHILDREN_LABEL_MAX))])).toMatchObject({ drawn: true });
    expect(drawChildren([kid("a", "x".repeat(CHILDREN_LABEL_MAX + 1))])).toMatchObject({ drawn: false });
  });
  test("more than the cut count is a cut list", () => {
    const n = (k: number) => Array.from({ length: k }, (_, i) => kid(`k${i}`, `Box ${i}`));
    expect(drawChildren(n(CHILDREN_CUT_ITEMS))).toMatchObject({ drawn: true, cut: false });
    expect(drawChildren(n(CHILDREN_CUT_ITEMS + 1))).toMatchObject({ drawn: true, cut: true });
  });
  test("repeated labels (also once one-lined) carry their ids, a box with no label goes by its id", () => {
    expect(drawChildren([kid("a", "x\ny"), kid("b", "x\ry")])).toMatchObject({ drawn: true, children: [{ line: "x ⏎ y (a)" }, { line: "x ⏎ y (b)" }] });
    expect(drawChildren([kid("a", ""), kid("b", " \n ")])).toMatchObject({ drawn: true, children: [{ line: "a" }, { line: "b" }] });
  });
  test("repeated ids, or a box with no id: not drawn", () => {
    expect(drawChildren([kid("a", "A"), kid("a", "B")])).toMatchObject({ drawn: false });
    expect(drawChildren([kid("", "A")])).toMatchObject({ drawn: false });
    expect(drawChildren("nope")).toMatchObject({ drawn: false });
  });
});

describe("the ticks that are signed", () => {
  const card = [kid("a"), kid("b"), kid("c")];
  test("an approve names only boxes the card carries, each once; a deny carries none", () => {
    expect(checkTicks(card, "approve", ["a", "c"])).toEqual({ ok: true, ticks: ["a", "c"] });
    expect(checkTicks(card, "approve", [])).toEqual({ ok: true, ticks: [] });
    expect(checkTicks(card, "approve", undefined)).toEqual({ ok: true });
    expect(checkTicks(card, "approve", ["z"])).toMatchObject({ ok: false });
    expect(checkTicks(card, "approve", ["a", "a"])).toMatchObject({ ok: false });
    expect(checkTicks(card, "deny", ["a"])).toEqual({ ok: true });
    expect(checkTicks(undefined, "approve", ["a"])).toMatchObject({ ok: false });
  });
  test("a card whose boxes can't be drawn can be denied but never approved", () => {
    const bad = [kid("a", "One"), kid("a", "Two")];
    expect(checkTicks(bad, "approve", ["a"])).toMatchObject({ ok: false });
    expect(checkTicks(bad, "approve", undefined)).toMatchObject({ ok: false });
    expect(checkTicks(bad, "deny", undefined)).toEqual({ ok: true });
  });
});

describe("the ticks a person left on a card that still waits", () => {
  const card = (hash = "h1") => ({ id: "c1", hash, children: [kid("a"), kid("b"), kid("c", "c", false)] });
  const ticks = (k: KeptTicks, c = card()) => k.of(c)!.map((x) => x.checked);
  test("the engine's own until the person changes one, then theirs, until the card waits no more", () => {
    const kept = new KeptTicks();
    expect(ticks(kept)).toEqual([true, true, false]);
    expect(kept.keep(card(), ["a", "c"])).toBe(true);
    expect(ticks(kept)).toEqual([true, false, true]);
    expect(kept.keep(card(), [])).toBe(true);
    expect(ticks(kept)).toEqual([false, false, false]);
    kept.forget("c1");
    expect(ticks(kept)).toEqual([true, true, false]);
  });
  test("a card with other contents starts from the engine's; a box it doesn't have changes nothing; no boxes stay none", () => {
    const kept = new KeptTicks();
    kept.keep(card(), ["a"]);
    expect(ticks(kept, card("h2"))).toEqual([true, true, false]);
    expect(kept.keep(card(), ["other"])).toBe(false);
    expect(ticks(kept)).toEqual([true, false, false]);
    expect(kept.of({ id: "c9", hash: "h" })).toBeUndefined();
  });
});
