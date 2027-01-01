package com.waifucave.moss.phone

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.client.FigureFiles
import com.waifucave.moss.phone.client.SampleCharacter
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.vm.*
import java.io.ByteArrayOutputStream
import java.util.Base64
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A page that says what a test has it say. */
private class PageDouble(val server: FigureServer, val says: FigureSays) : FigurePage {
    val told = mutableListOf<JSONObject>(); var paused = false; var closed = false
    override fun tell(message: String) { told += JSONObject(message) }
    override fun paused(on: Boolean) { paused = on }
    override fun close() { closed = true }
    fun stands(yes: Boolean = true) { says.heard("""{"type":"ready"}"""); says.heard("""{"type":"stands","stands":$yes}""") }
    fun last(type: String) = told.last { it.getString("type") == type }
}
private class WordsDouble : BotFigureModel.Words {
    val kept = mutableMapOf<String, Boolean>()
    override fun of(key: String) = kept[key]
    override fun keep(key: String, yes: Boolean) { kept[key] = yes }
}

/** A character's still picture as a record brings it, drawn here. */
internal fun samplePortrait(): String {
    val b = Bitmap.createBitmap(128, 128, Bitmap.Config.ARGB_8888); val p = Paint(Paint.ANTI_ALIAS_FLAG)
    Canvas(b).apply {
        p.color = Color.rgb(217, 138, 91); drawCircle(64f, 69f, 44f, p)
        p.color = Color.rgb(34, 34, 34); drawOval(43f, 58f, 53f, 70f, p); drawOval(75f, 58f, 85f, 70f, p); drawRect(54f, 86f, 74f, 89f, p)
    }
    return "data:image/png;base64," + Base64.getEncoder().encodeToString(ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray())
}

/** A bot's character on Android: how it comes, what is asked before, what stands where it can't, and what its web view may reach. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class BotFigureTest {
    @get:Rule val cache = TemporaryFolder()
    private val pages = mutableListOf<PageDouble>()
    private val words = WordsDouble()
    private fun client(c: SampleCharacter? = SampleCharacter(), of: String = "alpha") = FakeEngineClient(Scenario.quiet).also { it.setCharacter(c, of, null) }
    private fun FakeEngineClient.reads() = hostCalls.count { it.first == "bot.figureRead" }
    private fun TestScope.model(client: FakeEngineClient, metered: () -> Boolean = { false }, fits: Boolean = true, files: FigureFiles = FigureFiles(cache.root)) =
        BotFigureModel(SampleData.bots.first { it.id == "alpha" }, client, files, backgroundScope, metered, words, fits, StandardTestDispatcher(testScheduler), 30_000) { s, h -> PageDouble(s, h).also(pages::add) }
    private val large = SampleCharacter(files = SampleCharacter().files + Triple("body.moc3", "application/octet-stream", ByteArray(4 * 1024 * 1024) { 7 }))

    @Test fun aBotWithACharacterShowsHer() = runTest {
        val client = client(); val m = model(client)
        m.moves("working"); m.themed(true); m.open(); runCurrent()
        assertEquals(BotFigureModel.State.Begins, m.state)
        pages.single().stands()
        assertEquals(BotFigureModel.State.Stands to "Fox", m.state to m.standing)
        val start = pages.single().last("start")
        assertEquals(listOf("alpha", "/c/fox.json", "sample", "working", true), listOf(start["bot"], start["src"], start.getJSONObject("about")["format"], start["mood"], start["dark"]))
        // The phone asked for her files by their hashes and named no path.
        assertTrue(client.hostCalls.filter { it.first == "bot.figureRead" }.let { r -> r.size == 2 && r.none { "path" in it.second } && r.all { "sha256" in it.second } })
        m.moves("done")
        assertEquals("done", pages.single().last("mood")["mood"])
        // Again: everything is here.
        m.close(); assertTrue(pages.single().closed)
        m.open(); runCurrent(); pages.last().stands()
        assertEquals(2 to 2, client.reads() to pages.size)
    }

    @Test fun aBotWithoutOneAndAnOlderEnvironmentKeepTheFace() = runTest {
        for (client in listOf(client(of = "juniper"), client(null))) {
            val m = model(client); m.open(); runCurrent()
            assertEquals(BotFigureModel.State.None, m.state)
        }
        assertTrue(pages.isEmpty())
    }

    @Test fun aLargeOneIsAskedForOnceOnMobileData() = runTest {
        var mobile = true; val client = client(large); val m = model(client, { mobile })
        m.open(); runCurrent()
        val ask = m.state as BotFigureModel.State.Asks
        assertTrue(ask.name == "Fox" && ask.size > 4 * 1024 * 1024)
        assertEquals(0, client.reads())
        m.decide(false)
        assertEquals(BotFigureModel.State.Rests, m.state)
        // The next opening of the chat doesn't ask again, and brings nothing.
        m.close(); m.open(); runCurrent()
        assertEquals(BotFigureModel.State.Rests to 0, m.state to client.reads())
        // On Wi-Fi she comes by herself.
        mobile = false; m.open(); runCurrent(); pages.single().stands()
        assertEquals(BotFigureModel.State.Stands, m.state)
        assertTrue(client.reads() > 8)
    }

    @Test fun aYesOnMobileDataBringsHerAndASmallOneIsNotAskedFor() = runTest {
        val m = model(client(large), { true }); m.open(); runCurrent(); m.decide(true); runCurrent()
        assertEquals(BotFigureModel.State.Begins, m.state)
        val small = model(client(), { true }); small.open(); runCurrent()
        assertEquals(BotFigureModel.State.Begins, small.state)
    }

    @Test fun whereShesNotDrawnTheFaceStays() = runTest {
        // The page says it can't; it says nothing for a while; its program ends.
        for (way in 0..2) {
            val m = model(client()); m.open(); runCurrent()
            when (way) { 0 -> pages.last().stands(false); 1 -> { advanceTimeBy(30_001); runCurrent() }; else -> { pages.last().stands(); pages.last().says.gone() } }
            assertEquals("way $way", BotFigureModel.State.Failed, m.state)
            assertTrue(m.page == null && pages.last().closed)
        }
    }

    @Test fun aSmallPhoneShowsHerPictureAlone() = runTest {
        val client = client(); val m = model(client, fits = false); m.open(); runCurrent()
        assertEquals(BotFigureModel.State.Rests, m.state)
        assertTrue(client.hostCalls.isEmpty() && pages.isEmpty())
    }

    @Test fun nothingMovesOutOfSightAndNothingComesWhilePowerIsSaved() = runTest {
        val client = client(); val m = model(client)
        m.rests(BotFigureModel.Rest(saves = true)); m.open(); runCurrent()
        assertEquals(BotFigureModel.State.Rests, m.state)
        assertTrue(client.hostCalls.isEmpty())
        // Power isn't saved any more: she comes.
        m.rests(BotFigureModel.Rest()); runCurrent(); val page = pages.single(); page.stands()
        assertFalse(m.paused)
        for (rest in listOf(BotFigureModel.Rest(hidden = true), BotFigureModel.Rest(still = true))) {
            m.rests(rest)
            assertTrue(m.paused && page.paused == rest.hidden && page.last("paused").getBoolean("paused") && m.state == BotFigureModel.State.Stands)
            m.rests(BotFigureModel.Rest())
            assertFalse(m.paused || page.paused || page.last("paused").getBoolean("paused"))
        }
        // With less motion asked for her page goes on: she stands still in it, and looks as her bot does.
        m.rests(BotFigureModel.Rest(calm = true))
        assertTrue(!m.paused && page.last("calm").getBoolean("calm") && m.state == BotFigureModel.State.Stands)
        m.rests(BotFigureModel.Rest()); assertFalse(page.last("calm").getBoolean("calm"))
        // The chat is scrolled where the frames don't keep up: she holds her pose, and goes on after, unless something else stops her.
        fun held(picture: String) = page.says.heard(JSONObject().put("type", "held").put("picture", picture).toString())
        held("data:image/webp;base64,AAAA"); assertNull("nobody asked for it", m.held)
        m.holds(true); assertTrue(page.last("hold").getBoolean("on") && !m.paused)
        for (none in listOf("https://example.com/a.png", "data:image/png;base64," + "A".repeat(70_000))) { held(none); assertNull(m.held) }
        held("data:image/webp;base64,AAAA"); assertEquals("data:image/webp;base64,AAAA", m.held)
        m.holds(false); assertTrue(!page.last("hold").getBoolean("on") && m.held == null)
        // A page comes over the chat while she is held: each says its own, and she goes on only once neither keeps her.
        m.holds(true); m.rests(BotFigureModel.Rest(hidden = true)); m.holds(false)
        assertTrue("she goes on under the page", m.paused && page.paused && !page.last("hold").getBoolean("on"))
        m.rests(BotFigureModel.Rest()); assertTrue("she doesn't go on", !m.paused && !page.paused && m.held == null)
        // And when it is saved again, her page goes: her picture stands.
        m.rests(BotFigureModel.Rest(saves = true))
        assertTrue(m.state == BotFigureModel.State.Rests && page.closed)
    }

    @Test fun whetherShesHeldWhileTheChatIsScrolledIsForTheFramesToSay() {
        val every = 1_000_000_000L / 60
        fun phone(vararg gaps: Double, times: Int = 60): Boolean { val f = ScrollFrames(); var at = 1L; f.begins(); repeat(times) { f.frame(at, every); at += (gaps[it % gaps.size] * every).toLong() }; return f.slow }
        assertFalse("each frame in its time", phone(1.0))
        assertFalse("one late now and then", phone(1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 3.0))
        assertTrue("every second one late", phone(1.0, 2.0))
        assertTrue("an emulator without a graphics chip", phone(4.0))
        assertFalse("too few to say", phone(4.0, times = 4))
        assertTrue("the fourth late one says it", phone(4.0, times = 5))
        // The time between two scrolls is no late frame.
        val f = ScrollFrames(); var at = 1L
        repeat(20) { f.begins(); repeat(4) { f.frame(at, every); at += every }; at += 60 * every }
        assertFalse(f.slow)
    }

    @Test fun whereNothingMovesShesDrawnOnceFirst() = runTest {
        val m = model(client()); m.rests(BotFigureModel.Rest(still = true)); m.open(); runCurrent(); val page = pages.single()
        page.stands()
        assertFalse("its page was stopped where a person sees it", page.paused)
        assertTrue(page.last("start").getBoolean("paused") && m.state == BotFigureModel.State.Stands)
    }

    @Test fun theRowInThePanelShowsTheSameDrawing() = runTest {
        val m = model(client()); m.open(); runCurrent(); val page = pages.single(); page.stands()
        fun copy(what: String = "data:image/webp;base64,AAAA") = page.says.heard(JSONObject().put("type", "small").put("picture", what).put("took", 1.5).toString())
        var cost: Pair<Double, Int>? = null; m.costs = { ms, size -> cost = ms to size }
        // No row shows her: no copy is asked for, and none is taken.
        assertTrue(page.told.none { it["type"] == "small" })
        copy(); assertNull(m.small)
        m.row(true); m.row(true)
        assertEquals(1, page.told.count { it["type"] == "small" })
        assertTrue(page.last("small").getBoolean("on"))
        for (none in listOf("https://example.com/a.png", "data:image/png;base64," + "A".repeat(70_000))) { copy(none); assertNull(m.small) }
        repeat(30) { copy() }
        assertEquals("data:image/webp;base64,AAAA" to (1.5 to 27), m.small to cost)
        // Nothing is to move: the still picture stands there.
        m.rests(BotFigureModel.Rest(still = true)); assertNull(m.small); copy(); assertNull(m.small)
        m.rests(BotFigureModel.Rest()); copy(); assertNotNull(m.small)
        m.rests(BotFigureModel.Rest(calm = true)); assertNull(m.small); copy(); assertNull(m.small)
        m.rests(BotFigureModel.Rest()); copy(); assertNotNull(m.small)
        m.row(false); assertTrue(page.last("small").getBoolean("on"))
        m.row(false); assertFalse(page.last("small").getBoolean("on"))
        m.close(); assertNull(m.small)
    }

    @Test fun herMouthFollowsWhatThePhonePlays() = runTest {
        val m = model(client()); m.open(); runCurrent(); val page = pages.single(); page.stands()
        val pcm = ByteArray(4800).also { b -> for (i in 0 until 2400) { val v = (12_000 * kotlin.math.sin(i / 5.0)).toInt(); b[i * 2] = v.toByte(); b[i * 2 + 1] = (v shr 8).toByte() } }
        val levels = VoiceLevels.measure(pcm, 24_000, 0.5, now = 1_000_000)
        assertTrue("$levels", levels.size == 4 && levels[0].t == 1_000_500L && levels[1].t > levels[0].t && levels.all { it.rms in 0.2..0.3 && it.centroid in 500.0..1_000.0 })
        VoiceLevels.say("s_juniper", levels)
        assertTrue(page.told.none { it["type"] == "speech" })
        VoiceLevels.say("s_alpha", levels)
        assertEquals(4, page.last("speech").getJSONArray("frames").length())
        val told = page.told.size
        m.close()
        VoiceLevels.say("s_alpha", levels)
        assertEquals("a closed one still hears", told, page.told.size)
    }

    @Test fun aFileWithOtherBytesIsNeverKept() = runTest {
        val files = FigureFiles(cache.root); val bytes = "hers".toByteArray(); val sha = SampleCharacter.hash(bytes); val file = BotFigure.File("a.json", sha, 4, "application/json")
        for (wrong in listOf("HERS", "her", "hers and more")) {
            assertTrue(runCatching { files.fetch(file, {}) { FigurePiece(wrong.toByteArray(), null) } }.isFailure)
            assertNull(files.at(sha))
        }
        files.fetch(file, {}) { from -> FigurePiece(bytes.copyOfRange(from.toInt(), from.toInt() + 2), if (from == 0L) 2 else null) }
        assertArrayEquals(bytes, files.at(sha)!!.readBytes())
        assertNull(files.at("../$sha"))
        // One changed on the phone since is not used.
        cache.root.listFiles()!!.single().writeText("HERS")
        assertNull(FigureFiles(cache.root).at(sha))
    }

    @Test fun anAnswerThatIsNoCharacterIsRefused() {
        val sha = "a".repeat(64); val good = """{"path":"a.json","sha256":"$sha","size":3,"media":"application/json"}"""
        fun read(file: String, main: String = "a.json", page: String = """{"sha256":"${"b".repeat(64)}","size":10}""") =
            BotFigure.of("alpha").answer("""{"figure":{"name":"Fox","page":$page,"files":[$file],"main":"$main","about":{"format":"x"}}}""") { it }
        assertEquals(1, read(good)!!.files.size)
        assertNull(BotFigure.of("alpha").answer("{}") { it })
        for (bad in listOf(good.replace("application/json", "text/html"), good.replace(sha, "../../a"), good.replace(":3,", ":999999999999,"))) assertTrue(bad, runCatching { read(bad) }.isFailure)
        assertTrue(runCatching { read(good, main = "b.json") }.isFailure && runCatching { read(good, page = """{"sha256":"x","size":10}""") }.isFailure)
    }

    @Test fun herWebViewReachesHerFilesAndNothingElse() = runTest {
        val files = FigureFiles(cache.root); val bytes = "{}".toByteArray(); val sha = SampleCharacter.hash(bytes)
        files.fetch(BotFigure.File("x", sha, 2, "application/json"), {}) { FigurePiece(bytes, null) }
        val s = FigureServer(BotFigure("Fox", BotFigure.File("page.js", "b".repeat(64), 1, "text/javascript"), listOf(BotFigure.File("a b/c.json", sha, 2, "application/json")), "a b/c.json", "{}"), files)
        assertEquals("/c/a%20b/c.json", s.address("a b/c.json"))
        assertEquals("application/json", (s.answer("/c/a b/c.json") as FigureServer.Answer.Of).media)
        for (other in listOf("/c/../c.json", "/c/other.json", "/etc/hosts", "/c/", "")) assertNull(other, s.answer(other))
        assertTrue(s.policy.startsWith("default-src 'none'; script-src 'nonce-") && "'unsafe-eval'" !in s.policy && "unsafe-inline" !in s.policy.replace("style-src 'unsafe-inline'", ""))
        assertEquals(setOf("https://${s.host}"), Regex("https://[^ ;]+").findAll(s.policy).map { it.value }.toSet())
    }

    @Test fun onlyASmallPictureInTheTextItselfIsAPortrait() {
        assertNotNull(BotPortraits.picture(samplePortrait()))
        for (none in listOf(null, "https://example.com/a.png", "data:text/html;base64,PGI+", "data:image/png;base64,AAAA", "data:image/png;base64," + "A".repeat(70_000))) assertNull(BotPortraits.picture(none))
    }
}

/** In the whole app: she stands at the top of the chat, and her picture in the side panel. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class BotFigureInTheAppTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val pages = mutableListOf<PageDouble>()
    private lateinit var client: FakeEngineClient
    private fun open(c: SampleCharacter?, portrait: String? = null, metered: Boolean = false) {
        val l = FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet).still(); client = l.client().also { it.setCharacter(c, "alpha", portrait) }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalFigureMetered provides { metered }, LocalFigurePages provides { { s, h -> PageDouble(s, h).also(pages::add) } }) { MossApp(client, l.launch, false) }
        }
        compose.waitUntil(20_000) { count("bot-top-title") > 0 }
    }
    private fun count(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().size
    /** Her page was made. (The screen is read at each look: that is what lets the app's own work go on here, and her files come by it.) */
    private fun begun() = count("bot-top-title") > 0 && pages.isNotEmpty()

    @Test fun sheTakesTheFacesPlaceOnceSheStands() {
        open(SampleCharacter())
        compose.waitUntil(20_000) { begun() }
        assertEquals(1, count("bot-top-face"))
        compose.runOnUiThread { pages.last().stands() }
        compose.waitUntil(10_000) { compose.onAllNodes(hasStateDescription("Fox")).fetchSemanticsNodes().isNotEmpty() }
        assertEquals(1 to 0, count("bot-character") to count("bot-top-face"))
        // She can't be drawn any more: the bot's face is there again.
        compose.runOnUiThread { pages.last().says.gone() }
        compose.waitUntil(10_000) { count("bot-top-face") == 1 }
        assertEquals(0, count("bot-character"))
    }
    @Test fun oneThatIsRemovedWhileItsChatIsOpenGoes() {
        open(SampleCharacter())
        compose.waitUntil(20_000) { begun() }
        compose.runOnUiThread { pages.last().stands() }
        compose.waitUntil(10_000) { count("bot-character") == 1 }
        client.setCharacter(SampleCharacter(), "juniper", null)
        compose.waitUntil(20_000) { count("bot-character") == 0 && count("bot-top-face") == 1 }
        assertTrue(pages.last().closed)
    }
    /** She stands at the top while the card of the computer her bot uses stands at the foot. */
    private fun sheAndTheCard() {
        val l = FakeLaunch.of(Screen.conversation, scenario = Scenario.computer, openID = "ember").still(); client = l.client().also { it.setCharacter(SampleCharacter(), "ember", null) }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalFigureMetered provides { false }, LocalFigurePages provides { { s, h -> PageDouble(s, h).also(pages::add) } }) { MossApp(client, l.launch, false) }
        }
        compose.waitUntil(20_000) { begun() && count("computer-card") == 1 }
        compose.runOnUiThread { pages.last().stands() }
        compose.waitUntil(10_000) { count("bot-character") == 1 }
        compose.waitForIdle()
        val top = compose.onNodeWithTag("bot-top-title").fetchSemanticsNode().boundsInRoot; val card = compose.onNodeWithTag("computer-card").fetchSemanticsNode().boundsInRoot; val screen = compose.onAllNodes(isRoot())[0].fetchSemanticsNode().boundsInRoot
        assertTrue("the card $card lies under the bot's name $top", card.top >= top.bottom && card.bottom <= screen.bottom && !card.isEmpty)
    }
    @Test fun sheAndTheComputersCardShareTheChat() = sheAndTheCard()
    @Test @Config(qualifiers = "w320dp-h568dp-xhdpi") fun andOnASmallPhone() = sheAndTheCard()

    /** A page over the whole chat stops her, as it does a bot's own face; one that leaves her in sight doesn't. */
    @Test fun aPageThatLiesOverHerStopsHer() {
        compose.mainClock.autoAdvance = false
        client = FakeEngineClient(Scenario.quiet).also { it.setCharacter(SampleCharacter(), "alpha", null) }
        val m = BotFigureModel(SampleData.bots.first { it.id == "alpha" }, client, FigureFiles(java.io.File(compose.activity.cacheDir, "covered")), kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main.immediate), { false }, WordsDouble(), true) { s, h -> PageDouble(s, h).also(pages::add) }
        compose.setContent { BotHead(m.bot, FaceMood.idle, 64.dp, m, Modifier) }
        compose.runOnUiThread { m.open() }
        compose.waitUntil(20_000) { compose.onAllNodes(isRoot()).fetchSemanticsNodes().isNotEmpty() && pages.isNotEmpty() }
        compose.runOnUiThread { pages.last().stands() }
        // (What a change brings is told on the app's main loop, which a test lets run. That loop is one for all tests, and one before this can have left it with a word
        // that is never told: so it is told here, as Compose's own rule does before it looks.)
        fun after(what: () -> Unit): Boolean { compose.runOnUiThread(what); repeat(6) { androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications(); compose.mainClock.advanceTimeBy(100); org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle() }; return m.paused }
        val page = android.view.View(compose.activity)
        assertFalse("seen", after {})
        assertFalse("a sheet at the foot leaves her in sight", after { FaceCover.lies(page, Rect(0f, 900f, 5_000f, 9_000f)) })
        assertTrue("under a page over all of it", after { FaceCover.lies(page, Rect(0f, 0f, 5_000f, 9_000f)) })
        assertFalse("seen again", after { FaceCover.gone(page) })
        compose.runOnUiThread { m.close() }
    }

    /** With frames that fall behind she holds within the first scroll, and from then on in every chat from the first moment; where they keep up she never does. */
    @Test fun framesThatFallBehindHaveHerHoldWithinTheFirstScroll() {
        compose.mainClock.autoAdvance = false
        client = FakeEngineClient(Scenario.quiet).also { it.setCharacter(SampleCharacter(), "alpha", null) }
        fun character(of: String) = BotFigureModel(SampleData.bots.first { it.id == "alpha" }, client, FigureFiles(java.io.File(compose.activity.cacheDir, of)), kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main.immediate), { false }, WordsDouble(), true) { s, h -> PageDouble(s, h).also(pages::add) }
        val list = androidx.compose.foundation.lazy.LazyListState()
        var apart = 16L; var at = 1L; var asked = 0
        val app = ScrollFrames(); val quick = ScrollFrames()
        val first = character("first"); val second = character("second"); val third = character("third")
        var shown by mutableStateOf(first to app); var scrolled by mutableStateOf(false)
        compose.setContent {
            androidx.compose.foundation.lazy.LazyColumn(state = list) { items(60) { androidx.compose.material3.Text("Line $it") } }
            androidx.compose.runtime.LaunchedEffect(scrolled) { if (scrolled) list.scroll { kotlinx.coroutines.awaitCancellation() } }
            HoldsWhileScrolled(shown.first, list, shown.second) { kotlinx.coroutines.delay(apart); asked++; at += apart * 1_000_000; at }
        }
        fun goes(ms: Long, what: () -> Unit = {}) { compose.runOnUiThread(what); repeat((ms / 100).toInt()) { androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications(); compose.mainClock.advanceTimeBy(100); org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle() } }
        fun stands(m: BotFigureModel, f: ScrollFrames): PageDouble { val before = pages.size; compose.runOnUiThread { shown = m to f; m.open() }; compose.waitUntil(20_000) { goes(100); pages.size > before }; goes(200) { pages.last().stands() }; return pages.last() }
        fun PageDouble.holds() = told.lastOrNull { it["type"] == "hold" }?.getBoolean("on") == true

        val a = stands(first, app)
        apart = 48; goes(1_000) { scrolled = true }
        assertTrue("the frames fall behind, and she doesn't hold within the first scroll", a.holds() && app.slow)
        goes(400) { scrolled = false }
        assertFalse("she goes on once it has come to rest", a.holds())
        // Another chat, though the frames would keep up now: from the first moment, without a look at them.
        val b = stands(second, app); apart = 16; asked = 0
        goes(400) { scrolled = true }
        assertEquals("another chat looks at the frames anew", 0, asked)
        assertTrue("another chat doesn't have her hold", b.holds())
        goes(400) { scrolled = false }
        // The app started anew, and its frames keep up.
        val c = stands(third, quick)
        goes(3_000) { scrolled = true }
        assertTrue("she holds though the frames keep up", asked > 100 && !c.holds() && !quick.slow)
        compose.runOnUiThread { scrolled = false; listOf(first, second, third).forEach(BotFigureModel::close) }
    }

    @Test fun aBotWithoutOneKeepsItsFace() { open(null); compose.waitForIdle(); assertEquals(1 to 0, count("bot-top-face") to count("bot-character")) }
    @Test fun mobileDataIsAskedOnTheScreen() {
        open(SampleCharacter(files = SampleCharacter().files + Triple("body.moc3", "application/octet-stream", ByteArray(4 * 1024 * 1024) { 7 })), metered = true)
        compose.waitUntil(20_000) { compose.onAllNodes(hasText("Get it on mobile data?")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText("Not now")).performClick()
        compose.waitUntil(10_000) { compose.onAllNodes(hasText("Get it on mobile data?")).fetchSemanticsNodes().isEmpty() }
        assertTrue(pages.isEmpty())
    }
}

/** The chat's top and the side panel of a bot with a character: `character-<place>-<letters>-<look>.png`. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
open class BotFigurePictures(private val place: String, private val dark: Boolean, private val largest: Boolean) {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @OptIn(ExperimentalRoborazziApi::class)
    @Test fun picture() {
        compose.runOnUiThread { compose.activity.actionBar?.hide() }
        // (Where the bot uses a computer its card stands at the foot.)
        val card = place.startsWith("card"); val bot = if (card) "ember" else "alpha"
        val launch = FakeLaunch.of(Screen.conversation, scenario = if (card) Scenario.computer else Scenario.quiet, openID = bot).still(); val client = launch.client().also { it.setCharacter(null, bot, samplePortrait()) }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity) { Themed(dark, if (largest) 2f else 1f) { MossApp(client, launch.launch, dark) } }
        }
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("bot-portrait", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        if (card) compose.waitUntil(15_000) { compose.onAllNodesWithTag("computer-card-picture", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        if (place == "panel") {
            compose.onNode(androidx.compose.ui.test.hasContentDescription("Open the side panel")).performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-portrait", useUnmergedTree = true).fetchSemanticsNodes().size > 1 }
        }
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/character-$place-${if (largest) "largest" else "normal"}-${if (dark) "dark" else "light"}.png")
    }
    companion object {
        @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{0} dark={1} largest={2}")
        fun all() = listOf("chat", "panel", "card").flatMap { p -> listOf(false, true).flatMap { d -> listOf(false, true).map { l -> arrayOf<Any>(p, d, l) } } }
    }
}

/** The same on a small phone. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w320dp-h568dp-xhdpi")
class BotFigureSmallPictures(place: String, dark: Boolean, largest: Boolean) : BotFigurePictures(place, dark, largest) {
    companion object {
        @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{0} dark={1} largest={2}")
        fun all() = listOf(false, true).flatMap { d -> listOf(false, true).map { l -> arrayOf<Any>("card-small", d, l) } }
    }
}
