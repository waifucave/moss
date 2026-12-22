package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.StartStage
import com.waifucave.moss.phone.ui.StartWarpPose
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StartTest {
    @Test fun aLinkThatIsThereAtOnceShowsNoLogoAndNoWarp() {
        val stage = StartStage()
        stage.came()
        assertTrue(stage.covers)
        stage.link(true)
        assertEquals(StartStage.Step.Done, stage.step)
        assertFalse(stage.covers)
    }

    @Test fun onePageStaysOverTheLinkAndTheFirstScreen() {
        val stage = StartStage()
        stage.came()
        stage.show(resting = false)
        stage.link(true)
        stage.left()
        assertTrue(stage.covers)
        stage.came()
        assertTrue(stage.covers && stage.shown)
        stage.step = StartStage.Step.Done
        assertFalse(stage.covers)
    }

    @Test fun aPairingScreenIsNotCovered() {
        val stage = StartStage()
        stage.came()
        stage.show(resting = false)
        stage.left()
        assertFalse(stage.covers || stage.shown)
    }

    @Test fun theRingEndsPastTheCornersWithNothingLeftToDraw() {
        assertEquals(0f, StartWarpPose.at(350f, 500f).ring)
        val end = StartWarpPose.at(StartWarpPose.END, 500f)
        assertTrue(end.radius - 70 >= 500)
        assertEquals(0f, end.bend, .001f)
        assertEquals(0f, end.light, .001f)
    }
}
