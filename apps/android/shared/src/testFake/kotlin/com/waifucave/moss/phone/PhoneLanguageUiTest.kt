package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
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
import com.waifucave.moss.phone.ui.LocalNow
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.ui.SettingsScreen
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
