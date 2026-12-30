package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.ui.BotFace
import com.waifucave.moss.phone.ui.FaceMood
import com.waifucave.moss.phone.ui.LivingFaces
import com.waifucave.moss.phone.ui.SheetOverFaces
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A bot's face moves where it is seen: under a sheet that lies over it it holds still, and goes on when the sheet is gone. */
@OptIn(ExperimentalMaterial3Api::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class FaceRestTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun aFaceUnderASheetHoldsStillAndGoesOnAfterwards() {
        var sheet by mutableStateOf<Dp?>(null)
        compose.mainClock.autoAdvance = false
        compose.setContent {
            Box(Modifier.fillMaxSize().padding(top = 40.dp), contentAlignment = Alignment.TopCenter) { BotFace("Rests", null, FaceMood.idle, 64.dp) }
            sheet?.let { tall ->
                ModalBottomSheet(onDismissRequest = { sheet = null }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
                    SheetOverFaces()
                    Spacer(Modifier.fillMaxWidth().height(tall))
                }
            }
        }
        val face = LivingFaces.of("Rests", null, FaceMood.idle)
        fun drawnInTwoSeconds(): Long {
            // What just came or went has come to its place.
            compose.mainClock.advanceTimeBy(1500)
            val before = face.steps
            compose.mainClock.advanceTimeBy(2000)
            return face.steps - before
        }
        assertEquals("seen, 30 a second", 60.0, drawnInTwoSeconds().toDouble(), 6.0)
        sheet = 300.dp
        assertTrue("a low sheet leaves it in sight", drawnInTwoSeconds() > 40)
        sheet = null
        drawnInTwoSeconds()
        sheet = 1200.dp
        assertEquals("under a sheet over the whole screen", 0L, drawnInTwoSeconds())
        sheet = null
        assertTrue("seen again", drawnInTwoSeconds() > 40)
    }
}
