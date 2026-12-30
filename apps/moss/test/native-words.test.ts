import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { releaseBanner, releaseChoice } from "../src/main/release";
import { eraseResultPath, takeEraseResult } from "../src/main/erase-outcome";
import { botIconRows } from "../src/main/icon-rows";
import { joinWords, OwnChangeNotifier, type OwnChangeNotification } from "../src/main/needs-you";
import { windowText } from "../src/shared/window-words";
import japanese from "../src/window/locales/ja.json" with { type: "json" };

const language = (lang: string) => setWindowStrings({ lang, strings: lang === "ja" ? japanese.strings : {} });
afterEach(() => language("en"));

test("a missing deletion confirmation names the request without claiming it was refused", () => {
  language("en");
  for (const [key, subject] of [
    ["theEngineDidnTTakeTheAsk", "account"], ["theEngineDidnTTakeTheAskOther", "bot"],
    ["dynamic.deleteBotFailed", "bot"], ["dynamic.deleteChatFailed", "conversation"], ["eraseFailed", "erase"],
  ] as const) {
    const message = windowText(`moss.bots.${key}`);
    expect(message).toContain(subject);
    expect(message).toContain("couldn't confirm");
  }
});

for (const lang of ["en", "ja"]) {
  const en = lang === "en";
  test(`${lang}: switch or retry an update, with the work and release shown`, () => {
    language(lang);
    const waiting = { kind: "waiting", incoming: "1.2.0", turns: 1, agents: 2 } as const;
    const choice = releaseChoice(waiting)!;
    expect(choice.message).toBe(en ? "Switch to the newer MOSS now?" : "今すぐ新しいMOSSに切り替えますか？");
    expect(choice.buttons).toEqual(en ? ["Switch now", "Keep waiting"] : ["今すぐ切り替える", "引き続き待つ"]);
    expect(choice.detail).toBe(en
      ? "A newer MOSS (release 1.2.0) is ready. It starts once running work is done (1 reply and 2 agents running). Switching now stops what is running."
      : "新しいMOSS（リリース1.2.0）の準備ができました。実行中の作業（返信1件、エージェント2件）が終わると起動します。今すぐ切り替えると、実行中の作業が停止します。");
    expect(releaseChoice({ kind: "engine-down", incoming: "1.2.0" })).toEqual({
      act: "retry", message: en ? "MOSS hasn't started" : "MOSSが起動していません",
      detail: en ? "MOSS switched to release 1.2.0, and its engine hasn't started yet. If this stays, install the newest release from moss.waifucave.com. How to go back to the last one: moss.waifucave.com/docs/install" : "MOSSをリリース1.2.0に切り替えましたが、エンジンがまだ起動していません。続く場合は、moss.waifucave.comから最新版をインストールしてください。前のバージョンに戻す方法：moss.waifucave.com/docs/install",
      buttons: en ? ["Try again", "Not now"] : ["再試行", "今はしない"],
    });
    expect(releaseBanner({ ...waiting, turns: 3, agents: 1 }).reason).toContain(en ? "3 replies and 1 agent" : "返信3件、エージェント1件");
    expect(releaseBanner({ kind: "cannot", needs: "1.2.0", command: "example" }).reason).toContain(en ? "terminal: example" : "実行してください：example");
  });

  test(`${lang}: successful and partial erase dialogs use only the app's kind names`, () => {
    language(lang);
    const home = mkdtempSync(join(tmpdir(), "moss-dialog-"));
    try {
      mkdirSync(join(home, "run"));
      const read = (result: string, left?: string[]) => {
        writeFileSync(eraseResultPath(home), JSON.stringify({ result, left }));
        return takeEraseResult(home)!;
      };
      const fresh = read("erased");
      expect(fresh.message).toBe(windowText("moss.bots.erase.fresh"));
      expect(fresh).toEqual({
        ok: true, message: en ? "MOSS is starting fresh on this environment." : "この環境でMOSSを初期状態から開始します。",
        detail: en ? "The apps stay installed. Erasing MOSS data leaves the apps’ browser cookies and the key that signs your approvals in place." : "アプリはインストールされたままです。MOSSのデータを消去しても、アプリのブラウザのCookieと承認の署名に使うキーは残ります。",
      });
      const partial = read("partial", ["bots", "files", "other", "unknown", "bots"]);
      expect(partial.message).toBe(windowText("moss.bots.erase.partial"));
      expect(partial.message).toBe(en ? "MOSS couldn't erase everything." : "すべてのデータを消去できませんでした。");
      expect(partial.detail).toBe(en ? "Still on this environment: bots and their memory, bots' files, other MOSS data. You can try Erase everything again in Settings."
        : "この環境にはまだボットとそのメモリ、ボットのファイル、その他のMOSSデータが残っています。「設定」で「すべて消去」をもう一度実行できます。");
      expect(read("partial", []).detail).toContain(en ? "Some of it" : "一部のデータ");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test(`${lang}: Dock and taskbar labels, device notices and unnamed bot notifications`, async () => {
    language(lang);
    const rows = botIconRows({ pieces: { bots: "ready" }, cards: [], bots: [
      { id: "a", name: "A", mood: "asking", unread: false }, { id: "b", name: "B", mood: "idle", unread: true },
    ] });
    expect(rows?.map(row => row.news)).toEqual(en ? ["needs you", "new"] : ["確認待ち", "新着"]);
    expect(joinWords("Studio")).toEqual(en
      ? { title: "Studio wants to join", body: "Compare the words: open MOSS to answer." }
      : { title: "Studioが参加をリクエストしています", body: "MOSSを開いて単語を照合し、回答してください。" });
    const notices: OwnChangeNotification[] = [];
    const notifier = new OwnChangeNotifier({
      headless: false, notificationsSupported: () => true, needsYouOn: async () => true, isFront: () => false,
      bringForward: () => {}, showNotification: n => notices.push(n), log: () => {},
    });
    await notifier.notify({ id: "a", botName: windowText("moss.bots.notice.bot") });
    expect(notices).toEqual([{ title: en ? "A bot needs you" : "ボットからの確認待ち", body: en ? "Open MOSS to answer." : "MOSSを開いて回答してください。", silent: true }]);
  });
}
