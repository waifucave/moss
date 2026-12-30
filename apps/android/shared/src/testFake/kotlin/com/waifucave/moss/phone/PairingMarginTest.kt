package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** At the largest text on a small phone, the words of the pairing pages keep off the sides of the screen. */
@RunWith(RobolectricTestRunner::class)
// (Native graphics: the stand-in measures a letter as a dot, and nothing would reach the sides.)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w320dp-h470dp-mdpi")
class PairingMarginTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun keepsOffTheSides(screen: Screen, words: String) {
        val start = FakeLaunch.of(screen).still()
        val client = start.client()
        compose.setContent { CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 2f)) { MossApp(client, start.launch) } }
        compose.waitForIdle()
        val wide = compose.onRoot().getUnclippedBoundsInRoot().right
        val at = compose.onNodeWithText(words).getUnclippedBoundsInRoot()
        assertTrue("$words: ${at.left} to ${at.right} of $wide", at.left >= 16.dp && at.right <= wide - 16.dp)
    }

    @Test fun theLinksQuestion() = keepsOffTheSides(Screen.pairLink, "Pair this phone with an environment?")

    @Test fun theWordsToCheck() = keepsOffTheSides(Screen.pairWords, "Check these words and confirm on your environment.")
}
