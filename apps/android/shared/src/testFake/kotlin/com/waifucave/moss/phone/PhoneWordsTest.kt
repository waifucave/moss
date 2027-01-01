package com.waifucave.moss.phone

import android.app.LocaleManager
import android.os.LocaleList
import com.waifucave.moss.phone.files.MossFolder
import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.ui.failure
import com.waifucave.moss.phone.ui.notice
import com.waifucave.moss.phone.ui.cardRowWords
import com.waifucave.moss.phone.ui.cardWords
import com.waifucave.moss.phone.ui.alertBody
import com.waifucave.moss.phone.ui.alertTitle
import com.waifucave.moss.phone.ui.told
import com.waifucave.moss.phone.model.Told
import com.waifucave.moss.phone.ui.choiceWords
import com.waifucave.moss.phone.ui.modelWords
import com.waifucave.moss.phone.ui.phoneText
import com.waifucave.moss.phone.ui.deletionRefusal
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.SessionStatus
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PhoneWordsTest {
    @Test fun deletionRefusalsKeepTheLiteralEnvironmentName() {
        PhoneWords.bind(RuntimeEnvironment.getApplication(), "en")
        val previous = PhoneWords.choice
        try {
            PhoneWords.choose("ja")
            val row = SessionRow("Archive", computer = "Settings", title = "Delete", status = SessionStatus.idle, startedAt = 0, updatedAt = 1)
            assertEquals("Settingsはオフラインのため、今はこのセッションを削除できません。",
                row.deletionRefusal("Settings is offline, so this session can’t be deleted now."))
            assertEquals("一覧でセッションを確認してから、もう一度お試しください。",
                row.deletionRefusal("Check the session in your list and try again."))
            assertEquals("セッションを削除できませんでした", phoneText("Couldn’t delete the session"))
            assertEquals("このセッションをアーカイブできませんでした", phoneText("Couldn’t archive this session"))
            assertEquals("セッションを復元できませんでした", phoneText("Couldn’t restore the session"))
        } finally { PhoneWords.choose(previous) }
    }

    @Test fun theLocalModelsDownloadIsSaidWithItsNumbersInTheLanguageChosen() {
        PhoneWords.bind(RuntimeEnvironment.getApplication(), "en")
        val previous = PhoneWords.choice
        val id = "model.localFiles"
        try {
            PhoneWords.choose("en")
            for (said in listOf("Downloading, 42% of 1.2 GB", "On this environment, 1.2 GB", "Pause")) assertEquals(said, choiceWords(id, said))
            PhoneWords.choose("ja")
            assertEquals("ダウンロード中（1.2 GBの42%）", choiceWords(id, "Downloading, 42% of 1.2 GB"))
            assertEquals("オフ（1.2 GBの42%をダウンロード済み）", choiceWords(id, "Off, with 42% of 1.2 GB downloaded"))
            assertEquals("この環境にあります（1.2 GB）", choiceWords(id, "On this environment, 1.2 GB"))
            assertEquals("/home/sam/runに保存できません。ディスクの状態とMOSSの書き込み権限を確認してください。", choiceWords(id, "It can't be saved in /home/sam/run. See whether that disk works and MOSS may write there."))
            assertEquals("今すぐダウンロード", choiceWords(id, "Download now"))
            assertEquals("Paused, 3% of a day", choiceWords("model.other", "Paused, 3% of a day"))
        } finally { PhoneWords.choose(previous) }
    }

    @Test fun aModelsPriceAndWhyItIsNotThereAreSaidInTheLanguageChosen() {
        PhoneWords.bind(RuntimeEnvironment.getApplication(), "en")
        val previous = PhoneWords.choice
        val off = "Claude Opus 5.6 isn't available with “Only in Europe”. Change where Claude runs."
        try {
            PhoneWords.choose("en")
            for (said in listOf("\$4.40 in · \$22 out / 1M tokens", off, "Any line.")) assertEquals(said, modelWords(said))
            PhoneWords.choose("ja")
            assertEquals("100万トークンあたり 入力 \$4.40・出力 \$22", modelWords("\$4.40 in · \$22 out / 1M tokens"))
            assertEquals("「ヨーロッパのみ」では Claude Opus 5.6 を利用できません。 Claude の実行場所を変更してください。", modelWords(off))
            assertEquals("Any line.", modelWords("Any line."))
        } finally { PhoneWords.choose(previous) }
    }

    @Test fun regionalJapaneseAndEnglishFallback() {
        assertEquals("ja", PhoneWords.resolve("system", "ja-JP"))
        assertEquals("en", PhoneWords.resolve("system", "fr-FR"))
        assertEquals("en", PhoneWords.resolve("en", "ja-JP"))
        assertEquals("ja", PhoneWords.resolve("ja", "en-GB"))
    }

    @Test fun androidSettingsAndThePickerShareTheAppLanguage() {
        val app = RuntimeEnvironment.getApplication()
        val manager = requireNotNull(app.getSystemService(LocaleManager::class.java))
        PhoneWords.bind(app, "en")
        try {
            PhoneWords.choose("en") // preference from an older app
            manager.applicationLocales = LocaleList.forLanguageTags("ja")
            PhoneWords.bind(app, "ja")
            assertEquals("ja", PhoneWords.choice)
            assertEquals("ロンドンのみ", phoneText("Only in London"))
            assertEquals("空", MossFolder.Holds(0, 0).words(app))
            assertEquals(true, MossFolder.Holds(2, 1500).words(app).startsWith("ファイル2件（"))
            PhoneWords.chooseInApp(app, "en")
            assertEquals("en", manager.applicationLocales.toLanguageTags())
            manager.applicationLocales = LocaleList.getEmptyLocaleList()
            PhoneWords.bind(app, "ja-JP")
            assertEquals("system", PhoneWords.choice)
            assertEquals("Claude の実行場所", phoneText("Where Claude runs"))
        } finally {
            PhoneWords.chooseInApp(app, "system")
            PhoneWords.bind(app, "en")
        }
    }

    @Test fun bundledWordsAndOnePassSubstitution() {
        val app = RuntimeEnvironment.getApplication()
        PhoneWords.bind(app, "ja-JP")
        try {
            assertEquals("設定", phoneText("Settings"))
            assertEquals("Walksからのページ", phoneText("Page from {0}", "Walks"))
            assertEquals("このタブを操作中です。操作を返すまでエージェントは待機します。",
                phoneText(com.waifucave.moss.phone.vm.TabWatchModel.holdingWords))
            assertEquals("操作を返す", phoneText("Give back"))
            assertEquals("Unknown UI word", phoneText("Unknown UI word"))
            assertEquals("100%のFolder {1}", phoneText("{0} on {1}", "Folder {1}", "100%"))
            assertEquals("Settingsにメッセージ", phoneText("Message {0}", "Settings"))
            val body = "Your account with North has no credit left or has reached its spending limit. Add credit there, or choose another model. North said: Contact {0}."
            assertEquals(true, PhoneWords.failure("billing", body).endsWith("Northからのメッセージ：Contact {0}."))
            assertEquals("Northからの応答が途絶えました。もう一度お試しください。", PhoneWords.failure("network", "North stopped answering. Try again."))
            assertEquals(true, PhoneWords.failure("history_still_invalid", "This chat is still too long. Send just the details you need in a new chat.").startsWith("このチャットはまだ長すぎます。"))
            assertEquals(body, PhoneWords.failure("future", body))
            assertEquals("North Oldの提供が終了しました。このセッションで使う別のモデルを選んでください。", PhoneWords.failure("model_not_found", "North Old has ended. Pick another model for this session."))
            assertEquals("インターネットに接続されていません。接続が戻ったら送信します。", PhoneWords.notice("waiting_for_internet", "No internet. This is sent when the connection is back."))
            assertEquals("North Oldの提供が終了しました。今後はNorth Newが答えます。", PhoneWords.notice("model_ended", "North Old has ended. North New answers from now on."))
            for ((until, said) in listOf("13:00" to "13:00", "tomorrow at 01:00" to "明日01:00", "1 January" to "1月1日"))
                assertEquals("MOSS Cloudの今日の利用枠を使い切りました。このメッセージは${said}まで待ちます。別のモデル（ローカルモデル、または設定のAPIキーかサインイン）なら、今すぐ続けられます。",
                    PhoneWords.notice("waiting_for_allowance", "MOSS Cloud is used up for today. This waits until $until, or goes on now with another model: the local model, an API key or a sign-in, in Settings."))
            val rest = "he routines your bots made by themselves wait until it is new"; val used = "95 % of your Claude plan is used"
            assertEquals("Claudeプランの利用枠を95%使いました", PhoneWords.notice("plan", used))
            for ((time, said) in listOf("" to "新しくなるまで待ちます。", " (Fri, 1 Jan 2027, 18:00)" to "新しくなるまで（1月1日 18:00）待ちます。", " (Fri, 4 Sept 2026, 08:05)" to "新しくなるまで（9月4日 08:05）待ちます。")) {
                val waits = "ボットが自分で作ったルーチンは、利用枠が${said}それ以外は今までどおり動きます。"
                assertEquals("Claudeプランの利用枠を95%使いました。$waits", PhoneWords.notice("plan", "$used, so t$rest$time. Everything else goes on."))
                assertEquals(waits, PhoneWords.notice("plan", "T$rest$time. Everything else goes on."))
            }
            assertEquals("A later engine's sentence.", PhoneWords.notice("waiting_for_internet", "A later engine's sentence."))
            assertEquals("No internet", PhoneWords.notice(null, "No internet"))
            // By its key: the sentence that comes with it can be one this build has never read.
            assertEquals("ボットが自分で作ったルーチンは、利用枠が新しくなるまで（1月1日 18:00）待ちます。それ以外は今までどおり動きます。",
                PhoneWords.told(Told("notice.planSaidUntil", mapOf("until" to "Fri, 1 Jan 2027, 18:00")), "Later words.", "plan"))
            assertEquals("Fernがホームフォルダに\"/a/.zshrc\"を作ったため（ログインシェルが起動のたびに実行するファイル）、MOSSが隔離しました。自分で作ったもの（インストーラやログインなど）なら、ターミナルで次を実行してください：moss-core quarantine restore q-7",
                PhoneWords.told(Told("said.madeInYourHomeAndMossPut", mapOf("a" to "Fern", "b" to "\"/a/.zshrc\"", "c" to "your login shell runs this file at every start", "d" to "q-7")), "Later words."))
            assertEquals("Later words.", PhoneWords.told(Told("said.aLaterOne"), "Later words."))
            assertEquals("notes.mdを読んでいます", PhoneWords.told(Told("step.readingNamed", mapOf("a" to "notes.md")), "Reading notes.md"))
            assertEquals("Comparing two recipes", PhoneWords.told(null, "Comparing two recipes"))
            assertEquals("インターネット接続なし", PhoneWords.told(null, "No internet", "waiting_for_internet"))
            assertEquals("承認が必要です", alertBody(app, "alert.card", "Needs your OK"))
            assertEquals("Needs your OK", alertBody(app, null, "Needs your OK"))
            assertEquals("プラグインを削除しますか？", alertTitle(app, "Remove a plugin?", true))
            assertEquals("Harbourを許可しますか？", alertTitle(app, "Allow Harbour?", true))
            assertEquals("Allow Harbour?", alertTitle(app, "Allow Harbour?", false))
            assertEquals("Other words", alertTitle(app, "Other words", true))
            assertEquals(body, PhoneWords.failure(null, body))
            PhoneWords.choose("en")
            assertEquals(body, PhoneWords.failure("billing", body))
            assertEquals("en", app.getSharedPreferences("moss.phone", 0).getString("language", null))
            assertEquals("Folder {1} on 100%", phoneText("{0} on {1}", "Folder {1}", "100%"))
            assertEquals("Settings", phoneText("Settings"))
        } finally {
            PhoneWords.choose("system")
            PhoneWords.bind(app, "en")
        }
    }

    @Test fun aCardThatSpendsIsSaidInTheLanguageChosenWithItsNamesAsTheyAre() {
        PhoneWords.bind(RuntimeEnvironment.getApplication(), "en")
        val line = "Fern wants to spend money with Generate image from moss on Studio."
        assertEquals(line, cardWords(line))
        PhoneWords.bind(RuntimeEnvironment.getApplication(), "ja-JP")
        assertEquals("Fernが確認を求めています：Studioでmossの「Generate image」を使い、料金のかかる操作をする", cardWords(line))
        assertEquals("MOSS Picturesを使いますか？", cardWords("Use MOSS Pictures?"))
        // Why the reviewer has it asked: a model's sentence stays as it is, MOSS's own risk is said.
        assertEquals("安全性チェックのモデルの説明：「It deletes a folder.」", cardWords("The reviewer wrote: “It deletes a folder.”"))
        assertEquals("お金が使われる可能性があります。", cardWords("It could spend money."))
        assertEquals("あなたの画像3枚がGoogleに送られます。", cardWords("Three of your pictures go to Google."))
        assertEquals("料金" to "約$0.134", cardRowWords("Price", "About $0.134"))
        assertEquals("料金" to "約$0.05から", cardRowWords("Price", "From about $0.05"))
        assertEquals("MOSS Picturesからの説明" to "Lite（Google） · 画像1枚 · 約$0.05から", cardRowWords("MOSS Pictures says", "Lite from Google · 1 picture · from about $0.05"))
        assertEquals("料金" to "料金はわかりません。", cardRowWords("Price", "The price isn't known."))
        assertEquals("MOSS Picturesからの説明" to "Lite（Google） · 画像2枚 · 約$0.07", cardRowWords("MOSS Pictures says", "Lite from Google · 2 pictures · about $0.07"))
        // A name that holds the line's own words can't be told from them, and another plugin's words are its own.
        for (own in listOf("Fern wants to use Letters from home from moss.", "Fern wants to delete Morning.", "Wait")) assertEquals(own, cardWords(own))
        assertEquals("Acmeからの説明" to "1 picture", cardRowWords("Acme says", "1 picture"))
        PhoneWords.bind(RuntimeEnvironment.getApplication(), "en")
    }
}
