package com.waifucave.moss.phone

import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/** The iPhone's `ViewModelTests`, case for case, against the same fake and sample data. */
class ViewModelTest {
    private fun fake(s: Scenario = Scenario.idle) = FakeEngineClient(s)

    @Test fun botsListPinsAndOrders() = runTest {
        val m = BotsListModel(fake(), MemoryPinStore(listOf("pip", "alpha")))
        m.load()
        assertEquals(listOf("pip", "alpha"), m.pinned.map { it.id })   // in the order pinned
        assertFalse(m.others.any { it.id == "alpha" })
        assertEquals("luna", m.others.first().id)                       // newest conversation first
        m.togglePin("juniper")
        assertEquals(listOf("pip", "alpha", "juniper"), m.pinned.map { it.id })
        assertEquals(3, m.unreadCount)
    }

    @Test fun reconnectAndMissedEventsReplaceTheWholeBotListAndItsOrder() = runTest {
        for (gap in listOf(EngineEvent.Connection(ConnectionState.Connected), EngineEvent.EventsMissed)) {
            val c = fake(Scenario.quiet)
            var reads = 0
            val client = object : EngineClient by c {
                override fun events() = kotlinx.coroutines.flow.flowOf(EngineEvent.StatusLine("s_alpha", "Thinking"), gap)
                override suspend fun bots(): List<Bot> {
                    if (++reads == 1) return c.bots()
                    return c.bots().filter { it.id != "luna" }.map { it.copy(state = BotState.idle) }
                }
                override suspend fun botOrder() = if (reads > 1) BotOrder(listOf("alpha")) else BotOrder()
            }
            val m = BotsListModel(client, MemoryPinStore())
            m.run()
            assertEquals(2, reads)
            assertFalse(m.rows.any { it.id == "luna" })
            assertNull(m.rows.first { it.id == "alpha" }.statusLine)
            assertTrue(m.isPinned("alpha"))
        }
    }

    @Test fun botListThatFailedToOpenComesBackWithoutAManualReload() = runTest {
        val c = fake(Scenario.quiet)
        c.failNext = IllegalStateException()
        val client = object : EngineClient by c {
            override fun events() = kotlinx.coroutines.flow.flowOf(EngineEvent.Connection(ConnectionState.Connected))
        }
        val m = BotsListModel(client, MemoryPinStore())
        m.run()
        assertFalse(m.loadFailed)
        assertTrue(m.rows.isNotEmpty())
    }

    @Test fun sessionsGroupedByProject() = runTest {
        val m = SessionsListModel(fake())
        m.load()
        assertEquals(listOf("moss", "website", "tools"), m.groups.map { it.project })
        val moss = m.groups[0].sessions
        assertEquals(listOf("c1", "c2", "c3"), moss.map { it.id })   // newest first
        assertEquals(SessionBadge.running, moss.first { it.id == "c1" }.badge)
        assertEquals(SessionBadge.needsYou, moss.first { it.id == "c2" }.badge)
        assertEquals(SessionBadge.waiting, moss.first { it.id == "c3" }.badge)
        assertEquals(2, m.needsYouCount)
    }

    @Test fun sendClearsDraftAndShowsStatusLineThenReply() = runTest {
        val c = fake()
        val bot = SampleData.bots[0]
        val m = ConversationModel(ConversationModel.Source.OfBot(bot), c, makeID = { "id-1" })
        m.load()
        val events = Channel<EngineEvent>(Channel.UNLIMITED)
        backgroundScope.launch { c.events().collect { events.send(it) } }
        testScheduler.runCurrent()
        m.draft = "  Hello  "
        m.send()
        assertEquals("", m.draft)
        assertEquals("Hello", c.sent.first().second); assertEquals("id-1", c.sent.first().third)
        while (m.statusLine == null) m.apply(events.receive())
        assertEquals("Alpha is thinking", m.statusLine); assertTrue(m.isRunning)
        c.finishTurn(bot.mainSession)
        while (m.statusLine != null) m.apply(events.receive())
        assertFalse(m.isRunning)
        assertEquals(MessageRole.bot, m.messages.last().role)
    }

    @Test fun sendFailureKeepsTheWords() = runTest {
        val c = fake()
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c)
        m.load()
        m.draft = "keep me"
        c.failNext = FakeEngineClient.Failure("down")
        m.send()
        assertEquals("keep me", m.draft); assertNotNull(m.errorText)
    }

    /** A conversation being opened: what is heard while its first page is on its way waits for it and stays, once, after it. */
    @Test fun whatIsHeardWhileTheFirstPageIsOnItsWayStaysAfterIt() = runTest {
        val c = fake(Scenario.quiet)
        val arrives = kotlinx.coroutines.CompletableDeferred<Unit>()
        val slow = object : com.waifucave.moss.phone.client.EngineClient by c {
            override suspend fun conversation(bot: String, before: Long?, limit: Int): com.waifucave.moss.phone.client.MessagePage {
                val read = c.conversation(bot, before, limit)
                arrives.await()
                return read
            }
        }
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), slow)
        val loading = launch { m.load() }
        testScheduler.runCurrent()
        val later = ChatMessage("s_alpha#900", MessageRole.bot, "Meanwhile", SampleData.now)
        val hearing = launch { m.hears(EngineEvent.Message(SampleData.bots[0].mainSession, later)) }
        testScheduler.runCurrent()
        arrives.complete(Unit)
        loading.join(); hearing.join()
        assertTrue("the page is there", m.messages.size > 1)
        assertEquals("Meanwhile", m.messages.last().text)
        assertEquals(1, m.messages.count { it.id == later.id })
    }

    /** The keyboard stays up after a send, so the next message can be begun while the first is on its way: its words stay, alone. */
    @Test fun wordsTypedWhileAMessageIsOnItsWayStayForTheNextOne() = runTest {
        val c = fake()
        val arrives = kotlinx.coroutines.CompletableDeferred<Unit>()
        val slow = object : com.waifucave.moss.phone.client.EngineClient by c {
            override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>) {
                arrives.await(); c.send(session, text, clientMessageId, images, files)
            }
        }
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), slow)
        m.draft = "Hello"
        val sending = backgroundScope.launch { m.send() }
        testScheduler.runCurrent()
        assertEquals("Hello", m.draft)
        m.draft += " and the next"
        arrives.complete(Unit)
        sending.join()
        assertEquals(" and the next", m.draft)
        assertEquals(listOf("Hello"), c.sent.map { it.second })
    }

    @Test fun resendIsNotASecondMessage() = runTest {
        val c = fake()
        c.send("s_alpha", "a", "x")
        c.send("s_alpha", "a", "x")
        assertEquals(1, c.sent.size)
    }

    @Test fun stopCallsClient() = runTest {
        val c = fake(Scenario.midTurn)
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c)
        m.stop()
        assertEquals(listOf("s_alpha"), c.stopped)
        assertFalse(m.isInterrupting)
    }

    @Test fun cardsSplitByAppAndFallBackWhenTheOtherAppIsMissing() = runTest {
        val c = fake()
        val bots = CardsModel(c, PhoneApp.moss, { SampleData.now }, steppingClock())
        val code = CardsModel(c, PhoneApp.code, { SampleData.now }, steppingClock())
        bots.load(); code.load()
        assertEquals(setOf("card_0a1b2c3d", "card_55aa66bb"), bots.cards.map { it.id }.toSet())
        assertEquals(listOf("card_9f8e7d6c"), code.cards.map { it.id })
        c.setOtherAppInstalled(false)
        bots.load(); code.load()
        assertEquals(3, bots.cards.size); assertEquals(3, code.cards.size)
        val card = bots.cards.first { it.id == "card_0a1b2c3d" }
        bots.answerShown(card, card.options[0])
        assertFalse(bots.cards.any { it.id == card.id })
        assertEquals(card.id to card.options[0].id, c.answered.first())
    }

    @Test fun cardFailureKeepsCardAndOffersRetry() = runTest {
        val c = fake()
        val m = CardsModel(c, PhoneApp.moss, { SampleData.now }, steppingClock())
        m.load()
        val card = m.cards[0]
        c.failNext = FakeEngineClient.Failure("down")
        m.answerShown(card, card.options[0])
        assertEquals(2, m.cards.size); assertEquals(CardNote.failed, m.note(card))
        m.clearFailure(card)
        assertNull(m.note(card))
    }

    @Test fun expiredAndAnsweredElsewhereCards() = runTest {
        val c = FakeEngineClient(Scenario.cardStates)
        val m = CardsModel(c, PhoneApp.moss, { SampleData.now }, steppingClock())
        m.load()
        val expired = m.cards.first { it.id == "card_0a1b2c3d" }
        assertEquals(CardNote.expired, m.note(expired))
        m.answerShown(expired, expired.options[0])          // refused here, never sent
        assertTrue(c.answered.isEmpty())
        m.apply(EngineEvent.CardResolved("card_55aa66bb"))   // another device answered it
        assertEquals(CardNote.answeredElsewhere, m.note(m.cards.first { it.id == "card_55aa66bb" }))
        assertEquals(0, m.waitingCount)
        m.dismiss(expired)
        assertEquals(1, m.cards.size)
    }

    /** A broken card with nothing to refuse it with: "Not now" puts it away, and it stays away when the cards are read again. */
    @Test fun aBrokenCardPutAwayStaysAway() = runTest {
        val c = FakeEngineClient(Scenario.quiet)
        val broken = Card("card_broken01", "tool", bot = "alpha", issuedAt = 0, expiresAt = Long.MAX_VALUE, hash = "h", fields = emptyMap(), options = emptyList())
        c.raise(broken)
        val m = CardsModel(c, PhoneApp.moss, { SampleData.now }, steppingClock())
        m.load()
        assertEquals(listOf(broken), m.cards)
        m.dismiss(broken)
        m.load()
        m.apply(EngineEvent.CardRequested(broken))
        assertTrue(m.cards.isEmpty())
    }

    @Test fun answeringARaceLostCardSaysAnsweredElsewhere() = runTest {
        val c = FakeEngineClient(Scenario.cardStates)
        val m = CardsModel(c, PhoneApp.moss, { SampleData.now }, steppingClock())
        m.load()
        val card = m.cards.first { it.id == "card_55aa66bb" }
        m.answerShown(card, card.options[0])
        assertEquals(CardNote.answeredElsewhere, m.note(card))
    }

    @Test fun twoTapsDuringASlowSendOnlySendOnceAndKeepTheNextFile() = runTest {
        val c = fake(Scenario.quiet)
        val accepted = kotlinx.coroutines.CompletableDeferred<Unit>()
        val calls = mutableListOf<List<String>>()
        val slow = object : EngineClient by c {
            override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>) {
                calls.add(files)
                accepted.await()
            }
        }
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), slow)
        m.draft = "Hello"
        m.stageFile("first.txt", 1) { byteArrayOf(1) }
        val first = m.stagedFiles.single().path
        val sending = backgroundScope.launch { m.send() }
        testScheduler.runCurrent()
        assertFalse(m.canSend)
        val second = backgroundScope.launch { m.send() }
        testScheduler.runCurrent()
        m.stageFile("next.txt", 1) { byteArrayOf(2) }
        m.draft += "Next"
        accepted.complete(Unit)
        sending.join(); second.join()
        assertEquals(listOf(listOf(first)), calls)
        assertEquals("Next", m.draft)
        assertEquals("next.txt", m.stagedFiles.single().name)
        assertTrue(m.canSend)
    }

    @Test fun retryCannotSendAnEditedDraftAndAChangedAttachmentGetsANewId() = runTest {
        val c = fake(Scenario.quiet)
        var ids = 0
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c, makeID = { "m-${++ids}" })
        m.draft = "See this"
        m.stageFile("one.txt", 1) { byteArrayOf(1) }
        c.failNext = IllegalStateException()
        assertFalse(m.send())
        m.draft += " later"
        m.retry()
        assertTrue(c.sent.isEmpty())
        m.draft = "See this"
        m.unstageFile(m.stagedFiles.single())
        m.stageFile("two.txt", 1) { byteArrayOf(2) }
        assertTrue(m.send())
        assertEquals("m-2", c.sent.single().third)
    }

    @Test fun failedSendKeepsTextAndRetryUsesTheSameId() = runTest {
        val c = FakeEngineClient(Scenario.sendFails)
        var n = 0
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c, makeID = { n += 1; "id-$n" })
        m.load()
        m.draft = "hello"
        m.send()
        assertEquals("hello", m.draft); assertEquals("id-1", m.failedSend?.second)
        m.retry()
        assertEquals("id-1", m.failedSend?.second)        // the same id: never two messages
        assertEquals(1, n)
    }

    @Test fun unreachableComputerShowsInEveryList() = runTest {
        val c = FakeEngineClient(Scenario.unreachable)
        val b = BotsListModel(c, MemoryPinStore())
        b.load()
        assertTrue(b.loadFailed); assertTrue(b.loaded)
        assertEquals(ConnectionState.Unreachable(SampleData.now - 7_200_000), b.connection)
        val s = SessionsListModel(c)
        s.load()
        assertTrue(s.loadFailed)
    }

    @Test fun emptyListsAreEmptyNotFailed() = runTest {
        val c = FakeEngineClient(Scenario.empty)
        val b = BotsListModel(c, MemoryPinStore())
        b.load()
        assertTrue(b.loaded); assertFalse(b.loadFailed); assertTrue(b.rows.isEmpty())
        val s = SessionsListModel(c)
        s.load()
        assertTrue(s.groups.isEmpty())
    }

    /** Another environment starts it with its own agents and folders, a chat as well, and says itself why it can't. */
    @Test fun anotherEnvironmentIsAskedAndAnswersForItself() = runTest {
        val c = fake()
        val m = NewSessionModel(c, "Studio")
        m.load()
        m.move("Workstation")
        assertEquals(listOf(null, "Workstation"), c.asked)
        assertTrue(m.folders.all { it.startsWith("home/Workstation/") })
        m.typedFolder = "~/project"
        m.start()
        assertEquals("home/Workstation/project", c.started.last().root)
        m.begin(true)
        m.start()
        assertEquals("Workstation" to true, c.started.last().computer to c.started.last().chat)
        c.startRefusal = "Workstation can't be reached now."
        assertNull(m.start())
        assertEquals("Workstation can't be reached now.", m.errorText)
        m.move("Studio")
        assertNull(m.environment); assertNull(m.errorText); assertNull(c.asked.last())
    }

    /** Started on an environment that can't be reached now: said as it is, not as an error, and what was started is kept instead of started again. */
    @Test fun aStartOnAnEnvironmentThatIsAwayIsSaidAndKept() = runTest {
        val c = fake()
        val m = NewSessionModel(c, "Studio")
        m.load()
        m.prompt = "Fix the login"
        c.startAway = "Laptop can't be reached now, and your session was started there. It is in your list when it is back."
        assertNull(m.start())
        assertNull(m.errorText)
        assertEquals(c.startAway, m.note)
        assertNotNull(m.made)
        assertEquals("Fix the login", m.prompt)
        m.noted()
        assertNull(m.note); assertNull(m.made)
    }

    @Test fun newSessionPreselectsLastUsedAndStarts() = runTest {
        val c = fake()
        val m = NewSessionModel(c, "Studio")
        m.load()
        assertEquals("claude-code", m.backend)                   // the last used agent
        assertEquals("claude-sonnet", m.model); assertEquals("medium", m.effort)
        assertEquals("home/Studio/moss", m.folders.first())      // folders of existing sessions first
        assertEquals("home/Studio/moss", m.folder)
        m.typedFolder = "  home/Studio/new-thing "
        assertEquals("home/Studio/new-thing", m.folder)
        val id = m.start()
        assertNotNull(id)
        assertEquals(StartRequest("claude-code", "Studio", "home/Studio/new-thing", "claude-sonnet", "medium"), c.started.first())
        assertTrue(c.sessions().any { it.id == id })
    }

    @Test fun searchFindsOlderMessagesWithoutMarkingTheConversationRead() = runTest {
        val c = fake()
        val model = BotsListModel(c, MemoryPinStore())
        model.load()
        c.setConversation("s_alpha", List(75) { index ->
            ChatMessage("s_alpha#$index", MessageRole.user, if (index == 3) "Earlier match" else "Recent", index.toLong())
        })
        val hits = mutableListOf<String>()
        assertTrue(model.search("earlier match") { _, message -> hits.add(message.id) })
        assertEquals(listOf("s_alpha#3"), hits)
        assertTrue(c.markedRead.isEmpty())
    }

    @Test fun activityUsesEveryEngineMoodAndIgnoresOlderUpdates() = runTest {
        val model = BotsListModel(fake(), MemoryPinStore())
        model.load()
        for ((index, mood) in BotMood.entries.withIndex()) {
            model.apply(EngineEvent.Activity(BotActivity("alpha", mood, index.toLong() + 1)))
            model.apply(EngineEvent.Activity(BotActivity("alpha", BotMood.idle, 0)))
            assertEquals(mood, model.rows.single { it.id == "alpha" }.activity)
        }
    }

    @Test fun retryKeepsStartChoices() = runTest {
        val c = fake()
        val m = NewSessionModel(c, "Studio")
        m.load()
        m.chooseModel("claude-opus")
        m.effort = "low"
        m.pickedFolder = m.folders.last()
        val folder = m.folder
        c.failNext = FakeEngineClient.Failure("down")
        m.load()
        assertTrue(m.loadFailed)
        m.load()
        assertFalse(m.loadFailed)
        assertEquals("claude-opus", m.model)
        assertEquals("low", m.effort)
        assertEquals(folder, m.folder)
        m.chooseBackend("moss-code")
        m.typedFolder = "personal/project"
        val chosen = m.model to m.effort
        c.failNext = FakeEngineClient.Failure("down")
        m.load()
        assertTrue(m.loadFailed)
        m.load()
        assertEquals("moss-code", m.backend)
        assertEquals("personal/project", m.folder)
        assertEquals(chosen, m.model to m.effort)
    }

    @Test fun newSessionDefaultsFollowTheAgentChosen() = runTest {
        val m = NewSessionModel(fake(), "Studio")
        m.load()
        m.chooseBackend("moss-code")
        assertEquals("kimi-k3", m.model); assertEquals("medium", m.effort)   // no recent choice: the defaults
        m.chooseBackend("gemini")
        assertEquals(false, m.options?.known); assertNull(m.model)
        m.chooseBackend("claude-code")
        m.chooseModel("claude-opus")
        assertEquals("medium", m.effort)   // the effort stays when the new model has it
    }

    @Test fun newSessionRefusesTheMossHomeAndEmptyFolders() = runTest {
        val m = NewSessionModel(fake(), "Studio")
        m.load()
        m.typedFolder = "home/.moss"
        assertNull(m.start()); assertNotNull(m.errorText)
        m.typedFolder = "../x"
        assertNull(m.start())
    }

    @Test fun settingsLastSeenAndUnpair() = runTest {
        val c = FakeEngineClient(Scenario.unreachable)
        val m = SettingsModel(c, "1.0 (1)")
        m.load()
        assertEquals("Studio", m.computer?.name)
        assertEquals("Last seen 2 hours ago", m.lastSeenText(SampleData.now))
        m.unpair()
        assertNull(m.computer)
        assertNull(c.pairedComputer())
        assertEquals(1, c.unpairCount)
    }

    @Test fun pairingHappyPath() = runTest {
        val c = fake(Scenario.unpaired)
        val p = PairingModel(c, PhoneApp.moss)
        p.scanned("moss-pair:abc")
        val step = p.step as PairingModel.Step.Confirming
        assertEquals(4, step.proposal.words.size)
        p.confirm()
        assertEquals(PairingModel.Step.Paired(PairedComputer("Studio", "Phone")), p.step)
        assertNotNull(c.pairedComputer())
    }

    @Test fun pairingRejectsForeignCodeAndCanCancel() = runTest {
        val c = fake(Scenario.unpaired)
        val p = PairingModel(c, PhoneApp.moss)
        p.scanned("https://example.com")
        assertEquals(PairingModel.Step.Failed(PairingError.unreadableCode), p.step)
        p.retry()
        p.scanned("moss-pair:abc")
        p.cancel()
        assertEquals(PairingModel.Step.Scanning, p.step)
        assertNull(c.pairedComputer())
    }

    @Test fun composerOffersOnlyWhatIsBehindADoor() = runTest {
        val c = fake()
        val bot = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c)
        bot.loadComposer()
        assertEquals(true, bot.offers?.pictures)
        assertTrue(bot.offers!!.models.isEmpty())           // a bot's phone composer has no Model row
        assertTrue(bot.offers!!.efforts.isEmpty())          // nor an Effort row
        val code = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions[1]), c)
        code.loadComposer()
        assertFalse(code.offers!!.models.isEmpty())
        val first = code.offers!!.efforts[0]
        code.setEffort(first)
        assertEquals(first, code.offers?.effort)
        val gpt = code.offers!!.models.first { it.id == "gpt-5" }
        code.setModel(gpt)
        assertEquals("gpt-5", code.offers?.model)
        assertEquals("gpt-5", c.models["c2"])
    }

    @Test fun answeringOrSkippingKeepsTheNextQuestionAndItsDraft() = runTest {
        for (skip in listOf(false, true)) {
            val first = SampleData.questions.getValue("c4").copy(canSkip = true)
            val next = first.copy(callId = "next")
            lateinit var model: ConversationModel
            val client = object : EngineClient by fake() {
                var current = first
                suspend fun advance() {
                    current = next
                    model.refreshQuestion()
                    model.codeRunOf(next).write("Another answer")
                }
                override suspend fun pendingQuestion(session: String) = current
                override suspend fun answerQuestion(session: String, question: AskQuestion, answers: Map<String, String>) = advance()
                override suspend fun skipQuestion(session: String, question: AskQuestion) = advance()
            }
            model = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c4" }), client)
            model.refreshQuestion()
            assertTrue(if (skip) model.skipQuestion(first.callId) else model.answerQuestion(first.callId, mapOf(first.questions.single().text to "Green")))
            assertEquals(next, model.question)
            assertEquals("Another answer", model.codeRunOf(next).own)
        }
    }

    @Test fun aLateReadDoesNotBringBackAnAnsweredQuestion() = runTest {
        val first = SampleData.questions.getValue("c4").copy(canSkip = true)
        lateinit var model: ConversationModel
        val client = object : EngineClient by fake() {
            override suspend fun pendingQuestion(session: String): AskQuestion {
                if (model.question != null) model.skipQuestion(first.callId)
                return first
            }
            override suspend fun skipQuestion(session: String, question: AskQuestion) {}
        }
        model = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c4" }), client)
        model.refreshQuestion()
        model.refreshQuestion()
        assertNull(model.question)
    }

    @Test fun questionIsAnsweredOnce() = runTest {
        val c = fake()
        val m = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c4" }), c)
        m.loadComposer()
        assertNotNull(m.question)
        assertTrue(m.answerQuestion("ask_1", mapOf("Which colour should the new tag have?" to "Green")))
        assertNull(m.question)
        m.loadComposer()
        assertNull(m.question)
    }

    /** What is picked and written on a question that waits stands when the person opens another session and comes back: the conversation is made anew
     *  then. Answered, nothing of it is left. */
    @Test fun aWaitingQuestionsAnswerStandsWhenAnotherSessionWasOpened() = runTest {
        val c = fake(); val drafts = HostDraftStore()
        suspend fun open(id: String, host: String = "default") =
            ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == id }), c, hostID = host, draftStore = drafts).also { it.loadComposer() }
        val first = open("c4"); first.codeRunOf(first.question!!).write("Teal, like the sea")
        open("c2")
        val elsewhere = open("c4", "other-host")
        assertEquals("another environment's question has its own", "", elsewhere.codeRunOf(elsewhere.question!!).own)
        val again = open("c4"); val q = again.question!!
        assertEquals("Teal, like the sea", again.codeRunOf(q).own)
        assertTrue(again.answerQuestion("ask_1", mapOf("Which colour should the new tag have?" to "Teal")))
        assertNull("answered: nothing is left", drafts.answer("default", "c4"))
        assertEquals("the card keeps its answer until it has gone", "Teal, like the sea", again.codeRunOf(q).own)
        assertNull(drafts.answer("default", "c4"))
        drafts.clear("other-host")
        assertNull(drafts.answer("other-host", "c4"))
    }

    /** A bot's question of several: the picks, and which of them have their answer, stand while the person is with another bot; skipped, they go. */
    @Test fun aBotsPicksStandWhenAnotherBotWasOpened() = runTest {
        val c = fake(Scenario.severalQuestions); val drafts = HostDraftStore(); val luna = SampleData.bots.first { it.id == "luna" }
        suspend fun open() = ConversationModel(ConversationModel.Source.OfBot(luna), c, draftStore = drafts).also { it.loadComposer() }
        val first = open(); assertNull(first.runOf(first.question!!).press(1, 0))
        val again = open(); val run = again.runOf(again.question!!)
        assertTrue(run.draft.isPicked(1, 0)); assertEquals(setOf(0), run.ended)
        assertTrue(again.skipQuestion("ask_two"))
        assertNull(drafts.answer("default", luna.mainSession))
    }

    /** An answer or a skip carries the call the composer drew: for another call it is refused, and nothing is sent. */
    @Test fun anAnswerForAnotherCallIsRefused() = runTest {
        val c = fake()
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "luna" }), c)
        m.loadComposer()
        assertEquals("ask_2", m.question?.callId)
        assertFalse(m.answerQuestion("ask_old", mapOf("Which folder should I keep this week's receipts in?" to "Taxes")))
        assertFalse(m.skipQuestion("ask_old"))
        assertTrue(c.questionsAnswered.isEmpty() && c.questionsSkipped.isEmpty())
        assertEquals("ask_2", m.question?.callId)
        assertNotNull(m.errorText)
    }

    /** A call of several questions is answered together: no answers until each has one, then each keyed by its own text. */
    @Test fun aCallOfSeveralQuestionsIsAnsweredTogether() = runTest {
        val q = AskQuestion("ask_3", listOf(
            AskQuestion.Part("Day", "Which day?", listOf(AskQuestion.Option("Monday"), AskQuestion.Option("Friday"))),
            AskQuestion.Part("Time", "What time?", listOf(AskQuestion.Option("Morning"), AskQuestion.Option("Evening")), multiSelect = true),
        ))
        var d = QuestionDraft(q).toggle(1, 0)
        assertNull(d.answers)
        assertEquals(1, d.unanswered)
        d = d.toggle(0, 1).toggle(1, 1).typed(1, "  or late  ")
        assertEquals(mapOf("Which day?" to "Friday", "What time?" to "Morning, Evening, or late"), d.answers)
        // A single-choice pick replaces the earlier one; a pick in one question never touches another's.
        assertEquals(setOf(0), d.toggle(0, 0).picked[0])
        assertEquals(setOf(0, 1), d.toggle(0, 0).picked[1])
    }

    /** Two questions that read the same share the engine's one entry for that text: it holds both answers, each by its place or header. */
    @Test fun aCallWhoseQuestionsReadTheSameIsAnsweredHere() = runTest {
        val twin = AskQuestion("ask_twin", listOf(
            AskQuestion.Part(null, "Which one?", listOf(AskQuestion.Option("A"))),
            AskQuestion.Part(null, "Which one?", listOf(AskQuestion.Option("B"))),
        ))
        assertNull(QuestionDraft(twin).toggle(0, 0).answers)
        assertEquals(mapOf("Which one?" to "Question 1: A\nQuestion 2: B"), QuestionDraft(twin).toggle(0, 0).toggle(0, 1).answers)
        val named = twin.copy(questions = listOf(twin.questions[0].copy(header = "Saturday"), twin.questions[1].copy(header = "Sunday")))
        assertEquals(mapOf("Which one?" to "Saturday: A\nSunday: B"), QuestionDraft(named).toggle(0, 0).toggle(0, 1).answers)
    }

    /** A bot's open question can be skipped, and an agent's where its environment takes a skip; an older one's shows none. */
    @Test fun aQuestionCanBeSkippedWhereItsEnvironmentTakesASkip() = runTest {
        val c = fake()
        val luna = SampleData.bots.first { it.id == "luna" }
        val m = ConversationModel(ConversationModel.Source.OfBot(luna), c)
        m.loadComposer()
        val q = m.question
        assertNotNull(q)
        assertTrue(m.canSkipQuestion)
        assertTrue(m.skipQuestion(q!!.callId))
        assertNull(m.question)
        assertEquals(listOf(luna.mainSession to q.callId), c.questionsSkipped)
        val agent = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c4" }), c)
        agent.loadComposer()
        assertTrue(agent.canSkipQuestion)
        assertTrue(agent.skipQuestion("ask_1"))
        assertEquals("c4" to "ask_1", c.questionsSkipped.last())
        val older = object : EngineClient by fake() {
            override suspend fun pendingQuestion(session: String) = SampleData.questions["c4"]!!.copy(canSkip = false)
        }
        val before = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions.first { it.id == "c4" }), older)
        before.loadComposer()
        assertFalse(before.canSkipQuestion)
        assertFalse(before.skipQuestion("ask_1"))
    }

    /** Each closing record sets the state of the row where its question was asked, and is no row of its own. */
    @Test fun aClosedQuestionIsDrawnWhereItWasAskedWithHowItEnded() = runTest {
        val c = fake(Scenario.questionEnds)
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first { it.id == "luna" }), c)
        m.load()
        val rows = m.messages.mapNotNull { it.question }
        assertEquals(6, rows.size)
        assertTrue(rows.none { it.closing })
        assertEquals(
            listOf("Answered", "Answered by a plugin", "Skipped", "Withdrawn", "Ended: your environment stopped", "Closed"),
            rows.map { it.state.status?.title },
        )
        assertEquals("calendar-sync", rows[1].state.status?.detail)
        // A closing record that arrives live updates the row; one whose question isn't shown stays as its own row.
        m.apply(EngineEvent.Message("s_luna", ChatMessage("x1", MessageRole.question, "", SampleData.now,
            question = AskedQuestion("call_nowhere", text = "", state = QuestionState.Skipped, closing = true))))
        assertEquals(7, m.messages.count { it.question != null })
    }

    /** A coding session's answer stands with its question: every part keeps what was given for it, several choices as one text. */
    @Test fun aCodingSessionsAnswerStandsWithItsQuestion() = runTest {
        val rows = foldQuestions(SampleData.codeQuestionsOver).mapNotNull { it.question }
        assertEquals(6, rows.size)
        assertEquals(listOf(1, 2, 1, 0, 0, 1), rows.map { it.given!!.size })
        val (where, time) = rows[1].parts
        assertEquals("Studio, Laptop, the old one in the attic", where.given(rows[1].given!![0].answer))
        assertEquals("At two", time.given("At two (Recommended)"))
        assertEquals("in the order they were offered", "Studio, Laptop, a third", where.given("Laptop, Studio, a third"))
        assertEquals("own words that begin as a choice does", "Studio and Laptop", where.given("Studio and Laptop"))
    }

    /** A finished plan is answered as any question is, and says in a word what came of it. */
    @Test fun aPlanSaysWhatCameOfIt() {
        val part = requireNotNull(foldQuestions(SampleData.codePlan).mapNotNull { it.question }.single().parts.single())
        assertTrue(requireNotNull(part.plan).startsWith("## Dark mode"))
        assertEquals(listOf("Started", "Kept planning", "Look at the charts too."), listOf("Start", "Keep planning", "Look at the charts too.").map(part::given))
    }

    @Test fun listenerSeesTheSnapshotOfARunningTurn() = runTest {
        // A screen that opens mid-turn shows the status line the engine already has (the fake's first events).
        val c = fake(Scenario.midTurn)
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c)
        val job = backgroundScope.launch { m.run() }
        testScheduler.runCurrent()
        assertEquals("Alpha is working", m.statusLine)
        assertTrue(m.messages.isNotEmpty())
        m.stop()
        testScheduler.runCurrent()
        assertNull(m.statusLine)
        assertFalse(m.messages.any { it.text == DeliveryWords.interrupted })
        job.cancel()
    }

    @Test fun aPictureNeedsNoCaptionAndStaysAfterAnOfflineSend() = runTest {
        val c = fake(Scenario.quiet)
        val sent = mutableListOf<List<String>>()
        val client = object : EngineClient by c {
            override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>) {
                sent.add(images)
                c.send(session, text, clientMessageId, images, files)
            }
        }
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), client)
        m.draft = "  "
        assertFalse(m.send())
        m.stage(byteArrayOf(1), byteArrayOf(2))
        val image = m.staged.single()
        m.replyTo(ChatMessage("old", MessageRole.bot, "Earlier", 1))
        assertFalse(m.canSend)
        m.replyTo(null)
        assertTrue(m.canSend)
        c.failNext = IllegalStateException()
        assertFalse(m.send())
        val id = requireNotNull(m.failedSend).second
        assertEquals(image, m.staged.single())
        m.retry()
        assertEquals(listOf(listOf(image.path), listOf(image.path)), sent)
        assertEquals(id, c.sent.single().third)
        assertTrue(m.staged.isEmpty())
        assertFalse(m.canSend)
    }

    @Test fun fileIsStagedSentAndCleared() = runTest {
        val c = fake()
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c)
        m.load(); m.loadComposer()
        assertEquals(true, m.offers?.files)
        m.stageFile("Quarterly report.pdf", 1_240_000) { ByteArray(1_240_000) }
        assertEquals(listOf("Quarterly report.pdf"), m.stagedFiles.map { it.name })
        assertEquals("1.2 MB", byteCount(m.stagedFiles[0].size))
        m.draft = "Here it is"
        assertTrue(m.send())
        assertTrue(m.stagedFiles.isEmpty())
        assertEquals(listOf("staged/s_alpha/Quarterly report.pdf"), c.stagedFiles)
    }

    @Test fun sendingWaitsForEveryFileAndCancellationFreesTheComposer() = runTest {
        val c = fake(Scenario.quiet)
        val waiting = kotlinx.coroutines.CompletableDeferred<Unit>()
        val slow = object : EngineClient by c {
            override suspend fun stageFile(session: String, name: String, data: ByteArray): StagedFile {
                waiting.await()
                return c.stageFile(session, name, data)
            }
        }
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), slow)
        m.draft = "Check both"
        val first = backgroundScope.launch { m.stageFile("one.txt", 1) { byteArrayOf(1) } }
        val second = backgroundScope.launch { m.stageFile("two.txt", 1) { byteArrayOf(2) } }
        testScheduler.runCurrent()
        assertFalse(m.send())
        first.cancel(); first.join()
        assertFalse(m.canSend)
        waiting.complete(Unit)
        second.join()
        assertTrue(m.canSend)
        assertEquals("two.txt", m.stagedFiles.single().name)
        assertTrue(c.sent.isEmpty())
    }

    @Test fun aProviderThatDoesNotKnowTheSizeStillRespectsTheOfferedLimit() = runTest {
        val c = fake(Scenario.quiet)
        val small = object : EngineClient by c {
            override suspend fun composerOffers(session: String, kind: ConversationKind) = ComposerOffers(files = true, fileLimit = 5)
        }
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), small)
        m.loadComposer()
        m.stageFile("big.txt", -1) { ByteArray(6) }
        assertTrue(c.stagedFiles.isEmpty())
        assertTrue(m.errorText!!.startsWith("That file is too big."))
        m.stageFile("gone.txt", -1) { throw java.io.FileNotFoundException() }
        assertEquals("That file couldn't be read.", m.errorText)
        assertTrue(m.stagedFiles.isEmpty())
    }

    @Test fun fileOverTheLimitIsRefusedBeforeItIsRead() = runTest {
        val c = fake()
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c)
        m.loadComposer()
        var read = false
        m.stageFile("Site backup.zip", 60_000_000) { read = true; null }
        assertFalse(read)
        assertTrue(m.stagedFiles.isEmpty()); assertTrue(c.stagedFiles.isEmpty())
        assertEquals("That file is too big. The limit is 52.4 MB.", m.errorText)
        // The engine refuses too when the size it was told was wrong.
        m.stageFile("tiny.bin", 10) { ByteArray((FakeEngineClient.FILE_LIMIT + 1).toInt()) }
        assertEquals("That file is too big. The limit is 52.4 MB.", m.errorText)
    }

    @Test fun newBotPreselectsTheDefaultModelAndOpensTheBot() = runTest {
        val c = fake()
        val m = NewBotModel(c)
        m.load()
        assertEquals("kimi-k3", m.model)
        assertFalse(m.canCreate)
        m.name = "  Hazel "
        val bot = m.create()!!
        assertEquals("Hazel", bot.name); assertEquals("kimi-k3", bot.model)
        assertTrue(c.bots().any { it.id == bot.id })
        assertEquals("Hello, I am Hazel. What would you like to do?", c.conversation(bot.id, null, 10).messages.single().text)
    }

    @Test fun newBotRefusalLeavesTheSheet() = runTest {
        val c = fake()
        val m = NewBotModel(c)
        m.load()
        m.name = "Hazel"
        c.failNext = FakeEngineClient.Failure("down")
        assertNull(m.create())
        assertNotNull(m.errorText); assertEquals("Hazel", m.name)
    }

    @Test fun anAnswerCarriesTheCardTheScreenDrew() = runTest {
        // The client is handed the card object itself (its hash and fields), never only its id.
        val c = fake()
        val m = CardsModel(c, PhoneApp.moss, { SampleData.now }, steppingClock())
        m.load()
        val drawn = m.cards.first()
        m.answerShown(drawn, drawn.options.first())
        assertEquals(drawn.id to drawn.options.first().id, c.answered.single())
    }

    @Test fun aMessageCarriesAtMostTenFiles() = runTest {
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), fake())
        m.loadComposer()
        repeat(10) { m.stageFile("f$it.txt", 3) { "abc".toByteArray() } }
        assertEquals(10, m.stagedFiles.size)
        m.stageFile("f10.txt", 3) { "abc".toByteArray() }
        assertEquals(10, m.stagedFiles.size)
        assertEquals("A message can carry 10 files. Send these first.", m.errorText)
    }

    @Test fun theSixthBotOfTheDayIsRefusedInTheEnginesWords() = runTest {
        val c = fake()
        val m = NewBotModel(c)
        m.load()
        repeat(5) { m.name = "Bot $it"; assertNotNull(m.create()) }
        m.name = "One more"
        assertNull(m.create())
        assertTrue(m.errorText!!.startsWith("This phone has made 5 bots today"))
        assertEquals("One more", m.name)
    }

    // Read again (a set-aside, missed events): the iPhone's rows, case for case.

    private fun said(m: ConversationModel) = m.messages.map { it.text }
    private fun rec(seq: Long, text: String, at: Long, role: MessageRole = MessageRole.user, device: String? = null) =
        ChatMessage("s_alpha#$seq", role, text, at, device)

    /**
     * An open conversation while the computer sets its records aside (the runner's record lands where they were) and later gets
     * them back (each late copy at the place it was shown under): every record once, in the computer's order, never blank.
     */
    @Test fun anOpenConversationAcrossASetAsideAndADeliveryShowsEveryRecordOnceInOrder() = runTest {
        val c = fake(Scenario.quiet)
        val base = EarlierShown.BASE
        c.setConversation("s_alpha", listOf(rec(0, "one", 1), rec(1, "two", 2)))
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c)
        m.load()
        assertEquals(listOf("one", "two"), said(m))
        val three = rec(1, "three", 3, device = "Studio")
        c.setConversation("s_alpha", listOf(rec(0, "one", 1), three, rec(base, "Earlier on Pixel", 4, MessageRole.note), rec(base + 1, "two", 2)))
        m.apply(EngineEvent.Message("s_alpha", three))
        assertEquals(listOf("one", "three", "Earlier on Pixel", "two"), said(m))
        m.apply(EngineEvent.Message("s_alpha", rec(base, "Earlier on Pixel", 4, MessageRole.note)))
        m.apply(EngineEvent.Message("s_alpha", rec(base + 1, "two", 2)))
        m.apply(EngineEvent.Message("s_alpha", rec(4, "four", 5)))
        assertEquals(listOf("one", "three", "Earlier on Pixel", "two", "four"), said(m))
        c.setConversation("s_alpha", listOf(rec(0, "one", 1), three, rec(2, "Earlier on Pixel", 4, MessageRole.note), rec(3, "two", 2), rec(4, "four", 5)))
        m.apply(EngineEvent.EventsMissed)
        assertEquals(listOf("one", "three", "Earlier on Pixel", "two", "four"), said(m))
    }

    /** A record the computer shows as set aside, heard live by a conversation that never read it: the page is read again. */
    @Test fun aShownSetAsideRecordHeardLiveReadsThePageAgain() = runTest {
        val c = fake(Scenario.quiet)
        c.setConversation("s_alpha", listOf(rec(0, "one", 1)))
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c)
        m.load()
        val shown = rec(EarlierShown.BASE + 1, "two", 2)
        c.setConversation("s_alpha", listOf(rec(0, "one", 1), rec(EarlierShown.BASE, "Earlier on Pixel", 3, MessageRole.note), shown))
        m.apply(EngineEvent.Message("s_alpha", shown))
        assertEquals(listOf("one", "Earlier on Pixel", "two"), said(m))
    }

    /** Events went past unread (`Lagged`): an open conversation fills its gap from the page; a re-read that fails keeps what is shown. */
    @Test fun aChatOpenedOfflineGetsItsComposerAndQuestionBackWithoutSendingTheDraft() = runTest {
        val c = fake(Scenario.quiet)
        val luna = SampleData.bots.first { it.id == "luna" }
        val m = ConversationModel(ConversationModel.Source.OfBot(luna), c)
        c.dropLink()
        m.load(); m.loadComposer()
        assertTrue(m.initialLoadFailed)
        assertNull(m.offers)
        m.draft = "For later"
        c.comeBack()
        m.apply(EngineEvent.Connection(ConnectionState.Connected))
        assertTrue(m.firstRead)
        assertTrue(m.offers?.files == true)
        val q = requireNotNull(m.question)
        c.closeQuestionElsewhere(luna.mainSession, q.callId, QuestionState.Answered)
        m.apply(EngineEvent.EventsMissed)
        assertNull(m.question)
        assertEquals("For later", m.draft)
        assertTrue(c.sent.isEmpty())
    }

    @Test fun aGapCanRecoverEvenAnEmptyFirstPageAndKeepTheFailedDraft() = runTest {
        val c = fake(Scenario.quiet)
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c)
        c.setConversation("s_alpha", emptyList())
        c.dropLink()
        m.load()
        m.draft = "Unsent"
        assertFalse(m.send())
        val id = m.failedSend
        c.comeBack()
        m.apply(EngineEvent.EventsMissed)
        assertTrue(m.firstRead)
        assertFalse(m.initialLoadFailed)
        assertEquals(id, m.failedSend)
        assertEquals("Unsent", m.draft)
        assertEquals("Your message wasn't sent. It is still here.", m.errorText)
        assertTrue(c.sent.isEmpty())
    }

    @Test fun archivedSessionKeepsTheDraftAndAsksForRestore() = runTest {
        val c = fake(Scenario.quiet)
        val m = ConversationModel(ConversationModel.Source.OfSession(SampleData.sessions[1]), c)
        m.draft = "Continue"
        c.failNext = EnvironmentRefused("This session is archived. Restore it first.")
        assertFalse(m.send())
        assertEquals("This session is archived. Restore it first.", m.errorText)
        assertEquals("Continue", m.draft)
    }

    @Test fun missedEventsFillAnOpenConversationsGap() = runTest {
        val c = fake(Scenario.quiet)
        c.setConversation("s_alpha", listOf(rec(0, "one", 1)))
        val m = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots[0]), c)
        m.load()
        c.setConversation("s_alpha", listOf(rec(0, "one", 1), rec(1, "missed", 2), rec(2, "heard", 3)))
        m.apply(EngineEvent.Message("s_alpha", rec(2, "heard", 3)))
        assertEquals(listOf("one", "heard"), said(m))
        c.failNext = FakeEngineClient.Failure("down")
        m.apply(EngineEvent.EventsMissed)
        assertEquals("a failed read keeps what is shown", listOf("one", "heard"), said(m))
        m.apply(EngineEvent.EventsMissed)
        assertEquals(listOf("one", "missed", "heard"), said(m))
    }
}
