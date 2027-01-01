package com.waifucave.moss.android

import android.provider.DocumentsContract
import android.util.Log
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.semantics.SemanticsActions
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.engine.Engines
import com.waifucave.moss.phone.engine.CoreEngineClient
import com.waifucave.moss.phone.engine.LocalInvitations
import com.waifucave.moss.phone.files.MossFolder
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.*
import com.waifucave.moss.phone.screen.goesOnWhile
import com.waifucave.moss.phonecore.RelayChoice
import java.io.File
import java.net.Socket
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith


/**
 * The runner's engine, reached from the emulator at 10.0.2.2 (`apps/android/engine/e2e/engine.ts`'s control port), over a
 * plain socket: the app's network rules refuse cleartext HTTP, and the control port is loopback on the runner only.
 */
object Runner {
    fun text(path: String): String = Socket("10.0.2.2", 8790).use { s ->
        s.soTimeout = 180_000
        s.getOutputStream().write("GET $path HTTP/1.1\r\nHost: 10.0.2.2\r\nConnection: close\r\n\r\n".toByteArray())
        val raw = s.getInputStream().readBytes().decodeToString()
        val status = raw.substringBefore("\r\n").split(" ").getOrNull(1)?.toIntOrNull() ?: 0
        val body = raw.substringAfter("\r\n\r\n", "")
        check(status in 200..299) { "$path answered $status: $body" }
        body
    }
    fun json(path: String): JSONObject = JSONObject(text(path))
}

/** A 1x1 PNG, for the picture a message carries. */
const val PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

/** What another app puts in the extras: never on the real build's screen. */
const val INJECTED = "INJECTED BY ANOTHER APP"

/** The call timeout this test's client uses, and how late the runner's engine answers a call it has already done. */
const val CALL_TIMEOUT_MS = 8_000L
const val LATE_MS = 14_000L

/** Polls until `cond` holds, or fails naming what it waited for. */
suspend fun eventually(what: String, ms: Long = 60_000, cond: suspend () -> Boolean) {
    val end = System.currentTimeMillis() + ms
    while (!cond()) {
        if (System.currentTimeMillis() > end) throw AssertionError("timed out: $what")
        delay(500)
    }
}

/**
 * MOSS on the real engine client, in an emulator, against a real engine on the runner (temp home, scripted "provider"):
 * pairs, lists the bots, opens a conversation and sends, sees the reply, sees a card the engine raises and answers it from
 * the card the screen's model holds, shows it all in the app's own screen, survives the engine restarting, and unpairs.
 */
@RunWith(AndroidJUnit4::class)
class MossEndToEndTest {
    // (The v2 rule: what a background task ends waits for the test's clock, which runs on the main thread. The older rule went on
    //  at once on that task's own thread, and now and then a frame was applied there: "addObserver must be called on the main thread".
    //  A new test class on an emulator takes the v2 rule too, and waits for the engine with goesOnWhile.)
    @get:Rule val compose = createEmptyComposeRule()
    private val TAG = "MossE2E"

    /** A chat on the real engine: a folder given and taken back, a message written anew beside what was said, and the chat moved to another
     *  environment, where it goes on. */
    private suspend fun chatGoesFurther(client: CoreEngineClient) {
        suspend fun row(id: String) = runCatching { client.sessions().firstOrNull { it.id == id } }.getOrNull()
        suspend fun said(id: String) = runCatching { client.history(id, null, 60).messages }.getOrDefault(emptyList()).filter { it.role == MessageRole.user || it.role == MessageRole.agent }
        suspend fun say(text: String, id: String) {
            val answers = said(id).count { it.role == MessageRole.agent }
            client.send(id, text, java.util.UUID.randomUUID().toString())
            eventually("an answer to $text") { said(id).count { it.role == MessageRole.agent } > answers && row(id)?.status == SessionStatus.idle }
        }
        val id = client.startSession(StartRequest("moss-code", "Studio", "", chat = true))
        eventually("the chat in the list") { row(id)?.chat == true }
        say("First question", id)

        val folder = "home/Studio/project1"
        client.act(id, BoxAct.Folder(folder, true))
        assertEquals(listOf(folder), client.messageBox(id).folders)
        client.act(id, BoxAct.Folder(folder, false))
        assertEquals(emptyList<String>(), client.messageBox(id).folders)
        assertTrue("there is no such folder", runCatching { client.act(id, BoxAct.Folder("home/Studio/nowhere", true)) }.exceptionOrNull() is EnvironmentRefused)
        Log.i(TAG, "a folder was given and taken back, and one that isn't there refused")

        say("Second question", id)
        val second = said(id).last { it.role == MessageRole.user }
        assertEquals("Second question", second.text)
        val at = EarlierShown.seqOfMessage(second.id)!!
        val version = client.act(id, BoxAct.Anew(at))!!
        eventually("the version in the list") { row(version)?.version?.from == id }
        assertTrue("what both have ends before the message", row(version)!!.version!!.at <= at)
        val before = said(version).map { it.text }
        assertEquals("First question", before.first())
        assertFalse("it has the conversation up to that message", "Second question" in before)
        say("Second question, said better", version)
        val first = said(id).map { it.text }
        assertTrue("the chat it was written anew from stays as it was", "Second question" in first && "Second question, said better" !in first)
        Log.i(TAG, "a message was written anew in a version of its own")

        // A new session goes on from the first answer: it ends with it. What the agent can do is that environment's to say.
        assertEquals(BranchesFrom.answer, client.backends("Studio").first { it.id == "moss-code" }.branches)
        val answer = said(id).first { it.role == MessageRole.agent }
        val branch = client.act(id, BoxAct.Branch(EarlierShown.seqOfMessage(answer.id), BranchPlace.folder))!!
        eventually("the new session in the list") { row(branch)?.branchOf == id }
        assertEquals(listOf("First question", answer.text), said(branch).map { it.text })
        say("On from there", branch)
        Log.i(TAG, "a new session went on from an earlier answer")

        Runner.text("/laptop")
        eventually("Laptop among the environments") { client.codeDirectory().environments.any { it.name == "Laptop" && it.state == "online" } }
        eventually("Laptop's agents") { runCatching { client.backends("Laptop") }.getOrDefault(emptyList()).any { it.id == "moss-code" } }
        connectorThere(client)
        val there = client.startSession(StartRequest("moss-code", "Laptop", "", chat = true))
        eventually("a chat begun on Laptop") { row(there)?.computer == "Laptop" }

        client.move(version, MoveAct.Begin("Laptop", false))
        eventually("ready to move", 90_000) { client.moveStand(version)?.state == MoveStand.State.ready }
        client.move(version, MoveAct.Go(emptyList()))
        eventually("moved", 120_000) { client.moveStand(version)?.state == MoveStand.State.done }
        eventually("the chat on Laptop") { row(version)?.computer == "Laptop" }
        val moved = said(version).map { it.text }
        assertTrue("$moved", "First question" in moved && "Second question, said better" in moved)
        say("And on Laptop", version)
        val onLaptop = client.act(version, BoxAct.Branch(null, BranchPlace.folder))!!
        eventually("the new session, made on Laptop") { row(onLaptop)?.computer == "Laptop" }
        // Put away: MOSS Code's test looks at the same engine's list next, and what stands above its session would push it out of sight.
        for (made in listOf(branch, onLaptop)) client.organizeSession(made, SessionEdit.Archived(true))
        eventually("both put away") { row(branch)?.archived == true && row(onLaptop)?.archived == true }
        Log.i(TAG, "the chat went to Laptop with what was said, and goes on there")
    }

    /** A connector of Laptop, set up from a phone that is linked to Studio: its steps, a made-up key kept there, never given back, and taken away. */
    private suspend fun connectorThere(client: com.waifucave.moss.phone.client.EngineClient) {
        val id = "plugin:moss/render.key"
        suspend fun key(on: String) = client.settingsList(null).firstOrNull { it.computer == on }?.entries?.firstOrNull { it.id == id }
        eventually("Render and its field on Laptop") {
            runCatching { client.host(com.waifucave.moss.phone.model.HostCalls.plugins("Laptop")) }.getOrDefault(emptyList()).any { it.setUp?.connector == "render" && !it.enabled } && key("Laptop") != null
        }
        val on = com.waifucave.moss.phone.model.HostCalls.setPlugin("moss/render", true, "Laptop")
        val refused = runCatching { client.host(on) }.exceptionOrNull()
        assertTrue("its field comes first: $refused", refused is com.waifucave.moss.phone.model.SettingsRefused && "first" in refused.message.orEmpty())
        val madeUp = "made-up-" + java.util.UUID.randomUUID()
        val kept = client.saveSettingKey("Laptop", id, madeUp)
        assertEquals(true to null, kept.set to kept.value)
        assertFalse("never given back", madeUp in client.settingsList(null).toString())
        assertEquals(false, client.saveSettingKey("Laptop", id, null).set)
        assertTrue("no environment of that name", runCatching { client.host(com.waifucave.moss.phone.model.HostCalls.plugins("Attic")) }.isFailure)
        Log.i(TAG, "a made-up key was kept on Laptop and removed, by way of Studio")
    }

    /** MOSS Code comes in by MOSS's word, and again when it is set up anew: the phone stays one. */
    private suspend fun otherAppComesIn(ctx: android.content.Context, client: CoreEngineClient) {
        // The two clients use private Keystore aliases and only the enrollment store in common.
        val invitations = LocalInvitations(ctx)
        fun sibling(alias: String) = CoreEngineClient(
            ctx, PhoneApp.code, CoreEngineClient.Config("Phone", RelayChoice.Disabled, alias, "MOSS Code test"), invitations,
        )
        val beforeJoin = Runner.text("/phones")
        val other = sibling("code-companion-test")
        other.unpair()
        val joined = PairingModel(other, PhoneApp.code).restore()
        assertTrue("the sibling joined without another code or approval", joined != null)
        eventually("both apps connected") { other.connectionState() == ConnectionState.Connected && runCatching { other.sessions() }.isSuccess }
        assertEquals(beforeJoin, Runner.text("/phones"))
        // MOSS Code set up anew on this phone, with nothing left of its pairing: it comes in again by MOSS's word, in the earlier one's place, and the phone
        // stays one.
        eventually("MOSS left a new introduction") { invitations.environments().isNotEmpty() }
        // (One store stands for both apps' here, so the earlier copy takes along, as it goes, what only MOSS may take back: it is put there again.)
        val left = invitations.environments().associateWith { requireNotNull(invitations.storage(it).load("phone-app-grant-v1")) }
        other.unpair()
        left.forEach { (id, grant) -> invitations.storage(id).save("phone-app-grant-v1", grant) }
        val anew = sibling("code-anew-test")
        anew.unpair()
        eventually("the other app in again without another code or approval") { PairingModel(anew, PhoneApp.code).restore() != null }
        eventually("it is connected") { anew.connectionState() == ConnectionState.Connected && runCatching { anew.sessions() }.isSuccess }
        assertEquals(beforeJoin, Runner.text("/phones"))
        assertTrue("MOSS's own pairing stays as it was", client.connectionState() == ConnectionState.Connected && runCatching { client.sessions() }.isSuccess)
        anew.unpair()
    }

    /** The MOSS folder of this very app: empty after a start, shown to the phone's Files app as one place; the engine puts a file in it and reads
     *  one the person put there. */
    private fun mossFolder(ctx: android.content.Context) {
        val root = MossFolder.root(ctx)
        assertEquals("nothing of the app's own is kept in the folder the person sees", emptyList<String>(), root.list()!!.toList())
        ctx.contentResolver.query(DocumentsContract.buildRootsUri(MossFolder.authority(ctx)), null, null, null, null)!!.use { c ->
            assertEquals(1, c.count)
            c.moveToFirst()
            assertEquals("MOSS", c.getString(c.getColumnIndexOrThrow(DocumentsContract.Root.COLUMN_TITLE)))
        }
        Runner.text("/folder/write?path=Trip/plan.txt&text=Day-one")
        assertEquals("Day-one", File(root, "Trip/plan.txt").readText())
        File(root, "Shopping.txt").writeText("Milk")
        assertEquals("Milk", Runner.json("/folder/read?path=Shopping.txt").getString("text"))
        assertEquals("""{"names":["Shopping.txt","Trip"]}""", Runner.text("/folder/names"))
        assertEquals(MossFolder.Holds(2, 11), MossFolder.holds(root))
        root.listFiles()!!.forEach { it.deleteRecursively() }
        Log.i(TAG, "the MOSS folder: empty after a start; a file came, and one of the person's was read")
    }

    @Test
    fun pairsTalksAnswersSurvivesARestartAndUnpairs(): Unit = runBlocking {
        // (The long chat, in a run of its own, reads the chat back some twenty times.)
        withTimeout(if (InstrumentationRegistry.getArguments().getString("longChat") == "true") 1_800_000 else 900_000) {
            val ctx = InstrumentationRegistry.getInstrumentation().targetContext
            // With a bot listed, MOSS asks for the notification permission once (Android 13+, for keeping bots current); the test
            // grants it up front so no system dialog stands over the screen it drives (as MOSS Code's test does).
            runCatching { InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(ctx.packageName, "android.permission.POST_NOTIFICATIONS") }
            val client = Engines.client(ctx, PhoneApp.moss, RelayChoice.Disabled, callTimeoutMs = CALL_TIMEOUT_MS)
            client.unpair()
            // The code's link, as the phone's own Camera opens it: the phone asks nothing. Not confirmed there nothing is paired, and
            // stopped on the phone it is over on both sides: the card there is withdrawn.
            val phonesBefore = Runner.text("/phones")
            val linked = PairingModel(client, PhoneApp.moss)
            linked.opened("https://moss.waifucave.com/pair/moss#" + Runner.json("/pair?hold=1").getString("qr"))
            assertEquals("Studio", (linked.step as? PairingModel.Step.Confirming)?.proposal?.computer)
            val asking = launch { linked.confirm() }
            // Its part is sent before anything is looked at (this test's one thread is given to it).
            delay(1_000)
            eventually("the environment asks its person") { Runner.json("/adds").getInt("waiting") == 1 }
            assertTrue("waits: ${linked.step}", linked.step is PairingModel.Step.Confirming)
            // Submitting the same proposal twice while the first answer waits is refused.
            val alreadySent = (linked.step as PairingModel.Step.Confirming).proposal
            val duplicateAnswer = runCatching { client.confirmPairing(alreadySent) }.exceptionOrNull()
            assertTrue(duplicateAnswer is PairingException && duplicateAnswer.error == PairingError.expired)
            assertEquals(1, Runner.json("/adds").getInt("waiting"))
            linked.cancel()
            asking.join()
            assertEquals(PairingModel.Step.Scanning, linked.step)
            eventually("its card is withdrawn") { Runner.json("/adds").getInt("waiting") == 0 }
            assertEquals(phonesBefore, Runner.text("/phones"))
            assertNull(client.pairedComputer())

            // Pairing, as the pairing screen drives it: the code the computer shows, the four words compared with the ones the
            // engine's person read on its add card, then confirmed.
            val offer = Runner.json("/pair")
            val pairing = PairingModel(client, PhoneApp.moss)
            pairing.scanned(offer.getString("qr"))
            val proposal = (pairing.step as? PairingModel.Step.Confirming)?.proposal ?: throw AssertionError("no words: ${pairing.step}")
            val engineWords = Runner.text("/words?pairing=${offer.getString("pairingId")}").split(" ")
            assertEquals(engineWords, proposal.words)
            Log.i(TAG, "the four words match")
            pairing.confirm()
            assertTrue("paired: ${pairing.step}", pairing.step is PairingModel.Step.Paired)
            eventually("the engine lists this phone as moss") { Runner.text("/phones").contains("\"app\":\"moss\"") }
            eventually("connected") { client.connectionState() == ConnectionState.Connected && runCatching { client.sessions() }.isSuccess }

            mossFolder(ctx)

            otherAppComesIn(ctx, client)

            // The app says when it was built and from which commit.
            assertNotNull(com.waifucave.moss.phone.ui.appBuilt(androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext))

            // Settings' own pages of this environment, read and changed through the engine's phone doors.
            val hostPages = com.waifucave.moss.phone.vm.HostSettingsModel(client, PhoneApp.moss)
            hostPages.refresh()
            assertTrue("the engine serves these pages to a paired phone", hostPages.offered)
            assertTrue(hostPages.devices.any { it.isSelf })
            val phone = hostPages.devices.first { it.kind == com.waifucave.moss.phone.model.HostDevice.Kind.Phone }
            assertTrue(hostPages.rename(phone, "Renamed phone"))
            assertTrue(hostPages.rename(hostPages.devices.first { it.id == phone.id && it.name == "Renamed phone" }, phone.name))
            assertTrue(hostPages.addPrivate("~/Phone private"))
            hostPages.removePrivate(hostPages.rules.first { it.place == "~/Phone private" })
            assertTrue(hostPages.rules.none { it.place == "~/Phone private" })
            hostPages.loadTools()
            assertTrue(hostPages.tools != null)
            assertTrue(hostPages.saveSecret("phone-row", "A row of this test", java.util.UUID.randomUUID().toString()))
            assertTrue(hostPages.secrets.orEmpty().any { it.name == "phone-row" })
            assertTrue(hostPages.removeSecret("phone-row"))
            assertTrue(hostPages.secrets.orEmpty().none { it.name == "phone-row" })
            // A key for a setting goes its own way: the engine knows it, puts it only into a field that is a key, and never gives it back.
            val here = client.settingsList(null).first { it.isSelf }.computer
            val madeUp = "made-up-" + java.util.UUID.randomUUID()
            assertTrue("no such field", runCatching { client.saveSettingKey(here, "plugin:moss/none.token", madeUp) }.exceptionOrNull() is com.waifucave.moss.phone.model.NotSaved)
            fun token(all: List<com.waifucave.moss.phone.model.SettingsComputerList>) = all.first { it.isSelf }.entries.firstOrNull { it.id == "plugin:moss/github.token" }
            eventually("GitHub and its field, while it is off") { hostPages.refresh(); hostPages.plugins.any { it.setUp?.connector == "github" && !it.enabled } && token(client.settingsList(null)) != null }
            assertEquals(false, token(client.settingsList(null))?.set)
            assertEquals(true, client.saveSettingKey(here, "plugin:moss/github.token", madeUp).set)
            val kept = client.settingsList(null)
            assertEquals(true to null, token(kept)?.let { it.set to it.value })
            assertFalse("never given back", madeUp in kept.toString())
            assertEquals(false, client.saveSettingKey(here, "plugin:moss/github.token", null).set)
            Log.i(TAG, "a made-up GitHub token was kept and removed")
            Log.i(TAG, "settings read and changed")

            // The bots.
            val botId = Runner.json("/bot").getString("id")
            val list = BotsListModel(client, MemoryPinStore())
            eventually("the bot in the list") { list.load(); list.rows.any { it.id == botId } }
            val bot = list.rows.first { it.id == botId }.bot
            Log.i(TAG, "listed ${bot.name}")

            // Its conversation: a message sent, the reply heard live.
            val conv = ConversationModel(ConversationModel.Source.OfBot(bot), client)
            val listening = launch(Dispatchers.Default) { conv.run() }
            eventually("the conversation loaded") { conv.errorText == null && conv.offers != null }
            conv.draft = "hello from Android"
            assertTrue("sent", conv.send())
            eventually("the reply") { conv.messages.any { it.role == MessageRole.bot && it.text == "Echo: hello from Android" } }
            assertTrue(conv.messages.any { it.role == MessageRole.user && it.text == "hello from Android" })
            Log.i(TAG, "the bot answered")

            // A picture and a file, as the composer offers them (`session.composerOffers` on the engine's phone doors).
            val offers = conv.offers!!
            assertTrue("pictures offered: $offers", offers.pictures)
            assertTrue("files offered: $offers", offers.files)
            val png = android.util.Base64.decode(PNG_1PX, android.util.Base64.DEFAULT)
            conv.stage(png, png)
            assertEquals("a picture staged: ${conv.errorText}", 1, conv.staged.size)
            val file = "hello from the phone\n".toByteArray()
            conv.stageFile("note.txt", file.size.toLong()) { file }
            assertEquals("a file staged: ${conv.errorText}", 1, conv.stagedFiles.size)
            conv.draft = "with a picture and a file"
            assertTrue("sent with attachments: ${conv.errorText}", conv.send())
            eventually("the reply to the attachments") { conv.messages.any { it.role == MessageRole.bot && it.text.startsWith("Echo: with a picture and a file") } }
            Log.i(TAG, "a picture and a file went with a message")
            // Their cards get them back from the library, once.
            eventually("both cards") { conv.messages.any { m -> m.role == MessageRole.user && m.files.count { it.file != null } == 2 } }
            val sent = conv.messages.last { it.role == MessageRole.user && it.files.size == 2 }
            assertEquals(listOf(true, false), sent.files.map { it.picture })
            assertEquals("note.txt", sent.files[1].name)
            eventually("the library has both") { client.keptFiles(sent.files.mapNotNull { it.file }).all { it.state == com.waifucave.moss.phone.model.KeptFile.State.ready && it.on != null } }
            val dir = java.io.File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "reply-files")
            val got = conv.fetchReplyFile(sent.files[1], sent, dir)
            assertEquals("hello from the phone\n", got?.readText())
            assertEquals(got, conv.fetchReplyFile(sent.files[1], sent, dir))
            assertArrayEquals(png, conv.fetchReplyFile(sent.files[0], sent, dir)?.readBytes())
            Log.i(TAG, "both came back from the library")
            // Every file of the person's in one list: found by its name, opened from there, deleted once for every device.
            eventually("the library lists it") { client.library(com.waifucave.moss.phone.model.LibraryAsk("note"), null).items.any { sent.files[1].file in it.kept } }
            val listed = client.library(com.waifucave.moss.phone.model.LibraryAsk("note"), null).items.first { sent.files[1].file in it.kept }
            assertEquals("note.txt", listed.name)
            assertTrue(client.librarySpace().bytes > 0)
            val piece = client.filePiece(com.waifucave.moss.phone.model.FileAt.Library(listed.id), 6)
            assertEquals("from the phone\n", piece.bytes.decodeToString())
            assertEquals(null, piece.next)
            client.removeFromLibrary(listed.kept)
            eventually("deleted") { client.keptFiles(listed.kept).all { it.state == com.waifucave.moss.phone.model.KeptFile.State.deleted } }
            Log.i(TAG, "the library listed it, gave a piece of it and deleted it")

            // A new bot from the phone (`bot.create`), then in the list.
            val newBot = NewBotModel(client)
            newBot.load()
            newBot.name = "Hazel"
            newBot.task = "Water the plants."
            val hazel = newBot.create() ?: throw AssertionError("no bot made: ${newBot.errorText}")
            eventually("the new bot in the list") { list.load(); list.rows.any { it.id == hazel.id } }
            assertEquals("Water the plants.", client.host(HostCalls.instructions(hazel.id)))
            client.host(HostCalls.setInstructions(hazel.id, "Water the plants on Monday."))
            assertEquals("Water the plants on Monday.", client.host(HostCalls.instructions(hazel.id)))
            Log.i(TAG, "made a bot")

            // A bot made while the computer answers only after the call's timeout: the phone reads the bots back, finds
            // the one it asked for (in the core's form of its name), and counts it as made. The computer holds it once.
            val botsBefore = Runner.json("/counts").getInt("bots")
            Runner.text("/late?what=bot&ms=$LATE_MS")
            val t1 = System.currentTimeMillis()
            val heldBot = client.createBot("Juniper", null)
            assertTrue("the call timed out first", System.currentTimeMillis() - t1 >= CALL_TIMEOUT_MS)
            assertEquals("Juniper", heldBot.name)
            delay(LATE_MS)
            assertEquals("one bot made", botsBefore + 1, Runner.json("/counts").getInt("bots"))
            Log.i(TAG, "a bot the computer answered late was read back as made")

            // A card the engine raises, answered from the card the model holds (the one the screen draws).
            val cards = CardsModel(client, PhoneApp.moss)
            val cardsListening = launch(Dispatchers.Default) { cards.run() }
            val cardId = Runner.json("/card?bot=$botId").getString("cardId")
            eventually("the card shown") { cards.cards.any { it.id == cardId } }
            val card = cards.cards.first { it.id == cardId }
            eventually("past the new card's wait") { cards.waitLeft(card) == 0L }
            // This model has no screen: it is told what a screen would say, that the card's values fit (shown whole).
            cards.scrolled(card, overflows = false, reachedEnd = false)
            cards.answer(card, card.options.first { it.kind == CardOption.Kind.approve })
            assertNull("no note: ${cards.notes[cardId]}", cards.notes[cardId])
            assertFalse(cards.cards.any { it.id == cardId })
            val decision = Runner.json("/decision?card=$cardId").getJSONObject("decision")
            assertTrue("approved: $decision", decision.getBoolean("allowed"))
            Log.i(TAG, "the card was answered: $decision")

            // A card of fields, shapes and an answer this phone has never heard of: read whole, and each answer reaches the engine as itself.
            for (id in listOf("book", "later", "no")) {
                val newId = Runner.json("/card?bot=$botId&invented=1").getString("cardId")
                eventually("the invented card shown") { cards.cards.any { it.id == newId } }
                val new = cards.cards.first { it.id == newId }
                assertNull(new.broken)
                assertEquals(SealedValue.ListOf(listOf("Focaccia", "Peaches")), new.fields["menu"])
                assertEquals(SealedValue.Rows(listOf(SealedValue.Row("Name", "The meadow"), SealedValue.Row("Seats › Adults", "4"), SealedValue.Row("Type", "place"))), new.fields["spot"])
                eventually("past the invented card's wait") { cards.waitLeft(new) == 0L }
                cards.scrolled(new, overflows = false, reachedEnd = false)
                cards.answer(new, new.options.first { it.id == id })
                assertNull("no note: ${cards.notes[newId]}", cards.notes[newId])
                val said = Runner.json("/decision?card=$newId").getJSONObject("decision")
                assertEquals("the engine heard this answer: $said", id, said.getString("optionId"))
                assertEquals(id == "book", said.getBoolean("allowed"))
            }
            Log.i(TAG, "a card of things this phone never heard of was answered")

            // A card changed on the phone (other content than the core issued) is refused, and nothing reaches the computer.
            val heldId = Runner.json("/card?bot=$botId").getString("cardId")
            eventually("the second card shown") { cards.cards.any { it.id == heldId } }
            val heldCard = cards.cards.first { it.id == heldId }
            val once = heldCard.options.first { it.kind == CardOption.Kind.approve && !it.rememberAlways }
            val forged = heldCard.copy(fields = heldCard.fields + ("title" to SealedValue.Text("Something else")))
            assertTrue("a changed card is refused", runCatching { client.answer(forged, once) }.isFailure)
            assertTrue("still waiting on the computer", client.cards().any { it.id == heldId })
            // The computer takes the answer but answers only after the call's timeout: the phone reads the card back
            // (card.get), finds it answered with this very option, and counts the answer as given. Nothing is sent twice.
            Runner.text("/late?what=card&ms=$LATE_MS")
            val t0 = System.currentTimeMillis()
            client.answer(heldCard, once)
            assertTrue("the call timed out first", System.currentTimeMillis() - t0 >= CALL_TIMEOUT_MS)
            val heldDecision = Runner.json("/decision?card=$heldId").getJSONObject("decision")
            assertTrue("approved after the read-back: $heldDecision", heldDecision.getBoolean("allowed"))
            Log.i(TAG, "an answer the computer answered late was read back as given")

            // Another app starts the real build's activity with every extra the fake build reads (a scenario that sends on
            // open, a draft, a file to stage, a session to start, a screen, a pairing code): the real build reads none of them.
            val before = Runner.text("/counts")
            val hostile = android.content.Intent(ctx, MainActivity::class.java).apply {
                addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                putExtra("scenario", "sendFails"); putExtra("draft", INJECTED); putExtra("file", true); putExtra("bigFile", true)
                putExtra("startNew", true); putExtra("screen", "conversation"); putExtra("open", "$botId"); putExtra("newBotName", INJECTED)
            }
            val scenario = ActivityScenario.launch<MainActivity>(hostile)
            // Once on this phone, before anything can be sent; the opening lies over it for a moment and takes what is pressed.
            val agree = hasTestTag("messages-go-agree")
            compose.waitUntil(60_000) { compose.onAllNodes(agree).fetchSemanticsNodes().isNotEmpty() }
            delay(4_000)
            compose.onNode(agree).performClick()
            // MOSS restores a conversation on launch. Pick this bot from the side panel, even if it is already active.
            val panel = hasContentDescription("Open the side panel") and hasClickAction()
            compose.waitUntil(60_000) { compose.onAllNodes(panel).fetchSemanticsNodes().isNotEmpty() }
            compose.onNode(panel).performClick()
            compose.waitForIdle()
            compose.onNode(hasTestTag("rail-$botId"), useUnmergedTree = true).performClick()
            val title = hasTestTag("bot-top-title") and hasContentDescription(bot.name)
            compose.waitUntil(60_000) { compose.onAllNodes(title).fetchSemanticsNodes().isNotEmpty() }
            // The person opened the requested conversation: nothing was sent, typed or staged.
            compose.goesOnWhile { delay(4_000) }
            compose.waitForIdle()
            assertTrue("no injected draft", compose.onAllNodes(hasText(INJECTED, substring = true)).fetchSemanticsNodes().isEmpty())
            assertTrue("no sample file", compose.onAllNodes(hasText("Quarterly", substring = true)).fetchSemanticsNodes().isEmpty())
            assertEquals("nothing reached the engine", before, Runner.text("/counts"))

            // A card the bot raises now shows in the open conversation; the person presses its drawn button.
            val drawnId = Runner.json("/card?bot=$botId").getString("cardId")
            eventually("the drawn card known") { client.cards().any { it.id == drawnId } }
            val drawn = client.cards().first { it.id == drawnId }
            val allow = drawn.options.first { it.kind == CardOption.Kind.approve && !it.rememberAlways }
            compose.waitUntil(60_000) { compose.onAllNodes(hasContentDescription(allow.label)).fetchSemanticsNodes().isNotEmpty() }
            // Past the moment a card new to the screen takes no press (the test rule's clock drives the screen's effects).
            delay(1_000) // the screen's model times its wait on the real clock
            compose.mainClock.advanceTimeBy(1_500)
            compose.waitForIdle()
            // The button's own click (its semantics action): the card can sit under the floating composer, where a tap at
            // the button's centre would land on the composer instead.
            val button = compose.onAllNodes(hasContentDescription(allow.label) and hasClickAction())[0]
            button.assertIsEnabled()
            button.performSemanticsAction(SemanticsActions.OnClick)
            val drawnDecision = compose.goesOnWhile { Runner.json("/decision?card=$drawnId") }.getJSONObject("decision")
            assertTrue("the drawn button approved: $drawnDecision", drawnDecision.getBoolean("allowed"))
            Log.i(TAG, "the drawn button answered the card")

            // A reply that holds an interface: the echo of a message with an openui-lang block draws its button (not code), and a
            // tap on it sends the button's label as the person's next message, once.
            conv.draft = "Pick one\n\n```openui-lang\nroot = Card([Buttons([Button(\"Monday\"), Button(\"Tuesday\")])])\n```"
            assertTrue("the program sent: ${conv.errorText}", conv.send())
            val drawnButton = hasText("Tuesday") and hasClickAction() and isEnabled()
            compose.waitUntil(60_000) { compose.onAllNodes(drawnButton).fetchSemanticsNodes().isNotEmpty() }
            val pressesBefore = Runner.json("/counts")
            compose.onAllNodes(drawnButton)[0].performSemanticsAction(SemanticsActions.OnClick)
            compose.goesOnWhile { eventually("the echo of the press") { conv.messages.count { it.text == "Echo: Tuesday" } == 1 }; delay(2_000) }
            assertEquals("one echo of the press", 1, conv.messages.count { it.text == "Echo: Tuesday" })
            Log.i(TAG, "a drawn button sent its label once (before: $pressesBefore)")
            ConnectorPageOnEngine(compose).drawnAndUsed { conv.draft = "show me the page"; assertTrue("asked for the page: ${conv.errorText}", conv.send()) }
            scenario.close()
            Log.i(TAG, "the app's screen shows the bot, and no extra reached the engine")
            CharacterOnEngine(compose).standsAtTheTop(ctx, bot.name, "$botId")
            // (A run of its own has it: android-engine.yml, `only` long-chat.)
            if (InstrumentationRegistry.getArguments().getString("longChat") == "true") CharacterOnEngine(compose).longChatIsReadBack(ctx)

            // The engine restarts: the link comes back by itself, and the conversation goes on.
            val sentBefore = Runner.json("/counts").getInt("botMessages")
            Runner.text("/restart")
            eventually("the link back after the restart", 180_000) { client.connectionState() == ConnectionState.Connected }
            // A send that fails is tried again only after the engine is read: a retry keeps the message's id, and the
            // engine must hold the message once, however many tries it took.
            conv.draft = "again after a restart"
            eventually("a message after the restart", 180_000) {
                Runner.json("/counts").getInt("botMessages") > sentBefore || conv.send()
            }
            eventually("the reply after the restart", 120_000) { conv.messages.any { it.text == "Echo: again after a restart" } }
            delay(3_000)
            assertEquals("exactly one message arrived", sentBefore + 1, Runner.json("/counts").getInt("botMessages"))
            assertEquals("one reply shown", 1, conv.messages.count { it.text == "Echo: again after a restart" })
            assertEquals(ConnectionState.Connected, client.connectionState())
            Log.i(TAG, "survived the restart")
            listening.cancel(); cardsListening.cancel()

            chatGoesFurther(client)

            // An unpairing asked on another environment than the one in use takes nothing.
            client.unpair("not-the-one-in-use")
            assertNotNull(client.pairedComputer())

            // Unpairing leaves nothing of the pairing or of this phone's identity in the store.
            val settings = SettingsModel(client, "test")
            // (As the screen does: it reads which one is in use before it can unpair it.)
            settings.load()
            settings.unpair()
            assertNull(client.pairedComputer())
            assertEquals(0, client.store.itemCount())
            assertFalse(client.store.hasKey())
            Log.i(TAG, "unpaired: the store is empty")

        }
    }
}
