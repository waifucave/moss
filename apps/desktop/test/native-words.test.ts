import { expect, test } from "bun:test";
import { automaticQuestion, browserMenuWords, joinWords, nativeText, needsWords, pageQuestionWords, pageSaveWords } from "../src/main/native-words";
import { CORE_STRINGS } from "../src/main/ui/core-strings";
import { quitQuestion, unsavedQuitQuestion } from "../src/main/pair/quit";
import { pairStatusLine } from "../src/main/tray-menu";
import type { PairState } from "../src/main/pair/pair";

const en = { lang: "en", strings: CORE_STRINGS.en! };
const ja = { lang: "ja", strings: CORE_STRINGS.ja! };

test("the connector and question stay intact in both confirmation sheets", () => {
  const text = "Draft {name}\n明日";
  expect(pageQuestionWords(en, "Notes", text)).toEqual({
    message: "Let Notes ask your model?", detail: "This page will receive the answer. Only the text below will be sent.\n\n" + text,
    buttons: ["Cancel", "Ask once"],
  });
  expect(pageQuestionWords(ja, "Notes", text)).toEqual({
    message: "Notesがあなたのモデルに質問してもよろしいですか？", detail: "回答はこのページに渡されます。送信するのは次のテキストだけです。\n\n" + text,
    buttons: ["キャンセル", "今回だけ質問する"],
  });
});

test("Save shows the same suggested name and size in both languages", () => {
  for (const n of [0, 1, 102, 4096]) {
    const name = "原稿.txt";
    const label = `${name} (${n.toLocaleString()} ${n === 1 ? "byte" : "bytes"})`;
    const japanese = `${name}（${n.toLocaleString()}バイト）`;
    expect(pageSaveWords(en, name, n)).toEqual({ title: "Save " + label, message: label, defaultPath: name });
    expect(pageSaveWords(ja, name, n)).toEqual({ title: japanese + "を保存", message: japanese, defaultPath: name });
  }
  expect([nativeText(en)("dialog.session"), nativeText(ja)("dialog.session")]).toEqual(["Session", "セッション"]);
});

test("Fully automatic asks about the right session or environment, with Cancel first", () => {
  const here = { self: true, environment: "Studio" };
  expect(automaticQuestion(en, { ...here, session: true })).toEqual({
    message: "Set this session to Fully automatic?", detail: "It will act without asking first. You can lower it again under its message box.", buttons: ["Cancel", "Fully automatic"],
  });
  expect(automaticQuestion(ja, { ...here, session: true })).toEqual({
    message: "このセッションを「全自動」に変更しますか？", detail: "事前に確認せずに作業します。メッセージ入力欄の下で承認レベルを下げられます。", buttons: ["キャンセル", "全自動"],
  });
  expect(automaticQuestion(en, { ...here, codingStart: "ask-risky" }).message).toContain("Ask before risky actions");
  expect(automaticQuestion(ja, { ...here, codingStart: "accept-edits" }).message).toContain("編集は許可");
  expect(automaticQuestion(en, here).message).toBe("Set this environment to Fully automatic?");
  expect(automaticQuestion(ja, here).message).toBe("この環境を「全自動」に変更しますか？");
  expect(automaticQuestion(en, { ...here, self: false })).toEqual({
    message: "Set Studio to Fully automatic?", detail: "Agents on Studio will act without asking first. You can lower it again in Settings.", buttons: ["Cancel", "Fully automatic"],
  });
  expect(automaticQuestion(ja, { ...here, self: false })).toEqual({
    message: "Studioを「全自動」に変更しますか？", detail: "Studioのエージェントは事前に確認せずに作業します。「設定」で承認レベルを下げられます。", buttons: ["キャンセル", "全自動"],
  });
});

test("Quit counts running work and offers handover only when possible", () => {
  const work = { bots: ["abc", "def", "ghi", "jkl"], agents: 1, routines: 2, safeMode: false, canHandOver: true };
  const a = quitQuestion(work, en), b = quitQuestion(work, ja);
  expect(a.message).toBe("Quit MOSS Code?");
  expect(a.detail).toBe("This environment is running 4 bots (abc, def, ghi and 1 more), 2 routines and 1 agent. Quitting stops them here.\n\nHand over and quit lets another of your environments take the bots right away.");
  expect(b.message).toBe("MOSS Codeを終了しますか？");
  expect(b.detail).toContain("ボット4体（abc、def、ghi、ほか1件）、ルーチン2件、エージェント1件");
  expect(a.buttons.map(x => x.label)).toEqual(["Hand over and quit", "Quit", "Cancel"]);
  expect(b.buttons.map(x => x.label)).toEqual(["引き継いで終了", "終了", "キャンセル"]);
  expect(quitQuestion({ ...work, canHandOver: false }, ja).detail).toContain("オフライン");
});

test("unsaved work names private chats, update and logout, in each language", () => {
  for (const table of [en, ja]) {
    const english = table === en;
    const chat = nativeText(table)("dialog.private-chat");
    expect(chat).toBe(english ? "Your private chat" : "プライベートチャット");
    const q = unsavedQuitQuestion([chat], "update", false, table);
    expect(q.message).toBe(english ? "Update MOSS now?" : "今すぐMOSSを更新しますか？");
    expect(q.detail).toContain(english ? "Your private chat has changes that aren't saved." : "プライベートチャットに未保存の変更があります。");
    expect(q.buttons.map(x => x.label)).toEqual(english ? ["Keep open", "Update anyway"] : ["開いたままにする", "このまま更新"]);
    const end = unsavedQuitQuestion(["A", "B", "C"], "os", true, table);
    expect(end.message).toBe(english ? "Quit MOSS?" : "MOSSを終了しますか？");
    expect(end.detail).toContain(english ? "A, B and 1 more have changes" : "A、B、ほか1件に未保存の変更");
    expect(end.detail).toContain(english ? "the Mac won't log out" : "Macのログアウト");
    expect(end.buttons.map(x => x.label)).toEqual(english ? ["Keep open", "Quit anyway"] : ["開いたままにする", "このまま終了"]);
  }
});

test("browser menu commands and tray connection status follow the app language", () => {
  expect(Object.values(browserMenuWords(en))).toEqual(["Back", "Forward", "Reload", "Cut", "Copy", "Paste", "Select All"]);
  expect(Object.values(browserMenuWords(ja))).toEqual(["戻る", "進む", "再読み込み", "カット", "コピー", "ペースト", "すべて選択"]);
  const messages = (table: typeof en) => (["behind", "ahead", "reconnecting", "starting-daemon", "unavailable", "unverified"] as const)
    .map(kind => pairStatusLine({ kind } as PairState, true, table));
  expect(messages(en)).toEqual(["Updating MOSS Code…", "Waiting to switch to a newer MOSS…", "Reconnecting to MOSS…", "Starting MOSS…", "MOSS Code isn't running", "MOSS Code can't connect safely. Quit it and open it again."]);
  expect(messages(ja)).toEqual(["MOSS Codeを更新中…", "新しいMOSSへの切り替え待ち…", "MOSSに再接続中…", "MOSSを起動中…", "MOSS Codeが起動していません", "MOSS Codeが安全に接続できません。いったん終了して開き直してください。"]);
});

test("device and fallback notifications name the requester", () => {
  expect(joinWords(en, "Studio")).toEqual({ title: "Studio wants to join", body: "Compare the words: open MOSS to answer." });
  expect(joinWords(ja, "Studio")).toEqual({ title: "Studioが参加をリクエストしています", body: "MOSSを開いて単語を照合し、回答してください。" });
  expect(needsWords(en, "A", "MOSS Code")).toEqual({ title: "A needs you", body: "Open MOSS Code to answer." });
  expect(needsWords(ja, "A", "MOSS Code")).toEqual({ title: "Aからの確認待ち", body: "MOSS Codeを開いて回答してください。" });
});
