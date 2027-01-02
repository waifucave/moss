package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.faceFrameIntervalNanos
import androidx.compose.ui.geometry.Rect
import com.waifucave.moss.phone.ui.FaceClock
import com.waifucave.moss.phone.ui.FaceCover
import com.waifucave.moss.phone.ui.faceSleepMillis
import com.waifucave.moss.phone.ui.FaceMood
import com.waifucave.moss.phone.ui.LivingFace
import com.waifucave.moss.phone.ui.LivingFaces
import com.waifucave.moss.phone.ui.panelFrameIntervalNanos
import org.junit.Assert.assertEquals
import com.waifucave.moss.phone.ui.faceFramesPaused
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Display pacing and CPU work are measured separately from GPU drawing. */
class FacePaceTest {
    @Test fun measureOneSecondOfTwelveActiveFacesAcrossAllMoods() {
        val kit = com.waifucave.moss.phone.face.LivingBots
        val bots = List(12) { kit.makeBot("Face $it") }
        val lives = bots.mapIndexed { i, b -> kit.wake(b, kit.MOODS[i % kit.MOODS.size]) }
        var vertices = 0
        fun frame() {
            bots.forEachIndexed { i, bot ->
                kit.step(bot, lives[i], 1.0 / 60)
                val pose = kit.poseOf(bot, lives[i], 40.0)
                vertices += pose.eyes.sumOf { it.size / 2 }
            }
        }
        repeat(30) { frame() }
        val micros = List(60) { kotlin.system.measureNanoTime { frame() } / 1000 }.sorted()
        println("FACE_COST twelve faces per step and pose, microseconds median=${micros[30]} p95=${micros[56]} max=${micros.last()}")
        assertTrue(vertices > 0)
    }

    @Test fun panelCadenceAcrossRefreshRates() {
        for (hz in listOf(60, 90, 120)) {
            for ((mood, expected) in listOf(FaceMood.idle to 30, FaceMood.asleep to 15, FaceMood.thinking to 60, FaceMood.working to 60)) {
                val clock = FaceClock(0)
                val count = (0 until hz * 10).count { clock.advance(it * 1_000_000_000L / hz, faceFrameIntervalNanos(mood)) }
                assertEquals("$hz Hz $mood over ten seconds", expected * 10, count)
            }
        }
    }

    /** Between two pictures the face sleeps: it asks the display for about as many frames as it draws, and draws as many as before. */
    @Test fun aFaceAsksForNoMoreFramesThanItDraws() {
        for (hz in listOf(60, 90, 120)) for ((mood, rate) in listOf(FaceMood.idle to 30, FaceMood.asleep to 15)) {
            val clock = FaceClock(0); val frame = 1_000_000_000L / hz
            var asked = 0; var drawn = 0; var now = 0L
            while (now < 10_000_000_000L) {
                asked++
                if (clock.advance(now, faceFrameIntervalNanos(mood))) drawn++
                val awake = now + faceSleepMillis(clock.until(now)) * 1_000_000L
                now = maxOf(now + frame, (awake + frame - 1) / frame * frame)
            }
            println("FACE_COST $hz Hz $mood: asked for $asked frames in ten seconds, drew $drawn")
            assertEquals("$hz Hz $mood draws as before", rate * 10.0, drawn.toDouble(), 2.0)
            assertTrue("$hz Hz $mood asked for $asked", asked <= drawn * 5 / 4)
        }
    }

    @Test fun aBotWithNothingToDoMovesCalmlyWhileThePhoneSavesItsBattery() {
        assertEquals(1_000_000_000L / 15, faceFrameIntervalNanos(FaceMood.idle, saving = true))
        for (mood in FaceMood.entries - FaceMood.idle) assertEquals(mood.name, faceFrameIntervalNanos(mood), faceFrameIntervalNanos(mood, saving = true))
    }

    @Test fun aFaceIsCoveredByAPageOverAllOfItOnly() {
        val face = Rect(160f, 60f, 232f, 132f)
        assertTrue(FaceCover.covers(face, Rect(0f, 0f, 412f, 915f)))
        assertFalse("a sheet at half height leaves it in sight", FaceCover.covers(face, Rect(0f, 450f, 412f, 915f)))
        assertFalse("a part of it still shows", FaceCover.covers(face, Rect(0f, 90f, 412f, 915f)))
    }

    @Test fun measureMixedPanel() {
        val kit = com.waifucave.moss.phone.face.LivingBots
        val moods = List(8) { FaceMood.idle } + listOf(FaceMood.asleep, FaceMood.asleep, FaceMood.working, FaceMood.thinking)
        val bots = moods.indices.map { kit.makeBot("Panel $it") }
        val lives = bots.mapIndexed { i, b -> kit.wake(b, moods[i].name) }
        val clocks = moods.map { FaceClock(0) }
        var updates = 0
        fun frame(n: Int) {
            val now = n * 1_000_000_000L / 60
            for (i in bots.indices) {
                val interval = faceFrameIntervalNanos(moods[i])
                if (!clocks[i].advance(now, interval)) continue
                val seconds = interval / 1e9
                val steps = kotlin.math.ceil(seconds / .025).toInt()
                repeat(steps) { kit.step(bots[i], lives[i], seconds / steps) }
                assertTrue(kit.poseOf(bots[i], lives[i], 40.0).outline.isNotEmpty())
                updates++
            }
        }
        repeat(60) { frame(it) }
        updates = 0
        val times = List(600) { kotlin.system.measureNanoTime { frame(it + 60) } / 1000 }.sorted()
        println("FACE_COST panel 8 idle 2 asleep 2 active updates=$updates 600 ticks microseconds median=${times[300]} p95=${times[569]} max=${times.last()}")
        assertEquals(3900, updates)
    }

    /** One bot at the top of its chat and in the side panel: worked out once, at the pace of the quicker place, and as it was left
     *  when nobody draws it. */
    @Test fun aBotInTwoPlacesIsWorkedOutOnce() {
        val kit = com.waifucave.moss.phone.face.LivingBots
        val face = LivingFace(kit.makeBot("Alpha"), FaceMood.idle)
        val top = "top"; val panel = "panel"
        face.sit(top, FaceMood.idle); face.sit(panel, FaceMood.thinking)
        assertEquals("what it does comes first", "thinking", face.life.mood)
        for (n in 0 until 600) {
            val now = (n + 1) * 1_000_000_000L / 60
            face.advance(top, now, faceFrameIntervalNanos(FaceMood.idle)); face.advance(panel, now, panelFrameIntervalNanos(FaceMood.idle))
        }
        assertEquals("ten seconds at 30, not 45", 300.0, face.steps.toDouble(), 2.0)
        face.leave(panel)
        assertEquals("idle", face.life.mood)
        face.leave(top)
        val steps = face.steps
        face.advance(top, 20_000_000_000L, 1L)
        assertEquals("nobody sits, nothing is worked out", steps, face.steps)
        assertEquals(LivingFaces.of("Alpha", null, FaceMood.idle), LivingFaces.of("Alpha", null, FaceMood.working))
    }

    @Test fun thePanelAsksForFewerPictures() {
        for (mood in com.waifucave.moss.phone.model.BotMood.entries) assertTrue(mood.name, panelFrameIntervalNanos(mood) > faceFrameIntervalNanos(mood))
    }

    @Test fun noFramesWhileStillOrNotInFront() {
        assertFalse(faceFramesPaused(still = false, inFront = true))
        assertTrue("animations off", faceFramesPaused(still = true, inFront = true))
        assertTrue("not in front", faceFramesPaused(still = false, inFront = false))
    }
}
