package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.demo.DemoComputer
import com.waifucave.moss.phone.demo.DemoContent
import com.waifucave.moss.phone.demo.DemoEngineClient
import com.waifucave.moss.phone.ui.*
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The pictures of Google Play's listing, in its sizes: both apps with the demo's made-up content, in English and Japanese. Each waits for what it shows. */
@OptIn(ExperimentalRoborazziApi::class)
abstract class ShopPictures(private val code: Boolean, private val japanese: Boolean, private val device: String) {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    @After fun ownWords() = PhoneWords.choose("system")

    private fun says(words: String) = compose.waitUntil(20_000) { compose.onAllNodes(hasText(words, substring = true) or hasContentDescription(words, substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
    private fun write(words: String) {
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("composer-input", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-input", useUnmergedTree = true).performClick().performTextInput(words)
        compose.onNodeWithContentDescription(phoneText("Send")).performClick()
        compose.waitForIdle()
    }
    /** A person sees it a moment after it came: every bubble there, and a card that can be answered. */
    private fun picture(n: Int, name: String) {
        repeat(24) { Thread.sleep(50); compose.mainClock.advanceTimeBy(100); compose.waitForIdle() }
        captureScreenRoboImage("build/outputs/roborazzi/shop-${if (code) "code" else "moss"}-play-$device-${if (japanese) "ja" else "en"}-$n-$name.png")
    }

    @Test fun theListing() {
        val content = DemoContent.read(compose.activity, if (japanese) "ja" else "en")
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        compose.setContent {
            Themed(false, 1f) {
                val scope = rememberCoroutineScope()
                val client = remember { DemoEngineClient(content, scope, pace = 200) }
                val launch = remember { AppLaunch(sample = DemoComputer(content), still = true) }
                CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalStill provides true) {
                    if (code) MossCodeApp(client, launch, false) else MossApp(client, launch, false)
                }
            }
        }
        // The system's own frame around what a keyboard's focus is on: a finger never brings it.
        compose.runOnIdle {
            fun plain(v: android.view.View) { v.defaultFocusHighlightEnabled = false; if (v is android.view.ViewGroup) for (i in 0 until v.childCount) plain(v.getChildAt(i)) }
            plain(compose.activity.window.decorView)
        }
        if (japanese) compose.runOnIdle { PhoneWords.choose("ja") }
        if (code) {
            val first = content.sessions.first()
            val panel = hasContentDescription(phoneText("Open the side panel")) and hasClickAction()
            if (compose.onAllNodes(panel).fetchSemanticsNodes().isNotEmpty()) compose.onNode(panel).performClick()
            says(first.title); picture(1, "sessions")
            // (On a tablet the page beside the panel names it too.)
            compose.onAllNodes(hasContentDescription(first.title, substring = true) and hasClickAction()).onLast().performClick()
            says(if (japanese) "すべての写真を一度に" else "It loaded every photo at once"); picture(2, "session")
            write(if (japanese) "タイトルを大きくして" else "Make the title larger")
            says(if (japanese) "24から32" else "The title is larger"); picture(3, "answer")
            write(if (japanese) "古いビルドフォルダを削除して" else "Delete the old build folder")
            says(if (japanese) "エージェントがコマンドを" else "The agent wants to run a command"); picture(4, "card")
        } else {
            says(if (japanese) "今朝下がりました" else "They fell this morning"); picture(1, "chat")
            write(if (japanese) "今日の予定は？" else "What is on my list today?")
            says(if (japanese) "30分前にお知らせ" else "half an hour before each"); picture(2, "answer")
            write(if (japanese) "ホテルにレイトチェックアウトをお願いするメールを書いて" else "Write to the hotel and ask for a late checkout")
            says(if (japanese) "Poppyがメールを" else "Poppy wants to send an email"); picture(3, "card")
            val panel = hasContentDescription(phoneText("Open the side panel")) and hasClickAction()
            if (compose.onAllNodes(panel).fetchSemanticsNodes().isNotEmpty()) compose.onNode(panel).performClick()
            says("Thistle"); picture(4, "bots")
        }
    }
}

private fun each() = listOf(false, true).flatMap { code -> listOf(false, true).map { japanese -> arrayOf<Any>(code, japanese) } }

/** 1080 by 1920. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h640dp-xxhdpi")
class ShopPicturesPhoneTest(code: Boolean, japanese: Boolean) : ShopPictures(code, japanese, "phone") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun all() = each() }
}

/** 1188 by 2112. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w594dp-h1056dp-xhdpi")
class ShopPicturesSmallTabletTest(code: Boolean, japanese: Boolean) : ShopPictures(code, japanese, "tablet7") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun all() = each() }
}

/** 1620 by 2880. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w810dp-h1440dp-xhdpi")
class ShopPicturesTabletTest(code: Boolean, japanese: Boolean) : ShopPictures(code, japanese, "tablet10") {
    companion object { @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun all() = each() }
}
