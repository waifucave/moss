import { describe, expect, test } from "bun:test";
import { placeWords } from "../src/ui/words-at-cursor";

/** `|` is the cursor. */
const place = (box: string, words: string): string => { const at = box.indexOf("|"); const r = placeWords(box.replace("|", ""), at, words); return `${r.value.slice(0, r.at)}|${r.value.slice(r.at)}`; };

describe("words put where the cursor is", () => {
  test("stand apart from what is around them, and the cursor stands after them", () => {
    expect(place("|", "Hello.")).toBe("Hello.|");
    expect(place("Hello.|", "Go on.")).toBe("Hello. Go on.|");
    expect(place("Hello. |", "Go on.")).toBe("Hello. Go on.|");
    expect(place("one |three", "two")).toBe("one two| three");
    expect(place("one| three", "two")).toBe("one two| three");
  });
  test("no space inside brackets, before a full stop, on a new line, or between Japanese words", () => {
    expect(place("call(|)", "name")).toBe("call(name|)");
    expect(place("the end|.", "of it")).toBe("the end of it|.");
    expect(place("line\n|", "next")).toBe("line\nnext|");
    expect(place("今日は|", "晴れです")).toBe("今日は晴れです|");
  });
  test("nothing said changes nothing", () => {
    expect(place("a|b", "")).toBe("a|b");
  });
});
