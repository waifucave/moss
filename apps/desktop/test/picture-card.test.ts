// The card of a call that spends money (MOSS Pictures), as both apps draw it in a Japanese window: its price, what the plugin says and who the pictures go to.
import { expect, test } from "bun:test";
import { cardLeaves, cardRow, cardSentence } from "../../../packages/app-release/src/card-language";
import { priceLine } from "../../../packages/core/src/runtime-sdk/turn-loop/plugin-extras";
import manifest from "../../../plugins/moss/plugins/pictures/moss.json" with { type: "json" };

const row = (label: string, value: string, language = "ja") => cardRow({ label, value }, [], language);

test("the price, or that it isn't known, is said in the window's language", () => {
  expect(row("Price", priceLine({ usd: 0.03 }))).toEqual({ label: "料金", value: "約$0.03" });
  expect([row("Price", priceLine({ usd: 0.05, from: true })).value, row("Price", priceLine({ usd: 0.05, from: true }), "en").value]).toEqual(["約$0.05から", "From about $0.05"]);
  expect(row("Price", priceLine(undefined))).toEqual({ label: "料金", value: "料金はわかりません。" });
  expect(row("Price", priceLine(undefined), "en")).toEqual({ label: "Price", value: "The price isn't known." });
});

test("what MOSS Pictures says is said piece by piece; another plugin's words stay its own", () => {
  expect(row("MOSS Pictures says", "Gemini 3 Pro Image from Google · 1 picture · 4K · about $0.134")).toEqual({ label: "MOSS Picturesからの説明", value: "Gemini 3 Pro Image（Google） · 画像1枚 · 4K · 約$0.134" });
  expect(row("MOSS Pictures says", "GPT Image 2 from OpenAI · 3 pictures · 1024x1024 · billed by tokens").value).toBe("GPT Image 2（OpenAI） · 画像3枚 · 1024x1024 · トークン単位の料金");
  expect(row("MOSS Pictures says", "GPT Image 2 from OpenAI · 1 picture · 1536x1024 · from about $0.05").value).toBe("GPT Image 2（OpenAI） · 画像1枚 · 1536x1024 · 約$0.05から");
  expect(row("Acme says", "1 picture").value).toBe("1 picture");
});

test("who the pictures go to is said; an address in the same place stays", () => {
  expect(cardLeaves("One of your pictures goes to Google.", "ja")).toBe("あなたの画像1枚がGoogleに送られます。");
  expect(cardLeaves("Two of your pictures go to OpenAI.", "ja")).toBe("あなたの画像2枚がOpenAIに送られます。");
  expect([cardLeaves("example.com", "ja"), cardLeaves("One of your pictures goes to Google.", "en")]).toEqual(["example.com", "One of your pictures goes to Google."]);
});

test("the sentence over them, and the line on a model plugin's own card, are said", () => {
  expect(cardSentence("Luna wants to spend money with Generate image from moss on Studio.", "ja")).toBe("Lunaが確認を求めています：Studioでmossの「Generate image」を使い、料金のかかる操作をする。");
  const ok = manifest.host.declares["moss.image.providers"].fills.ok;
  expect(cardSentence(`Fills MOSS Pictures's (moss/pictures) "Image models": ${ok}.`, "ja")).toStartWith("MOSS Pictures（moss/pictures）の「画像モデル」に加わります。");
});
