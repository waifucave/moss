import { afterEach, expect, test } from "bun:test";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { LocaleSchema } from "@waifucave/moss-plugin-sdk";
import { L, displayedError } from "../locales/words";
import en from "../locales/en.json" with { type: "json" };
import ja from "../locales/ja.json" with { type: "json" };

afterEach(() => setWindowStrings(EMPTY_STRINGS));

test("an open whiteboard and data page share the document language", () => {
  expect(Object.keys(LocaleSchema.parse(ja).strings).sort()).toEqual(Object.keys(LocaleSchema.parse(en).strings).sort());
  expect(L.whiteboard).toBe("Whiteboard");
  setWindowStrings(ja);
  expect([L.whiteboard, L.align.left, L.data, L.showing(1, 50, 1345)]).toEqual(["ホワイトボード", "左揃え", "データページ", "全1,345行中1～50行"]);
  expect(displayedError("The first row needs column names.")).toBe("1行目に列名が必要です。");
  expect(displayedError("Report.csv")).toBe("Report.csv");
  setWindowStrings(EMPTY_STRINGS);
  expect(L.showing(1, 50, 1345)).toBe("1–50 of 1,345");
});
