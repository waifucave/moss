package com.waifucave.moss.phone

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.AppLaunch
import com.waifucave.moss.phone.ui.ChatRoom
import com.waifucave.moss.phone.ui.MessageMotion
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.Moves
import com.waifucave.moss.phone.ui.WrittenStep
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.ThinkingLine
import com.waifucave.moss.phone.vm.Uptime
import java.io.File
import kotlin.math.min
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * How a bot's messages move and what its thinking bubble says, on a clock of its own; the desktop's `message-motion.test.ts` and the
 * iPhone's `MessageMotionTests.swift` hold the same rows. The owner's values are not held by a row: they change in one place.
 */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class MessageMotionTest {
    /** How far past its place a bubble swings, as a part of the way it had to go. */
    private fun swing(between: Int) = (0..2000).minOf { MessageMotion.springAt(it / 1000.0, MessageMotion.near(between)) }.let { -min(it, 0.0) }

    @Test fun theSwingFallsEvenlyWithTheDistance() {
        val reach = MessageMotion.REACH.toInt()
        val swings = (0..reach + 2).map(::swing)
        assertTrue(swings[0] > 0)
        for (i in 0 until reach) assertEquals("$i", swings[0] / reach, swings[i] - swings[i + 1], swings[0] * .02)
        for (i in reach..reach + 2) assertEquals("from there on they only glide", 0.0, swings[i], 1e-4)
        assertEquals(1 - MessageMotion.BOUNCE, MessageMotion.damping(1.0), 1e-9)
        for (i in 0..reach) assertTrue("over by then", kotlin.math.abs(MessageMotion.springAt(MessageMotion.OVER, MessageMotion.near(i))) < .01)
    }

    /** The conversation's clock runs while a bubble moves and stops with the last one. */
    @Test fun theClockStopsWhenEveryBubbleStands() = runTest {
        val frames = BroadcastFrameClock()
        val room = ChatRoom()
        val runs = launch(frames) { room.run() }
        runCurrent()
        assertFalse("nothing moves yet", frames.hasAwaiters)
        val bubble = Moves().apply { push(0f, 120f, 1.0) }
        room.start(bubble)
        runCurrent()
        assertTrue(frames.hasAwaiters)
        var ms = 0L
        while (frames.hasAwaiters && ms < 5_000) { ms += 16; frames.sendFrame(ms * 1_000_000); runCurrent() }
        assertEquals("over a frame after the spring is", MessageMotion.OVER * 1_000, ms.toDouble(), 50.0)
        assertEquals(0f, bubble.way(room.now).y, .01f)
        runs.cancel()
    }

    /** Plays what a bot does at its times (no words: a message came) and looks when the line asks to be looked at. */
    private fun play(vararg does: Pair<Long, String?>, until: Long = 10_000): List<Pair<Long, String?>> {
        val line = ThinkingLine()
        val out = ArrayList<Pair<Long, String?>>()
        val rest = does.toMutableList()
        var now = 0L
        while (now <= until) {
            var next = line.look(now)
            while (rest.isNotEmpty() && rest[0].first <= now) next = rest.removeAt(0).second.let { if (it == null) line.said(now) else line.step(it, now) }
            if (out.isEmpty() || out.last().second != line.shown) out.add(now to line.shown)
            now = min(next?.let { now + it } ?: Long.MAX_VALUE, rest.firstOrNull()?.first ?: Long.MAX_VALUE)
        }
        return out
    }

    @Test fun aStepStandsLongEnoughToBeReadAndOnlyTheNewestFollows() {
        assertEquals(listOf(0L to "Thinking", ThinkingLine.READS to "Starting OpenCode"),
            play(0L to "Thinking", 200L to "Reading a page", 400L to "Looking for files", 600L to "Starting OpenCode"))
        assertEquals(3000L to "Reading a page", play(0L to "Thinking", 3000L to "Reading a page")[1])
    }

    @Test fun aMessageTakesTheBubbleAtOnceAndTheNextOneComesOnlyWhenNothingDoes() {
        assertEquals(listOf(0L to "Thinking", 100L to null, 100 + ThinkingLine.SOON to "Checking the cooking time"),
            play(0L to "Thinking", 100L to null, 110L to "Checking the cooking time"))
        assertEquals(listOf("Thinking", null, "Thinking"), play(0L to "Thinking", 1000L to null, 1400L to null, 1800L to null).map { it.second })
    }

    @Test fun nothingIsDueWhileItStandsAndNoneOnceTheBotAnswered() {
        val line = ThinkingLine()
        assertNull(line.step("Thinking", 0))
        assertNull(line.look(60_000))
        line.step(null, 60_001)
        assertNull(line.shown)
        assertNull(line.look(90_000))
    }
}

/** What the open conversation makes of an answer that comes bubble by bubble. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ComingAnswerTest {
    private val s = SampleData.bots.first().mainSession
    private fun alpha() = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first()), FakeEngineClient(FakeEngineClient.Scenario.quiet))

    @Test fun anAnswerComesBubbleByBubbleAndWhatStandsStaysTheSameRow() = runTest {
        val model = alpha()
        model.apply(EngineEvent.StatusLine(s, "Alpha is thinking"))
        model.apply(EngineEvent.ReplyBubble(s, "Cut off before it began.", false))
        assertTrue(model.messages.isEmpty())
        model.apply(EngineEvent.ReplyBubble(s, "Egg fried rice.\n\n", true))
        assertNull("the thinking bubble is the message", model.stepLine)
        assertEquals("Thinking", model.messages.last().became)
        val row = model.messages.last().rowId
        model.apply(EngineEvent.TurnStep(s, "Writing"))
        model.apply(EngineEvent.ReplyBubble(s, "Beat two eggs.\n\n", false))
        model.apply(EngineEvent.ReplyBubble("another", "Not here.", false))
        assertEquals(listOf("Egg fried rice.\n\nBeat two eggs.\n\n"), model.messages.map { it.text })
        assertEquals(1, model.messages.last().stood)
        assertNull("it came soon enough: no thinking bubble between them", model.messages.last().became)
        model.apply(EngineEvent.Message(s, ChatMessage("a1", MessageRole.bot, "Egg fried rice.\n\nBeat two eggs.\n\nWant a list?", 5)))
        assertEquals(listOf("a1"), model.messages.map { it.id })
        assertEquals(row, model.messages.last().rowId)
        assertEquals(2, model.messages.last().stood)
        assertFalse(model.messages.last().coming)
        // A turn that ended without its answer: the next one's bubbles begin anew.
        model.apply(EngineEvent.ReplyBubble(s, "Half.\n\n", true))
        model.apply(EngineEvent.StatusLine(s, null))
        model.apply(EngineEvent.StatusLine(s, "Alpha is thinking"))
        model.apply(EngineEvent.ReplyBubble(s, "Whole.\n\n", true))
        assertEquals("Whole.\n\n", model.messages.last().text)
        assertEquals(2, model.messages.size)
    }

    @Test fun aTableAndASessionsBlockComeInLikeAnyBubble() = runTest {
        val model = alpha()
        val table = "| Train | Price |\n|---|---|\n| Early | 20 |\n\n"
        val session = "```moss-bot\n{\"type\":\"session\",\"id\":\"s_1\",\"title\":\"Fares\"}\n```\n\n"
        model.apply(EngineEvent.StatusLine(s, "Alpha is thinking"))
        model.apply(EngineEvent.ReplyBubble(s, table, true))
        assertEquals("the thinking bubble becomes the table", "Thinking", model.messages.last().became)
        assertEquals(0, model.messages.last().stood)
        model.apply(EngineEvent.ReplyBubble(s, "Take the early one.\n\n", false))
        model.apply(EngineEvent.ReplyBubble(s, table, false))
        assertEquals(2, model.messages.last().stood)
        model.apply(EngineEvent.ReplyBubble(s, session, false))
        assertEquals(3, model.messages.last().stood)
        assertEquals(4, com.waifucave.moss.phone.ui.bubblesOf(model.messages.last()))
        assertNotNull(model.messages.last().cameAt)
        model.apply(EngineEvent.ReplyBubble(s, "```sh\nnpm test\n```\n\n", false))
        assertEquals("code is one more bubble", 4, model.messages.last().stood)
        assertEquals(5, com.waifucave.moss.phone.ui.bubblesOf(model.messages.last()))
        // The first bar of a table is no bubble of its own yet; its heads are.
        val counts = listOf("The fares:\n\n|", "The fares:\n\n| Train | Price |", "The fares:\n\n$table")
            .map { com.waifucave.moss.phone.ui.bubblesOf(ChatMessage("t", MessageRole.bot, it, 1)) }
        assertEquals(listOf(1, 2, 2), counts)
    }

    @Test fun bubblesThatWereThereStand() = runTest {
        val model = alpha()
        model.apply(EngineEvent.ReplyBubble(s, "One.\n\nTwo.\n\n", true))
        assertNull(model.messages.last().cameAt)
        model.apply(EngineEvent.ReplyBubble(s, "Three.\n\n", false))
        assertNotNull(model.messages.last().cameAt)
        assertEquals(2, model.messages.last().stood)
    }

    @Test fun onlyThePersonsOwnMessageFromHereComesOutOfTheField() = runTest {
        val model = alpha()
        model.draft = "Yes, a spring onion"
        assertTrue(model.send())
        model.apply(EngineEvent.Message(s, ChatMessage("u1", MessageRole.user, "Yes, a spring onion", 5)))
        model.apply(EngineEvent.Message(s, ChatMessage("u2", MessageRole.user, "And rice", 6, device = "Laptop")))
        assertEquals(listOf(true, false), model.messages.map { it.sent })
    }

    /** The words of a step while it stands: they go letter by letter, come back letter by letter, and are never gone for more than a moment.
     *  The bubble goes with them in one soft movement. */
    @Test fun theWordsOfAStepAreDeletedAndWrittenAgainWhileItStands() {
        val all = WrittenStep.ends("Comparing two recipes").size
        assertEquals(21, all)
        assertEquals(all, WrittenStep.at(WrittenStep.STAND - 1, all).letters)
        val frame = 1000.0 / 60
        val pairs = (0 until 720).map { WrittenStep.at(it * frame, all).letters }.zipWithNext()
        assertTrue(pairs.all { (a, b) -> b - a in -2..1 })
        assertTrue(pairs.count { (a, b) -> a == all - 1 && b == all } > 3)
        assertTrue("never gone for more than a moment", pairs.windowed(3).none { w -> w.all { it.first == 0 && it.second == 0 } })
        assertEquals("nothing is due while they stand", WrittenStep.STAND - WrittenStep.SOFT, WrittenStep.at(0.0, all).rest, 1e-9)

        val widths = FloatArray(all + 1) { it * 7f + it % 3 }
        val at = (0 until 720).map { WrittenStep.width(it * frame, widths) }
        val by = at.zipWithNext { a, b -> b - a }
        val fastest = (WrittenStep.ERASE / 60 * 7).toFloat()
        assertEquals(widths[all], at[0], .001f)
        assertTrue(by.all { kotlin.math.abs(it) < fastest * 1.3f })
        assertTrue("no jump at a letter, and it slows down before it turns", by.zipWithNext().all { (a, b) -> kotlin.math.abs(b - a) < fastest * .45f })
        assertTrue(at.min() < widths[4])
        assertTrue("the edge never touches the last letter", at.withIndex().all { (i, w) -> widths[WrittenStep.at(i * frame, all).letters] - w < 11 })
        // One letter, whatever it is made of.
        assertEquals(3, WrittenStep.ends("a\u0301bc").size)
    }

    @Test fun aCodingSessionStaysAsItIs() = runTest {
        val session = SampleData.sessions.first()
        val model = ConversationModel(ConversationModel.Source.OfSession(session), FakeEngineClient(FakeEngineClient.Scenario.quiet))
        model.apply(EngineEvent.StatusLine(session.id, "Working"))
        assertNull(model.stepLine)
        model.apply(EngineEvent.Message(session.id, ChatMessage("a1", MessageRole.agent, "Done.", 5)))
        model.apply(EngineEvent.Message(session.id, ChatMessage("u1", MessageRole.user, "Thanks", 6)))
        assertTrue(model.messages.all { it.cameAt == null && !it.sent && it.became == null })
    }
}

/**
 * The page the owner chose the motion on, played in the app: a message sent, two steps, an answer in three bubbles. Its frames, 30 a
 * second, stand on one sheet (`moss-motion-film-light.png`, ten in a row) beside the pictures; the rows hold what a still can tell.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-mdpi")
class MessageMotionFilm(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{index}")
        fun looks(): List<Array<Any>> = listOf(arrayOf<Any>(false), arrayOf<Any>(true))
        private const val ROW = 10
        private const val SHEET = 200
        private const val WIDE = 206
        private const val HIGH = 457
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val clock = Uptime.now
    @Before fun ownClock() { Uptime.now = { compose.mainClock.currentTime } }
    @After fun clockBack() { Uptime.now = clock }

    @Test fun film() = played("motion") { c, s, now ->
        val said = listOf("Good choice. Cut it small so it warms through quickly.", "The whole thing takes nine minutes.", "Anything you don't like in there?")
        play(200) { }
        play(500) { c.hear(s, ChatMessage("mine", MessageRole.user, "Yes, a spring onion", now, sent = true)) }
        play(900) { c.startTurn(s) }
        compose.onNodeWithTag("thinking-bubble").assertIsDisplayed()
        play(1_500) { c.step(s, "Looking at what goes with it") }
        play(300) { c.bubble(s, said[0] + "\n\n", first = true); c.step(s, "Checking the cooking time") }
        compose.onNodeWithTag("thinking-bubble").assertDoesNotExist()
        play(1_900) { }
        compose.onNodeWithTag("thinking-bubble").assertIsDisplayed()
        play(420) { c.bubble(s, said[1] + "\n\n") }
        play(1_200) { c.finishTurn(s, said.joinToString("\n\n")) }
        compose.onNodeWithTag("thinking-bubble").assertDoesNotExist()
        compose.onNodeWithText(said[2]).assertIsDisplayed()
    }

    /** A step that stands for ten seconds, the next one, and the answer in the middle of its words; nothing above it moves meanwhile. A long
     *  film: only its lower half is kept. */
    @Test fun filmOfAStepThatStands() = played("step") { c, s, now ->
        lower = true
        play(500) { c.hear(s, ChatMessage("mine", MessageRole.user, "Yes, a spring onion", now, sent = true)) }
        play(1_300) { c.startTurn(s) }
        play(1_200) { c.step(s, "Searching for what goes with fried rice") }
        val bubble = compose.onNodeWithTag("thinking-bubble")
        val stood = bubble.fetchSemanticsNode().boundsInRoot
        val above = compose.onNodeWithContentDescription("You: Yes, a spring onion").fetchSemanticsNode().boundsInRoot
        repeat(16) {
            play(550) { }
            assertEquals(stood, bubble.fetchSemanticsNode().boundsInRoot)
            assertEquals(above, compose.onNodeWithContentDescription("You: Yes, a spring onion").fetchSemanticsNode().boundsInRoot)
        }
        bubble.assertContentDescriptionEquals("Searching for what goes with fried rice")
        play(3_150) { c.step(s, "Reading what came back") }
        play(1_200) { c.finishTurn(s, "Yes, and lots of it: cut it small so it warms through quickly.") }
        bubble.assertDoesNotExist()
    }

    private val frames = ArrayList<Bitmap>()
    private var lower = false
    private fun play(ms: Int, first: () -> Unit) {
        compose.runOnUiThread(first)
        repeat(ms / 33) {
            compose.mainClock.advanceTimeBy(33)
            val whole = compose.onRoot().captureToImage().asAndroidBitmap()
            frames.add(if (lower) Bitmap.createBitmap(whole, 0, whole.height - HIGH, whole.width, HIGH) else Bitmap.createScaledBitmap(whole, WIDE, HIGH, true))
            // What a capture leaves outside the heap goes only with a collection, which a film wouldn't live to see by itself.
            whole.recycle()
            if (frames.size % 40 == 0) System.gc()
        }
    }

    private fun played(name: String, turn: (FakeEngineClient, String, Long) -> Unit) {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        val launch = FakeLaunch.of(AppLaunch.Screen.conversation, scenario = FakeEngineClient.Scenario.quiet, openID = "alpha")
        val c = launch.client()
        val s = "s_alpha"
        val talk = listOf(MessageRole.user to "What can I cook with eggs and rice?",
            MessageRole.bot to "Egg fried rice. Ten minutes, one pan.\n\nCold rice from yesterday works even better than fresh.\n\nWant me to turn it into a shopping list?",
            MessageRole.user to "No need, I have everything", MessageRole.bot to "Perfect. Do you want something green in it?")
        val now = System.currentTimeMillis()
        c.setConversation(s, (0 until 3).flatMap { round -> talk.mapIndexed { i, (who, words) -> ChatMessage("$s#${round * 4 + i + 1}", who, words, now - 60_000 + round * 4_000 + i * 1_000) } })
        // The bot's face never stands still: the clock goes by hand from the start.
        compose.mainClock.autoAdvance = false
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { Themed(dark, 1f) { MossApp(c, launch.launch, dark) } }
        }
        repeat(40) { compose.mainClock.advanceTimeBy(50); compose.waitForIdle() }
        turn(c, s, now)
        val out = File("build/outputs/roborazzi").apply { mkdirs() }
        // A long film goes over several sheets.
        val parts = frames.chunked(SHEET)
        parts.forEachIndexed { n, part ->
            val wide = part.first().width
            val sheet = Bitmap.createBitmap(ROW * wide, (part.size + ROW - 1) / ROW * HIGH, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(sheet)
            part.forEachIndexed { i, f -> canvas.drawBitmap(f, (i % ROW * wide).toFloat(), (i / ROW * HIGH).toFloat(), null); f.recycle() }
            val name = "moss-$name-film-${if (dark) "dark" else "light"}${if (parts.size > 1) "-${n + 1}" else ""}.png"
            File(out, name).outputStream().use { sheet.compress(Bitmap.CompressFormat.PNG, 100, it) }
            sheet.recycle()
        }
    }
}
