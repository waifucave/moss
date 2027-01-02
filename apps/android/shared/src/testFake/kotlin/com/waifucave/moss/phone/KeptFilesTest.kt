package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FetchedFiles
import com.waifucave.moss.phone.client.KeptFileSamples
import com.waifucave.moss.phone.model.FileAt
import com.waifucave.moss.phone.model.KeptFile
import com.waifucave.moss.phone.model.byteCount
import com.waifucave.moss.phone.model.wordsAlone
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.KeptFiles
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The files the library keeps: a card says when one can't be opened now, and opens again once it can. */
@OptIn(ExperimentalCoroutinesApi::class)
class KeptFilesTest {
    @get:Rule val cache = TemporaryFolder()
    @org.junit.Before fun nothingComes() = com.waifucave.moss.phone.vm.Fetches.shared.stopAll()
    private val files = KeptFileSamples.conversation[1].files
    private val ids = files.mapNotNull { it.file }

    @Test fun aCardSaysWhereAFileIsAndChangesWhenThatEnvironmentIsBack() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val kept = KeptFiles(client)
        val following = launch { kept.follow(ids) }
        runCurrent()
        assertEquals(listOf(null, "On Laptop, which is off", "Deleted from the library"), files.map(kept::word))
        client.keptStates[ids[1]] = KeptFile(ids[1], KeptFile.State.ready, "Laptop")
        advanceTimeBy(KeptFiles.AGAIN_MS + 1)
        assertNull(kept.word(files[1]))
        // Nothing is off any more: it isn't asked again.
        following.join()
    }

    /** A picture the person sent has its place before its small picture is here; that comes once and stays on this phone. */
    @Test fun aSentPictureHasItsPlaceAndItsSmallPictureComesOnce() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles); val sent = KeptFileSamples.conversation[0].files; val id = sent[0].file!!
        fun kept() = KeptFiles(client, com.waifucave.moss.phone.vm.Fetches()).also { it.fetched = com.waifucave.moss.phone.client.FetchedFiles(cache.root) }
        val first = kept()
        assertEquals(listOf(true, false), sent.map(first::pictured))
        first.look(sent[0]); first.look(sent[0])
        assertEquals(setOf(id), first.small.keys)
        val another = kept()
        another.look(sent[0])
        assertEquals("from this phone", setOf(id), another.small.keys)
        assertEquals(listOf("k.$id"), client.previewsAsked)
        // Deleted for every device: it goes here too, and the card says so.
        client.keptStates[id] = KeptFile(id, KeptFile.State.deleted)
        another.ask(listOf(id))
        assertEquals(emptySet<String>(), another.small.keys)
        assertNull(another.fetched!!.small(id))
        assertEquals(false, another.pictured(sent[0]))
    }

    @Test fun aSentPictureWithoutASmallOneKeepsTheSignOfAFile() = runTest {
        for (why in listOf(null, java.io.IOException("off"))) {
            val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles); val picture = KeptFileSamples.conversation[0].files[0]
            client.smallPictures.clear(); client.smallFails = why
            val kept = KeptFiles(client, com.waifucave.moss.phone.vm.Fetches())
            kept.look(picture)
            assertEquals(false, kept.pictured(picture))
        }
    }

    @Test fun aPictureStandsAsLargeAsFitsInItsOwnShape() {
        for ((shown, fits) in listOf((1600 to 1200) to (280f to 210f), (600 to 1200) to (160f to 320f))) {
            val (width, height) = com.waifucave.moss.phone.ui.pictureFits(com.waifucave.moss.phone.model.ChatReplyFile.Shown(shown.first, shown.second))
            assertEquals(fits.first, width, 0.01f); assertEquals(fits.second, height, 0.01f)
        }
    }

    @Test fun aFileThatCouldNotBeFetchedSaysWhy() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = ConversationModel(ConversationModel.Source.OfBot(client.bots().first { it.id == "alpha" }), client)
        model.load()
        val message = model.messages.last()
        assertNull(model.keptFiles.word(message.files[0]))
        client.keptStates[ids[0]] = KeptFile(ids[0], KeptFile.State.deleted)
        client.failNext = java.io.IOException("off")
        assertNull(model.fetchReplyFile(message.files[0], message, cache.root))
        assertEquals("Deleted from the library", model.keptFiles.word(message.files[0]))
        assertEquals(emptyMap<String, Any>(), model.keptFiles.coming)
    }

    private suspend fun alpha(client: FakeEngineClient) = ConversationModel(ConversationModel.Source.OfBot(client.bots().first { it.id == "alpha" }), client).also { it.load() }

    /** Got once: the second press opens at once, with everything off too, until the file is deleted for every device. */
    @Test fun aFileIsGotOnceAndOpensAgainWithItsEnvironmentOff() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = alpha(client)
        val message = model.messages.last(); val file = message.files[0]; val kept = model.keptFiles
        kept.ask(ids)
        assertEquals("On Studio · 1.2 MB", kept.line(file, message))
        val got = model.fetchReplyFile(file, message, cache.root)
        assertEquals("Trip plan.pdf", got?.name)
        assertEquals("On this phone · 1.2 MB", kept.line(file, message))
        client.keptStates[ids[0]] = KeptFile(ids[0], KeptFile.State.away, "Studio")
        kept.ask(ids)
        assertNull("off, and yet it opens", kept.word(file))
        assertEquals(got, model.fetchReplyFile(file, message, cache.root))
        assertEquals(1, client.replyFileRequests.size)
        client.keptStates[ids[0]] = KeptFile(ids[0], KeptFile.State.deleted)
        kept.ask(ids)
        assertEquals("Deleted from the library", kept.line(file, message))
        assertEquals(false, got?.exists())
    }

    /** The library couldn't take it when it was sent: its card says so, and no press waits for it. A reply's opens from its place. */
    @Test fun aFileTheLibraryHasNotSaysItWasNotKept() = runTest {
        val kept = KeptFiles(FakeEngineClient(FakeEngineClient.Scenario.keptFiles)); val id = "file_" + "9".repeat(32)
        kept.ask(listOf(id))
        val sent = com.waifucave.moss.phone.model.ChatReplyFile(1, "huge.bin", false, "attached", file = id)
        assertEquals("This file wasn't kept", kept.word(sent))
        assertEquals(true, kept.shut(sent))
        assertNull(kept.word(sent.copy(state = "ok")))
        assertEquals(false, kept.shut(sent.copy(state = "ok")))
    }

    /** One file has one size, on both phones and on a Mac: counted in thousands. */
    @Test fun aSizeIsWrittenAsOnTheIPhone() {
        assertEquals(listOf("0 bytes", "999 bytes", "18 KB", "2.3 MB", "48 MB", "1 MB", "1.24 GB", "52.4 MB"),
            listOf(0L, 999, 18_400, 2_310_000, 48_000_000, 999_960, 1_240_000_000, 52_428_800).map(::byteCount))
    }

    /** What the person attached is fetched by its id; their words stand without its place in them. */
    @Test fun whatThePersonAttachedHasACardAndOpens() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = alpha(client)
        val message = model.messages.first(); val file = message.files[1]
        assertEquals("Send me the plan, the photos and last month's list. These are the ones from before.", message.wordsAlone)
        assertEquals("attached", model.fetchReplyFile(file, message, cache.root)?.readText())
        assertEquals(listOf(file.file), client.attachedRequests.map { it.third })
        assertEquals(true, model.keptFiles.shut(com.waifucave.moss.phone.model.ChatReplyFile(3, "old.txt", false, "attached")))
        assertEquals(true, model.keptFiles.shut(com.waifucave.moss.phone.model.ChatReplyFile(4, "film.mov", false, "too_large", 65L * 1024 * 1024)))
        assertEquals("the library keeps it: it comes whatever its size", false, model.keptFiles.shut(com.waifucave.moss.phone.model.ChatReplyFile(4, "film.mov", false, "too_large", 65L * 1024 * 1024, file = ids[0])))
    }

    private val long = ByteArray(1_000) { (it % 251).toByte() }
    private fun kotlinx.coroutines.test.TestScope.fetching(free: () -> Long = { Long.MAX_VALUE }): Pair<FakeEngineClient, KeptFiles> {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        client.libraryBytes["k.film"] = long
        client.pieceSize = 100
        return client to KeptFiles(client).also { it.fetched = FetchedFiles(cache.root, free = free); it.io = kotlinx.coroutines.test.StandardTestDispatcher(testScheduler) }
    }
    private val film = FileAt.Library("k.film")

    /** Stopped by the person: what came stays, and the next press goes on from there. */
    @Test fun aStoppedFileGoesOnWhereItWas() = runTest {
        val (client, kept) = fetching()
        kept.fetched!!.add(long.copyOf(300), ids[0], 0)
        client.setConnection(com.waifucave.moss.phone.model.ConnectionState.Unreachable(null))
        val job = async { kept.fetch(ids[0], true, "film.mov", film) }
        runCurrent()
        assertEquals("Waiting for your environment", kept.line(ids[0], true, null))
        kept.stop(ids[0])
        assertNull(job.await())
        assertNull("it isn't an error", kept.refused[ids[0]])
        assertEquals(emptyMap<String, Any>(), kept.coming)
        client.setConnection(com.waifucave.moss.phone.model.ConnectionState.Connected)
        assertEquals(long.toList(), kept.fetch(ids[0], true, "film.mov", film)?.readBytes()?.toList())
        assertEquals("nothing is got twice", 300L, client.pieces.minOf { it.second })
        assertEquals("On this phone · 1 KB", kept.line(ids[0], true, 1_000))
    }

    /** The link goes and comes back: the file goes on by itself. */
    @Test fun aFileWaitsForTheLinkAndGoesOn() = runTest {
        val (client, kept) = fetching()
        client.setConnection(com.waifucave.moss.phone.model.ConnectionState.Unreachable(null))
        val job = async { kept.fetch(ids[0], true, "film.mov", film) }
        advanceTimeBy(5_000)
        assertEquals(true, kept.coming[ids[0]]?.waits)
        client.setConnection(com.waifucave.moss.phone.model.ConnectionState.Connected)
        assertEquals(long.toList(), job.await()?.readBytes()?.toList())
    }

    @Test fun aMovingPictureComesByItselfOnMobileDataOnlyWhenItIsSmall() {
        val mega = 1024L * 1024
        val itself = { size: Long?, metered: Boolean -> com.waifucave.moss.phone.vm.Fetches.byItself(size, metered) }
        assertEquals(listOf(true, false, false), listOf(itself(3 * mega, true), itself(3 * mega + 1, true), itself(null, true)))
        assertEquals(listOf(true, true, false), listOf(itself(20 * mega, false), itself(null, false), itself(com.waifucave.moss.phone.vm.Fetches.LARGE + 1, false)))
    }

    @Test fun noRoomIsSaidAndAVeryLargeOneIsAskedAboutOnMobileData() = runTest {
        var free = FetchedFiles.LEAVES + 10
        val (client, kept) = fetching { free }
        assertNull(kept.fetch(ids[0], true, "film.mov", film))
        assertEquals("No room on this phone. It takes 1 KB more.", kept.refused[ids[0]])
        free = Long.MAX_VALUE
        client.saidSize = com.waifucave.moss.phone.vm.Fetches.LARGE + 1
        kept.metered = { true }
        val asking = async { kept.fetch(ids[0], true, "film.mov", film) }
        runCurrent()
        assertEquals("film.mov", kept.asks?.name)
        kept.decide(false)
        assertNull(asking.await())
        assertNull(kept.refused[ids[0]])
    }

    /** Pressed in one conversation and again in another one, or in the library's page: one file comes, once, and either place can stop it. */
    @Test fun oneFileIsFetchedOnceWhoeverAsks() = runTest {
        val (client, kept) = fetching(); val id = ids[0]
        val other = KeptFiles(client).also { it.fetched = kept.fetched; it.io = kept.io }
        client.setConnection(com.waifucave.moss.phone.model.ConnectionState.Unreachable(null))
        val first = async { kept.fetch(id, true, "film.mov", film) }
        runCurrent()
        assertNotNull("its card there shows it too", other.coming[id])
        val second = async { other.fetch(id, true, "film.mov", FileAt.Attached("s", 1, id)) }
        runCurrent()
        client.setConnection(com.waifucave.moss.phone.model.ConnectionState.Connected)
        assertEquals(first.await(), second.await())
        assertEquals(long.toList(), first.await()?.readBytes()?.toList())
        assertEquals("no piece came twice", (0L until 10).map { it * 100 }, client.pieces.map { it.second })
        assertEquals("On this phone · 1 KB", other.line(id, true, 1_000))

        kept.fetched!!.drop(id)
        client.setConnection(com.waifucave.moss.phone.model.ConnectionState.Unreachable(null))
        val again = async { kept.fetch(id, true, "film.mov", film) }
        runCurrent()
        other.stop(id)
        client.setConnection(com.waifucave.moss.phone.model.ConnectionState.Connected)
        // Pressed again at once, it goes on by itself.
        assertEquals(long.toList(), other.fetch(id, true, "film.mov", film)?.readBytes()?.toList())
        assertNull(again.await())
    }

    /** The conversation is left while a file comes: it goes on, and whoever asks next gets the same one. */
    @Test fun aFileGoesOnComingWhenItsScreenIsLeft() = runTest {
        val (client, kept) = fetching(); val id = ids[0]
        client.setConnection(com.waifucave.moss.phone.model.ConnectionState.Unreachable(null))
        val left = launch { kept.fetch(id, true, "film.mov", film) }
        runCurrent()
        left.cancel()
        client.setConnection(com.waifucave.moss.phone.model.ConnectionState.Connected)
        val back = KeptFiles(client).also { it.fetched = kept.fetched; it.io = kept.io }
        assertEquals(long.toList(), back.fetch(id, true, "film.mov", film)?.readBytes()?.toList())
        assertEquals((0L until 10).map { it * 100 }, client.pieces.map { it.second })
    }

    /** Two files the library doesn't keep, each the first of its message, at the same time: each is itself, and the one that is open stays. */
    @Test fun twoFilesNeverShareAPlace() = runTest {
        val (client, kept) = fetching(); val other = long.reversedArray()
        client.libraryBytes["other"] = other
        val one = async { kept.fetch("s#41/1", false, "a.txt", film) }
        val two = async { kept.fetch("s#57/1", false, "a.txt", FileAt.Library("other")) }
        val first = one.await()!!; val second = two.await()!!
        assertEquals(listOf(long.toList(), other.toList()), listOf(first.readBytes().toList(), second.readBytes().toList()))
        val third = kept.fetch("s#41/1", false, "a.txt", film)
        assertEquals("got anew, beside what is open", false, third == first)
        assertEquals(true, first.exists())
    }

    /** A fetched file keeps its name as it is written; nothing in it makes a path, and a long one keeps its ending. */
    @Test fun aFetchedFileKeepsItsName() {
        for (name in listOf("見積書.pdf", "Übersicht 2.pdf", "report #3 (50%).csv", "family 👨\u200D👩\u200D👧.jpg", "Makefile")) assertEquals(name, FetchedFiles.safe(name))
        assertEquals("a_b_c_d.txt", FetchedFiles.safe("a/b\\c:d.txt"))
        assertEquals("_.._up", FetchedFiles.safe("../../up"))
        assertEquals("file", FetchedFiles.safe(" .. "))
        assertEquals("file", FetchedFiles.safe("\u200D"))
        assertEquals("file", FetchedFiles.safe("\u200C.\u200D"))
        for (name in listOf("a.apk\u200D", "a\u200D.apk", "a.\u200Dapk", "a.a\u200Cpk", "a.apk\u200D.")) assertEquals("a.apk", FetchedFiles.safe(name))
        val long = FetchedFiles.safe("あ".repeat(200) + ".pdf")
        assertEquals(true, long.toByteArray().size <= 200 && long.startsWith("あ") && long.endsWith(".pdf"))
        val mine = FetchedFiles(cache.root)
        mine.add(ByteArray(3), "long", 0)
        assertEquals(long, mine.whole("long", "あ".repeat(200) + ".pdf", 3).name)
    }

    /** Only a file with every byte is whole; a piece never goes past the end of what is there. */
    @Test fun aFileIsWholeOnlyWithEveryByte() {
        val mine = FetchedFiles(cache.root)
        fun refused(f: () -> Unit) = try { f(); false } catch (_: java.io.IOException) { true }
        mine.add(ByteArray(100), "f", 0)
        assertEquals(true, refused { mine.add(ByteArray(100), "f", 200) })
        assertEquals(100L, mine.begun("f"))
        assertEquals(true, refused { mine.whole("f", "f", 300) })
        assertNull(mine.at("f"))
        assertEquals(true, refused { mine.add(ByteArray(100), "none", 100) })
    }

    /** The file just fetched stays, however large; one nobody opened for a day goes first. */
    @Test fun aFileJustFetchedNeverGivesWay() {
        val mine = FetchedFiles(cache.root)
        mine.add(ByteArray(10), "old", 0)
        mine.whole("old", "old", 10).setLastModified(System.currentTimeMillis() - 3 * FetchedFiles.FRESH_MS)
        mine.add(ByteArray(0), "new", 0)
        java.io.RandomAccessFile(java.io.File(cache.root, "new/part"), "rw").use { it.setLength(FetchedFiles.MOST + 1) }
        mine.whole("new", "film.mov", FetchedFiles.MOST + 1)
        assertNull(mine.at("old"))
        assertNotNull(mine.at("new"))
    }

    /** Just started, the environment still looks: the page waits and asks again, and never says there is nothing. */
    @Test fun theLibraryAsksAgainWhileItIsStillLookedFor() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = com.waifucave.moss.phone.vm.LibraryModel(client)
        client.libraryLooks = 2
        val open = launch { model.follow() }
        runCurrent()
        assertEquals(false, model.loaded)
        advanceTimeBy(2_500)
        assertEquals(true to 6, model.loaded to model.items.size)
        open.cancel()
        model.delete(model.items[0])
        client.libraryItems = KeptFileSamples.library
        model.load()
        assertEquals("one deleted here doesn't come back from a list made before", "Harbour.jpg", model.items.first().name)
    }

    @Test fun aRefusedRemovalKeepsTheFileAndShowsWhy() = runTest {
        val engine = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val client = object : com.waifucave.moss.phone.client.EngineClient by engine {
            override suspend fun removeFromLibrary(files: List<String>) { throw com.waifucave.moss.phone.model.EnvironmentRefused("This file is in use.") }
        }
        val model = com.waifucave.moss.phone.vm.LibraryModel(client)
        model.load()
        val item = model.items.first()
        model.delete(item)
        assertEquals(item.id, model.items.first().id)
        assertEquals("This file is in use.", model.error)
    }

    @Test fun theLibraryListsOpensAndDeletes() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = com.waifucave.moss.phone.vm.LibraryModel(client)
        model.kept.fetched = FetchedFiles(cache.root)
        model.load()
        assertEquals(6, model.items.size)
        assertEquals(listOf("Alpha · 1.2 MB", "Sent by you · 2.3 MB", "Alpha · On Laptop, which is off · 48 MB"), model.items.take(3).map(model::line))
        assertEquals("Call with the harbour office · On Laptop · 5 KB", model.line(model.items.last()))
        assertEquals(listOf(false, false, true, false, false, false), model.items.map(model::away))
        assertEquals("1.24 GB kept on Studio. 2 files are still being copied there.", model.foot)
        assertEquals("Trip plan.pdf", model.open(model.items[0])?.name)
        assertEquals("Alpha · On this phone · 1.2 MB", model.line(model.items[0]))
        model.delete(model.items[0])
        assertEquals(listOf(listOf(ids[0])), client.removed)
        assertEquals("Harbour.jpg", model.items.first().name)
        assertNull(model.kept.fetched!!.at(ids[0]))
        model.query = "budget"
        model.load()
        assertEquals(listOf("Budget 2027.xlsx"), model.items.map { it.name })
        // Whose, a kind, one bot's and the order are asked of the environment.
        suspend fun names(ask: com.waifucave.moss.phone.model.LibraryAsk): List<String> { model.ask = ask; model.load(); return model.items.map { it.name } }
        val by = com.waifucave.moss.phone.model.LibraryAsk.By.entries.associateWith { names(com.waifucave.moss.phone.model.LibraryAsk(by = it)) }
        assertEquals(listOf(listOf("Photos.zip"), listOf("Budget 2027.xlsx", "Walkthrough.mp4", "Notes from the call.md"), listOf("Harbour.jpg")), by.values.toList())
        assertEquals(listOf("Budget 2027.xlsx"), names(com.waifucave.moss.phone.model.LibraryAsk(kinds = listOf("sheet"))))
        assertEquals(listOf("Harbour.jpg", "Photos.zip"), names(com.waifucave.moss.phone.model.LibraryAsk(bot = "alpha", sort = com.waifucave.moss.phone.model.LibraryAsk.Sort.byName)))
    }

    private val many = (0 until 130).map { com.waifucave.moss.phone.model.LibraryItem("f$it", if (it % 2 == 0) "Plan $it.pdf" else "Note $it.md", "document", 1000L - it, on = "Studio", of = "Alpha") }

    /** A page still on its way for the list before holds up none of the list after a search. */
    @Test fun anotherListsNextPageDoesntWaitForTheOldOnes() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = com.waifucave.moss.phone.vm.LibraryModel(client)
        client.libraryItems = many
        model.load()
        assertEquals(60, model.items.size)
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        client.libraryGate = gate
        val old = launch { model.more(model.items.last()) }
        runCurrent()
        model.query = "note"
        model.load()
        model.more(model.items.last())
        assertEquals(65, model.items.size)
        gate.complete(Unit)
        old.join()
        assertEquals(65, model.items.size)
    }

    /** A page that didn't come is asked for again when the list is next read; what was deleted elsewhere goes. */
    @Test fun aLaterRefreshFailureKeepsTheNewFirstPageAndItsCursor() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = com.waifucave.moss.phone.vm.LibraryModel(client)
        client.libraryItems = many
        model.load()
        model.more(model.items.last())
        assertEquals(120, model.items.size)
        val left = many.drop(1)
        client.libraryItems = left
        client.libraryGate = kotlinx.coroutines.CompletableDeferred<Unit>().apply {
            completeExceptionally(FakeEngineClient.Failure("off"))
        }
        model.load()
        assertEquals(left.take(60), model.items)
        assertEquals(true, model.failed)
        model.load()
        assertEquals(left.take(120), model.items)
        assertEquals(false, model.failed)
    }

    @Test fun aPageThatDidntComeIsAskedForAgainAndDeletedFilesGo() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.keptFiles)
        val model = com.waifucave.moss.phone.vm.LibraryModel(client)
        client.libraryItems = many
        model.load()
        client.failNext = FakeEngineClient.Failure("off")
        model.more(model.items.last())
        assertEquals(60, model.items.size)
        model.load()
        assertEquals(120, model.items.size)
        val left = many.filterNot { it.id == "f75" }
        client.libraryItems = left
        model.load()
        assertEquals(left.take(120), model.items)
        model.more(model.items.last())
        assertEquals(left, model.items)
        client.libraryItems = many.take(50)
        model.load()
        assertEquals(50, model.items.size)
    }
}
