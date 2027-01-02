package com.waifucave.moss.phone

import android.graphics.Insets
import android.os.Looper
import android.view.WindowInsets
import android.view.WindowInsetsAnimationControlListener
import android.view.WindowInsetsAnimationController
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollSource.Companion.UserInput
import androidx.compose.ui.unit.Velocity
import com.waifucave.moss.phone.ui.KeyboardFollower
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/** The keyboard under the finger: where it goes, and that whatever the system answers, and however late, it is given back once and nothing waits for it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class KeyboardFollowerTest {
    /** A keyboard of 1,000 pixels the system gives. */
    private class Keyboard : WindowInsetsAnimationController {
        var height = 1_000
        /** How it was given back: up, down, or not yet. */
        var left: Boolean? = null
        override fun getHiddenStateInsets(): Insets = Insets.NONE
        override fun getShownStateInsets(): Insets = Insets.of(0, 0, 0, 1_000)
        override fun getCurrentInsets(): Insets = Insets.of(0, 0, 0, height)
        override fun getCurrentFraction() = 0f
        override fun getCurrentAlpha() = 1f
        override fun getTypes() = WindowInsets.Type.ime()
        override fun setInsetsAndAlpha(insets: Insets?, alpha: Float, fraction: Float) { check(isReady); insets?.let { height = it.bottom } }
        override fun finish(shown: Boolean) { check(isReady) { "given back twice" }; left = shown; height = if (shown) 1_000 else 0 }
        override fun isReady() = left == null
        override fun isFinished() = left != null
        override fun isCancelled() = false
    }

    private val questions = mutableListOf<WindowInsetsAnimationControlListener>()
    private var hides = 0
    private val follower = KeyboardFollower({ questions += it }, { hides++ }, { from, speed -> from + speed / 4 }).also { it.open = true }

    private fun pull(y: Float) = follower.onPreScroll(Offset(0f, y), UserInput)
    private fun leave(speed: Float = 0f) = runBlocking { follower.onPreFling(Velocity(0f, speed)) }.also { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1)) }
    /** Pulled by a first touch, and given by the system. */
    private fun given() = Keyboard().also { pull(10f); questions.last().onReady(it, WindowInsets.Type.ime()) }

    @Test fun itFollowsTheFingerDownAndUpAndGoesAllTheWayWhereItWasLeft() {
        val low = given()
        assertEquals(Offset(0f, 300f), pull(300f))
        assertEquals(700, low.height)
        pull(300.4f); pull(0.4f)
        assertEquals("parts of a pixel add up", 399, low.height)
        leave()
        assertEquals(false, low.left)

        val high = given()
        pull(600f)
        assertEquals("the conversation is at its end, so the finger brings it up", Offset(0f, -300f), follower.onPostScroll(Offset.Zero, Offset(0f, -300f), UserInput))
        assertEquals(700, high.height)
        leave()
        assertEquals(true, high.left)
        assertEquals("one question for each pull", 2, questions.size)
    }

    @Test fun aFastPullPutsItAwayAndAPullOnAClosedOneIsTheConversations() {
        val keyboard = given()
        pull(50f)
        assertEquals("the conversation doesn't fly on", Velocity(0f, 4_000f), leave(4_000f))
        assertEquals(false, keyboard.left)
        follower.open = false
        assertEquals(Offset.Zero, pull(200f))
        assertEquals(1, questions.size)
    }

    @Test fun aTouchWhileItSettlesTakesHoldOfItAgain() {
        val keyboard = given()
        pull(400f)
        runBlocking { follower.onPreFling(Velocity.Zero) }
        pull(200f)
        assertNull(keyboard.left)
        leave()
        assertEquals(false, keyboard.left)
    }

    /** The box is pressed before the keyboard is all the way down. */
    @Test fun aPressOnTheBoxWhileTheKeyboardGoesBringsItBack() {
        val keyboard = given()
        pull(600f)
        // Under the finger it is the finger's.
        follower.wanted()
        runBlocking { follower.onPreFling(Velocity(0f, 1_000f)) }
        for (ms in 1..240) if (keyboard.height == 400) shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1))
        assertTrue("on its way, at ${keyboard.height}", keyboard.height in 1..399)
        follower.wanted()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
        assertEquals(1_000, keyboard.height)
        assertEquals(true, keyboard.left)
        // Once it is at rest a press is the box's own.
        follower.wanted()
        assertEquals(1, questions.size)
    }

    /** The system takes its time: the finger is gone before the keyboard is given. What was asked is never taken back (Android 11 keeps a keyboard then that nobody sees and that
     *  takes every touch), and how the finger left it is done as it comes. */
    @Test fun aFingerThatLeavesBeforeTheKeyboardIsGivenIsStillObeyed() {
        fun late(speed: Float, meanwhile: () -> Unit = {}): Keyboard { pull(200f); leave(speed); meanwhile(); return Keyboard().also { questions.last().onReady(it, WindowInsets.Type.ime()); shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1)) } }
        late(2_000f).let { assertEquals("a flick puts it away", false to 0, it.left to it.height) }
        late(0f).let { assertEquals("a finger that only lifts leaves it", true to 1_000, it.left to it.height) }
        late(2_000f) { follower.wanted() }.let { assertEquals("the box was pressed meanwhile", true to 1_000, it.left to it.height) }
        late(2_000f) { assertEquals("another pull is the conversation's until the answer", Offset.Zero, pull(50f)) }.let { assertEquals(false, it.left) }
        assertEquals("one question for each", 4, questions.size)
        assertEquals(0, hides)
        // It isn't given at all.
        pull(200f); leave(2_000f)
        questions.last().onCancelled(null)
        assertEquals("the pull puts it away all the same", 1, hides)
        pull(10f)
        assertEquals("and the next one asks anew", 6, questions.size)
    }

    @Test fun theConversationGoesAtAnyMomentAndWhatComesAfterwardsEndsNothing() {
        // While it waits.
        pull(200f)
        follower.end()
        // (Given all the same, it goes back as it stands.)
        val late = Keyboard()
        questions.single().onReady(late, WindowInsets.Type.ime())
        assertEquals(true, late.left)
        repeat(2) { questions.single().onCancelled(null) }
        // While the finger holds the keyboard.
        follower.open = true
        val held = given()
        pull(300f)
        follower.end()
        assertEquals(true, held.left)
        questions.last().onFinished(held)
        questions.last().onCancelled(held)
        // While it settles.
        follower.open = true
        val settling = given()
        pull(600f)
        runBlocking { follower.onPreFling(Velocity.Zero) }
        follower.end()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
        assertEquals(true, settling.left)
    }

    /** The system takes the keyboard away from under the finger, for the box that was pressed for instance. */
    @Test fun aKeyboardTheSystemTakesBackIsAskedForAgainByTheNextPull() {
        val keyboard = given()
        pull(100f)
        keyboard.left = true
        questions.last().onCancelled(keyboard)
        assertEquals("nothing left to settle", Velocity.Zero, leave(3_000f))
        assertEquals(0, hides)
        given()
        assertEquals(2, questions.size)
    }
}
