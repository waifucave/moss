import { expect, test } from "bun:test";
import { buttonPage, ownCardPage } from "../src/main/sealed-pages";
import { cardWord } from "../../../packages/app-release/src/card-language";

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
