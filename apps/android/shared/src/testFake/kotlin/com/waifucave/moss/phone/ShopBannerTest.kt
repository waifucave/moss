package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The banner over Google Play's listing, 1024 by 500: the apps' own first screen, wide. */
@OptIn(ExperimentalRoborazziApi::class)
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w1024dp-h500dp-land-mdpi")
class ShopBannerTest(private val code: Boolean, private val japanese: Boolean) {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun theBanner() {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val line = when { code && japanese -> "開発エージェントを、どこからでも。"; code -> "Your coding agents, wherever you are."; japanese -> "自分のコンピュータで働くボット。"; else -> "Bots at work on your own computer." }
        compose.setContent {
            CompositionLocalProvider(LocalStill provides true) { MossTheme(false) {
                Row(Modifier.fillMaxSize().background(Color(0xFFFCFBF7)).padding(horizontal = 72.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        Text(if (code) "MOSS Code" else "MOSS", style = TextStyle(fontSize = 64.sp, fontWeight = FontWeight.SemiBold), color = MossTheme.colors.text)
                        Text(line, style = TextStyle(fontSize = if (japanese) 26.sp else 28.sp, lineHeight = 38.sp), color = MossTheme.colors.secondary)
                    }
                    Box(Modifier.width(400.dp).graphicsLayer { scaleX = 1.35f; scaleY = 1.35f }) { Sunrise(if (code) PhoneApp.code else PhoneApp.moss, Daybreak.Welcome) }
                }
            } }
        }
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/shop-${if (code) "code" else "moss"}-play-banner-${if (japanese) "ja" else "en"}.png")
    }

    companion object {
        @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{index}") fun all() = listOf(false, true).flatMap { code -> listOf(false, true).map { arrayOf<Any>(code, it) } }
    }
}
