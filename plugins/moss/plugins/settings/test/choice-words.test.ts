import { afterEach, expect, test } from "bun:test";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { choiceWords } from "../client/listed-words";
import ja from "../locales/ja.json" with { type: "json" };

afterEach(() => setWindowStrings(EMPTY_STRINGS));

test("MOSS Pictures' models say their price and why one can't be picked in the window's language, and keep their names", () => {
  const id = "plugin:moss/pictures.model";
  const said = (c: Parameters<typeof choiceWords>[1], of = id) => choiceWords(of, c);
  const lite = { value: "a#b#c", title: "Google Lite", detail: "about $0.034 a picture", off: "set to an address of your own, which MOSS doesn't use for pictures" };
  expect(said(lite)).toEqual(lite);
  setWindowStrings(ja);
  expect(said({ value: "", title: "Cheapest ready" }).title).toBe("使える中で一番安いモデル");
  expect(said(lite)).toEqual({ value: "a#b#c", title: "Google Lite", detail: "1枚あたり約$0.034", off: "ご自身のアドレスが設定されています。MOSSは画像にそのアドレスを使いません" });
  expect(said({ value: "x", title: "OpenAI Flare", detail: "billed by tokens", off: "not set up" })).toEqual({ value: "x", title: "OpenAI Flare", detail: "トークン単位の料金", off: "未設定" });
  expect(said(lite, "plugin:acme.model")).toEqual(lite);
});
