import { expect, test } from "bun:test";
import { buttonPage, fieldPage, ownCardPage } from "../src/main/sealed-pages";
import { fieldPage as mossField } from "../../moss/src/main/sealed-pages";
import { ownCardPage as mossCard } from "../../moss/src/main/sealed-pages";
import { cardField, cardWord } from "../../../packages/app-release/src/card-language";
import { OPEN_RISK_LIST, SANDBOXED_RISK_LIST, UNCLEAR_SAYS, UNREADABLE_SAYS, UNSANDBOXED_RISK_LIST } from "../../../packages/core/src/agent/review-risks";
import { REVIEWER_SILENT, whyItAsks } from "../../../packages/core/src/contracts/approval-broker";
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

test("why the command reviewer has a card asked, in both apps: behind the card's details, a risk in MOSS's words in the window's language, a model's own sentence as it is", () => {
  for (const draw of [ownCardPage, mossCard]) {
    const page = (text: string, language: string) => draw({
      cardId: "card_why", token: "test", language, origin: "user", issuedAt: 0, expiresAt: null, computer: "Studio",
      fields: { title: { type: "text", text: "Run a command" }, command: { type: "code", code: "python3 tidy.py" }, risk: { type: "text", text } },
      say: { ask: "Luna wants to run a command on Studio", labels: { risk: "Why it asks" }, said: ["title"], title: "Run a command?", line: "Luna wants to run this command on Studio.", acts: ["command"] },
      options: [{ id: "deny", kind: "deny", label: "Deny" }, { id: "approve", kind: "approve", label: "Allow" }],
    });
    const wrote = whyItAsks({ verdict: "risky", why: "It deletes <b>old</b> files." })!;
    const en = page(wrote, "en"), ja = page(wrote, "ja");
    expect(en).toContain("Why it asks");
    expect(en).toContain("The reviewer wrote: “It deletes &lt;b&gt;old&lt;/b&gt; files.”");
    expect(en.indexOf("Why it asks")).toBeGreaterThan(en.indexOf("<details"));
    expect(ja).toContain("確認が必要な理由");
    expect(ja).toContain("安全性チェックのモデルの説明：「It deletes &lt;b&gt;old&lt;/b&gt; files.」");
    expect(page("It could spend money.", "ja")).toContain("お金が使われる可能性があります。");
  }
  // Every line MOSS has for it is said in Japanese.
  for (const line of [...OPEN_RISK_LIST, ...SANDBOXED_RISK_LIST, ...UNSANDBOXED_RISK_LIST].map((r) => r.says).concat(UNCLEAR_SAYS, UNREADABLE_SAYS, REVIEWER_SILENT)) expect([line, cardField("risk", line, "tool", "ja")]).not.toEqual([line, line]);
});
