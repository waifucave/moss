package com.waifucave.moss.phone

import org.junit.After
import org.junit.Assert.assertEquals
import com.waifucave.moss.phone.ui.choiceWords
import com.waifucave.moss.phone.ui.phoneLabelOf
import com.waifucave.moss.phone.ui.phoneText
import com.waifucave.moss.phone.ui.unlockWords
import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.ui.CommandList
import com.waifucave.moss.phone.model.SlashCommands
import com.waifucave.moss.phone.model.SlashCommand
import com.waifucave.moss.phone.model.SideAsk
import com.waifucave.moss.phone.model.MessageBox
import com.waifucave.moss.phone.model.HostToolGroup
import com.waifucave.moss.phone.model.ComposerOffers
import com.waifucave.moss.phone.model.Branches
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.NewLibraryItem
import com.waifucave.moss.phone.ui.PairingScreen
import com.waifucave.moss.phone.vm.LibraryModel
import com.waifucave.moss.phone.vm.PairingModel
import org.json.JSONObject
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** On a Japanese phone the app's own words stand in Japanese, also those a model or a list holds in English. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ja-rJP-w412dp-h915dp-xxhdpi")
class JapaneseLinesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun japanese(english: String) =
        JSONObject(compose.activity.assets.open("locales/ja.json").bufferedReader().use { it.readText() }).getString(english)

    /** The words chosen here stay with the process: the next test starts in English. */
    @After fun english() { PhoneWords.bind(compose.activity, "en-US") }

    @Test fun whyPairingFailedIsSaid() {
        val model = PairingModel(FakeEngineClient(Scenario.unpaired), PhoneApp.moss)
        kotlinx.coroutines.runBlocking { model.opened("https://example.com/nothing") }
        compose.setContent { MossTheme { PairingScreen(model, "MOSS") {} } }
        compose.onNodeWithText(japanese("A phone needs the full pairing text. Scan the QR code or choose Copy pairing text beside it and paste it here.")).assertExists()
    }

    @Test fun theKindsOfANewFileAreNamed() {
        val client = FakeEngineClient()
        compose.setContent { MossTheme { NewLibraryItem(client, LibraryModel(client)) {} } }
        compose.onNodeWithText(japanese("Data page")).assertExists()
        compose.onNodeWithText(japanese("Vector drawing")).assertExists()
    }

    @Test fun theLinesOfAnUnlockCardAreSaidWithTheNamesAsTheyAre() {
        PhoneWords.bind(compose.activity, "ja-JP")
        assertEquals("「常に許可」はDeltaでのAlphaだけに適用されます。", unlockWords("Always allow counts for Alpha on Delta."))
        assertEquals("「常に許可」はDeltaでのこのセッションだけに適用されます。", unlockWords("Always allow counts for this session on Delta."))
        assertEquals("AlphaがDeltaの画面を使おうとしていますが、ロックされています。MOSSがパスワードを入力し、Alphaの作業が終わるとDeltaをもう一度ロックします。",
            unlockWords("Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done."))
        assertEquals("A line nobody knows", unlockWords("A line nobody knows"))
        assertEquals(listOf("Keptを外す", "Kept"), listOf(choiceWords("opensky:unlock.who", "Remove Kept"), choiceWords("opensky:unlock.who", "Kept")))
    }

    @Test fun theLinesOfAQuestionOfMacOSAreSaidAndItsButtonsStayAsTheyAre() {
        PhoneWords.bind(compose.activity, "ja-JP")
        val card = SampleData.questionCard
        assertEquals("StudioでmacOSの質問に答えますか？", unlockWords("Answer macOS on Studio?"))
        assertEquals("Alphaは「Open」という答えを希望しています。", unlockWords("Alpha wants the answer “Open”."))
        assertEquals("「常に許可」はStudioでのAlphaだけに適用されます。以後MOSSは、確認なしでアプリを開いたり、このMacへのアクセスを許可したりできます。", unlockWords(card.say!!.always!!))
        assertEquals("この質問にはMac本体で答える必要があります。質問はStudioの画面に表示されたままです。", unlockWords("macOS wants this pressed at the Mac itself. The question is still on Studio's screen."))
        assertEquals(listOf("Cancel", "Open", "常に許可", "今はしない"), card.options.map { card.phoneLabelOf(it) })
        assertEquals("Keptを外す", choiceWords("opensky:question.who", "Remove Kept"))
    }

    @Test fun theMessageBoxesOwnCommandsHaveJapanese() {
        PhoneWords.bind(compose.activity, "ja-JP")
        val own = SlashCommands.all(MessageBox(compacts = true, sideChats = true, folders = emptyList()), ComposerOffers(), sideChat = false, session = true, terminal = true)
        val english = own.flatMap { listOfNotNull(it.about, it.takes) } + "what it should do"
        assertEquals(emptyList<String>(), english.filter { phoneText(it) == it })
    }

    @Test fun linesWithANameInThemAreSaidInJapanese() {
        PhoneWords.bind(compose.activity, "ja-JP")
        assertEquals(japanese("{0} can't hold a side chat yet.").replace("{0}", "Codex"), SideAsk.off("Codex"))
        assertEquals(japanese("{0} can't copy its conversation, so a new session can't go on from here.").replace("{0}", "Codex"), Branches.off("Codex"))
        assertEquals(japanese("{0} doesn't say which of its tools only read, so all of them start at Ask.").replace("{0}", "Notes"),
            HostToolGroup("notes", "Notes", "notes", emptyList(), unmarked = true).unmarkedLine)
    }

    @Test fun whatACommandTakesIsDrawnInJapanese() {
        compose.setContent { MossTheme { CommandList(listOf(SlashCommand("rename", "Give this session another name", "the new name", SlashCommand.Does.Rename))) {} } }
        compose.onNodeWithText(japanese("the new name")).assertExists()
    }
}
