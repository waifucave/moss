import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { messageOf, MossEngine } from "../src/main/engine";
import { SealedFrames } from "../src/main/sealed";

GlobalRegistrator.register();
const { act, render, fireEvent } = await import("@testing-library/react");
const { SettingsPage } = await import("../src/window/settings/SettingsPage");
const { showLanguage, windowText } = await import("../src/window/window-text");
const { S } = await import("../../../plugins/moss/plugins/settings/client/strings");
const { listedWords, refusal } = await import("../../../plugins/moss/plugins/settings/client/listed-words");
const { localFilesChoices } = await import("../../../packages/core/src/settings-list/entries");
const { cantSaveText, NO_ROOM_FOR_BOTH_TEXT, noRoomText, NOT_BY_PROXY_TEXT, UNREACHABLE_TEXT, WRONG_FILE_TEXT } = await import("../../../packages/core/src/local-model/files");
const { BATTERY_TEXT, METERED_TEXT } = await import("../../../packages/core/src/local-model/moment");
const { noticeText, toldWords, turnFailureText } = await import("@waifucave/moss-plugin-sdk/ui");
const { toldOf } = await import("@waifucave/moss-plugin-sdk/told");
const { WAITING_TEXT } = await import("../../../packages/core/src/local-model/offline");
const { localModelNoteText } = await import("../../../packages/core/src/local-model/bot-driver");
const { usedUpNotice, usedUpText } = await import("../../../packages/core/src/allowance-wait");
const { endedRefusalText, movedText } = await import("../../../packages/core/src/model-ended");
const { planNearlyUsedWords } = await import("../../../packages/core/src/bots/own-work");
const { L } = await import("../../../plugins/moss/plugins/panel/client/library/strings");
const { scheduleWords, specOf, whenOf } = await import("../src/window/panel/when");
const kit = await import("../../../packages/plugin-sdk/src/ui/locales/en.json");
afterAll(async () => { showLanguage("en-US"); await GlobalRegistrator.unregister(); });

test("a failure follows the chosen language, retaining the provider and unknown codes verbatim", () => {
  const sold = "Your account with North has no credit left or has reached its spending limit. Add credit there, or choose another model. North said: Please contact {0}.";
  const busy = "North is busy or not working right now. Try again in a moment.";
  try {
    showLanguage("ja");
    expect(turnFailureText("billing", sold)).toContain("Northからのメッセージ：Please contact {0}.");
    expect(turnFailureText("server", busy)).toStartWith("現在、North");
    expect(turnFailureText("network", "North stopped answering. Try again.")).toBe("Northからの応答が途絶えました。もう一度お試しください。");
    expect(turnFailureText("network", "Studio didn't answer. Check that it is running, then try again.")).toContain("起動しているか");
    expect(turnFailureText("history_still_invalid", "This chat is still too long. Send just the details you need in a new chat.")).toStartWith("このチャットはまだ長すぎます。");
    expect(turnFailureText("retry_still_failed", "The agent stopped again. Reopen this chat and check what finished before continuing.")).toStartWith("エージェントが再び停止しました。");
    expect(turnFailureText("no_default_model", kit.strings["moss.kit.failure.no_default_model"])).toStartWith("返信に使うモデルがまだありません。");
    expect(turnFailureText("no_default_model", kit.strings["moss.kit.failure.no_recommended_default"])).toStartWith("既定のモデルは自動では選ばれていません。");
    expect(turnFailureText("refusal", "This happened again. The model declined to answer this. Ask in another way, or choose another model.")).toStartWith("同じ問題が再び発生しました。モデルが");
    for (const code of [undefined, "unknown_future_code", "constructor", "__proto__"]) expect(turnFailureText(code, busy)).toBe(busy);
  } finally { showLanguage("en-US"); }
  expect(turnFailureText("billing", sold)).toBe(sold);
});

test("every sentence the engine says of no internet, a used-up allowance and an ended model is said in the chosen language, with its names and times", () => {
  const now = new Date(2026, 11, 28, 12).getTime(), day = 24 * 60 * 60_000;
  const model = (key: string, displayName: string, more: object) => ({ key, displayName, ...more });
  const catalog = (confidence?: string) => ({ models: [
    model("a/old", "North Old", { lifecycle: { state: "retired", retirementDate: "2026-01-01" }, retirementDate: "2026-01-01", ...(confidence === undefined ? {} : { successor: { model: "a/new", confidence } }) }), model("a/new", "North New", {}),
  ] }) as never;
  const lines: [string, string, string[]][] = [["waiting_for_internet", WAITING_TEXT, []], ["waiting_for_internet", "No internet", []], ["waiting_for_internet", "What you write is sent when the connection is back.", []],
    ["local_model", localModelNoteText("Small"), ["Small"]], ["local_model", "The local model answers", []], ["local_model", "No internet: Small answers on this environment. Your own model is back when the connection is.", ["Small"]],
    ["model_ended", movedText(catalog(), "a/old", "a/new"), ["North Old", "North New"]], ["model_ended", movedText(catalog("inferred"), "a/old", "a/new"), ["North Old", "North New"]]];
  for (const [until, said] of [[now + 60 * 60_000, "13:00"], [now + day - 11 * 60 * 60_000, "明日01:00"], [now + 4 * day, "1月1日"]] as const) for (const local of [true, false]) {
    const o = { name: "MOSS Cloud", until, now, local }, { title, said: under } = usedUpNotice(o);
    lines.push(["waiting_for_allowance", usedUpText(o), ["MOSS Cloud", said]], ["waiting_for_allowance", title, ["MOSS Cloud"]], ["waiting_for_allowance", under, [said]]);
  }
  for (const [, text] of lines.filter(([code]) => code === "model_ended")) {
    const at = text.indexOf(" has ended. ") + " has ended".length;
    lines.push(["model_ended", text.slice(0, at), ["North Old"]], ["model_ended", text.slice(at + 2), ["North New"]]);
  }
  for (const where of ["bot", "session"] as const) lines.push(["model_ended", endedRefusalText(catalog(), "a/new", "a/old", where)!, ["North Old", "North New"]], ["model_ended", `North Old has ended. ${where === "bot" ? "Pick another model in the bot's settings." : "Pick another model for this session."}`, ["North Old"]]);
  try {
    showLanguage("ja");
    for (const [code, text, holds] of lines) {
      const said = noticeText(code, text);
      expect([text, said !== text, holds.filter((h) => !said.includes(h)), /until|answers|ended|tomorrow|used up/.test(said)]).toEqual([text, true, [], false]);
      if (code === "model_ended" && /Pick another/.test(text)) expect(turnFailureText("model_not_found", text)).toBe(said);
      // Behind the bell it comes with its key and its names.
      expect(toldWords(toldOf(text, code), "Words of a later engine.", code)).toBe(said);
      // As the chat gets it, the general table for the engine's words hasn't taken it first ("tomorrow at 01:00" stayed English, and Small's name was lost).
      expect(noticeText(code, messageOf({ type: "continuity_warning", warning: code, text, seq: 1, sessionId: "s", ts: 1 })!.text)).toBe(said);
    }
    expect(noticeText("waiting_for_internet", "Something a later engine says.")).toBe("Something a later engine says.");
    for (const code of [undefined, "unknown_future_code", "constructor"]) expect(noticeText(code, WAITING_TEXT)).toBe(WAITING_TEXT);
  } finally { showLanguage("en-US"); }
  expect(noticeText("waiting_for_internet", WAITING_TEXT)).toBe(WAITING_TEXT);
});

test("what the engine says of a plan that is nearly used up is said in the chosen language, with its reset", () => {
  const at = (month: number): string => planNearlyUsedWords({ usedPercent: 95.4, plan: "Claude", resetsAt: Date.UTC(2027, month, 4, 18), timeZone: "UTC" }).text;
  const { title, said, text } = planNearlyUsedWords({ usedPercent: 95.4, plan: "Claude" });
  try {
    showLanguage("ja");
    const used = "Claudeプランの利用枠を95%使いました", waits = (until: string) => `ボットが自分で作ったルーチンは、利用枠が新しくなるまで${until}待ちます。それ以外は今までどおり動きます。`;
    expect([title, said, text].map((t) => noticeText("plan", t))).toEqual([used, waits(""), `${used}。${waits("")}`]);
    // Every month as the system writes it, "Sept" too.
    expect([...Array(12).keys()].map((m) => noticeText("plan", at(m)))).toEqual([...Array(12).keys()].map((m) => `${used}。${waits(`（${m + 1}月4日 18:00）`)}`));
  } finally { showLanguage("en-US"); }
  expect(noticeText("plan", text)).toBe(text);
});

test("Office and connector labels follow the selected language without translating names or saved values", () => {
  const author = {
    id: "plugin:office.commentAuthor", kind: "text", change: "yes", section: "plugin:office", title: "Your name in Documents",
    value: "Settings", help: "Signs your comments and tracked changes the next time Documents opens. Leave blank to use the editor’s name.",
  };
  try {
    showLanguage("ja");
    expect(listedWords(author)).toMatchObject({ title: "Documentsで使う名前", value: "Settings" });
    expect(listedWords(author).help).toContain("コメントと変更履歴");
    expect(listedWords({ ...author, id: "plugin:other.commentAuthor" }).title).toBe(author.title);
    expect(windowText("moss.bots.connector.gone", { from: "Settings" })).toBe("現在、Settingsからのページを表示できません。");
    expect(windowText("moss.bots.connector.ask")).toBe("もう一度頼む");
  } finally { showLanguage("en-US"); }
  expect(listedWords(author)).toEqual(author);
  expect(windowText("moss.bots.connector.ask")).toBe("Ask for it again");
});

test("every line of the local model's download is said in the chosen language, whatever stands in the way of it", () => {
  const total = 1_252_647_520, bytes = total * 0.42;
  const lines = [
    { at: "here", total }, { at: "coming", bytes, total }, { at: "waiting", bytes: 0, total }, { at: "waiting", bytes, total }, { at: "paused", bytes, total }, { at: "removed", total },
    { at: "here", total, tight: true }, { at: "coming", bytes, total, beside: true },
    ...[METERED_TEXT, BATTERY_TEXT, UNREACHABLE_TEXT, NOT_BY_PROXY_TEXT].map((why) => ({ at: "waiting", bytes, total, why })),
    ...[noRoomText(1.2 * 1024 ** 3), WRONG_FILE_TEXT, cantSaveText("/home/sam/.moss/run")].map((why) => ({ at: "stopped", bytes, total, why })),
  ] as Parameters<typeof localFilesChoices>[0][];
  const row = (s: typeof lines[number], off: boolean) => ({ id: "model.localFiles", kind: "choice", change: "yes", section: "models", title: "Local model download", ...localFilesChoices(s, off) });
  try {
    showLanguage("ja");
    for (const s of lines) for (const off of [false, true]) for (const c of listedWords(row(s, off)).choices!) expect(c.title).toMatch(/[ぁ-んァ-ヶ一-龠]/);
    for (const why of [NO_ROOM_FOR_BOTH_TEXT, noRoomText(1.2 * 1024 ** 3)]) expect(refusal(new Error(why))).toMatch(/空き容量/);
    expect(listedWords(row(lines[1]!, false)).choices![0]!.title).toBe("ダウンロード中（1.2 GBの42%）");
    expect(listedWords(row(lines[1]!, true)).choices![0]!.title).toBe("オフ（1.2 GBの42%をダウンロード済み）");
  } finally { showLanguage("en-US"); }
  expect(listedWords(row(lines[1]!, false))).toEqual(row(lines[1]!, false));
});

test("the shared Library and routine editor change language without rewriting a schedule", () => {
  try {
    showLanguage("ja-JP");
    expect([L.bots, L.from["by.bots"], L.from["by.sessions"]]).toEqual(["すべてのボット", "ボットから", "セッションから"]);
    expect(scheduleWords("every 1h")).toBe("1時間ごと");
    expect(scheduleWords("every 12h")).toBe("12時間ごと");
    expect(scheduleWords("30 16 * * 1-5")).toContain("平日");
    expect(scheduleWords("0 9 1 * *")).toBe("0 9 1 * *");
    expect(specOf(whenOf("30 16 * * 1-5"))).toBe("30 16 * * 1-5");
    expect(windowText("moss.bots.pages.hello", { name: "Settings" })).toBe("Settingsに挨拶してみましょう。");
  } finally { showLanguage("en-US"); }
  expect([L.bots, L.from["by.bots"], L.from["by.sessions"]]).toEqual(["All bots", "From your bots", "From sessions"]);
  expect(scheduleWords("every 1h")).toBe("Every hour");
  expect(scheduleWords("every 12h")).toBe("Every 12 hours");
});

test("MOSS chooses a language through the environment's settings and redraws its open page", async () => {
  const engine = new MossEngine(new SealedFrames("moss"));
  const writes: unknown[] = [];
  let language = "en-US";
  const api = {
    settings: async () => ({ account: { signedIn: false }, signIns: [], computers: [], devices: [] }),
    settingsCall: async (method: string, params: { value?: string }) => {
      if (method === "settings.list") return { ok: true, value: { computers: [{ computer: "Desk", self: true, entries: [{
        id: "ui.language", section: "appearance", title: "Language", kind: "choice", change: "yes", value: language,
        choices: ["en-US", "ja"].map(value => ({ value, title: value })),
      }] }] } };
      if (method === "settings.set") {
        writes.push(params);
        language = params.value!;
        engine.notification("core.event", { type: "ui_settings_changed", settings: { language } });
        return { ok: true, value: { applied: true } };
      }
      return { ok: true, value: { plugins: [], points: [] } };
    },
  };
  (window as unknown as { moss: unknown }).moss = new Proxy(api, { get: (t, key) => Reflect.get(t, key) ?? (() => Promise.resolve({ waiting: true })) });
  const page = () => <SettingsPage bots={[]} section="appearance" settingsRev={engine.view().settingsRev ?? 0} />;
  showLanguage(language);
  // Resolve the settings read inside act, in this test's own document.
  const container = document.body.appendChild(document.createElement("div"));
  const view = render(page(), { container });
  await act(async () => { await Promise.resolve(); });
  try {
    const change = view.getByRole("button", { name: "Change" });
    await act(async () => { fireEvent.click(change); });
    const pick = view.getByRole("radio", { name: /日本語/ });
    await act(async () => { fireEvent.click(pick); });
    expect(writes).toEqual([{ computer: "Desk", id: "ui.language", value: "ja" }]);
    showLanguage(engine.view().language);
    await act(async () => { view.rerender(page()); });
    expect(view.getByRole("button", { name: "変更" })).toBeDefined();
    expect(windowText("moss.bots.newBot")).toBe("新しいボット");
    expect(S.title).toBe("設定");
    showLanguage("ja-JP");
    expect(S.title).toBe("設定");
    showLanguage("en-US");
    expect(S.title).toBe("Settings");
  } finally { await act(async () => { view.unmount(); }); container.remove(); }
});

test("the bell says a waiting card's question in the window's language", async () => {
  const { Bell } = await import("../src/window/Bell");
  const cards = [{ id: "card_1", kind: "change", title: "Change a setting?", place: "strip" }, { id: "card_2", kind: "change", title: "Use Notes?", place: "strip" }] as never;
  try {
    showLanguage("ja");
    const view = render(<Bell cards={cards} bots={[]} />);
    await act(async () => { fireEvent.click(view.container.querySelector("button")!); });
    const said = [...view.container.querySelectorAll(".notification__title")].map((e) => e.textContent);
    // A question with a name inside it stays as the engine said it.
    expect(said).toEqual(["設定を変更しますか？", "Use Notes?"]);
    view.unmount();
  } finally { showLanguage("en-US"); }
});

test("what MOSS's main process says to its window is Japanese there: a press that didn't count, a pairing, voice, a paste; the engine's own words stay", async () => {
  const { refusalWords, writeRefusalWords } = await import("../src/main/press");
  const { KEY_LOST_WORDS, KEY_WAITING_PRESS_WORDS, OWN_KEY_CARD_WORDS } = await import("../src/main/answer-key");
  const { HOST_DOWN_NOTICE } = await import("../src/main/engine");
  const { talkCommandOf } = await import("../src/main/voice");
  const { saidWords } = await import("@waifucave/moss-plugin-sdk/ui/bridge");
  const ja = (await import("../src/window/locales/ja.json")).default;
  const why = (t: { why: string } | object): string => ("why" in t ? t.why : "");
  try {
    setWindowStrings({ lang: "ja", strings: ja.strings });
    expect(refusalWords({ reason: "the press didn't come to this button" })).toBe("このボタンが押されたことを確認できませんでした");
    expect(writeRefusalWords({ check: "no press seen" })).toBe("自分でキーを押すかクリックした直後にだけ送信できます。");
    expect(saidWords("The pairing didn't finish: the words differ")).toBe("ペアリングできませんでした：the words differ");
    expect(saidWords("Paired with Fern's phone")).toBe("Fern's phoneとペアリングしました");
    const said = [KEY_LOST_WORDS, KEY_WAITING_PRESS_WORDS, OWN_KEY_CARD_WORDS, HOST_DOWN_NOTICE, why(talkCommandOf(undefined, undefined)), why(talkCommandOf([], []))];
    expect(said.filter((t) => !/[ぁ-んァ-ヶ一-龠]/.test(saidWords(t)))).toEqual([]);
    expect(saidWords("A sentence of the engine's.")).toBe("A sentence of the engine's.");
  } finally { setWindowStrings({ lang: "en", strings: {} }); }
});
