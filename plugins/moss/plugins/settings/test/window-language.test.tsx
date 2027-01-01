import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { listedWords, modelWords } from "../client/listed-words";
import { SettingsModal, sectionsMatching } from "../client/SettingsModal";
import { S } from "../client/strings";
import { VALUES } from "../gallery/fixtures";
import ja from "../locales/ja.json" with { type: "json" };

afterEach(() => {
  cleanup();
  setWindowStrings(EMPTY_STRINGS);
});

test("the open page and its search follow the language in both directions", () => {
  const page = () => <SettingsModal section="appearance" values={VALUES} onSection={() => {}} onClose={() => {}} onChange={() => {}} onOpenLanguage={() => {}} />;
  const { rerender } = render(page());
  const dialog = screen.getByRole("dialog", { name: "Settings" });
  expect(S.codingNoteCount(1)).toBe("1 note");
  expect(S.codingNoteCount(1200)).toBe("1200 notes");
  setWindowStrings(ja);
  rerender(page());
  expect(screen.getByRole("dialog", { name: "設定" })).toBe(dialog);
  expect(screen.getByRole("button", { name: "変更" })).toBeDefined();
  expect(sectionsMatching("言語")).toContain("appearance");
  expect(S.codingNoteCount(1200)).toBe("メモ1,200件");
  expect(S.makeMain("Desk")).toBe("Deskをメイン環境にする");
  setWindowStrings(EMPTY_STRINGS);
  rerender(page());
  expect(screen.getByRole("dialog", { name: "Settings" })).toBe(dialog);
  expect(S.makeMain("Desk")).toBe("Make Desk the main environment");
});

test("a partial pack leaves missing words in English", () => {
  setWindowStrings({ lang: "pt-BR", strings: { "moss.settings.title": "Configurações" } });
  expect([S.title, S.close, S.codingNoteCount(2)]).toEqual(["Configurações", "Close settings", "2 notes"]);
});

test("Bedrock settings and model hints use the window language without changing model names or routing", () => {
  const region = { id: "plugin:moss/model-bedrock.awsRegion", section: "models", title: "AWS Region", kind: "choice", change: "yes",
    choices: [{ value: "eu-west-2", title: "eu-west-2" }] };
  const place = { ...region, id: "plugin:moss/model-bedrock.claudeLocation", title: "Where Claude runs",
    help: "Only global routing is available from this AWS Region.",
    choices: [{ value: "local", title: "Only in London" }, { value: "global", title: "Anywhere (about 9% less)" }] };
  const model = { value: "bedrock/claude", title: "Claude · AWS Bedrock", detail: "$2.20 in · $11 out / 1M tokens" };
  const blocked = { value: model.value, title: model.title, off: "Claude isn't available with “Only in Europe”. Choose a different AWS Region or change where Claude runs." };
  expect(listedWords(place)).toEqual(place);
  expect(modelWords(model)).toEqual(model);
  expect(modelWords(blocked)).toEqual(blocked);
  setWindowStrings(ja);
  expect(listedWords(region)).toEqual({ ...region, title: "AWS リージョン" });
  expect(listedWords(place)).toEqual({ ...place, title: "Claude の実行場所", help: "この AWS リージョンではグローバルルーティングのみ利用できます。",
    choices: [{ value: "local", title: "ロンドンのみ" }, { value: "global", title: "指定なし（約9%割安）" }] });
  expect(modelWords(model)).toEqual({ ...model, detail: "100万トークンあたり 入力 $2.20・出力 $11" });
  expect(modelWords(blocked)).toEqual({ ...blocked, off: "「ヨーロッパのみ」では Claude を利用できません。 別の AWS リージョンを選ぶか、Claude の実行場所を変更してください。" });
  const other = { ...model, value: "another/claude" };
  expect(modelWords(other)).toBe(other);
});

test("Claude on Google Cloud's settings, prices and missing models use the window language too", () => {
  const id = "plugin:moss/model-vertex-anthropic.claudeLocation";
  const place = { id, section: "models", title: "Where Claude runs", kind: "choice", change: "yes", choices: [{ value: "global", title: "Anywhere (cheapest)" }, { value: "europe-west1", title: "Only in Belgium (older models)" }] };
  const project = { id: "plugin:moss/model-vertex-anthropic.projectId", section: "models", title: "Project ID", kind: "text", change: "yes", value: "Save" };
  const model = { value: "vertex-anthropic/claude-opus-4-6", title: "Claude Opus 4.6 · Claude on Google Cloud", detail: "$5.50 in · $27.50 out / 1M tokens" };
  const blocked = { value: "vertex-anthropic/claude-opus-5-6", title: "Claude Opus 5.6 · Claude on Google Cloud", off: "Claude Opus 5.6 isn't available with “Only in Belgium (older models)”. Change where Claude runs." };
  expect([listedWords(place), modelWords(model), modelWords(blocked)]).toEqual([place, model, blocked] as never);
  setWindowStrings(ja);
  expect(listedWords(place)).toMatchObject({ title: "Claude の実行場所", choices: [{ title: "指定なし（最安）" }, { title: "ベルギーのみ（旧モデル）" }] });
  expect(listedWords(project)).toMatchObject({ title: "プロジェクト ID", value: "Save" });
  expect(modelWords(model)).toEqual({ ...model, detail: "100万トークンあたり 入力 $5.50・出力 $27.50" });
  expect(modelWords(blocked)).toEqual({ ...blocked, off: "「ベルギーのみ（旧モデル）」では Claude Opus 5.6 を利用できません。 Claude の実行場所を変更してください。" });
});

test("settings translate built-in labels without translating a model, a typed value or a plugin field", () => {
  setWindowStrings(ja);
  const entry = { id: "model.default", section: "models", title: "Default model", kind: "choice", choices: [{ value: "my-model", title: "Save" }], change: "yes", value: "Save" };
  const row = listedWords(entry);
  expect([row.title, row.value, row.choices?.[0]?.title]).toEqual(["既定のモデル", "Save", "Save"]);
  expect(listedWords({ ...entry, id: "plugin:sample.model" }).title).toBe("Default model");
});

test("which bots may answer macOS: the row's words are the window's, a bot's name stays what it is", () => {
  setWindowStrings(ja);
  const row = listedWords({ id: "opensky:question.who", section: "opensky", title: "May answer macOS", kind: "choice", change: "yes", value: "who", help: "You chose Always allow on their card. They answer macOS's questions on Studio without asking you: MOSS can then open programs and give them access to this Mac. Passwords stay yours.",
    choices: [{ value: "who", title: "Kept" }, { value: "bot:kept", title: "Remove Kept" }] });
  expect([row.title, row.choices!.map((c) => c.title)]).toEqual(["macOSの質問に答えられるボット", ["Kept", ja.strings["moss.settings.remove"].replace("{name}", "Kept")]]);
  expect(row.help).toStartWith("カードで「常に許可」を選んだボットです。StudioでのmacOSの質問に確認なしで答えるため");
});

test("who may unlock this Mac: the row's words are the window's, a bot's name stays what it is", () => {
  setWindowStrings(ja);
  const row = listedWords({ id: "opensky:unlock.who", section: "opensky", title: "May unlock this Mac", kind: "choice", change: "yes", value: "who", help: "You chose Always allow on their card. They unlock Studio without asking you, and it is locked again when they are done. When you remove the last one, the password is deleted too.",
    choices: [{ value: "who", title: "Kept" }, { value: "bot:kept", title: "Remove Kept" }] });
  expect([row.title, row.choices!.map((c) => c.title)]).toEqual(["このMacのロックを解除できる相手", ["Kept", ja.strings["moss.settings.remove"].replace("{name}", "Kept")]]);
  expect(row.help).toStartWith("カードで「常に許可」を選んだ相手です。確認なしでStudioのロックを解除し");
});
