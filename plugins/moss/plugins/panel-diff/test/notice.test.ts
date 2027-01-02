// Why the Diff panel has nothing to compare, in the window's language where the engine says it in a fixed sentence.
import { afterEach, expect, test } from "bun:test";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import en from "../locales/en.json" with { type: "json" };
import ja from "../locales/ja.json" with { type: "json" };
import { S } from "../client/strings";

afterEach(() => setWindowStrings({ lang: "en", strings: {} }));

test("no git and no repository are said in Japanese in a Japanese window; any other reason stays as the engine said it", () => {
  const said = [en.strings["moss.panel-diff.noGit"], en.strings["moss.panel-diff.noRepository"], "main isn't there to compare with now."];
  expect(said.map(S.notice)).toEqual(said);
  setWindowStrings({ lang: "ja", strings: ja.strings as never });
  expect(said.map(S.notice)).toEqual([ja.strings["moss.panel-diff.noGit"], ja.strings["moss.panel-diff.noRepository"], said[2]!]);
});
