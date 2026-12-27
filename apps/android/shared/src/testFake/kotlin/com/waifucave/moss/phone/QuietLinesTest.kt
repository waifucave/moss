package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.github.takahirom.roborazzi.captureRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.AppLaunch
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** MOSS Code's quiet lines: the model out of reach, background tasks that ended, a compaction, and a request that is tried again. The iPhone's `QuietLinesTests`, case for case. */
class QuietLinesTest {
    private var place = 0
    private fun id() = "c1#${++place}"
    private fun quiet(line: QuietLine, at: Long = 5) = quietLine(line, id(), at)
    private fun began() = quiet(QuietLine.Began)
    private fun lost() = quiet(QuietLine.Connection)
    private fun ended(title: String, end: FinishedTask.End = FinishedTask.End.completed, task: String? = null) = quiet(QuietLine.Ended(FinishedTask(title, end), task))
    private fun said(text: String, role: MessageRole = MessageRole.agent) = ChatMessage(id(), role, text, 5)
    private fun failure(code: String, text: String = "The service could not be reached.") = ChatMessage(id(), MessageRole.note, text, 5, turnError = true, failureCode = code)
    private fun call(name: String?, parent: String? = null, id: String = "a") = ChatMessage(id(), MessageRole.note, "", 5, action = ToolAction(id, parent, name, if (name == null) false else null))
    private fun fold(vararg all: ChatMessage) = QuietLines.fold(all.toList(), coding = true)
    private fun tasks(m: ChatMessage) = (m.quiet as QuietLine.Tasks).tasks
    private fun line(m: ChatMessage) = FinishedWords(tasks(m)).line

    private suspend fun open(messages: List<ChatMessage>, kind: String = "coding", client: FakeEngineClient = FakeEngineClient(Scenario.quiet), status: SessionStatus? = null): ConversationModel {
        client.setConversation("c1", messages)
        return ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c1" }.let { it.copy(kind = kind, status = status ?: it.status) }), client).also { it.load() }
    }

    // Connection problem

    @Test fun oneLineForEachTimeTheModelIsOutOfReach() {
        val line = QuietLine.Connection
        assertEquals("asked again is no second line", listOf(line), fold(began(), lost(), lost()).map { it.quiet })
        assertEquals(listOf(line, null, line), fold(began(), lost(), said("Ready."), lost()).map { it.quiet })
        assertEquals(listOf(line, null, line), fold(began(), lost(), call("Read"), lost()).map { it.quiet })
        assertEquals(2, fold(began(), lost(), began(), lost()).size)
    }

    @Test fun whyTheTurnEndedStandsInItsLineWithTheWayOn() {
        val first = lost()
        val done = ended("Count the crates")
        val rows = fold(began(), first, done, failure("network"))
        assertEquals("a task that ended in between doesn't part them", listOf(first.id, done.id), rows.map { it.id })
        assertEquals("The service could not be reached.", rows[0].text)
        assertFalse("no second line of its own", rows[0].turnError)
        // With nothing told before, the failure is that line itself; any other failure stays as it was.
        assertEquals(listOf<QuietLine?>(QuietLine.Connection), fold(began(), failure("connection_closed")).map { it.quiet })
        val other = fold(began(), lost(), failure("server", "Busy."))
        assertEquals(listOf(QuietLine.Connection, null), other.map { it.quiet })
        assertTrue(other[1].turnError)
        // Tried again and lost again: a line of its own, which offers it again.
        assertEquals(2, fold(began(), failure("network"), began(), failure("network")).size)
    }

    @Test fun tryAgainIsOfferedAlsoWhenATaskEndedAfterIt() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        client.failures["c1"] = 90L
        val model = open(listOf(began(), lost(), failure("network"), ended("Count the crates")), client = client, status = SessionStatus.idle)
        assertEquals(QuietLine.Connection, model.newest!!.quiet)
        assertTrue(model.canRetryTurn)
        model.retryTurn()
        assertEquals(listOf("c1"), client.code.resent.toList())
    }

    @Test fun anotherAgentsSessionKeepsThePlainLineOfAFailedTurn() = runTest {
        assertEquals(listOf(true), open(listOf(began(), failure("network")), kind = "agent").messages.map { it.turnError })
    }

    // Finished tasks

    @Test fun tasksThatEndTogetherShareOneLineAndTheFailedOneIsNamed() {
        val failed = FinishedTask.End.failed
        val stopped = FinishedTask.End.stopped
        val first = ended("Count the crates")
        val rows = fold(first, ended("Check the parcel list", failed), ended("Weigh the pears"))
        assertEquals(listOf(first.id), rows.map { it.id })
        assertEquals("Check the parcel list failed, 2 tasks completed", line(rows[0]))
        assertEquals(listOf("Count the crates", "Check the parcel list", "Weigh the pears"), tasks(rows[0]).map { it.title })
        assertEquals("1 task completed", line(fold(ended("A"))[0]))
        assertEquals("A failed", line(fold(ended("A", failed))[0]))
        assertEquals("a stop is no success", "1 task stopped", line(fold(ended("A", stopped))[0]))
        assertEquals("2 tasks failed, 2 tasks completed, 1 task stopped", line(fold(ended("A", failed), ended("B", failed), ended("C"), ended("D"), ended("E", stopped))[0]))
    }

    @Test fun anythingBetweenThemMakesTwoLines() {
        assertEquals(3, fold(ended("A"), quiet(QuietLine.Compacted(null)), ended("B")).size)
        assertEquals(3, fold(ended("A"), said("Good."), ended("B")).size)
        assertEquals(3, fold(ended("A"), call("Read"), ended("B")).size)
        // A call's end, and a call within another, stand in that call's row and part nothing.
        val rows = fold(call("Script"), ended("A"), call("Read", parent = "a", id = "b"), call(null, id = "a"), ended("B"))
        assertEquals(listOf(2), rows.mapNotNull { (it.quiet as? QuietLine.Tasks)?.tasks?.size })
    }

    @Test fun whatIsToldOfATaskStandsWithItAndAPluginsNoteStaysItsOwn() {
        fun note(text: String, of: String?) = said(text, MessageRole.note).copy(reportOf = of)
        val rows = fold(ended("Check the parcel list", FinishedTask.End.failed, "a"), note("Two labels were missing.", "a"), ended("Count the crates", task = "b"), note("A reminder.", null), note("Seen again.", "a"))
        assertEquals(3, rows.size)
        assertEquals(listOf("Two labels were missing.", null), tasks(rows[0]).map { it.report })
        assertEquals("A reminder.", rows[1].text)
        assertEquals("a task has one report", "Seen again.", rows[2].text)
        // Its end isn't loaded: the words stay a line.
        assertEquals(listOf("Two labels were missing."), fold(began(), note("Two labels were missing.", "a")).map { it.text })
    }

    // Compacted

    @Test fun aCompactionSaysItsSizeWhereItIsKnown() {
        assertEquals("Compacted session · from 317.8K tokens", CompactedWords.line(317_842))
        assertEquals("Compacted session · from 920K tokens", CompactedWords.line(920_000))
        assertEquals("Compacted session · from 325 tokens", CompactedWords.line(325))
        assertEquals("Compacted session", CompactedWords.line(null))
        assertEquals("Compacted session", CompactedWords.line(0))
    }

    // Retrying

    @Test fun theWorkingLineSaysThatTheRequestIsTriedAgainUntilItAnswersOrEnds() = runTest {
        val model = open(listOf(said("Go", MessageRole.user), quiet(QuietLine.Began, at = 70)))
        val retry = TurnRetry(3, 10, 1000)
        assertEquals("Request failed · Retrying (3/10)", retry.line)
        assertEquals("the wait, and as long as an answer takes", 6000L, retry.holds)
        model.apply(EngineEvent.Retrying("c1", retry))
        assertNull("no turn runs", model.retry)
        model.apply(EngineEvent.StatusLine("c1", "Working"))
        model.apply(EngineEvent.Retrying("another", retry))
        assertNull(model.retry)
        for (over in listOf(EngineEvent.Retrying("c1", null), EngineEvent.StatusLine("c1", null), EngineEvent.EventsMissed, EngineEvent.Connection(ConnectionState.Unreachable(null)))) {
            model.apply(EngineEvent.StatusLine("c1", "Working"))
            model.apply(EngineEvent.Retrying("c1", retry))
            assertEquals(retry, model.retry)
            assertEquals(70L, model.turnBegan)
            // A task that ends meanwhile says nothing of the request.
            model.apply(EngineEvent.Message("c1", ended("Count the crates")))
            assertEquals(retry, model.retry)
            model.apply(over)
            assertNull("$over", model.retry)
        }
        // Nothing more is heard: the open conversation ends it, but never a newer one.
        model.apply(EngineEvent.StatusLine("c1", "Working"))
        val newer = TurnRetry(4, 10, 1000)
        model.apply(EngineEvent.Retrying("c1", newer))
        model.retryOver(retry)
        assertEquals(newer, model.retry)
        model.retryOver(newer)
        assertNull(model.retry)
        assertEquals("the turn goes on", "Working", model.turnLine)
    }

    @Test fun aBotsConversationHasNoneOfIt() = runTest {
        val bot = SampleData.bots[0]
        val model = ConversationModel(ConversationModel.Source.OfBot(bot), FakeEngineClient(Scenario.quiet))
        model.load()
        model.apply(EngineEvent.StatusLine(bot.mainSession, "Alpha is thinking"))
        model.apply(EngineEvent.Retrying(bot.mainSession, TurnRetry(3, 10, 0)))
        assertNull(model.retry)
        assertTrue(model.messages.none { it.quiet != null })
    }

    // Reopening

    @Test fun aConversationReadAgainShowsTheSameLinesOnceAndNoRetry() = runTest {
        val client = FakeEngineClient(Scenario.quiet)
        val log = SampleData.quietLines()
        val live = open(emptyList(), client = client)
        live.apply(EngineEvent.StatusLine("c1", "Working"))
        for (m in log) live.apply(EngineEvent.Message("c1", m))
        live.apply(EngineEvent.Retrying("c1", TurnRetry(3, 10, 600_000)))
        assertNotNull(live.retry)
        val again = open(log, client = client)
        assertEquals(live.messages, again.messages)
        assertNull(again.retry)
        assertEquals(listOf(false, false, true, false, true, true), again.messages.map { it.quiet != null })
        assertEquals("Check the labels on the spring pear harvest failed, 2 tasks completed", line(again.messages.last()))
        // Read again behind what is shown, nothing stands twice.
        live.apply(EngineEvent.EventsMissed)
        assertEquals(again.messages, live.messages)
        assertNull(live.retry)
    }
}

/** The lines as they are drawn and opened, and in the phones' other language. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class QuietLinesUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun draw(language: String) {
        val launch = FakeLaunch.of(AppLaunch.Screen.session, scenario = Scenario.quietLines, openID = "c1").still()
        compose.runOnUiThread { compose.activity.actionBar?.hide(); PhoneWords.bind(compose.activity, "en"); PhoneWords.choose(language) }
        compose.setContent { MossCodeApp(FakeEngineClient(Scenario.quietLines), launch.launch, false) }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("finished-tasks").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun eachLineOpensInPlaceAndTheWorkingLineSaysWhatItDoes() {
        draw("en")
        compose.onNodeWithTag("connection-problem").assertContentDescriptionEquals("Connection problem")
        compose.onNodeWithTag("finished-tasks").assertContentDescriptionEquals("Check the labels on the spring pear harvest failed, 2 tasks completed")
        compose.onNodeWithText("Compacted session · from 317.8K tokens").assertExists()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("thinking-bubble").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("thinking-bubble").assertContentDescriptionEquals("Request failed · Retrying (3/10)")
        assertTrue(compose.onAllNodesWithText("Two labels were missing from crate 4.").fetchSemanticsNodes().isEmpty())

        compose.onNodeWithTag("finished-tasks").performScrollTo().performClick()
        compose.onNodeWithText("Two labels were missing from crate 4.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Count the empty crates · finished").assertExists()
        // The one whose output can still be had opens it; the others are only told.
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("finished-task-crates").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("finished-task-labels").assertDoesNotExist()
        compose.onNodeWithTag("finished-task-crates").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("14 empty crates").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("14 empty crates").assertIsDisplayed()
        compose.onNodeWithText("Done").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("14 empty crates").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("connection-problem").performScrollTo().performClick()
        compose.onNodeWithText("The provider didn’t respond. MOSS tried the request again.").assertExists()
        compose.onNodeWithTag("finished-tasks").performScrollTo().performClick()
        assertTrue(compose.onAllNodesWithText("Two labels were missing from crate 4.").fetchSemanticsNodes().isEmpty())
    }

    /** A step that wrote to another agent: the app's words and the writer's summary, never the tool's name. */
    @Test fun aMessageToAnotherAgentShowsItsSummary() {
        fun sent(id: String, failed: Boolean?, summary: String?) = ToolAction(id, null, "mcp__moss__SendMessage", failed, sends = true, summary = summary)
        val long = "Ask how many crates of spring pears are still in the shed"
        compose.runOnUiThread { compose.activity.actionBar?.hide(); PhoneWords.bind(compose.activity, "en"); PhoneWords.choose("en") }
        compose.setContent {
            com.waifucave.moss.phone.ui.MossTheme(false) {
                androidx.compose.foundation.layout.Column(androidx.compose.ui.Modifier.background(androidx.compose.ui.graphics.Color.White).padding(16.dp)) {
                    listOf(sent("one", false, long), sent("two", false, null), sent("three", null, "Ask for the labels")).forEach {
                        com.waifucave.moss.phone.ui.ActionRow(it, open = false, running = false, background = false) {}
                    }
                }
            }
        }
        compose.onNodeWithText(long).assertIsDisplayed()
        compose.onNodeWithText("Ask for the labels").assertIsDisplayed()
        compose.onNodeWithText("Messaging an agent").assertIsDisplayed()
        assertEquals(2, compose.onAllNodesWithText("Messaged an agent").fetchSemanticsNodes().size)
        assertTrue(compose.onAllNodesWithText("SendMessage", substring = true).fetchSemanticsNodes().isEmpty())
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/code-sent-messages-light.png")
    }

    @Test fun theyAreInJapaneseToo() {
        draw("ja")
        try {
            compose.onNodeWithTag("connection-problem").assertContentDescriptionEquals("接続の問題")
            compose.onNodeWithTag("finished-tasks").assertContentDescriptionEquals("Check the labels on the spring pear harvest 失敗、タスク2件が完了")
            compose.onNodeWithText("セッションを圧縮しました · 圧縮前は317.8Kトークン").assertExists()
            compose.onNodeWithTag("thinking-bubble").assertContentDescriptionEquals("リクエストに失敗 · 再試行中（3/10）")
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/phone-language-quiet-lines-ja.png")
        } finally {
            compose.runOnIdle { PhoneWords.choose("system") }
        }
    }
}
