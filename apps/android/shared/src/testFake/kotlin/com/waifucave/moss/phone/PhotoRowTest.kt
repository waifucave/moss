package com.waifucave.moss.phone

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.waifucave.moss.phone.client.*
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.vm.KeptFiles
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A drawn view: a sky, a sun and two hills, in its own colour. */
private fun view(n: Int, width: Int, height: Int): String {
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap); val paint = Paint(Paint.ANTI_ALIAS_FLAG); val hue = n * 61f % 360f
    canvas.drawColor(Color.HSVToColor(floatArrayOf(hue, 0.28f, 0.97f)))
    paint.color = Color.argb(230, 255, 255, 255)
    canvas.drawCircle(width * 0.7f, height * 0.28f, minOf(width, height) * 0.09f, paint)
    for ((from, dark) in listOf(0.55f to 0.75f, 0.72f to 0.55f)) {
        paint.color = Color.HSVToColor(floatArrayOf(hue, 0.55f, dark))
        canvas.drawOval(-width * (from - 0.4f), height * from, width * (1.9f - from), height * (from + 1f), paint)
    }
    val bytes = java.io.ByteArrayOutputStream()
    bitmap.compress(Bitmap.CompressFormat.JPEG, 85, bytes)
    return android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP)
}

/** Pictures a bot sent as the files of its message, as the iPhone's `BasicReplySamples.row` has them. */
internal val photoRowPages: Map<String, () -> List<ChatMessage>> = run {
    fun frame(n: Int, name: String = "Frame $n.jpg", width: Int = 480, height: Int = 270, title: String? = null, caption: String? = null) =
        ChatReplyFile(n, name, true, "ok", preview = view(n, width, height), title = title, caption = caption)
    fun sent(prompt: String, words: String, vararg events: List<ChatReplyFile>) = listOf(
        ChatMessage("s_alpha#1", MessageRole.user, prompt, SampleData.now - 90000),
        ChatMessage("s_alpha#2", MessageRole.bot, words, SampleData.now - 60000, message = "m2-aaaaa"),
    ) + events.mapIndexed { i, files -> ChatMessage("s_alpha#${3 + i}", MessageRole.bot, "", SampleData.now - 60000, files = files, message = "m2-aaaaa", withMessage = true) }
    val film = "Which moments of the film are worth keeping?"
    mapOf(
        "rowone" to { sent(film, "This one, right at the start.", listOf(frame(1))) },
        "rowtwo" to { sent(film, "These two.", listOf(frame(1), frame(2))) },
        "rowfive" to { sent(film, "Five of them, in the order they come.", (1..5).map { frame(it) }) },
        "rowmany" to { sent(film, "Twelve of them, in the order they come.", (1..10).map { frame(it) }, (11..12).map { frame(it).copy(n = it - 10) }) },
        "rowtitled" to { sent(film, "Five moments.\n\n```moss-bot\n{\"type\":\"photos\",\"items\":[{\"file\":1,\"title\":\"The harbour\"},{\"file\":3,\"title\":\"Night\",\"caption\":\"Just before the end\"}]}\n```", (1..5).map { frame(it) }) },
        "rowmixed" to { sent("Send me the views and the plan.", "Here they are, with the plan.", listOf(
            frame(1, "Bay.jpg", 640, 180, "The whole bay", "From the lighthouse, on a clear morning"),
            ChatReplyFile(2, "Trip plan.pdf", false, "ok", 1_240_000L),
            frame(3, "Tower.jpg", 180, 640),
            ChatReplyFile(4, "Garden.jpg", true, "ok"),
            frame(5, "Steps.jpg", 240, 320, "The steps"),
        )) },
    )
}

/** Two or more pictures of one message stand in one row. The desktop's and the iPhone's tests have the same rows. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PhotoRowTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    @After fun leave() = forgetTheSharedFolder()

    private fun file(n: Int, name: String, picture: Boolean = true) = ChatReplyFile(n, name, picture, "ok")
    private fun said(id: String, text: String, files: List<ChatReplyFile> = emptyList(), of: String? = "m1-aaaaa") =
        ChatMessage(id, MessageRole.bot, text, 1, files = files, message = of, withMessage = text.isEmpty())
    private fun names(m: ChatMessage) = m.files.map { listOfNotNull(it.name, it.title, it.caption).joinToString(" ") }
    private fun block(items: String) = "```moss-bot\n{\"type\":\"photos\",\"items\":[$items]}\n```"

    @Test fun twoOrMoreAreARowAndOneIsNot() {
        assertEquals(0, PhotoRows.row(said("s#1", "", listOf(file(1, "a.jpg")))).size)
        assertEquals(listOf("a.jpg", "b.jpg"), PhotoRows.row(said("s#1", "", listOf(file(1, "a.jpg"), file(2, "plan.pdf", false), file(3, "b.jpg")))).map { it.name })
        // An old conversation, from before messages had ids, shows it too; a coding session and the person's own don't.
        val two = listOf(file(1, "a.jpg"), file(2, "b.jpg"))
        assertEquals(2, PhotoRows.row(said("s#1", "Look", two, of = null)).size)
        for (role in listOf(MessageRole.agent, MessageRole.user)) assertEquals(0, PhotoRows.row(ChatMessage("s#1", role, "", 1, files = two)).size)
    }

    /** Each picture of another event is still fetched by its own, and opens out of its own place. */
    @Test fun moreThanOneEventHoldsAreOneRow() {
        val all = listOf(said("s#1", "Here they are."), said("s#2", "", listOf(file(1, "a.jpg"), file(2, "plan.pdf", false))), said("s#3", "", listOf(file(1, "b.jpg"), file(2, "list.pdf", false))), said("s#4", "", listOf(file(1, "c.jpg"))))
        val got = PhotoRows.joined(all)
        assertEquals(listOf(emptyList(), listOf("a.jpg", "b.jpg", "c.jpg", "plan.pdf"), listOf("list.pdf")), got.map(::names))
        assertEquals(listOf("s#2/file1", "s#3/file1", "s#4/file1", "s#2/file2"), got[1].files.map { ZoomedFile.place(it, got[1]) })
        assertEquals(listOf("s#2/1", "s#3/1", "s#4/1", "s#2/2"), got[1].files.map { KeptFiles.key(it, got[1]) })
        assertEquals("read once more it is the same", got.map(::names), PhotoRows.joined(got + all[3]).map(::names))
    }

    /** Twelve sent without words are two events, and the first is the message itself: still one row, each opened from its own event. */
    @Test fun twelveSentWithoutWordsAreOneRow() {
        val first = said("s#1", "", (1..10).map { file(it, "$it.jpg") }).copy(withMessage = false)
        val got = PhotoRows.joined(listOf(first, said("s#2", "", listOf(file(1, "11.jpg"), file(2, "12.jpg")))))
        assertEquals(listOf((1..12).map { "$it.jpg" }), got.map(::names))
        assertEquals((1..10).map { "s#1/$it" } + listOf("s#2/1", "s#2/2"), got[0].files.map { KeptFiles.key(it, got[0]) })
        // Taken back, it is the line that says so.
        assertEquals(listOf("s#1"), PhotoRows.joined(listOf(first.copy(takenBack = true, files = emptyList()))).map { it.id })
    }

    @Test fun aBlockGivesTheFilesSentWithItItsTitlesAndItsOwnPicturesAreOneRow() {
        val got = PhotoRows.joined(listOf(said("s#1", "Look.\n\n" + block("""{"file":2,"title":"Beach","caption":"At dusk"}""")), said("s#2", "", listOf(file(1, "plan.pdf", false), file(2, "a.jpg"), file(3, "b.jpg")))))
        assertTrue(got[0].photosBelow)
        assertEquals(listOf("a.jpg", "b.jpg Beach At dusk", "plan.pdf"), names(got[1]))

        val files = listOf(file(1, "a.jpg"), file(2, "b.jpg"), file(3, "plan.pdf", false), file(4, "c.jpg"))
        val text = block("""{"file":2,"title":"Hill"},{"file":9}""") + "\n\nAnd\n\n" + block("""{"file":1}""")
        val blocks = PhotoRows.blocks(text)
        assertEquals(listOf(listOf("b.jpg", "Hill", "ok"), listOf("", null, "missing")), PhotoRows.row(blocks, 0, files).map { listOf(it.name, it.title, it.state) })
        assertEquals(listOf("a.jpg", "c.jpg"), PhotoRows.row(blocks, 1, files).map { it.name })
        assertEquals(listOf("b.jpg", "a.jpg", "c.jpg", "plan.pdf"), PhotoRows.standing(said("s#1", text, files, of = null)).map { it.name })
    }

    @Test fun theSwipeGoesAsThePageStands() =
        assertEquals(listOf("a.jpg", "b.jpg", "film.mp4"), PhotoRows.standing(said("s#1", "", listOf(file(1, "a.jpg"), file(2, "film.mp4", false), file(3, "b.jpg")))).map { it.name })

    /** One that came without a small picture gets the library's. */
    @Test fun aPictureWithoutASmallOneGetsTheLibrarys() = runTest {
        val id = KeptFileSamples.files[3].id
        val kept = KeptFiles(FakeEngineClient(FakeEngineClient.Scenario.keptFiles), com.waifucave.moss.phone.vm.Fetches())
        kept.look(ChatReplyFile(9, "Harbour.jpg", true, "ok", file = id))
        assertEquals(setOf(id), kept.small.keys)
    }

    private fun chat(page: String) {
        val l = FakeLaunch.of(AppLaunch.Screen.conversation, scenario = FakeEngineClient.Scenario.quiet, openID = "alpha").still()
        val client = l.client().also { it.setConversation("s_alpha", photoRowPages.getValue(page)()) }
        compose.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { MossApp(client, l.launch, false) } }
        compose.waitUntil(20_000) { compose.onAllNodesWithText("moment", substring = true).fetchSemanticsNodes().isNotEmpty() || compose.onAllNodesWithTag("photo-row", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() || compose.onAllNodesWithContentDescription("Picture: Frame 1.jpg").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
    }
    private fun frame(n: Int, of: Int) = compose.onNodeWithContentDescription("Picture: Frame $n.jpg, $n of $of")
    private fun at(n: Int, of: Int) = frame(n, of).fetchSemanticsNode().let { it.positionInRoot to it.size }

    /** Side by side, without a line kept for words; dragged sideways it goes on, and neither the chat, the side panel nor a reply takes that. */
    @Test fun fiveStandInOneRowAndAreSwipedThrough() {
        chat("rowfive")
        val high = with(compose.density) { androidx.compose.ui.unit.Dp(214f).roundToPx() }
        val top = at(1, 5).first.y
        for (n in 1..5) { assertEquals(top, at(n, 5).first.y, 1f); assertEquals(high.toFloat(), at(n, 5).second.height.toFloat(), 2f) }
        frame(5, 5).assertIsNotDisplayed()
        val row = compose.onNodeWithTag("photo-row", useUnmergedTree = true)
        repeat(5) { row.performTouchInput { swipeLeft() }; compose.waitForIdle() }
        frame(5, 5).assertIsDisplayed()
        assertEquals("the chat stays", top, at(5, 5).first.y, 1f)
        compose.onNodeWithTag("reply-preview").assertDoesNotExist()
        row.performTouchInput { swipeRight(startX = centerX, endX = centerX + width / 4f) }
        compose.waitForIdle()
        compose.onNodeWithTag("bot-rail").assertIsNotDisplayed()
    }

    /** Pulled back at its start the row stays: that is no swipe for the side panel. */
    @Test fun pulledBackAtItsStartTheRowOpensNothing() {
        chat("rowfive")
        compose.onNodeWithTag("photo-row", useUnmergedTree = true).performTouchInput { swipeRight(startX = centerX, endX = centerX + width * 0.4f) }
        compose.waitForIdle()
        compose.onNodeWithTag("bot-rail").assertIsNotDisplayed()
        frame(1, 5).assertIsDisplayed()
    }

    /** A block with its own pictures, as older messages have it: a press on one under its title still gets that file. */
    @Test fun anOlderBlocksPictureIsStillFetched() = runTest {
        val s = "s_alpha"; val file = file(1, "a.jpg")
        val client = FakeEngineClient(FakeEngineClient.Scenario.quiet)
        val text = block("""{"file":1,"title":"Hill","caption":"At dusk"},{"file":2,"title":"Beach"}""")
        client.setConversation(s, listOf(ChatMessage("$s#2", MessageRole.bot, text, 1, files = listOf(file, file(2, "b.jpg")))))
        val model = com.waifucave.moss.phone.vm.ConversationModel(com.waifucave.moss.phone.vm.ConversationModel.Source.OfBot(SampleData.bots.first { it.mainSession == s }), client)
        model.load()
        val message = model.messages.last()
        val dir = java.io.File(compose.activity.cacheDir, "row-files")
        val plain = model.fetchReplyFile(message.files[0], message, dir)
        assertNotNull(plain)
        val titled = PhotoRows.row(PhotoRows.blocks(text), 0, message.files)
        assertEquals(listOf("Hill", "Beach"), titled.map { it.title })
        for (one in titled) assertNotNull(one.title, model.fetchReplyFile(one, message, dir))
        assertNull("one the message doesn't have", model.fetchReplyFile(file(3, "c.jpg"), message, dir))
    }

    /** From the screen's edge over the first picture the side panel comes, as from anywhere else. */
    @Test fun theSidePanelComesFromTheEdgeOverTheFirstPicture() {
        chat("rowfive")
        val y = at(1, 5).let { (from, size) -> from.y + size.height / 2f }
        val list = compose.onNodeWithTag("conversation-list"); val origin = list.fetchSemanticsNode().positionInRoot
        list.performTouchInput { swipe(Offset(8f - origin.x, y - origin.y), Offset(width * 0.7f, y - origin.y), 250) }
        compose.waitForIdle()
        compose.onNodeWithTag("bot-rail").assertIsDisplayed()
    }

    /** A press opens the one that was pressed, swipes go through all of them, and the last one goes back into its own place in the row. */
    @Test fun anOpenPictureGoesThroughTheRowAndBackIntoIt() {
        chat("rowfive")
        frame(1, 5).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("zoom-close").fetchSemanticsNodes().isNotEmpty() }
        for (n in 2..5) {
            compose.onNodeWithTag("zoom").performTouchInput { swipeLeft() }
            compose.waitUntil(10_000) { compose.waitForIdle(); compose.onAllNodesWithContentDescription("Picture: Frame $n.jpg").fetchSemanticsNodes().any { it.boundsInRoot.center.x in 1f..1235f } }
        }
        compose.onNodeWithTag("zoom-close").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("zoom").fetchSemanticsNodes().isEmpty() }
        frame(5, 5).assertIsDisplayed()
    }

    @Test fun twelveAreOneRow() {
        chat("rowmany")
        for (n in 1..12) frame(n, 12).assertExists()
        assertEquals(at(1, 12).first.y, at(12, 12).first.y, 1f)
        compose.onAllNodesWithTag("photo-row", useUnmergedTree = true).assertCountEquals(1)
    }

    /** Another file stands under the row by itself, one that can't be had keeps its place, and words stand where there are any. */
    @Test fun anotherFileStandsUnderTheRow() {
        chat("rowmixed")
        val bay = compose.onNodeWithContentDescription("The whole bay, 1 of 4, From the lighthouse, on a clear morning").fetchSemanticsNode()
        val tower = compose.onNodeWithContentDescription("Picture: Tower.jpg, 2 of 4").fetchSemanticsNode()
        assertEquals("the cards are of one height", bay.size.height.toFloat(), tower.size.height.toFloat(), 1f)
        for (label in listOf("Picture: Garden.jpg, 3 of 4", "The steps, 4 of 4")) compose.onNodeWithContentDescription(label).assertExists()
        val plan = compose.onNodeWithContentDescription("File: Trip plan.pdf", substring = true).fetchSemanticsNode()
        assertTrue(plan.positionInRoot.y >= bay.positionInRoot.y + bay.size.height - 1)
    }

    @Test fun oneStandsAsItDid() {
        chat("rowone")
        compose.onNodeWithContentDescription("Picture: Frame 1.jpg").assertIsDisplayed()
        compose.onNodeWithTag("photo-row", useUnmergedTree = true).assertDoesNotExist()
    }

    @Test fun anOlderMessagesBlockIsOneRowWithItsTitles() {
        chat("rowtitled")
        compose.onAllNodesWithTag("photo-row", useUnmergedTree = true).assertCountEquals(1)
        compose.onNodeWithContentDescription("The harbour, 1 of 5").assertIsDisplayed()
        compose.onNodeWithContentDescription("Night, 3 of 5, Just before the end").assertExists()
        compose.onNodeWithText("Photo unavailable").assertDoesNotExist()
    }
}
