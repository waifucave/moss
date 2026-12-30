// The one cleaner for text a page shows that a file, a plugin or a model wrote: what it drops, and that its call sites
// (the core's tool display and avatar credit note, the desktop door, the bot editor) share it instead of copying it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { displayText, MARKS_MAX, placeInText, plainWords, searchWords } from "../src/plain-text";

const REPO = join(import.meta.dir, "..", "..", "..");

describe("displayText", () => {
  test("drops control, bidi, zero-width, variation-selector and tag characters; collapses space; keeps at most MARKS_MAX marks", () => {
    expect(displayText("a‮b​c️d\u{e0041}e\u0007 f\n\n g", 100)).toBe("abcde f g");
    const stack = "e" + "́".repeat(20);
    expect(displayText(stack, 100)).toBe("e" + "́".repeat(MARKS_MAX));
    expect(displayText("x".repeat(500), 300)?.length).toBe(300);
    expect(displayText("‮​", 10)).toBeUndefined();
    expect(displayText(5, 10)).toBeUndefined();
  });
});

describe("its call sites share it", () => {
  const sites = [
    "packages/core/src/runtime-sdk/tool-display.ts",
    "apps/desktop/src/main/ui/tree-calls.ts",
    // A spot entry's title, as the sidebar, the title bar and Settings show it (`fieldText`: each part's own copy, F2b).
    "plugins/moss/plugins/character/client/local.ts",
    "plugins/moss/plugins/composer/client/local.ts",
    "plugins/moss/plugins/conversation/client/local.ts",
    "plugins/moss/plugins/panel-files/client/local.ts",
    "plugins/moss/plugins/plugin-index/client/local.ts",
    "plugins/moss/plugins/settings/client/local.ts",
    "plugins/moss/plugins/shell/client/local.ts",
    "plugins/moss/plugins/sidebar/client/local.ts",
    "plugins/moss/plugins/voice/client/local.ts",
  ];
  test("each imports the cleaner from the SDK's plain subpath and carries no copy of its character classes", () => {
    for (const site of sites) {
      const text = readFileSync(join(REPO, site), "utf8");
      expect([site, /from "@waifucave\/moss-plugin-sdk\/plain"/.test(text)]).toEqual([site, true]);
      expect([site, /\\u200b-\\u200f|\\u202a-\\u202e|\\ufff9/.test(text)]).toEqual([site, false]);
    }
  });
});

describe("the words typed to find something", () => {
  test("what stands between quotes is one word, spaces and all; the closing one may still be missing", () => {
    expect(searchWords('drawn "harbour map" 27"')).toEqual(["drawn", "harbour map", '27"']);
    expect(searchWords("“harbour map” drawn")).toEqual(["harbour map", "drawn"]);
    expect(searchWords('"harbour ma')).toEqual(["harbour ma"]);
  });
  test("Japanese quotes too, also with no space around them", () => {
    expect(searchWords("「港 地図」 描いた")).toEqual(["港 地図", "描いた"]);
    expect(searchWords("昨日「港 地図」描いた『青い 船』")).toEqual(["昨日", "港 地図", "描いた", "青い 船"]);
    expect(searchWords("｢港 地図｣")).toEqual(["港 地図"]);
    expect(searchWords("『「港」の 地図』")).toEqual(["「港」の 地図"]);
    expect(searchWords("「港 地")).toEqual(["港 地"]);
    expect(searchWords('「港」"青い 船"')).toEqual(["港", "青い 船"]);
    expect(searchWords("「」 『 』 船")).toEqual(["船"]);
  });
});

describe("where a found word stands in the text as written", () => {
  const at = (text: string, word: string) => text.slice(placeInText(text, plainWords(text).indexOf(plainWords(word))));
  test("behind half-width letters with their voiced marks", () => {
    expect(at("ｶﾞｷﾞ 港の地図", "港")).toBe("港の地図");
    expect(at("ﾊﾟﾝ屋と港", "港")).toBe("港");
    expect(at("港ﾞ ﾞ船", "船")).toBe("船");
    expect(at("ｶﾞ港", "ガ")).toBe("ｶﾞ港");
  });
  test("behind accents of their own, wide letters and a run of spaces", () => {
    expect(at("Cafe\u0301  ２０２６ 港", "港")).toBe("港");
  });
});
