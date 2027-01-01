import { expect, test } from "bun:test";
import { buttonPage, fieldPage, ownCardPage } from "../src/main/sealed-pages";
import { fieldPage as mossField } from "../../moss/src/main/sealed-pages";
import { cardWord } from "../../../packages/app-release/src/card-language";
import { capabilityOkText } from "../../../packages/plugin-sdk/src/index";
import { okWords } from "../../../packages/core/src/registry/ok-words";

test("the sealed page translates the option label and keeps the answer and command verbatim", () => {
  const page = { cardId: "card_language", token: "test", language: "ja-JP" };
  const button = buttonPage({ ...page, option: "approve", kind: "approve", label: "Allow once" });
  expect(button).toContain("今回のみ許可");
  expect(button).toContain('data-option="approve"');
  const whole = ownCardPage({
    ...page, origin: "user", issuedAt: 0, expiresAt: null, computer: null,
    fields: { title: { type: "text", text: "Run a command?" }, command: { type: "code", code: "echo Allow" } },
    options: [{ id: "deny", kind: "deny", label: "Deny" }, { id: "approve", kind: "approve", label: "Allow" }],
  });
  expect(whole).toContain("コマンドを実行しますか？");
  expect(whole).toContain("拒否");
  expect(whole).toContain("許可");
  expect(whole).toContain("echo Allow");
  expect(cardWord("Allow this once", "ja")).toBe("Allow this once");
  expect(cardWord("Deny", "en-US")).toBe("Deny");
});

test("a plugin that asks which sessions there are: its line on the card in plain words, and in Japanese, in both apps; a plugin's own words stay", () => {
  const { what, detail } = okWords({ id: "letters", name: "Letters", report: { contributions: [] } as never, provenance: {} as never, lines: [`It ${capabilityOkText("sessions.names")}.`] });
  expect(what).toEqual(["Its name: Letters", "It sees which of your bots' and code sessions there are, by name, and when each begins and ends. It reads nothing that is said in them."]);
  expect(detail).toEqual([`It ${capabilityOkText("sessions.names")}.`]);
  for (const draw of [fieldPage, mossField]) {
    const page = (language: string) => draw({ language, kind: "plugin-ok", cardId: "card_names", token: "test", field: "what", value: { type: "list", items: what } });
    expect(page("ja")).toContain("ボットとコードのセッションの名前、および開始と終了の時期がわかります。会話の内容は読み取りません。");
    expect(page("ja")).toContain("Its name: Letters");
    expect(page("en")).toContain("It reads nothing that is said in them.");
  }
});
