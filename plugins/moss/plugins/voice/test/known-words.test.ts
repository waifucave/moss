import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { knownWords } from "../client/known-words";
import { S } from "../client/strings";
import ja from "../locales/ja.json" with { type: "json" };

afterEach(() => setWindowStrings({ lang: "en", strings: {} }));

test("what each voice provider costs and where the words go are Japanese in the lists of Settings; a name and a price stay", () => {
  setWindowStrings({ lang: "ja", strings: ja.strings });
  const root = join(import.meta.dir, "../..");
  const said: string[] = [];
  const add = (x: { price?: string; about?: string }): void => { for (const t of [x.price, x.about]) if (t !== undefined) said.push(t); };
  for (const d of readdirSync(root)) {
    let m: { contributes?: Record<string, { price?: string; about?: string; models?: { detail?: string; help?: string }[] }[]> };
    try { m = JSON.parse(readFileSync(join(root, d, "moss.json"), "utf8")); } catch { continue; }
    for (const p of m.contributes?.["moss.voice.providers"] ?? []) add(p);
    for (const p of m.contributes?.["moss.voice.conversations"] ?? []) for (const x of p.models ?? []) add({ ...(x.detail !== undefined ? { price: x.detail } : {}), ...(x.help !== undefined ? { about: x.help } : {}) });
  }
  expect(said.length).toBeGreaterThan(20);
  expect([...new Set(said.filter((t) => !/[ぁ-んァ-ヶ一-龠]/.test(knownWords(t))))]).toEqual([]);
  expect(knownWords("$0.06 an hour, $0.16 from 2027")).toBe("1時間あたり$0.06（2027年から$0.16）");
  expect(S.listensNot({ name: "This Mac", why: "macOS doesn't offer it on this Mac" })).toBe("このMac：このMacではmacOSが対応していません。");
  expect(knownWords("OpenAI can't write it down: set to an address of your own, which MOSS doesn't use for speech.")).toBe("OpenAIでは文字起こしできません：自分で指定したアドレスを使う設定です。MOSSは音声にこのアドレスを使いません。");
  expect(knownWords("Nothing was heard. Hold to talk again.")).toBe("音声を聞き取れませんでした。もう一度、長押しして話してください。");
  expect(knownWords("Another plugin's sentence.")).toBe("Another plugin's sentence.");
});
