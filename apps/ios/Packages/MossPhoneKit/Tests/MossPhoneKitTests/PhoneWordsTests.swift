import XCTest
@testable import MossPhoneKit

final class PhoneWordsTests: XCTestCase {
    func testRegionalJapaneseAndEnglishFallback() {
        XCTAssertEqual(PhoneWords.resolve("system", system: "ja-JP"), "ja")
        XCTAssertEqual(PhoneWords.resolve("system", system: "fr-FR"), "en")
        XCTAssertEqual(PhoneWords.resolve("en", system: "ja-JP"), "en")
        XCTAssertEqual(PhoneWords.resolve("ja", system: "en-GB"), "ja")
    }

    func testBundledWordsAndOnePassSubstitution() throws {
        let suite = UUID().uuidString
        let store = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { store.removePersistentDomain(forName: suite) }
        let words = PhoneWords(defaults: store)
        words.choose("ja")
        XCTAssertEqual(words.text("Settings"), "設定")
        XCTAssertEqual(words.text("Where Claude runs"), "Claude の実行場所")
        XCTAssertEqual(words.text("Only in Seoul"), "ソウルのみ")
        XCTAssertEqual(words.text("Only in Singapore"), "シンガポールのみ")
        XCTAssertEqual(words.text("Page from {0}", ["Walks"]), "Walksからのページ")
        XCTAssertEqual(words.text("You're using this tab. The agent waits until you give it back."), "このタブを操作中です。操作を返すまでエージェントは待機します。")
        XCTAssertEqual(words.text("Give back"), "操作を返す")
        XCTAssertEqual(words.text("Unknown UI word"), "Unknown UI word")
        XCTAssertEqual(words.text("{0} on {1}", ["Folder {1}", "100%"]), "100%のFolder {1}")
        XCTAssertEqual(PhoneWords.filled("{0}{1} {2} {x} {} {01} {", ["a", 5]), "a5 {2} {x} {} 5 {")
        XCTAssertEqual(words.text("Message {0}", ["Settings"]), "Settingsにメッセージ")
        XCTAssertEqual(PhoneWords(defaults: store).choice, "ja")
        let body = "Your account with North has no credit left or has reached its spending limit. Add credit there, or choose another model. North said: Contact {0}."
        XCTAssertTrue(words.failure("billing", body).hasSuffix("Northからのメッセージ：Contact {0}."))
        XCTAssertEqual(words.failure("network", "North stopped answering. Try again."), "Northからの応答が途絶えました。もう一度お試しください。")
        XCTAssertTrue(words.failure("history_still_invalid", "This chat is still too long. Send just the details you need in a new chat.").hasPrefix("このチャットはまだ長すぎます。"))
        XCTAssertEqual(words.failure("future", body), body)
        XCTAssertEqual(words.failure("model_not_found", "North Old has ended. Pick another model for this session."), "North Oldの提供が終了しました。このセッションで使う別のモデルを選んでください。")
        XCTAssertEqual(words.notice("waiting_for_internet", "No internet. This is sent when the connection is back."), "インターネットに接続されていません。接続が戻ったら送信します。")
        XCTAssertEqual(words.notice("model_ended", "North Old has ended. North New answers from now on."), "North Oldの提供が終了しました。今後はNorth Newが答えます。")
        let used = "MOSS Cloud is used up for today. This waits until {until}, or goes on now with another model: the local model, an API key or a sign-in, in Settings."
        for (until, said) in [("13:00", "13:00"), ("tomorrow at 01:00", "明日01:00"), ("1 January", "1月1日")] {
            XCTAssertEqual(words.notice("waiting_for_allowance", used.replacingOccurrences(of: "{until}", with: until)),
                           "MOSS Cloudの今日の利用枠を使い切りました。このメッセージは\(said)まで待ちます。別のモデル（ローカルモデル、または設定のAPIキーかサインイン）なら、今すぐ続けられます。")
        }
        let rest = "he routines your bots made by themselves wait until it is new", used95 = "95 % of your Claude plan is used"
        XCTAssertEqual(words.notice("plan", used95), "Claudeプランの利用枠を95%使いました")
        for (time, said) in [("", "新しくなるまで待ちます。"), (" (Fri, 1 Jan 2027, 18:00)", "新しくなるまで（1月1日 18:00）待ちます。"), (" (Fri, 4 Sept 2026, 08:05)", "新しくなるまで（9月4日 08:05）待ちます。")] {
            let waits = "ボットが自分で作ったルーチンは、利用枠が\(said)それ以外は今までどおり動きます。"
            XCTAssertEqual(words.notice("plan", "\(used95), so t\(rest)\(time). Everything else goes on."), "Claudeプランの利用枠を95%使いました。\(waits)")
            XCTAssertEqual(words.notice("plan", "T\(rest)\(time). Everything else goes on."), waits)
        }
        XCTAssertEqual(words.notice("waiting_for_internet", "A later engine's sentence."), "A later engine's sentence.")
        XCTAssertEqual(words.notice(nil, "No internet"), "No internet")
        // By its key: the sentence that comes with it can be one this build has never read.
        XCTAssertEqual(words.told(Told(key: "notice.planSaidUntil", names: ["until": "Fri, 1 Jan 2027, 18:00"]), "Later words.", "plan"),
                       "ボットが自分で作ったルーチンは、利用枠が新しくなるまで（1月1日 18:00）待ちます。それ以外は今までどおり動きます。")
        XCTAssertEqual(words.told(Told(key: "said.madeInYourHomeAndMossPut", names: ["a": "Fern", "b": "\"/a/.zshrc\"", "c": "your login shell runs this file at every start", "d": "q-7"]), "Later words."),
                       "Fernがホームフォルダに\"/a/.zshrc\"を作ったため（ログインシェルが起動のたびに実行するファイル）、MOSSが隔離しました。自分で作ったもの（インストーラやログインなど）なら、ターミナルで次を実行してください：moss-core quarantine restore q-7")
        XCTAssertEqual(words.told(Told(key: "said.aLaterOne"), "Later words."), "Later words.")
        XCTAssertEqual(words.told(Told(key: "step.readingNamed", names: ["a": "notes.md"]), "Reading notes.md"), "notes.mdを読んでいます")
        XCTAssertEqual(words.told(nil, "Comparing two recipes"), "Comparing two recipes")
        XCTAssertEqual(words.told(nil, "No internet", "waiting_for_internet"), "インターネット接続なし")
        XCTAssertEqual(words.failure(nil, body), body)
        words.choose("en")
        XCTAssertEqual(words.failure("billing", body), body)
        XCTAssertEqual(words.text("{0} on {1}", ["Folder {1}", "100%"]), "Folder {1} on 100%")
        XCTAssertEqual(words.text("Settings"), "Settings")
    }

    func testTheLocalModelsDownloadIsSaidWithItsNumbersInTheLanguageChosen() {
        let before = PhoneWords.current.choice
        defer { PhoneWords.current.choose(before) }
        let id = "model.localFiles"
        PhoneWords.current.choose("en")
        for said in ["Downloading, 42% of 1.2 GB", "On this environment, 1.2 GB", "Pause"] { XCTAssertEqual(choiceWords(id, said), said) }
        PhoneWords.current.choose("ja")
        XCTAssertEqual(choiceWords(id, "Downloading, 42% of 1.2 GB"), "ダウンロード中（1.2 GBの42%）")
        XCTAssertEqual(choiceWords(id, "Off, with 42% of 1.2 GB downloaded"), "オフ（1.2 GBの42%をダウンロード済み）")
        XCTAssertEqual(choiceWords(id, "On this environment, 1.2 GB"), "この環境にあります（1.2 GB）")
        XCTAssertEqual(choiceWords(id, "It can't be saved in /home/sam/run. See whether that disk works and MOSS may write there."), "/home/sam/runに保存できません。ディスクの状態とMOSSの書き込み権限を確認してください。")
        XCTAssertEqual(choiceWords(id, "Download now"), "今すぐダウンロード")
        XCTAssertEqual(choiceWords("model.other", "Paused, 3% of a day"), "Paused, 3% of a day")
    }

    func testAModelsPriceAndWhyItIsNotThereAreSaidInTheLanguageChosen() {
        let before = PhoneWords.current.choice
        defer { PhoneWords.current.choose(before) }
        let off = "Claude Opus 5.6 isn't available with “Only in Europe”. Change where Claude runs."
        PhoneWords.current.choose("en")
        XCTAssertEqual([modelWords("$4.40 in · $22 out / 1M tokens"), modelWords(off), modelWords("Any line.")], ["$4.40 in · $22 out / 1M tokens", off, "Any line."])
        PhoneWords.current.choose("ja")
        XCTAssertEqual(modelWords("$4.40 in · $22 out / 1M tokens"), "100万トークンあたり 入力 $4.40・出力 $22")
        XCTAssertEqual(modelWords(off), "「ヨーロッパのみ」では Claude Opus 5.6 を利用できません。 Claude の実行場所を変更してください。")
        XCTAssertEqual(modelWords("Any line."), "Any line.")
    }

    func testACardThatSpendsIsSaidInTheLanguageChosenWithItsNamesAsTheyAre() {
        let before = PhoneWords.current.choice
        defer { PhoneWords.current.choose(before) }
        let line = "Fern wants to spend money with Generate image from moss on Studio."
        PhoneWords.current.choose("en")
        XCTAssertEqual(cardWords(line), line)
        PhoneWords.current.choose("ja")
        XCTAssertEqual(cardWords(line), "Fernが確認を求めています：Studioでmossの「Generate image」を使い、料金のかかる操作をする")
        XCTAssertEqual(cardWords("Use MOSS Pictures?"), "MOSS Picturesを使いますか？")
        // Why the reviewer has it asked: a model's sentence stays as it is, MOSS's own risk is said.
        XCTAssertEqual(cardWords("The reviewer wrote: “It deletes a folder.”"), "安全性チェックのモデルの説明：「It deletes a folder.」")
        XCTAssertEqual(cardWords("It could spend money."), "お金が使われる可能性があります。")
        XCTAssertEqual(cardWords("Three of your pictures go to Google."), "あなたの画像3枚がGoogleに送られます。")
        XCTAssertEqual(cardRowWords("Price", "About $0.134").value, "約$0.134")
        XCTAssertEqual(cardRowWords("Price", "From about $0.05").value, "約$0.05から")
        XCTAssertEqual(cardRowWords("MOSS Pictures says", "Lite from Google · 1 picture · from about $0.05").value, "Lite（Google） · 画像1枚 · 約$0.05から")
        XCTAssertEqual(cardRowWords("Price", "The price isn't known.").value, "料金はわかりません。")
        XCTAssertEqual(cardRowWords("MOSS Pictures says", "Lite from Google · 2 pictures · about $0.07").value, "Lite（Google） · 画像2枚 · 約$0.07")
        // A name that holds the line's own words can't be told from them, and another plugin's words are its own.
        for own in ["Fern wants to use Letters from home from moss.", "Fern wants to delete Morning.", "Wait"] { XCTAssertEqual(cardWords(own), own) }
        XCTAssertEqual(cardRowWords("Acme says", "1 picture").value, "1 picture")
    }

    func testOneHasItsOwnWords() {
        XCTAssertEqual([0, 1, 2].map(CountWords.needYou), ["0 need you", "1 needs you", "2 need you"])
        XCTAssertEqual([1, 3].map(CountWords.sessions), ["1 session", "3 sessions"])
    }

    func testFolderContentsFollowThePhoneLanguage() {
        let previous = PhoneWords.current.choice
        defer { PhoneWords.current.choose(previous) }
        PhoneWords.current.choose("ja")
        XCTAssertEqual(MossFolder.Holds().words, "空")
        XCTAssertTrue(MossFolder.Holds(files: 1, bytes: 500).words.hasPrefix("ファイル1件（"))
        XCTAssertTrue(MossFolder.Holds(files: 2, bytes: 1500).words.hasPrefix("ファイル2件（"))
    }
}
