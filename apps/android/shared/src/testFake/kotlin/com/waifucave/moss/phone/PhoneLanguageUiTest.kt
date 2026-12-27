package com.waifucave.moss.phone

import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.onAllNodesWithTag
import com.waifucave.moss.phone.browser.BrowserSurface
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.MessageRole
import com.waifucave.moss.phone.ui.AppLaunch
import com.waifucave.moss.phone.ui.MossApp
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import com.github.takahirom.roborazzi.captureRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.SessionStatus
import com.waifucave.moss.phone.ui.LocalNow
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.ui.SessionBlock
import com.waifucave.moss.phone.ui.SettingsScreen
import com.waifucave.moss.phone.ui.phoneText
import com.waifucave.moss.phone.vm.SettingsModel
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h800dp-xxhdpi")
class PhoneLanguageUiTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test fun heldTabExplainsWhoWaitsAndHowToGiveItBack() {
        lateinit var web: WebView
        rule.runOnUiThread {
            rule.activity.actionBar?.hide()
            PhoneWords.bind(rule.activity, "en")
            PhoneWords.choose("ja")
            web = WebView(rule.activity)
        }
        try {
            rule.setContent {
                MossTheme(dark = false) {
                    BrowserSurface(web, "", "example.org", false, null, true, false, {}, {})
                }
            }
            for (word in listOf("ブラウザ", "完了", "このタブを操作中です。操作を返すまでエージェントは待機します。", "操作を返す"))
                rule.onNodeWithText(word).assertIsDisplayed()
            rule.onRoot().captureRoboImage("build/outputs/roborazzi/phone-language-browser-ja.png")
        } finally {
            rule.runOnIdle { PhoneWords.choose("system") }
        }
    }

    @Test fun theJapaneseRecoveryActionBelongsToTheTranslatedError() {
        val launch = FakeLaunch.of(AppLaunch.Screen.conversation, scenario = FakeEngineClient.Scenario.quiet, openID = "alpha").still()
        val fake = launch.client()
        val reason = "MOSS couldn't send this chat in a format the provider accepts. Nothing was lost. Shortening the chat summarizes earlier messages so you can continue."
        fake.setConversation("s_alpha", listOf(
            ChatMessage("s_alpha#1", MessageRole.user, "4月分の領収書を確認してください。", SampleData.now - 20000),
            ChatMessage("s_alpha#2", MessageRole.note, reason, SampleData.now - 10000, shortenChat = true,
                turnError = true, failureCode = "malformed_request", failureDetails = "messages.84.content.0.tool_result")))
        rule.runOnUiThread {
            rule.activity.actionBar?.hide()
            PhoneWords.bind(rule.activity, "en")
            PhoneWords.choose("ja")
        }
        try {
            rule.setContent { MossApp(fake, launch.launch, true) }
            rule.waitUntil(10_000) { rule.onAllNodesWithTag("turn-error").fetchSemanticsNodes().isNotEmpty() }
            rule.onNodeWithText("内容はすべて残っています", substring = true).assertIsDisplayed()
            rule.onNodeWithText("チャットを要約").assertIsDisplayed()
            rule.onRoot().captureRoboImage("build/outputs/roborazzi/phone-language-recovery-ja.png")
            rule.onNodeWithText("詳細").performClick()
            rule.onNodeWithText("messages.84.content.0.tool_result").assertIsDisplayed()
            rule.onNodeWithText("詳細を隠す").performClick()
        } finally {
            rule.runOnIdle { PhoneWords.choose("system") }
        }
    }

    @Test fun sessionCardsAtTheLargestTextKeepTheEnvironmentAndTheTranslatedState() {
        val rows = listOf(SessionStatus.prompting, SessionStatus.idle, SessionStatus.stopped).map { status ->
            SessionRow(status.name, kind = "side-thread", bot = "luna", computer = "Studio", title = null,
                status = status, startedAt = 0, updatedAt = 1, backend = "fork")
        }
        rule.runOnUiThread {
            rule.activity.actionBar?.hide()
            PhoneWords.bind(rule.activity, "en")
            PhoneWords.choose("ja")
        }
        try {
            rule.setContent {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 2f), LocalStill provides true) {
                    MossTheme(dark = false) {
                        Surface {
                            Column { rows.forEach { SessionBlock(it.id, phoneText("A copy of it"), null, given = it) } }
                        }
                    }
                }
            }
            for (state in listOf("実行中", "待機中", "終了")) {
                rule.onNodeWithText(state, substring = true).assertIsDisplayed()
            }
            rule.onRoot().captureRoboImage("build/outputs/roborazzi/phone-language-session-ja-large.png")
        } finally {
            rule.runOnIdle { PhoneWords.choose("system") }
        }
    }

    @Test fun languageChangesOnTheOpenPageAndSearchFindsTheSameSetting() {
        val model = SettingsModel(FakeEngineClient(), "1", PhoneApp.code)
        rule.runOnUiThread { rule.activity.actionBar?.hide() }
        rule.setContent {
            CompositionLocalProvider(LocalNow provides SampleData.now, LocalStill provides true) {
                MossTheme(dark = true) { SettingsScreen(model, "MOSS Code", onUnpaired = {}, onBack = {}) }
            }
        }
        try {
            rule.onNodeWithText("This phone").performClick()
            rule.onNodeWithText("Use system language").performClick()
            rule.onNodeWithText("日本語").performClick()
            rule.onNodeWithText("言語").assertIsDisplayed()
            rule.onNodeWithText("環境を追加").assertIsDisplayed()
            rule.onNodeWithText("接続中").assertIsDisplayed()
            rule.onRoot().captureRoboImage("build/outputs/roborazzi/phone-language-ja.png")
            rule.onNodeWithContentDescription("戻る").performClick()
            rule.onNodeWithText("設定").assertIsDisplayed()
            rule.onNodeWithTag("settings-search").performTextInput("言語")
            rule.onNodeWithTag("settings-tab-").performClick()
            rule.onNodeWithText("日本語").performClick()
            rule.onNodeWithText("English").performClick()
            rule.onNodeWithText("Language").assertIsDisplayed()
            rule.onRoot().captureRoboImage("build/outputs/roborazzi/phone-language-en.png")
        } finally {
            rule.runOnIdle { PhoneWords.choose("system") }
        }
    }
}
