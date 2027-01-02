package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.vm.NewSessionModel
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.SendChannel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.callbackFlow

/**
 * The engine client the screens run on until the shared core exists: in memory, serving [SampleData], and deterministic, the
 * iPhone's `FakeEngineClient` call for call. It never sleeps; a turn it starts is finished by [finishTurn]. It is meant to be
 * called from one thread (the main thread in the apps, the test's thread in tests).
 */
class FakeEngineClient(
    private val scenario: Scenario = Scenario.idle,
    private val clock: () -> Long = { SampleData.now },
) : EngineClient {
    var voice: PhoneTalk? = null
    override suspend fun phoneTalk() = voice
    /** The MOSS version the environment says it has. */
    var environmentRuns: String? = null
    override suspend fun environmentVersion() = environmentRuns
    override val code = FakeCodeTools().also { tools ->
        tools.createInLibrary = ::makeLibraryFile
        // (As an environment does: no list has it, and no event tells of it.)
        tools.privateStart = { _, _, _ -> "private-${++privateChats}".also { conversations[it] = mutableListOf() } }
        tools.privateClose = { id -> removePrivate(id) }
        // What the newest MOSS lets a phone do besides.
        if (scenario == Scenario.work) tools.controls.value = tools.controls.value.let { it.copy(features = it.features + setOf("settingsFile", "account", "otherAgents", "onePicks", "pluginPanels")) }
    }
    enum class Scenario {
        /** Paired; a bot asks to set up GitHub, whose token is still missing, or kept already. */
        connectToken, connectTokenKept,
        /** The same of a bot on another environment, Laptop, which is on. */
        connectThere,
        /** Paired; Claude on Google Cloud has no key yet, one kept for Gemini fits it, and its place is Belgium. */
        claudeOnGoogle,
        /** Paired, everything quiet. */
        idle, projects,
        /** Paired; the coding session c1 has two side chats, one with a question for the person. */
        sideChats,
        /** Paired; the coding session c1 went on while the person was away: two answers came since they saw it. At work still, or done. */
        newReplies, newRepliesDone,
        /** Paired; two chats among the sessions, one still without a title. */
        chats,
        /** Paired; two sessions stand under another one, one of them a step further in. */
        nested,
        /** The same, the first chat with two versions. */
        chatVersions,
        /** Paired; sessions whose answers stand in an environment's log, so that a new session can go on from them: c2 with a branch of its own, c3 with
         *  none, c4 with no answer yet, c5's agent can't, c6's only from its last answer. */
        branches,
        /** Paired; a session waits with a card. Its environment is away. It can be answered only there. */
        heldCard, cardAway, answerThere,
        /** Paired; the coding session c1 works, and two messages wait for its turn's end. */
        messageBox,
        /** Paired, and nothing waits for the person (no cards): the plain list. */
        quiet,
        /** The same; a connector's page stands in Alpha's chat and in the coding session c2. */
        connectorPage,
        /** The same, its connector gone since. */
        connectorPageGone,
        /** Paired, and Alpha's turn is running (status line, Stop showing). */
        midTurn,
        /** Not paired yet. */
        unpaired,
        /** Paired, but the computer cannot be reached: every call fails. */
        unreachable,
        /** Paired, and nothing exists yet: no bots, sessions or cards. */
        empty,
        /** Paired, and every call waits (the loading state). */
        loading,
        /** Paired; one card has expired and another was answered on another device. */
        cardStates,
        /** Paired; sending a message fails. */
        sendFails,
        /** Paired; the conversation's waiting question is ten lines long and an option has a long preview. */
        tallQuestion,
        /** Paired; this phone already made its 5 bots today. */
        botLimit,
        /** Paired; the one card waiting is the provider-consent card, whose provider is only in its `host` field. */
        providerConsent,
        /** A plugin was installed from a terminal: its card is no bot's and no session's. */
        looseCard,
        /** Paired; the one card waiting is the engine's with no internet. */
        noInternet,
        pictureCard,
        /** Paired; Alpha asks to start a coding agent on another environment, as an older engine sends that card. */
        startAgentOld,
        /** The same, from an engine that says the card in words. */
        startAgent,
        /** The same on a model with no plain name, with a saved key. */
        startAgentModel,
        /** Paired; a card of a kind, fields, shapes and an answer this phone has never heard of. */
        inventedCard,
        /** Paired; a change another bot wanted, and a plugin's OK card it wanted (no bot's, MOSS Code's). */
        wantedBy,
        /** An agent proposed a connector from its session. */
        proposal,
        /** Paired; Alpha wants to change another bot: its look and its instructions on one card. */
        editBot,
        /** Paired; Alpha asks to use an app: the small card; and all three such cards (an app, one that can run commands, the mouse and keyboard). */
        appAccess,
        appAccessAll,
        unlockScreen, unlockKept, unlockWrong, macosAsks, macosStays,
        /** What a bot proposes to connect: one in its conversation, and all of them. */
        connect,
        connectAll,
        /** Paired; Alpha asks for the person's own browser, or can't use it: refused, or macOS's permissions missing. */
        browserAsks, browserRefused, browserPermissions,
        /** Paired; the one card waiting has more values than its area shows, so it waits to be scrolled to the end. */
        tallCard,
        /** Paired; Luna's conversation has a question closed each way the phone draws, and her open one waits below. */
        questionEnds,
        /** Paired; the coding session c1 has questions that are over: one choice, several with own words, one of two skipped, skipped, a long answer. */
        codeQuestionsOver,
        /** A coding session that plans: its finished plan waits, one is over. */
        codePlan,
        /** The agent of the coding session c1 left a card as its turn ended: a question with two answers; the same in Japanese, with four. */
        closingCard, closingCardJa,
        /** Paired; Luna asks a call of two questions, answered together. */
        severalQuestions,
        /** Paired; the one card waiting is a plugin's OK card with a checkbox per child plugin. */
        pluginOk,
        /** Paired; the replies of Alpha and of the coding session c2 hold interfaces (a table and chart, a form, a calculator, a block that can't be drawn, a choice). */
        visualReply,
        /** Paired; the trip card in the replies of Alpha (coral), Wren (sky) and Ember (violet), a chart in Wren's colours, a text card in Alpha's, and a chart the coding session c2's agent coloured itself. */
        cardColours,
        /** Paired; Alpha has a tab open on the computer that the phone may watch (a stream of three pictures). */
        browserTab,
        /** Paired; the computer shares its two displays (Settings, Screen): still pictures, the pointer and its shape. */
        screenShare,
        /** Paired; Ember and the coding session c2 use the computer. */
        computer,
        /** Paired; Alpha's conversation holds four notes about commands that waited for the person: allowed, finished (exit 0 and 2) and declined. */
        approvals,
        /** Paired; every warning a bot's chat can hold, one of each kind, at the foot of Alpha's conversation. */
        warnings,
        /** Paired; Alpha's and the coding session c2's conversations hold a Queued message, a Not delivered one and a Not run one. */
        delivery,
        /** Paired; the engine has three notices for the person (one with where names, one said 3 times, one with "and 2 more"). */
        notices,
        /** Paired; MOSS Code's tab bar: four sessions running (five of them with an icon of their own). */
        tabBar,
        /** Paired; MOSS Code's tab bar the person made his own, seven long, and sixty more sessions on three computers. */
        tabBarMany,
        /** Paired; two bots and three sessions whose names are longer than their rows (the names fade out at their ends). */
        longNames,
        /** Paired; Alpha's conversation and the coding session c3's hold two messages each (a short conversation starts at the top). */
        shortChat,
        /** Paired; the coding session c3's answer has commands, paths and links inside its sentences. */
        codeWords, work,
        /** Paired; the coding session c2 runs on "6.3 Astra" with six efforts (high now) and its own approval level (ask before risky actions). */
        composerControls,
        /** Paired; an older engine: no session carries a level (they follow their computer's) and `session.setLevel` is not there. */
        noLevel,
        /** Paired; a running coding session (c1) with its reasoning rows: titled and done, done with no title, hidden, and one still thinking. */
        thinking,
        /** Paired; a running coding session (c1) with its quiet lines: a compaction, the model out of reach, background tasks that ended, and the request that is tried again. */
        quietLines,
        /** Paired with two separate hosts (Studio active, Workstation inactive): never merged. */
        multiHost,
        /** Files the library keeps: one that can be opened, one on an environment that is off, one deleted from the library. */
        keptFiles,
        /** As `multiHost`, the two by one pairing with either: the person's devices are one group. */
        joinedHosts,
        /** Paired with an older MOSS that does not offer `settings.list`. */
        olderSettings,
    }

    class Failure(message: String) : Exception(message)

    companion object {
        /** 50 MiB a file, 10 files a message, 5 new bots a day per device: the engine's limits for a phone. */
        const val FILE_LIMIT: Long = 50L * 1024 * 1024
        const val FILES_PER_MESSAGE = 10
        const val BOTS_PER_DAY = 5
    }

    data class SettingsSetCall(val computer: String, val id: String, val value: SettingValue, val confirmed: Boolean)

    private class HostData(
        var paired: PairedComputer,
        var bots: MutableList<Bot>,
        var summaries: MutableList<BotSummary>,
        var conversations: MutableMap<String, MutableList<ChatMessage>>,
        var sessions: MutableList<SessionRow>,
        var cards: MutableList<Card>,
        var notices: List<EngineNotice>,
        var settingsEnvironments: MutableList<SettingsComputerList>,
        var connection: ConnectionState = ConnectionState.Connected,
        var offersSettingsList: Boolean = true,
    )

    private val hostEntries = mutableListOf<HostData>()
    private var activeHostId: String? = null
    private var addedHostCounter = 0

    private var paired: PairedComputer?
    private var botList = SampleData.bots.toMutableList()
    private val archivedBots = mutableMapOf<String, Pair<Bot, BotSummary?>>()
    private var summaryList = SampleData.summaries.toMutableList()
    private val conversations = mutableMapOf<String, MutableList<ChatMessage>>()
    private val sessionList = SampleData.sessions.toMutableList()
    private var cardList = SampleData.cards.toMutableList()
    private var noticeList = emptyList<EngineNotice>()
    private fun trait(key: String, vararg choices: String) = SettingsEntry("bot:alpha.$key", "bot:alpha", "Alpha: $key",
        apps = listOf("moss"), kind = "choice", choices = choices.map { SettingChoice(SettingValue.Text(it), it.replaceFirstChar { c -> c.uppercase() }) },
        value = SettingValue.Text(choices.first()), belongs = SettingBelongs.Bot("alpha"), change = SettingChange.yes)
    private fun field(id: String, title: String, kind: String, value: SettingValue, help: String? = null, change: SettingChange = SettingChange.yes, choices: List<SettingChoice>? = null) =
        SettingsEntry("plugin:$id", "plugin:${id.substringBefore('.')}", title, help, listOf("moss", "moss-code"), kind, choices, value = value, belongs = SettingBelongs.Person, change = change)
    /** One row of OpenSky's list in Settings. */
    private fun app(id: String, title: String, answer: String) = SettingsEntry("opensky:$id", "opensky", title, apps = listOf("moss", "moss-code"), kind = "choice",
        choices = listOf("always" to "Always allow", "ask" to "Ask", "refuse" to "Refuse").map { (value, words) -> SettingChoice(SettingValue.Text(value), words) },
        value = SettingValue.Text(answer), change = SettingChange.yes)
    private var settingsEnvironments = SampleData.settingsEnvironments.map { env ->
        if (scenario == Scenario.work && env.isSelf) env.copy(entries = env.entries + SettingsEntry("talks.enabled", "coding", "Talk with your agents",
            "A wave beside the microphone opens a talk with the session: you speak, its answer is said aloud, and one press ends it.",
            apps = listOf("moss-code"), kind = "toggle", value = SettingValue.Bool(true), change = SettingChange.yes, asOf = SampleData.ago(10)))
        else if (scenario != Scenario.quiet || !env.isSelf) env else env.copy(entries = env.entries + listOf(
            SettingsEntry("plugin:moss/shell.appearance.shard", "appearance", "Shard", apps = listOf("moss-code"), kind = "text",
                value = SettingValue.Text("session-5"), belongs = SettingBelongs.Person, change = SettingChange.yes),
            SettingsEntry("bot:alpha.name", "bot:alpha", "Alpha: name", apps = listOf("moss"), kind = "text",
                value = SettingValue.Text("Alpha"), belongs = SettingBelongs.Bot("alpha"), change = SettingChange.yes),
            trait("shape", "drop", "ball", "dome", "tile"),
            trait("color", "coral", "mint", "gold", "violet", "ink"),
            trait("eyes", "round", "tall", "dot", "calm", "capsule"),
            trait("temper", "steady", "restless", "slow", "bright"),
            trait("speed", "standard", "fast"),
            trait("effort", "default", "low", "high"),
            trait("material", "flat", "glow", "clay", "glass", "fold"),
            SettingsEntry("bot:alpha.model", "bot:alpha", "Alpha: model", apps = listOf("moss"), kind = "state",
                value = SettingValue.Text("Default"), belongs = SettingBelongs.Bot("alpha")),
            SettingsEntry("bot:alpha.ownWork", "bot:alpha", "Alpha: sets routines by itself", "It sets a routine without being asked, for what is worth watching or doing again. Off: it sets one only when you ask, and those it made with no message from you wait.",
                apps = listOf("moss"), kind = "toggle", value = SettingValue.Bool(true), belongs = SettingBelongs.Bot("alpha"), change = SettingChange.yes),
            SettingsEntry("bot:alpha.lan", "bot:alpha", "Alpha: local network", "Its pages may open what is on your network, like a router or a printer, and this environment at its network address.",
                apps = listOf("moss"), kind = "toggle", value = SettingValue.Bool(false), belongs = SettingBelongs.Bot("alpha"), change = SettingChange.yes),
            field("weather.units", "Units", "choice", SettingValue.Text("metric"), choices = listOf(SettingChoice(SettingValue.Text("metric"), "Metric"), SettingChoice(SettingValue.Text("imperial"), "Imperial"))),
            field("weather.homeTown", "homeTown", "text", SettingValue.Text("Lisbon")),
            // It decides what the plugin reaches: the engine asks on its card.
            field("weather.severeOnly", "Severe weather only", "toggle", SettingValue.Bool(false), "Asks the weather service for warnings alone.", SettingChange.no),
            field("moss/voice.speakReplies", "Speak replies", "toggle", SettingValue.Bool(false)),
            SettingsEntry("telemetry.tools", "telemetry", "Tools", "Calls and failures by built-in tool. Plugins and connectors count as other.", apps = listOf("moss", "moss-code"), kind = "toggle", value = SettingValue.Bool(false)),
            SettingsEntry("telemetry.failures", "telemetry", "Failure reports", "Failure code, place in MOSS, MOSS version and system, with a count.", apps = listOf("moss", "moss-code"), kind = "toggle", value = SettingValue.Bool(false)),
            SettingsEntry("telemetry.startup", "telemetry", "Startup time", "How often the engine starts in each time range.", apps = listOf("moss", "moss-code"), kind = "toggle", value = SettingValue.Bool(false)),
            SettingsEntry("telemetry.preview", "telemetry", "Show what would be sent", apps = listOf("moss", "moss-code"), kind = "state", choicesFrom = "telemetry.preview", value = SettingValue.Text("Reporting is unavailable. Nothing is sent.")),
            SettingsEntry("computer.smallWindow", "opensky", "Small window while an agent uses your screen",
                "The window with its conversation goes small in a corner, above the others, so you can follow the work and stop it. It is back at its size when the agent is done.",
                apps = listOf("moss", "moss-code"), kind = "toggle", value = SettingValue.Bool(true), change = SettingChange.yes),
            SettingsEntry("computer.attachedPointer", "opensky", "Show a pointer in attached apps",
                apps = listOf("moss", "moss-code"), kind = "toggle", value = SettingValue.Bool(true), change = SettingChange.yes),
            SettingsEntry("browser.proxy", "opensky", "Proxy for MOSS's browser", "How the pages of the built-in browser reach the internet. Pages that are open take a change at once. Your local network is always reached directly.",
                apps = listOf("moss", "moss-code"), kind = "choice", value = SettingValue.Text("explicit"), change = SettingChange.yes,
                choices = listOf(SettingChoice(SettingValue.Text("off"), "No proxy"), SettingChoice(SettingValue.Text("system"), "This system's proxy"), SettingChoice(SettingValue.Text("explicit"), "Your own address"))),
            SettingsEntry("browser.proxyAddress", "opensky", "Your proxy's address", "Like http://192.168.1.5:3128 or socks5://proxy.example:1080. Saving an address turns it on. Empty: none.",
                apps = listOf("moss", "moss-code"), kind = "text", value = SettingValue.Text("http://192.168.1.5:3128"), change = SettingChange.yes),
            SettingsEntry("opensky:connect", "opensky", "Connect Chrome", apps = listOf("moss", "moss-code"), kind = "toggle", value = SettingValue.Bool(true), change = SettingChange.yes),
            SettingsEntry("opensky:connect.state", "opensky", "OpenSky for Chrome", apps = listOf("moss", "moss-code"), kind = "state", value = SettingValue.Text("Connected")),
            SettingsEntry("opensky:unlock.who", "opensky", "May unlock this Mac",
                "You chose Always allow on their card. They unlock Studio without asking you, and it is locked again when they are done. When you remove the last one, the password is deleted too.",
                apps = listOf("moss", "moss-code"), kind = "choice", value = SettingValue.Text("who"), change = SettingChange.yes,
                choices = listOf("who" to "Juniper, Notes", "bot:juniper" to "Remove Juniper", "session:s_notes" to "Remove Notes").map { (value, words) -> SettingChoice(SettingValue.Text(value), words) }),
            SettingsEntry("opensky:question.who", "opensky", "May answer macOS",
                "You chose Always allow on their card. They answer macOS's questions on Studio without asking you: MOSS can then open programs and give them access to this Mac. Passwords stay yours.",
                apps = listOf("moss", "moss-code"), kind = "choice", value = SettingValue.Text("who"), change = SettingChange.yes,
                choices = listOf("who" to "Juniper", "bot:juniper" to "Remove Juniper").map { (value, words) -> SettingChoice(SettingValue.Text(value), words) }),
            SettingsEntry("opensky:unlock", "opensky", "Password to unlock this Mac", "Kept on Studio alone. MOSS types it at the lock screen only for a bot or session you chose Always allow for.",
                apps = listOf("moss", "moss-code"), kind = "choice", value = SettingValue.Text("kept"), change = SettingChange.yes,
                choices = listOf(SettingChoice(SettingValue.Text("kept"), "Kept"), SettingChoice(SettingValue.Text("removed"), "Delete"))),
            app("foreground", "Your mouse and keyboard", "ask"), app("browser-extension", "Your own browser", "ask"), app("com.example.notebook", "Notebook", "always"), app("com.example.shell", "Shell", "refuse"),
            SettingsEntry("tools:moss/web", "tools", "Web", apps = listOf("moss", "moss-code"), kind = "choice", value = SettingValue.Null, belongs = SettingBelongs.Person, change = SettingChange.yes)))
    }.toMutableList()
    var offersSettingsList: Boolean = scenario != Scenario.olderSettings
    var refuseNextSetting: String? = null
    val settingsSetCalls = mutableListOf<SettingsSetCall>()
    /** The lists that aren't all there is. */
    val openLists = mutableSetOf<String>()
    val settingsChoicesCalls = mutableListOf<Pair<String, String>>()
    private val waiting = mutableMapOf<String, MutableList<MessageBox.Waiting>>()
    private val statusLines = linkedMapOf<String, String>()
    private val subscribers = mutableListOf<SendChannel<EngineEvent>>()
    private var connection: ConnectionState = ConnectionState.Connected
    private var otherAppInstalled = true
    private var answeredElsewhereIDs = setOf<String>()
    private val acceptedCodePrefix = "moss-pair:"

    /** Everything the client was asked to do, in order: tests read it. */
    val sent = mutableListOf<Triple<String, String, String>>()
    val stopped = mutableListOf<String>()
    val answered = mutableListOf<Pair<String, String>>()
    val markedRead = mutableListOf<String>()
    /** When set, the next call that can fail throws it, once. */
    var failNext: Exception? = null

    init {
        for (bot in SampleData.bots) conversations[bot.mainSession] = SampleData.conversation(bot.id).toMutableList()
        conversations["s_alpha"] = SampleData.conversation("alpha").toMutableList()
        for (s in SampleData.sessions) conversations[s.id] = SampleData.sessionMessages(s.id).toMutableList()
        val here = PairedComputer(SampleData.computerName, SampleData.phoneName)
        paired = here
        when (scenario) {
            Scenario.projects -> {
                sessionList.clear()
                sessionList.addAll(SampleProjects.sessions)
                conversations["c5"] = mutableListOf(
                    ChatMessage("brief", MessageRole.user, "Check pairing and move the settings page to the new form.", clock() - 900_000),
                    ChatMessage("update", MessageRole.agent, "Pairing is running 50 checks. Settings needs approval to remove the old form folder. The review is complete.", clock() - 60_000),
                )
                conversations["c3"] = mutableListOf(ChatMessage("review", MessageRole.agent, "Reviewed the new settings form.", clock() - 120_000))
            }
            Scenario.heldCard, Scenario.cardAway, Scenario.answerThere -> {
                cardList = if (scenario == Scenario.answerThere) mutableListOf() else mutableListOf(SampleHeldCard.card(away = scenario == Scenario.cardAway))
                sessionList.clear()
                sessionList.addAll(SampleHeldCard.sessions(there = scenario != Scenario.heldCard))
                conversations["c1"] = SampleNewReplies.messages.toMutableList()
            }
            Scenario.nested -> {
                cardList = mutableListOf()
                sessionList.clear()
                sessionList.addAll(SampleData.nested)
            }
            Scenario.chats -> {
                cardList = mutableListOf()
                sessionList.clear()
                sessionList.addAll(SampleChats.sessions)
                conversations["chat1"] = SampleChats.messages.toMutableList()
            }
            Scenario.chatVersions -> {
                cardList = mutableListOf()
                sessionList.clear(); sessionList.addAll(SampleChats.versions)
                conversations["chat1"] = SampleChats.more.toMutableList()
                conversations["chat1b"] = SampleChats.anew.toMutableList()
            }
            Scenario.branches -> {
                cardList = mutableListOf()
                sessionList.clear(); sessionList.addAll(SampleData.sessions.map { it.copy(needsYou = null, waiting = null) })
                for (id in listOf("c2", "c3", "c5", "c6")) conversations[id] = SampleData.sessionMessages("c2").flatMapIndexed { i, m ->
                    // Its turn begins behind the person's message, as an environment says it.
                    val said = m.copy(id = "$id#${i * 3 + 1}")
                    if (said.role == MessageRole.user) listOf(said, quietLine(QuietLine.Began, "$id#${i * 3 + 2}", said.at)) else listOf(said)
                }.toMutableList()
                conversations["c4"] = mutableListOf()
            }
            Scenario.newReplies, Scenario.newRepliesDone -> {
                val works = scenario == Scenario.newReplies
                cardList = mutableListOf()
                sessionList.clear()
                sessionList.addAll(SampleNewReplies.sessions(works))
                conversations["c1"] = SampleNewReplies.messages.toMutableList()
                if (works) statusLines["c1"] = "Working"
            }
            Scenario.connectorPageGone -> {
                cardList = mutableListOf()
                conversations["s_alpha"] = ConnectorPageSample.gone.toMutableList()
            }
            Scenario.connectorPage -> {
                cardList = mutableListOf()
                conversations["s_alpha"] = ConnectorPageSample.chat.toMutableList()
                conversations["c2"] = ConnectorPageSample.session.toMutableList()
            }
            Scenario.messageBox -> {
                cardList = mutableListOf()
                sessionList.clear()
                sessionList.addAll(SampleData.sessions.map { it.copy(needsYou = null) })
                statusLines["c1"] = "Running the tests"
                waiting["c1"] = SampleMessageBox.waiting.toMutableList()
            }
            Scenario.sideChats -> {
                cardList = mutableListOf()
                sessionList.clear()
                sessionList.addAll(SampleData.sessions.map { it.copy(needsYou = null) } + SampleSideChats.sessions)
                conversations["side1"] = mutableListOf(ChatMessage("side1-1", MessageRole.user, "How many runs have passed so far?", clock() - 80_000))
                conversations["side2"] = mutableListOf(
                    ChatMessage("side2-1", MessageRole.user, "Why does the test wait at all?", clock() - 1_390_000),
                    ChatMessage("side2-2", MessageRole.agent, "The four words come from the other device, so the test has to wait until they are there.", clock() - 1_300_000))
            }
            Scenario.quiet -> cardList = mutableListOf()
            Scenario.computer -> {
                cardList = mutableListOf()
                sessionList.replaceAll { if (it.id == "c2") it.copy(needsYou = null) else it }
                statusLines["s_ember"] = "Ember is using the computer"
                statusLines["c2"] = "Using the computer"
                conversations["s_ember"] = mutableListOf(ChatMessage("u1", MessageRole.user, "Book me the 9:40 to the coast on Friday, two seats together, and put it in my notes.", SampleData.ago(60)),
                    ChatMessage("u2", MessageRole.bot, "On it. I'll use the browser for the seats.", SampleData.ago(40)))
                conversations["c2"] = mutableListOf(ChatMessage("c2#1", MessageRole.user, "Open the booking page and check that two seats can be picked.", SampleData.ago(60)),
                    ChatMessage("c2#2", MessageRole.agent, "I'll open it in the browser and go through it like a visitor would.", SampleData.ago(40)))
            }
            Scenario.work -> {
                cardList = mutableListOf()
                sessionList.replaceAll { if (it.id == "c3") it.copy(title = "Check the folder picker", backend = "moss-code") else it }
                conversations["c3"] = mutableListOf(
                    ChatMessage("c3#1", MessageRole.user, "Run the folder picker tests and keep watching for changes.", SampleData.ago(75)),
                    ChatMessage("c3#2", MessageRole.note, "", SampleData.ago(60), action = ToolAction("watch", null, "Bash", null, longLabel = true)),
                    ChatMessage("c3#3", MessageRole.note, "", SampleData.ago(55), action = ToolAction("watch", null, null, false)),
                    ChatMessage("c3#4", MessageRole.agent, "All 12 tests passed. I’ll run them again when a file changes.", SampleData.ago(12)),
                )
            }
            Scenario.composerControls -> {}
            Scenario.noLevel -> sessionList.replaceAll { it.copy(level = null) }
            Scenario.idle, Scenario.loading, Scenario.sendFails, Scenario.browserTab, Scenario.screenShare -> {}
            Scenario.botLimit, Scenario.tallQuestion, Scenario.severalQuestions -> cardList = mutableListOf()
            Scenario.midTurn -> {
                statusLines["s_alpha"] = "Alpha is working"
                statusLines["c1"] = "Working"
                val i = botList.indexOfFirst { it.id == "alpha" }
                if (i >= 0) botList[i] = botList[i].copy(state = BotState.thinking)
            }
            Scenario.unpaired -> paired = null
            Scenario.unreachable -> {
                paired = here.copy(lastSeen = SampleData.now - 2 * 3600 * 1000)
                connection = ConnectionState.Unreachable(SampleData.now - 2 * 3600 * 1000)
            }
            Scenario.empty -> {
                paired = here.copy(lastSeen = SampleData.now - 30_000)
                botList = mutableListOf(); summaryList = mutableListOf(); sessionList.clear(); cardList = mutableListOf()
            }
            Scenario.providerConsent -> cardList = mutableListOf(SampleData.providerConsentCard)
            Scenario.looseCard -> cardList = mutableListOf(SampleData.looseCard)
            Scenario.noInternet -> cardList = mutableListOf(SampleData.noInternetCard)
            Scenario.pictureCard -> cardList = mutableListOf(SampleData.pictureCard)
            Scenario.startAgentOld -> cardList = mutableListOf(SampleData.startAgentOldCard)
            Scenario.startAgent -> cardList = mutableListOf(SampleData.startAgentCard)
            Scenario.startAgentModel -> cardList = mutableListOf(SampleData.startAgentModelCard)
            Scenario.inventedCard -> cardList = mutableListOf(SampleData.inventedCard)
            Scenario.proposal -> cardList = SampleData.proposalCards.toMutableList()
            Scenario.wantedBy -> cardList = SampleData.wantedCards.toMutableList()
            Scenario.editBot -> cardList = mutableListOf(SampleData.editBotCard)
            Scenario.appAccess -> cardList = mutableListOf(SampleData.accessCards[0])
            Scenario.unlockScreen, Scenario.unlockKept, Scenario.unlockWrong -> {
                val card = SampleData.unlockCard
                cardList = mutableListOf(if (scenario == Scenario.unlockWrong)
                    card.copy(fields = card.fields + ("reason" to SealedValue.Text(SampleData.changedPassword))) else card)
            }
            Scenario.macosAsks -> cardList = mutableListOf(SampleData.questionCard)
            Scenario.macosStays -> cardList = mutableListOf(SampleData.questionStaysCard)
            Scenario.connect -> cardList = mutableListOf(SampleData.connectCards[0])
            Scenario.connectThere -> {
                cardList = mutableListOf(SampleData.setUpThereCard)
                val i = settingsEnvironments.indexOfFirst { it.computer == "Laptop" }
                settingsEnvironments[i] = settingsEnvironments[i].let { it.copy(online = true, entries = it.entries + SampleData.setUpFields(token = false)) }
            }
            Scenario.claudeOnGoogle -> settingsEnvironments[0] = settingsEnvironments[0].let { it.copy(entries = it.entries + SampleData.claudeOnGoogleFields) }
            Scenario.connectToken, Scenario.connectTokenKept -> {
                cardList = mutableListOf(SampleData.setUpTokenCard)
                settingsEnvironments[0] = settingsEnvironments[0].let { it.copy(entries = it.entries + SampleData.setUpFields(token = scenario == Scenario.connectTokenKept)) }
            }
            Scenario.connectAll -> cardList = SampleData.connectCards.toMutableList()
            Scenario.appAccessAll -> cardList = SampleData.accessCards.toMutableList()
            Scenario.browserAsks -> cardList = mutableListOf(SampleData.browserCards[0])
            Scenario.browserRefused -> cardList = mutableListOf(SampleData.browserCards[1])
            Scenario.browserPermissions -> cardList = mutableListOf(SampleData.browserCards[2])
            Scenario.tallCard -> cardList = mutableListOf(SampleData.tallCard)
            Scenario.pluginOk -> cardList = mutableListOf(SampleData.pluginOkCard)
            Scenario.codeQuestionsOver -> { cardList = mutableListOf(); conversations["c1"] = SampleData.codeQuestionsOver.toMutableList() }
            Scenario.closingCard, Scenario.closingCardJa -> {
                cardList = mutableListOf(); conversations["c1"] = SampleData.closingTurn(scenario == Scenario.closingCardJa).toMutableList()
                sessionList.replaceAll { if (it.id == "c1") SampleData.withClosing(it, scenario == Scenario.closingCardJa) else it }
            }
            Scenario.codePlan -> {
                cardList = mutableListOf(); conversations["c1"] = SampleData.codePlan.toMutableList()
                val i = sessionList.indexOfFirst { it.id == "c1" }
                if (i >= 0) sessionList[i] = sessionList[i].copy(level = "plan:ask-risky")
            }
            Scenario.questionEnds -> { cardList = mutableListOf(); conversations["s_luna"] = SampleData.questionEnds.toMutableList() }
            Scenario.visualReply -> {
                conversations["s_alpha"] = SampleData.visualConversation(MessageRole.bot).toMutableList()
                conversations["c2"] = SampleData.visualConversation(MessageRole.agent).toMutableList()
            }
            Scenario.cardColours -> {
                cardList = mutableListOf()
                fun reply(id: String, program: String, said: String, role: MessageRole = MessageRole.bot) =
                    ChatMessage(id, role, "$said\n\n```openui-lang\n$program\n```", SampleData.now - 400_000)
                conversations["s_alpha"] = SampleData.cardColoursConversation(MessageRole.bot, reply("x2", SampleData.colourText, "Here is what changed:")).toMutableList()
                conversations["s_wren"] = SampleData.cardColoursConversation(MessageRole.bot, reply("l2", SampleData.colourLines, "And the steps:")).toMutableList()
                conversations["s_ember"] = SampleData.cardColoursConversation(MessageRole.bot).toMutableList()
                conversations["c2"] = listOf(
                    ChatMessage("l1", MessageRole.user, "Chart the steps, in colours you pick.", SampleData.now - 900_000),
                    reply("l2", SampleData.colourPicked, "Here it is:", MessageRole.agent),
                ).toMutableList()
            }
            Scenario.warnings -> {
                conversations["s_alpha"] = SampleData.warningConversation().toMutableList()
                noticeList = SampleData.warningNotices + SampleData.notices.takeLast(1)
                cardList = mutableListOf()
            }
            Scenario.approvals -> conversations["s_alpha"] = SampleData.approvalConversation().toMutableList()
            Scenario.delivery -> {
                conversations["s_alpha"] = SampleData.deliveryConversation(MessageRole.bot).toMutableList()
                conversations["c2"] = SampleData.deliveryConversation(MessageRole.agent).toMutableList()
            }
            Scenario.notices -> noticeList = SampleData.notices
            Scenario.tabBar -> { setSessions(SampleData.tabBarSessions) }
            Scenario.tabBarMany -> { setSessions(SampleData.tabBarSessions + SampleData.manySessions(60)) }
            Scenario.longNames -> {
                botList = (SampleData.longNameBots + botList).toMutableList()
                summaryList = (SampleData.longNameSummaries + summaryList).toMutableList()
                sessionList.addAll(0, SampleData.longNameSessions)
                for (b in SampleData.longNameBots) conversations[b.mainSession] = SampleData.conversation(b.id).toMutableList()
                for (s in SampleData.longNameSessions) conversations[s.id] = SampleData.sessionMessages(s.id).toMutableList()
            }
            Scenario.thinking -> {
                cardList = mutableListOf()
                conversations["c1"] = SampleData.thinkingConversation().toMutableList()
                statusLines["c1"] = "Working"
            }
            Scenario.quietLines -> {
                cardList = mutableListOf()
                setSessions(sessionList.map { if (it.id == "c1") it.copy(title = "Check the orchard packing lists", needsYou = null) else it })
                conversations["c1"] = SampleData.quietLines().toMutableList()
                statusLines["c1"] = "Working"
            }
            Scenario.shortChat -> {
                conversations["s_alpha"] = SampleData.shortChat(MessageRole.bot).toMutableList()
                conversations["c3"] = SampleData.shortChat(MessageRole.agent).toMutableList()
            }
            Scenario.codeWords -> conversations["c3"] = SampleData.codeWords.toMutableList()
            Scenario.cardStates -> {
                // The first card ran out of time; the third one is answered on another device.
                val i = cardList.indexOfFirst { it.id == "card_0a1b2c3d" }
                if (i >= 0) cardList[i] = cardList[i].copy(expiresAt = SampleData.now - 60_000)
                answeredElsewhereIDs = setOf("card_55aa66bb")
            }
            Scenario.keptFiles -> {
                cardList = mutableListOf()
                conversations["s_alpha"] = KeptFileSamples.conversation.toMutableList()
            }
            Scenario.multiHost, Scenario.joinedHosts, Scenario.olderSettings -> {}
        }
        // These are about the message box, or what stands over it: no bot's card waits in its place (as in the iPhone's samples).
        if (scenario in setOf(Scenario.visualReply, Scenario.midTurn, Scenario.shortChat, Scenario.longNames, Scenario.sendFails, Scenario.delivery)) cardList.removeAll { it.bot != null }
        if (paired != null && scenario != Scenario.unreachable && scenario != Scenario.empty) paired = paired?.copy(lastSeen = SampleData.now - 20_000)
        paired?.let { p ->
            hostEntries.add(
                HostData(
                    paired = p,
                    bots = botList,
                    summaries = summaryList,
                    conversations = conversations,
                    sessions = sessionList,
                    cards = cardList,
                    notices = noticeList,
                    settingsEnvironments = settingsEnvironments,
                    connection = connection,
                    offersSettingsList = offersSettingsList,
                ),
            )
            activeHostId = p.id
        }
        if (scenario == Scenario.multiHost || scenario == Scenario.joinedHosts) {
            val secondConvs = mutableMapOf<String, MutableList<ChatMessage>>()
            for (b in SampleData.secondHostBots) {
                secondConvs[b.mainSession] = mutableListOf(ChatMessage("${b.id}-1", MessageRole.bot, "Hello from ${b.name} on Workstation.", SampleData.ago(300)))
            }
            for (s in SampleData.secondHostSessions) {
                secondConvs[s.id] = mutableListOf(ChatMessage("${s.id}-1", MessageRole.agent, "Working on Workstation.", SampleData.ago(120)))
            }
            hostEntries.add(
                HostData(
                    paired = PairedComputer(SampleData.secondHostName, SampleData.phoneName, lastSeen = SampleData.now - 60_000, id = SampleData.secondHostId),
                    bots = SampleData.secondHostBots.toMutableList(),
                    summaries = SampleData.secondHostSummaries.toMutableList(),
                    conversations = secondConvs,
                    sessions = SampleData.secondHostSessions.toMutableList(),
                    cards = mutableListOf(),
                    notices = emptyList(),
                    settingsEnvironments = SampleData.secondHostSettingsEnvironments.toMutableList(),
                    connection = ConnectionState.Connected,
                    offersSettingsList = true,
                ),
            )
        }
    }

    private fun saveActiveHostSnapshot() {
        val id = activeHostId ?: return
        val h = hostEntries.firstOrNull { it.paired.id == id } ?: return
        paired?.let { h.paired = it }
        h.bots = botList
        h.summaries = summaryList
        h.conversations = conversations.toMutableMap()
        h.sessions = sessionList
        h.cards = cardList
        h.notices = noticeList
        h.settingsEnvironments = settingsEnvironments
        h.connection = connection
        h.offersSettingsList = offersSettingsList
    }

    private fun loadHostSnapshot(h: HostData) {
        activeHostId = h.paired.id
        paired = h.paired
        botList = h.bots
        summaryList = h.summaries
        conversations.clear()
        conversations.putAll(h.conversations)
        sessionList.clear()
        sessionList.addAll(h.sessions)
        cardList = h.cards
        noticeList = h.notices
        settingsEnvironments = h.settingsEnvironments
        connection = h.connection
        offersSettingsList = h.offersSettingsList
    }

    override suspend fun pairedComputer(): PairedComputer? = paired

    override suspend fun hosts(): List<PairedHost> {
        saveActiveHostSnapshot()
        return hostEntries.map { h ->
            PairedHost(
                id = h.paired.id,
                name = h.paired.name,
                deviceName = h.paired.deviceName,
                lastSeen = h.paired.lastSeen,
                isActive = h.paired.id == activeHostId,
                joined = scenario == Scenario.joinedHosts,
            )
        }
    }

    override suspend fun selectHost(id: String): PairedComputer {
        saveActiveHostSnapshot()
        val target = hostEntries.firstOrNull { it.paired.id == id } ?: throw PairingException(PairingError.unreachable)
        loadHostSnapshot(target)
        emit(EngineEvent.HostChanged(target.paired))
        emit(EngineEvent.Connection(connection))
        return target.paired
    }

    override suspend fun removeHost(id: String): PairedComputer? {
        saveActiveHostSnapshot()
        val pos = hostEntries.indexOfFirst { it.paired.id == id }
        if (pos < 0) return paired
        val wasActive = hostEntries[pos].paired.id == activeHostId
        hostEntries.removeAt(pos)
        if (!wasActive) return paired
        if (hostEntries.isEmpty()) {
            activeHostId = null
            paired = null
            botList = mutableListOf()
            summaryList = mutableListOf()
            conversations.clear()
            sessionList.clear()
            cardList = mutableListOf()
            noticeList = emptyList()
            settingsEnvironments = mutableListOf()
            connection = ConnectionState.Connected
            emit(EngineEvent.HostChanged(null))
            return null
        }
        val next = hostEntries.first()
        loadHostSnapshot(next)
        emit(EngineEvent.HostChanged(next.paired))
        emit(EngineEvent.Connection(connection))
        return next.paired
    }

    /** Tests: changes one host's reachability without affecting other hosts. */
    fun setHostConnection(hostId: String, state: ConnectionState) {
        saveActiveHostSnapshot()
        val target = hostEntries.firstOrNull { it.paired.id == hostId } ?: return
        target.connection = state
        if (hostId == activeHostId) {
            connection = state
            emit(EngineEvent.Connection(state))
        }
    }

    private suspend fun maybeFail() {
        if (scenario == Scenario.loading) awaitCancellation()
        if (connection is ConnectionState.Unreachable) throw Failure("unreachable")
        failNext?.let { failNext = null; throw it }
    }

    private fun emit(e: EngineEvent) { for (c in subscribers.toList()) c.trySend(e) }

    /** Tests: a conversation's records as the computer shows them now, told to no one: the next page read gives these. */
    fun setConversation(session: String, messages: List<ChatMessage>) { conversations[session] = messages.toMutableList() }
    /** Tests and pictures: a bot's look as its record has it. */
    fun setFace(bot: String, face: BotFaceSpec) { botList.replaceAll { if (it.id == bot) it.copy(face = face) else it } }
    /** Tests: a live record as the engine sends it, changing nothing stored. */
    fun hear(session: String, m: ChatMessage) = emit(EngineEvent.Message(session, m))
    /** Tests: the request that holds a message went out. */
    fun wentOut(session: String, id: String) = emit(EngineEvent.Delivered(session, id, Delivery.Taken))
    /** Tests: events went past before they were read (the core's `Lagged`). */
    fun linkSessions(from: String, to: String) = emit(EngineEvent.SessionLink(from, to))
    fun missEvents() = emit(EngineEvent.EventsMissed)

    // Pairing

    /** How many times a pairing was dialled (a code reached the engine): tests read it. */
    var pairingDials = 0
    /** While set and not completed, a dialled environment hasn't answered yet. */
    var dialsUntil: CompletableDeferred<Unit>? = null
    override suspend fun beginPairing(code: String): PairingProposal {
        pairingDials += 1
        dialsUntil?.await()
        // Adding a host when another host is unreachable still dials the new host cleanly.
        if (scenario == Scenario.loading) awaitCancellation()
        failNext?.let { failNext = null; throw it }
        if (!code.startsWith(acceptedCodePrefix)) throw PairingException(PairingError.unreadableCode)
        // A code whose time has run out, as the engine refuses one.
        if (code == "moss-pair:expired") throw PairingException(PairingError.expired)
        val suffix = code.removePrefix(acceptedCodePrefix).trim()
        val hostName = when {
            suffix.equals("workstation", ignoreCase = true) -> SampleData.secondHostName
            hostEntries.isEmpty() -> SampleData.computerName
            suffix.isNotEmpty() && suffix != "abc" && suffix != "sample" -> suffix.replaceFirstChar { it.uppercase() }
            else -> "Host ${hostEntries.size + 1}"
        }
        return PairingProposal("pair_1", hostName, listOf("maple", "orbit", "velvet", "canyon"))
    }
    var waitingForComputer = false
    /** What the environment's person says while it is asked ([waitingForComputer]): the first answer counts, a cancel here among them. */
    var pairingAnswer: CompletableDeferred<Boolean>? = null
        private set
    var confirmationCount = 0
    override suspend fun confirmPairing(proposal: PairingProposal): PairedComputer {
        confirmationCount++
        if (waitingForComputer) {
            val asked = CompletableDeferred<Boolean>().also { pairingAnswer = it }
            if (!asked.await()) throw PairingException(PairingError.computerDeclined)
        }
        if (scenario == Scenario.loading) awaitCancellation()
        failNext?.let { failNext = null; throw it }
        saveActiveHostSnapshot()
        val id = if (hostEntries.isEmpty()) "default" else {
            addedHostCounter += 1
            "host_added_$addedHostCounter"
        }
        val p = PairedComputer(proposal.computer, SampleData.phoneName, id = id)
        if (hostEntries.isEmpty()) {
            paired = p
            hostEntries.add(
                HostData(
                    paired = p,
                    bots = botList,
                    summaries = summaryList,
                    conversations = conversations.toMutableMap(),
                    sessions = sessionList.toMutableList(),
                    cards = cardList,
                    notices = noticeList,
                    settingsEnvironments = settingsEnvironments,
                    connection = ConnectionState.Connected,
                    offersSettingsList = offersSettingsList,
                ),
            )
            activeHostId = p.id
            connection = ConnectionState.Connected
        } else {
            val botId = "bot_${id}"
            val bot = Bot(botId, "${proposal.computer} Bot", model = "openai/gpt-5", state = BotState.idle, computer = proposal.computer, mainSession = "s_$botId")
            val sum = BotSummary(botId, BotSummary.Last("Connected to ${proposal.computer}.", BotSummary.From.bot, clock()), unread = false)
            val sess = SessionRow("sess_$id", computer = proposal.computer, title = "${proposal.computer} session", status = SessionStatus.idle, startedAt = clock(), updatedAt = clock(), backend = "codex", model = "gpt-5-codex", root = "home/${proposal.computer}/repo")
            val env = SettingsComputerList(
                computer = proposal.computer,
                device = "dev_$id",
                isSelf = true,
                online = true,
                asOf = clock(),
                entries = listOf(
                    SettingsEntry("account.version", "account", "Engine", apps = listOf("moss", "moss-code"), kind = "state", value = SettingValue.Text("0.9.5"), change = SettingChange.no, asOf = clock()),
                ),
            )
            val added = HostData(
                paired = p,
                bots = mutableListOf(bot),
                summaries = mutableListOf(sum),
                conversations = mutableMapOf(
                    bot.mainSession to mutableListOf(ChatMessage("$botId-1", MessageRole.bot, "Hello from ${proposal.computer}.", clock())),
                    sess.id to mutableListOf(ChatMessage("${sess.id}-1", MessageRole.agent, "Ready on ${proposal.computer}.", clock())),
                ),
                sessions = mutableListOf(sess),
                cards = mutableListOf(),
                notices = emptyList(),
                settingsEnvironments = mutableListOf(env),
                connection = ConnectionState.Connected,
                offersSettingsList = true,
            )
            hostEntries.add(added)
            loadHostSnapshot(added)
            emit(EngineEvent.HostChanged(p))
            emit(EngineEvent.Connection(ConnectionState.Connected))
        }
        return p
    }
    override suspend fun cancelPairing(proposal: PairingProposal) { pairingAnswer?.complete(false); kotlinx.coroutines.yield() }

    // Bots

    override suspend fun memory(bot: String): List<com.waifucave.moss.phone.model.BotMemoryFile> { maybeFail(); return SampleData.memory.map { it.first } }
    override suspend fun memoryText(bot: String, path: String): String { maybeFail(); return SampleData.memory.first { it.first.path == path }.second }
    /** Environments that can't be asked for their routines now. */
    var routinesAway = emptyList<String>()
    /** The check of a routine's changed trigger ends with this. */
    var checksHeld: CompletableDeferred<Unit>? = null
    override suspend fun routines(bot: String): com.waifucave.moss.phone.model.RoutineListing {
        maybeFail()
        return com.waifucave.moss.phone.model.RoutineListing(hostState.routines.filter { it.bot == bot }.map { it.view(bot) }, routinesAway)
    }

    override suspend fun botActivity(): List<BotActivity> = if (scenario == Scenario.multiHost)
        botList.mapIndexed { i, bot -> BotActivity(bot.id, BotMood.entries[i % BotMood.entries.size], SampleData.now) }
    else emptyList()

    /** The bot in another face, for a test. */
    fun wear(bot: String, face: BotFaceSpec) { botList.replaceAll { if (it.id == bot) it.copy(face = face) else it } }

    override suspend fun bots(): List<Bot> {
        maybeFail()
        return botList.map { bot ->
            if (scenario == Scenario.multiHost && bot.id == "alpha")
                bot.copy(face = bot.face?.copy(seed = 4294967295L)) else bot
        }
    }
    override suspend fun botSummaries(): List<BotSummary> { maybeFail(); return summaryList.toList() }
    override suspend fun conversation(bot: String, before: Long?, limit: Int): MessagePage {
        maybeFail()
        val b = botList.firstOrNull { it.id == bot } ?: throw Failure("no such bot")
        return page(b.mainSession, before, limit)
    }
    /** What this environment keeps of the person's order; `null`, an older one that keeps none. */
    var keptOrder: BotOrder? = BotOrder()
    /** The person moved a bot at their desk. */
    fun orderElsewhere(order: BotOrder) { keptOrder = order; emit(EngineEvent.BotOrderChanged(order)) }
    override suspend fun botOrder(): BotOrder? { maybeFail(); return keptOrder }
    override suspend fun setBotOrder(order: BotOrder): BotOrder? {
        maybeFail()
        if (keptOrder == null) return null
        orderElsewhere(order)
        return order
    }
    /** How far the person has seen each coding session, as it was told; an older environment ([keepsSeen] off) keeps nothing of it. */
    val markedSeen = mutableListOf<Pair<String, Long>>()
    var keepsSeen = true
    override suspend fun markSeen(session: String, upTo: Long) {
        maybeFail()
        markedSeen.add(session to upTo)
        if (keepsSeen) seeElsewhere(session, upTo)
    }
    /** The person saw a session up to here on another device. */
    fun seeElsewhere(session: String, upTo: Long) {
        val i = sessionList.indexOfFirst { it.id == session }
        if (i < 0 || upTo <= (sessionList[i].seen ?: -1)) return
        sessionList[i] = sessionList[i].copy(seen = upTo)
        emit(EngineEvent.SessionChanged(sessionList[i]))
    }
    override suspend fun markRead(bot: String) {
        markedRead.add(bot)
        val i = summaryList.indexOfFirst { it.id == bot }
        if (i >= 0) {
            summaryList[i] = summaryList[i].copy(unread = false)
            emit(EngineEvent.BotSummaryChanged(summaryList[i]))
        }
    }

    // Notices

    /** What the client was asked to do to the engine's notices: tests read it. */
    val noticeCalls = mutableListOf<Pair<String, String?>>()
    override suspend fun notices(): List<EngineNotice> { maybeFail(); return noticeList.toList() }
    override suspend fun noticesSeen(id: String?) {
        noticeCalls.add("seen" to id)
        noticeList = noticeList.map { if (id == null || it.id == id) it.copy(seen = true) else it }
    }
    override suspend fun noticesDismiss(id: String?) {
        noticeCalls.add("dismiss" to id)
        noticeList = if (id == null) emptyList() else noticeList.filter { it.id != id }
    }

    // Settings' own pages: each host's state, the calls made (never a typed value) and how many typed values were taken.
    private val hostStates = mutableMapOf<String?, FakeHostSettings>()
    private val hostState get() = hostStates.getOrPut(activeHostId) { FakeHostSettings(paired?.name ?: SampleData.computerName, clock()).also {
        if (scenario == Scenario.connectToken || scenario == Scenario.connectTokenKept) it.addSetUp(token = scenario == Scenario.connectTokenKept)
        if (scenario == Scenario.claudeOnGoogle) it.addClaudeOnGoogle()
    } }
    private val hostCards = mutableMapOf<String, HostRequest<*>>()
    /** Tests: an older MOSS that doesn't know what else can start a routine. */
    fun knowsStarts(knows: Boolean) { hostState.knowsStarts = knows }
    /** Tests: a device of the person's that is off is on. */
    fun turnOn(device: String) = hostState.turnOn(device)
    /** Tests: a service a routine can wait for is connected, wherever that was done. */
    fun connectService(plugin: String) { hostState.connected += plugin }
    /** Tests: an older MOSS that keeps these pages to its own window. */
    var offersHostPages = scenario != Scenario.olderSettings
    val hostCalls = mutableListOf<Pair<String, String>>()
    /** Tests: an older MOSS that shows a bot's instructions to a phone and takes no change of them. */
    var keepsInstructions = false
    var typedValuesTaken = 0
        private set

    /** Another environment's own pages, as far as a phone asks for them there. */
    private val statesThere = mutableMapOf<String, FakeHostSettings>()
    private fun stateOf(there: String?): FakeHostSettings = if (there == null || there == paired?.name) hostState
        else statesThere.getOrPut(there) { FakeHostSettings(there, clock()).also { it.addSetUp(token = false) } }
    /** Tests: an older MOSS, that answers with its own plugins whoever is asked for. */
    var knowsOthers = true
    /** Tests: whether another environment can be reached. */
    fun setOnline(computer: String, online: Boolean) { settingsEnvironments.replaceAll { if (it.computer == computer) it.copy(online = online) else it } }
    private var character: SampleCharacter? = null
    private var characterOf = ""
    /** Gives one bot a character; null: this environment is from before characters. */
    fun setCharacter(c: SampleCharacter?, of: String, portrait: String?) {
        val had = characterOf
        character = c; characterOf = of
        botList.replaceAll { if (it.id == of) it.copy(portrait = portrait) else it }
        for (id in setOf(had, of)) if (id.isNotEmpty()) emit(EngineEvent.BotRecordChanged(id))
    }
    override suspend fun <T> host(request: HostRequest<T>): T {
        maybeFail()
        if (request.method == "bot.figure" || request.method == "bot.figureRead") {
            hostCalls.add(request.method to request.params.toString())
            val c = character ?: throw HostSettingsNotOffered()
            return request.answer(if (request.params.optString("bot") == characterOf) c.answer(request.method, request.params) else "{}") { it }
        }
        if (!offersHostPages || !offersSettingsList || keepsInstructions && request.method == "bot.instructions.set") throw HostSettingsNotOffered()
        if (request.method == "session.phoneFeatures") return request.answer(org.json.JSONObject().put("features", org.json.JSONArray(if (scenario == Scenario.work) code.controls.value.features.toList() else emptyList<String>())).toString()) { it }
        hostCalls.add(request.method to request.params.toString())
        // A plugin's panel: a tab of the environment's own, with the sample page's pictures.
        if (request.method == "session.pluginPanels") return request.answer("""{"panels":[{"id":"mcp-board#board","title":"Task board","plugin":"mcp-board"},{"id":"mcp-notes#notes","title":"Notes","plugin":"mcp-notes"}]}""") { it }
        if (request.method == "session.openPluginPanel") {
            val title = if (request.params.getString("panel") == "mcp-notes#notes") "Notes" else "Task board"
            openedPanel = "sample-panel-$title"
            return request.answer("""{"tab":{"id":"$openedPanel","computer":"${SampleData.computerName}","title":"$title","viewport":{"width":${request.params.getInt("width")},"height":${request.params.getInt("height")}},"heldByUser":false}}""") { it }
        }
        if (request.method in setOf("bot.remove", "bot.archived", "bot.restore")) {
            val id = request.params.optString("id")
            fun row(bot: Bot) = org.json.JSONObject().put("id", bot.id).put("name", bot.name)
            val reply = org.json.JSONObject()
            when (request.method) {
                "bot.remove" -> {
                    val bot = botList.firstOrNull { it.id == id } ?: throw NotSaved()
                    archivedBots[id] = bot to summaryList.firstOrNull { it.id == id }
                    removeBot(id)
                    reply.put("ok", true)
                }
                "bot.restore" -> {
                    val (bot, summary) = archivedBots.remove(id) ?: throw NotSaved()
                    botList.add(bot)
                    emit(EngineEvent.BotChanged(bot))
                    if (summary != null) { summaryList.add(summary); emit(EngineEvent.BotSummaryChanged(summary)) }
                    reply.put("bot", row(bot))
                }
                else -> reply.put("bots", org.json.JSONArray(archivedBots.values.map { row(it.first) }))
            }
            return request.answer(reply.toString()) { it }
        }
        if (request.method == "routine.edit" && request.params.optJSONObject("patch")?.has("trigger") == true || request.method == "routine.create" && request.params.has("trigger")) checksHeld?.await()
        // These calls may name another environment, which answers them itself.
        val named = if (request.method in setOf("plugin.list", "plugin.setEnabled", "plugin.auth.list", "account.status", "account.signIn", "account.signOut", "settings.file", "settings.saveFile")) request.params.opt("computer") as? String else null
        val there = named.takeIf { knowsOthers && it != paired?.name }
        if (there != null && settingsEnvironments.none { it.computer == there && it.online }) throw SettingsRefused("$there can't be reached now. Try again when it is back.")
        return when (val answer = stateOf(there).answer(request.method, request.params)) {
            is FakeHostSettings.Answer.Json -> request.answer(if (named != null && knowsOthers) org.json.JSONObject(answer.json).put("computer", named).toString() else answer.json) { it }
            is FakeHostSettings.Answer.Asks -> {
                val id = "card_sett${hostCalls.size}"
                hostCards[id] = request
                raise(Card(id, "change", computer = paired?.name ?: SampleData.computerName, origin = "user", issuedAt = clock(), expiresAt = Long.MAX_VALUE, hash = "a".repeat(64),
                    fields = answer.fields,
                    options = listOf(CardOption("deny", CardOption.Kind.deny, "Deny"), CardOption("approve", CardOption.Kind.approve, "Allow"))))
                request.answer("""{"applied":false,"card":"$id"}""") { it }
            }
        }
    }
    override suspend fun saveSecret(name: String, purpose: String, value: String) {
        if (!offersHostPages || !SavedSecret.named(name) || value.isEmpty()) throw NotSaved()
        typedValuesTaken++
        hostState.secrets.removeAll { it.name == name }
        hostState.secrets.add(FakeHostSettings.Secret(name, purpose))
    }
    /** Tests: an older MOSS, that takes no key for a setting. */
    var takesKeys = true
    override suspend fun saveSettingKey(computer: String, id: String, value: String?): SettingsEntry {
        if (!takesKeys) throw KeyNeedsUpdate()
        try { maybeFail() } catch (_: Failure) { throw NotSaved() }
        val ci = settingsEnvironments.indexOfFirst { it.computer == computer && it.online }
        val entry = settingsEnvironments.getOrNull(ci)?.entries?.firstOrNull { it.id == id && it.kind == "secret" && it.change == SettingChange.yes } ?: throw NotSaved()
        if (value != null) typedValuesTaken++
        val kept = entry.copy(set = value != null, asOf = clock())
        settingsEnvironments[ci] = settingsEnvironments[ci].let { list -> list.copy(entries = list.entries.map { if (it.id == id) kept else it }) }
        if (id == "plugin:moss/github.token") stateOf(computer).plugins.firstOrNull { it.id == "moss/github" }?.missing = if (value == null) "Token" else null
        emit(EngineEvent.SettingsChanged(computer, listOf(id)))
        return kept
    }
    override suspend fun saveProviderKey(plugin: String, index: Int, key: String): Boolean {
        if (!offersHostPages || key.isEmpty()) throw NotSaved()
        typedValuesTaken++
        hostState.plugins.first { it.id == plugin }.stored = true
        return true
    }

    override suspend fun useSavedKey(plugin: String, index: Int) {
        if (!offersHostPages || index != 1) throw NotSaved()
        hostState.plugins.first { it.id == plugin && it.savedKey }.stored = true
    }

    // The one settings list (`settings.list`, `settings.choices`, `settings.set`)

    override suspend fun settingsList(computer: String?): List<SettingsComputerList> {
        maybeFail()
        if (!offersSettingsList) throw SettingsNotOffered()
        return if (computer == null) settingsEnvironments.toList()
        else settingsEnvironments.filter { it.computer == computer }
    }

    override suspend fun settingsChoices(computer: String, list: String): SettingChoices {
        maybeFail()
        if (!offersSettingsList) throw SettingsNotOffered()
        settingsChoicesCalls.add(computer to list)
        return SettingChoices((if (scenario == Scenario.claudeOnGoogle && list == "models") SampleData.claudeOnGoogleModels else emptyList()) + (SampleData.settingsChoicesByList[list] ?: emptyList()), list in openLists)
    }

    override suspend fun settingsSet(computer: String, id: String, value: SettingValue, confirmed: Boolean): SettingsEntry {
        maybeFail()
        if (!offersSettingsList) throw SettingsNotOffered()
        refuseNextSetting?.let { refuseNextSetting = null; throw SettingsRefused(it) }
        val ci = settingsEnvironments.indexOfFirst { it.computer == computer }
        if (ci < 0) throw SettingsRefused("Unknown environment.")
        val list = settingsEnvironments[ci]
        if (!list.online) throw SettingsRefused("$computer is offline.")
        val ei = list.entries.indexOfFirst { it.id == id }
        if (ei < 0) throw SettingsRefused("Unknown setting.")
        val entry = list.entries[ei]
        if (entry.change == SettingChange.here || entry.change == SettingChange.no) {
            throw SettingsRefused(entry.hereLine ?: "Can't change this setting from the phone.")
        }
        if (entry.change == SettingChange.confirm) {
            val matched = entry.choices?.firstOrNull { it.value == value }
            if (matched?.confirm == true && !confirmed) {
                throw SettingsRefused("Confirm this change first.")
            }
        }
        // A key goes its own way (`saveSettingKey`), as the entry card's answer does.
        if (entry.kind == "secret") throw SettingsRefused("${entry.title} is a key")
        settingsSetCalls.add(SettingsSetCall(computer, id, value, confirmed))
        val updated = entry.copy(value = value, asOf = clock())
        val nextEntries = list.entries.toMutableList()
        nextEntries[ei] = updated
        if (entry.belongs is SettingBelongs.Bot) botList = botList.map { it.withLook(updated) }.toMutableList()
        settingsEnvironments[ci] = list.copy(entries = nextEntries, asOf = clock())
        emit(EngineEvent.SettingsChanged(computer, listOf(id)))
        return updated
    }

    /** Tests: changes a setting on another device and announces `settings_changed`. */
    fun changeSettingElsewhere(computer: String, entry: SettingsEntry) {
        val ci = settingsEnvironments.indexOfFirst { it.computer == computer }
        if (ci < 0) return
        val list = settingsEnvironments[ci]
        val nextEntries = list.entries.map { if (it.id == entry.id) entry else it }
        settingsEnvironments[ci] = list.copy(entries = nextEntries, asOf = entry.asOf)
        emit(EngineEvent.SettingsChanged(computer, listOf(entry.id)))
    }

    // Sessions

    private var prompts = emptyList<SecretPrompt>()
    fun showPrompts(pending: List<SecretPrompt>) {
        prompts = pending
        emit(EngineEvent.SecretPromptsChanged)
    }
    override suspend fun pendingSecrets() = prompts
    override suspend fun refuseSecret(prompt: SecretPrompt): Boolean {
        maybeFail()
        check(prompt in prompts)
        showPrompts(prompts - prompt)
        return true
    }
    override suspend fun submitSecret(prompt: SecretPrompt, value: String): Boolean {
        maybeFail()
        check(prompt in prompts)
        showPrompts(prompts - prompt)
        if (value.isEmpty()) return false
        val session = botList.first { it.id == prompt.bot }.mainSession
        val row = ChatMessage(prompt.request, MessageRole.note, prompt.name, System.currentTimeMillis(), savedSecret = prompt.name)
        conversations.getOrPut(session) { mutableListOf() }.add(row)
        hear(session, row)
        return true
    }

    val deletedCodingSessions = mutableListOf<String>()
    override suspend fun deleteCodingSession(id: String, confirmed: Boolean): List<String> {
        maybeFail()
        check(confirmed && sessionList.any { it.id == id && (it.canDeleteFromCode || it.sideOf != null) })
        check(id !in code.controls.value.privateChats)
        deletedCodingSessions.add(id)
        conversations.remove(id)
        removeSession(id)
        return emptyList()
    }

    override suspend fun organizeSession(id: String, edit: SessionEdit) {
        maybeFail()
        val index = sessionList.indexOfFirst { it.id == id }
        val turn = code.turnInfo(id)
        code.turns[id] = when (edit) {
            is SessionEdit.Transcript -> turn.copy(mode = edit.value)
            is SessionEdit.Label -> turn.copy(label = edit.value)
            SessionEdit.Unread -> turn.copy(unread = true)
            else -> turn
        }
        sessionList[index] = sessionList[index].edited(edit)
        emit(EngineEvent.SessionChanged(sessionList[index]))
    }

    private val optionsBySession = mutableMapOf<String, SessionOptions>()
    override suspend fun sessionOptions(id: String) = optionsBySession[id]
        ?: SessionOptions(false, listOf(SessionConnector("calendar", "Calendar", true), SessionConnector("issues", "Issues", true),
            SessionConnector("walks", "Walks", true, pages = listOf(SessionPage("walks_overview", "Weekly distance")))))
    override suspend fun setSessionOption(id: String, change: SessionOption) {
        maybeFail()
        val now = sessionOptions(id)
        optionsBySession[id] = when (change) {
            is SessionOption.Awake -> now.copy(awake = change.on)
            is SessionOption.Connector -> now.copy(connectors = now.connectors.map { if (it.id == change.id) it.copy(on = change.on) else it })
        }
    }

    private val watchCommand = "npm test -- --watch --filter folder-picker --reporter verbose"
    private val jobs = mutableListOf(
        WorkRow("tests", "command", watchCommand, "running", SampleData.ago(60), canStop = true, step = "watch", output = true),
        WorkRow("review", "agent", "Check keyboard navigation", "running", SampleData.ago(44), canStop = true, steps = true),
        WorkRow("types", "command", "Check types", "done", SampleData.ago(120), endedAt = SampleData.ago(88)),
    )
    private val pinnedAnswers = mutableListOf<AnswerPin>()

    fun showAgentGroup(history: Boolean = false) {
        sessionList.replaceAll { if (it.id == "c3") it.copy(manyAgents = AgentProgress("split", 1, 2, 840)) else it }
        val answer = "The folder picker now remembers the last folder."
        val earlier = if (history) listOf(ChatMessage("c3#1", MessageRole.user,
            "Please check these cases before the next build:\n" + (1..30).joinToString("\n") { "• Restore folder $it after restarting." },
            SampleData.ago(120))) else emptyList()
        setConversation("c3", earlier + listOf(
            ChatMessage("c3#19", MessageRole.user, "Check the folder picker on each platform.", SampleData.ago(75)),
            ChatMessage("c3#20", MessageRole.agent, answer, SampleData.ago(60)),
            ChatMessage("c3#21", MessageRole.note, "", SampleData.ago(50), action = ToolAction("split", null, "Workflow", null)),
        ))
        pinnedAnswers.add(AnswerPin(20, answer))
        jobs.clear()
        jobs.addAll(listOf(
            WorkRow("picker", "agent", "Check the folder picker", "running", SampleData.ago(50), many = WorkRow.Group(1, 2)),
            WorkRow("keyboard", "agent", "Check keyboard navigation", "running", SampleData.ago(44), of = "picker", note = "Testing the arrow keys"),
            WorkRow("recent", "agent", "Restore the last folder", "done", SampleData.ago(42), endedAt = SampleData.ago(20), of = "picker"),
            WorkRow("empty", "agent", "Open an empty folder", "failed", SampleData.ago(40), endedAt = SampleData.ago(15), of = "picker"),
        ))
    }
    var outputReads = 0
        private set
    override suspend fun work(id: String): SessionWork {
        // One of the finished tasks its quiet line tells of has its output still.
        if (scenario == Scenario.quietLines && id == "c1") return SessionWork(listOf(WorkRow("crates", "command", "Count the empty crates", "done", SampleData.ago(60), endedAt = SampleData.ago(9), output = true)), 0, 1)
        if (scenario != Scenario.work) throw UnsupportedOperationException()
        val rows = if (id == "c3") jobs.toList() else emptyList()
        val count = rows.count { it.running }
        return SessionWork(rows, count, rows.size - count)
    }
    override suspend fun taskPrint(id: String, task: String): TaskPrint {
        if (scenario == Scenario.quietLines && task == "crates") { outputReads++; return TaskPrint("count crates", "14 empty crates", false) }
        require(id == "c3" && task == "tests")
        outputReads++
        return TaskPrint(watchCommand, "PASS  FolderPicker.test.ts\n\n✓ Opens the current folder\n✓ Keeps the selected item\n✓ Moves up one level\n\n12 passed · 0 failed\nWatching for changes", false)
    }
    override suspend fun taskSteps(id: String, task: String) = TaskSteps(listOf(
        TaskSteps.Step("Read the focus order", "done"), TaskSteps.Step("Test each arrow key", "running")), 0)
    override suspend fun labels(id: String, of: List<String>, make: Boolean) =
        WorkLabels(of.filter { it == "task:tests" || it == "call:watch" }.associateWith { "Watch folder picker tests" }, emptyList())
    override suspend fun stopTask(id: String, task: String?): Int {
        var count = 0
        jobs.replaceAll {
            if (it.canStop && (task == null || task == it.id)) {
                count++
                it.copy(state = "done", endedAt = clock(), canStop = false)
            } else it
        }
        return count
    }
    override suspend fun clearTasks(id: String) { jobs.removeAll { !it.running } }
    val putAway = mutableListOf<Pair<String, String>>()
    override suspend fun putAway(id: String, card: String) { maybeFail(); putAway += id to card; if (sessionList.any { it.id == id && it.closing?.id == card }) closingGoes(id) }
    /** The person wrote or put it away, here or on another device. */
    fun closingGoes(session: String) {
        val i = sessionList.indexOfFirst { it.id == session && it.closing != null }
        if (i < 0) return
        sessionList[i] = sessionList[i].copy(closing = null, needsYou = null)
        emit(EngineEvent.SessionChanged(sessionList[i]))
    }
    val proposalAnswers = mutableListOf<Triple<String, String, Boolean>>()
    override suspend fun answerProposal(id: String, proposal: String, start: Boolean): String? {
        proposalAnswers += Triple(id, proposal, start)
        val session = if (start) "c1" else null
        val offered = conversations[id]?.firstOrNull { it.proposal?.id == proposal }?.proposal ?: return session
        val receipt = WorkProposal(proposal, if (start) "started" else "dismissed", offered.title, null, null, false, session)
        val message = ChatMessage("$id#${++nextSeq}", MessageRole.note, "", clock(), proposal = receipt)
        conversations[id]?.add(message)
        emit(EngineEvent.Message(id, message))
        return session
    }
    override suspend fun outputs(id: String) = SessionOutputs(listOf(SessionOutputs.Item("report", "Test report.html", "page")), 0)
    override suspend fun pins(id: String): List<AnswerPin> {
        if (scenario != Scenario.work) throw UnsupportedOperationException()
        return pinnedAnswers.toList()
    }
    override suspend fun pin(id: String, seq: Long, on: Boolean) {
        pinnedAnswers.removeAll { it.seq == seq }
        if (on) pinnedAnswers.add(AnswerPin(seq, conversations[id]?.firstOrNull { it.id == "$id#$seq" }?.text.orEmpty()))
    }

    override suspend fun sessionChanges(id: String) = SessionChanges(listOf(
        FileChange("notes.md", "modified", 1, 1, listOf(PatchLine("header", "@@ -1 +1 @@"),
            PatchLine("del", "Draft"), PatchLine("add", "Ready for review"))),
        FileChange("src/theme.kt", "added", 1, 0, listOf(PatchLine("add", "val padding = 16")))))

    override suspend fun sessionFiles(id: String, path: String, offset: Long): SessionFilePage {
        when (path) {
            "" -> return SessionFilePage(entries = listOf(FolderItem("src", true), FolderItem("notes.md", false)))
            "src" -> return SessionFilePage(entries = listOf(FolderItem("theme.kt", false)))
        }
        val (bytes, modified) = files[path] ?: error("Unavailable")
        return SessionFilePage(data = bytes, size = bytes.size.toLong(), modified = modified)
    }
    /** The sample folder's files, each with when it was last changed; a test changes one here as an agent would. */
    val files = mutableMapOf("notes.md" to ("Ready for review".toByteArray() to 1L), "src/theme.kt" to ("val padding = 16".toByteArray() to 1L))
    var saveWaits: CompletableDeferred<Unit>? = null
    override suspend fun saveSessionFile(id: String, path: String, bytes: ByteArray, was: FileStamp?): FileSaved {
        maybeFail()
        // Judged on another environment, which asks the person first.
        saveWaits?.await()
        val now = files[path]
        if (was != null && now == null) return FileSaved.Not(gone = true)
        if (was != null && now != null && FileStamp(now.first.size.toLong(), now.second) != was) return FileSaved.Not(gone = false)
        val at = (now?.second ?: 0) + 1
        files[path] = bytes to at
        return FileSaved.Yes(FileStamp(bytes.size.toLong(), at))
    }

    // Moving a session

    private val moves = mutableMapOf<String, MoveStand>()
    val moved = mutableListOf<MoveAct>()
    /** The stand a test puts there itself. */
    fun setMove(stand: MoveStand, session: String) { moves[session] = stand }
    override suspend fun moveStand(session: String): MoveStand? {
        maybeFail()
        val was = moves[session] ?: return null
        val now = when (was.state) {
            MoveStand.State.packing -> SampleChats.moveReady(was.computer, sessionList.firstOrNull { it.id == session }?.chat == true)
            MoveStand.State.moving -> MoveStand(MoveStand.State.done, was.computer).also {
                val i = sessionList.indexOfFirst { it.id == session }
                if (i >= 0) { sessionList[i] = sessionList[i].copy(computer = was.computer); emit(EngineEvent.SessionChanged(sessionList[i])) }
            }
            else -> was
        }
        moves[session] = now
        return now
    }
    override suspend fun move(session: String, act: MoveAct): String? {
        maybeFail()
        startRefusal?.let { throw EnvironmentRefused(it) }
        moved.add(act)
        when (act) {
            is MoveAct.Begin -> moves[session] = MoveStand(MoveStand.State.packing, act.to, asking = act.asks)
            is MoveAct.Go -> moves[session] = MoveStand(MoveStand.State.moving, moves.getValue(session).computer, step = "copying", percent = 40)
            MoveAct.Stop -> moves[session] = MoveStand(MoveStand.State.stopped, moves.getValue(session).computer)
            MoveAct.Copy -> {
                val made = sessionList.first { it.id == session }.copy(id = "copy${++nextSeq}", computer = SampleData.computerName)
                sessionList.add(made)
                conversations[made.id] = conversations[session].orEmpty().toMutableList()
                emit(EngineEvent.SessionChanged(made))
                return made.id
            }
        }
        return null
    }

    override suspend fun codeDirectory(): CodeDirectory {
        maybeFail()
        if (scenario == Scenario.chatVersions) return CodeDirectory(listOf(CodeEnvironment("Laptop", "online"), CodeEnvironment(SampleData.computerName, "online"), CodeEnvironment("Workstation", "offline")), linksAvailable = true)
        val environments = sessionList.map { it.computer }.distinct().map { CodeEnvironment(it, if (it == SampleData.computerName) "online" else "offline") }
        if (scenario == Scenario.projects) return CodeDirectory(environments, linksAvailable = true)
        return CodeDirectory(environments, mapOf(
            "c1" to SessionDetail("bot", "alpha", "high", listOf(AgentRow("check", "Check the fixtures", "running"))),
            "c2" to SessionDetail("session", "c1", "medium", emptyList())),
            listOf("c2" to "c3", "c4" to "c5"), linksAvailable = true)
    }

    override suspend fun sessions(): List<SessionRow> { maybeFail(); return sessionList.toList() }
    override suspend fun memberActivity(session: String): String? {
        maybeFail()
        return conversations[session]?.asReversed()?.firstNotNullOfOrNull { it.memberActivityLine }
    }

    override suspend fun finishProject(session: String) {
        maybeFail()
        require(sessionList.any { it.id == session && it.isProjectLead })
        for ((index, row) in sessionList.withIndex()) {
            if (row.codingProject?.id != session) continue
            val kept = row.copy(codingProject = null, status = if (row.isProjectLead) SessionStatus.stopped else row.status)
            sessionList[index] = kept
            emit(EngineEvent.SessionChanged(kept))
        }
    }

    override suspend fun history(session: String, before: Long?, limit: Int): MessagePage {
        maybeFail()
        historyCalls.add(session)
        // Reading a conversation's newest page follows it live, as the real client does.
        if (before == null) followSession(session)
        return page(session, before, limit)
    }

    val failures = mutableMapOf<String, Long>()
    private fun page(session: String, before: Long?, limit: Int): MessagePage {
        var all: List<ChatMessage> = conversations[session] ?: emptyList()
        if (before != null) all = all.filter { it.at < before }
        return MessagePage(session, all.takeLast(limit).map(::named), hasMore = all.size > limit,
            failedTurn = if (before == null) failures[session] else null)
    }

    // Sending

    override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>): Unit = send(session, text, clientMessageId, images, files, null, null)
    /** (The sample's messages are named by their own `id`.) */
    private fun at(session: String, message: String) = conversations[session]?.firstOrNull { it.message == message || it.id == message }
    val reacted = mutableListOf<List<String?>>()
    /** Agents that bots started, for a picture or a test. */
    fun startAgents(rows: List<SessionRow>) { sessionList.addAll(rows) }
    /** The environment keeps replies and reactions: its messages have a name, here their own [ChatMessage.id]. */
    var keepsThreads = false
    private fun named(m: ChatMessage) = if (keepsThreads && m.message == null && m.role in setOf(MessageRole.user, MessageRole.bot)) m.copy(message = m.id) else m
    override suspend fun react(session: String, message: String, piece: String, emoji: String?, words: String) {
        maybeFail()
        val m = at(session, message) ?: throw Failure("no such message")
        reacted.add(listOf(message, piece, emoji, words))
        conversations[session]?.replaceAll { if (it.id == m.id) it.reacted(true, piece, emoji) else it }
        emit(EngineEvent.Reacted(session, m.id, true, piece, emoji))
    }
    override suspend fun openPage(session: String, call: String): ConnectorPage { maybeFail(); return ConnectorPageSample.open(call) }
    override suspend fun pageMessage(session: String, call: String, message: String, pressed: Boolean): ConnectorPageReply { maybeFail(); return ConnectorPageSample.reply(message, pressed) }
    override suspend fun thread(session: String, message: String): MessagePage {
        maybeFail()
        val m = at(session, message) ?: throw Failure("no such message")
        val first = m.thread ?: m.id
        return MessagePage(session, conversations[session].orEmpty().filter { (it.thread ?: it.id) == first }, false)
    }
    override suspend fun send(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>, replyTo: String?, on: HeldBubble?) {
        maybeFail()
        if (scenario == Scenario.sendFails) throw Failure("send failed")
        // A resend with the same client id is not a second message.
        if (sent.any { it.third == clientMessageId }) return
        sent.add(Triple(session, text, clientMessageId))
        val to = replyTo?.let { at(session, it) }
        val m = ChatMessage(clientMessageId, MessageRole.user, text, clock()).answers(to?.let { ReplyLink(it.id, it.thread ?: it.id, ReplyLink.Said(it.role == MessageRole.user, it.text), on) })
        conversations.getOrPut(session) { mutableListOf() }.add(m)
        emit(EngineEvent.Message(session, m))
        closingGoes(session)
        val bot = botList.firstOrNull { it.mainSession == session }
        val line = if (bot != null) "${bot.name} is thinking" else "Working"
        statusLines[session] = line
        emit(EngineEvent.StatusLine(session, line))
    }

    // The message box

    private var nextSeq = 1000L
    /** What [messageBox] says beside the messages that wait; `null`: an older MOSS, which has none of it. */
    var boxSays: MessageBox? = SampleMessageBox.box
    val acts = mutableListOf<BoxAct>()

    /** The folders each session was given. */
    private val addedFolders = mutableMapOf<String, List<String>>()
    override suspend fun messageBox(session: String): MessageBox {
        val row = sessionList.firstOrNull { it.id == session }
        val box = boxSays ?: throw MessageBoxNotOffered()
        return box.copy(changesFolder = row?.chat == false, style = code.styles[session] ?: "default",
            styles = listOf(StyleOption("default", "Default", "The agent’s own style"), StyleOption("brief", "Brief", "Short answers")),
            many = AgentGroup(code.many[session] ?: false, 4, false), auto = CompactSize(64000, 4000), compactAt = code.thresholds[session],
            sizes = listOf(CompactSize(32000, 2000), CompactSize(64000, 4000)), sideChats = box.sideChats && row?.sideOf == null && (scenario != Scenario.branches || SampleData.backends.firstOrNull { it.id == row?.backend }?.sideChats == true), waiting = waiting[session].orEmpty().toList(), folders = if (row?.sideOf == null) addedFolders[session].orEmpty() else null)
    }
    override suspend fun sendWaiting(session: String, text: String, clientMessageId: String, images: List<String>, files: List<String>) {
        if (boxSays == null || statusLines[session] == null) return send(session, text, clientMessageId, images, files)
        maybeFail()
        if (sent.any { it.third == clientMessageId }) return
        sent.add(Triple(session, text, clientMessageId))
        nextSeq++
        waiting.getOrPut(session) { mutableListOf() }.add(MessageBox.Waiting(nextSeq, text, images.size, files.size))
        val m = ChatMessage("$session#$nextSeq", MessageRole.user, text, clock(), delivery = Delivery.Queued)
        conversations.getOrPut(session) { mutableListOf() }.add(m)
        emit(EngineEvent.Message(session, m))
    }
    override suspend fun act(session: String, act: BoxAct): String? {
        maybeFail()
        if (boxSays == null) throw MessageBoxNotOffered()
        acts.add(act)
        fun leaves(seq: Long, mark: Delivery?): MessageBox.Waiting {
            val m = waiting[session]?.firstOrNull { it.seq == seq } ?: throw MessageNotWaiting()
            waiting[session]?.remove(m)
            val id = "$session#$seq"
            if (mark == Delivery.TakenBack) conversations[session]?.removeAll { it.id == id }
            else conversations[session]?.replaceAll { if (it.id == id) it.copy(delivery = mark) else it }
            emit(EngineEvent.Delivered(session, id, mark))
            return m
        }
        return when (act) {
            is BoxAct.TakeBack -> leaves(act.seq, Delivery.TakenBack).text
            is BoxAct.SendNow -> { leaves(act.seq, null); null }
            BoxAct.Compact -> null
            is BoxAct.Folder -> {
                startRefusal?.let { throw EnvironmentRefused(it) }
                addedFolders[session] = addedFolders[session].orEmpty() - act.path + if (act.on) listOf(act.path) else emptyList()
                null
            }
            BoxAct.SideChat -> {
                startRefusal?.let { throw EnvironmentRefused(it) }
                val row = sessionList.first { it.id == session }
                val chat = row.copy(id = "side${++nextSeq}", title = null, status = SessionStatus.idle, startedAt = clock(), updatedAt = clock(), needsYou = null, level = "read-only", sideOf = session)
                sessionList.add(chat)
                conversations[chat.id] = mutableListOf()
                emit(EngineEvent.SessionChanged(chat))
                chat.id
            }
            is BoxAct.Branch -> {
                startRefusal?.let { throw EnvironmentRefused(it) }
                val row = sessionList.first { it.id == session }
                val from = conversations[session].orEmpty()
                if (from.none { it.role == MessageRole.agent }) throw EnvironmentRefused("There is no answer to go on from yet.")
                fun seq(m: ChatMessage) = m.id.substringAfter('#', "").toLongOrNull()
                // Up to the end of that answer: what the person said next is not in it.
                val end = act.seq?.let { at -> from.firstOrNull { it.role == MessageRole.user && (seq(it) ?: -1) > at } }?.let(::seq)
                val id = "branch${++nextSeq}"
                val made = row.copy(id = id, title = row.title?.let { "$it (branch)" }, branchOf = session, placed = false, under = null, status = SessionStatus.idle, startedAt = clock(), updatedAt = clock(),
                    needsYou = null, pinned = false, branch = if (act.place == BranchPlace.worktree) "moss/$id" else row.branch, changes = if (act.place == BranchPlace.worktree) 0 else row.changes)
                conversations[id] = from.mapNotNull { m ->
                    val at = seq(m) ?: return@mapNotNull m.copy(id = "$id-${m.id}")
                    if (end != null && at >= end) null else m.copy(id = "$id#$at")
                }.toMutableList()
                sessionList.add(made)
                emit(EngineEvent.SessionChanged(made))
                id
            }
            is BoxAct.Anew -> {
                val row = sessionList.first { it.id == session }
                if (!row.chat || statusLines[session] != null) throw Failure("only in a chat at rest")
                val made = row.copy(id = "version${++nextSeq}", title = null, startedAt = clock(), updatedAt = clock(), version = ChatVersion(row.chatRoot, session, act.seq), branchOf = session)
                conversations[made.id] = conversations[session].orEmpty().mapNotNull { m ->
                    m.id.substringAfter('#', "").toLongOrNull()?.takeIf { it < act.seq }?.let { m.copy(id = "${made.id}#$it") }
                }.toMutableList()
                sessionList.add(made)
                emit(EngineEvent.SessionChanged(made))
                made.id
            }
        }
    }

    // Composer

    private val sessionModes = mutableMapOf<Pair<String, String>, String>()
    override suspend fun setMode(session: String, option: String, mode: String) {
        maybeFail()
        sessionModes[session to option] = mode
    }
    val efforts = mutableMapOf<String, String>()
    val models = mutableMapOf<String, String>()
    val staged = mutableListOf<String>()
    val commandsRun = mutableListOf<String>()
    val questionsAnswered = mutableListOf<Pair<String, Map<String, String>>>()
    private val answeredQuestions = mutableSetOf<String>()
    private val extraQuestions = mutableMapOf<String, AskQuestion>()

    override suspend fun composerOffers(session: String, kind: ConversationKind): ComposerOffers {
        maybeFail()
        return when (kind) {
            ConversationKind.bot -> ComposerOffers(pictures = true, commands = listOf(PluginCommand("summary.daily", "Daily summary")),
                files = true, fileLimit = FILE_LIMIT, fileCount = FILES_PER_MESSAGE)
            ConversationKind.codingSession -> {
                val row = sessionList.firstOrNull { it.id == session }
                val options = SampleData.options(row?.backend ?: "claude-code")
                val astra = scenario == Scenario.composerControls && session == "c2"
                val choices = (if (astra) listOf(SampleData.astra) + options.models else options.models).map { it.choice }
                val current = models[session] ?: (if (astra) SampleData.astra.id else row?.model) ?: choices.firstOrNull()?.id
                val levels = choices.firstOrNull { it.id == current }?.efforts ?: choices.firstOrNull()?.efforts ?: emptyList()
                val resting = if (astra && current == SampleData.astra.id) "high" else null
                ComposerOffers(pictures = true, commands = listOf(PluginCommand("tests.run", "Run the tests"), PluginCommand("review.diff", "Review the diff")),
                    efforts = levels, effort = efforts[session] ?: resting ?: levels.firstOrNull(), models = choices.map { if (astra && it.id == SampleData.astra.id) it.copy(usual = true, shortName = it.name.substringBefore(" (")) else it },
                    modes = if (astra) listOf("Build", "Plan").map { ComposerMode("mode", it, it, it == (sessionModes[session to "mode"] ?: "Build")) } else emptyList(),
                    model = current, files = true, fileLimit = FILE_LIMIT, fileCount = FILES_PER_MESSAGE)
            }
        }
    }
    override suspend fun setModel(session: String, model: String?, effort: String?) {
        maybeFail()
        if (model != null) models[session] = model
        if (effort != null) efforts[session] = effort
    }
    override suspend fun stageImage(session: String, data: ByteArray): String {
        maybeFail()
        val path = "staged/$session/image-${staged.size + 1}.png"
        staged.add(path); return path
    }
    val stagedFiles = mutableListOf<String>()
    /** An upload that stands still until this is completed. */
    var uploadGate: kotlinx.coroutines.CompletableDeferred<Unit>? = null
    override suspend fun stageFile(session: String, name: String, data: ByteArray): StagedFile {
        uploadGate?.await()
        maybeFail()
        if (data.size > FILE_LIMIT) throw FileTooLarge(FILE_LIMIT)
        val path = "staged/$session/$name"
        stagedFiles.add(path)
        return StagedFile(path, name, data.size.toLong())
    }
    /** What the library says of the sample's files, by their ids; a test changes it. */
    val keptStates = KeptFileSamples.files.associateBy { it.id }.toMutableMap()
    override suspend fun keptFiles(ids: List<String>): List<com.waifucave.moss.phone.model.KeptFile> =
        ids.map { keptStates[it] ?: com.waifucave.moss.phone.model.KeptFile(it, com.waifucave.moss.phone.model.KeptFile.State.none) }

    /** The small pictures of sent ones, by the id their message carries, and which previews were asked for. */
    val smallPictures = mutableMapOf(KeptFileSamples.files[3].id to KeptFileSamples.small)
    val previewsAsked = mutableListOf<String>()
    var smallFails: Exception? = null
    override suspend fun libraryPreview(id: String): ByteArray? { previewsAsked += id; smallFails?.let { throw it }; return smallPictures[id.removePrefix("k.")] }

    /** Bytes a test stages for `replyFile`, keyed `"session#seq#n"`. */
    val replyFileBytes = mutableMapOf<String, ByteArray>()
    val replyFileRequests = mutableListOf<Triple<String, Long, Int>>()
    val attachedRequests = mutableListOf<Triple<String, Long, String>>()
    /** What a file of the library's list is; a test stages it. [pieceSize]: how much one answer brings; [saidSize]: every file says it is so large. */
    val libraryBytes = mutableMapOf<String, ByteArray>()
    var pieceSize = 512 * 1024
    var saidSize: Long? = null
    val pieces = mutableListOf<Pair<com.waifucave.moss.phone.model.FileAt, Long>>()
    override suspend fun filePiece(at: com.waifucave.moss.phone.model.FileAt, offset: Long): com.waifucave.moss.phone.model.FilePiece {
        maybeFail()
        if (connectionState() != ConnectionState.Connected) throw java.io.IOException("no link")
        pieces.add(at to offset)
        val data = when (at) {
            is com.waifucave.moss.phone.model.FileAt.Reply -> {
                if (offset == 0L) replyFileRequests.add(Triple(at.session, at.seq, at.n))
                replyFileBytes["${at.session}#${at.seq}#${at.n}"] ?: "file ${at.n}".toByteArray()
            }
            is com.waifucave.moss.phone.model.FileAt.Attached -> { if (offset == 0L) attachedRequests.add(Triple(at.session, at.seq, at.file)); "attached".toByteArray() }
            is com.waifucave.moss.phone.model.FileAt.Library -> libraryBytes[at.id] ?: "library ${at.id}".toByteArray()
        }
        val from = minOf(offset.toInt(), data.size); val to = minOf(from + pieceSize, data.size)
        return com.waifucave.moss.phone.model.FilePiece(saidSize ?: data.size.toLong(), data.copyOfRange(from, to), to.toLong().takeIf { to < data.size })
    }
    var libraryItems = KeptFileSamples.library
    private fun makeLibraryFile(name: String, kind: NewLibraryFile): CreatedFile {
        val file = CreatedFile("own-${libraryItems.size}", "${name.ifBlank { kind.title }}.${kind.extension}")
        libraryItems = listOf(LibraryItem(file.id, file.name, at = clock(), on = SampleData.computerName, own = true)) + libraryItems
        return file
    }
    val removed = mutableListOf<List<String>>()
    /** The next so many answers come before the list was made: nothing in them, and it is still looked for. */
    var libraryLooks = 0
    /** Tests: the next page further back waits on its way. */
    var libraryGate: CompletableDeferred<Unit>? = null
    override suspend fun library(ask: com.waifucave.moss.phone.model.LibraryAsk, cursor: String?): com.waifucave.moss.phone.model.LibraryPage {
        maybeFail()
        if (cursor != null) libraryGate?.let { libraryGate = null; it.await() }
        if (libraryLooks > 0) { libraryLooks--; return com.waifucave.moss.phone.model.LibraryPage(emptyList(), null, asking = true) }
        val words = ask.words.lowercase().split(" ").filter { it.isNotEmpty() }
        fun by(i: com.waifucave.moss.phone.model.LibraryItem) = if (i.attached || i.own) com.waifucave.moss.phone.model.LibraryAsk.By.person else if (i.session == null && i.bot != null) com.waifucave.moss.phone.model.LibraryAsk.By.bots else com.waifucave.moss.phone.model.LibraryAsk.By.sessions
        val found = libraryItems.filter { i ->
            (ask.session == null || ask.session == i.session) && (ask.computer == null || ask.computer == i.on) &&
                (ask.origin == null || (ask.origin == "own") == i.own) && words.all { it in i.name.lowercase() } && (ask.kinds.isEmpty() || i.kind in ask.kinds) && (ask.by == null || ask.by == by(i)) && (ask.bot == null || ask.bot == i.bot)
        }
        val all = when (ask.sort) { com.waifucave.moss.phone.model.LibraryAsk.Sort.newest -> found; com.waifucave.moss.phone.model.LibraryAsk.Sort.oldest -> found.sortedBy { it.at }; else -> found.sortedBy { it.name.lowercase() } }; val from = cursor?.toInt() ?: 0
        return com.waifucave.moss.phone.model.LibraryPage(all.drop(from).take(60), (from + 60).takeIf { it < all.size }?.toString())
    }
    override suspend fun librarySpace(): com.waifucave.moss.phone.model.LibrarySpace { maybeFail(); return com.waifucave.moss.phone.model.LibrarySpace("Studio", 1_240_000_000, 2) }
    override suspend fun removeFromLibrary(files: List<String>) {
        maybeFail()
        removed.add(files)
        libraryItems = libraryItems.filterNot { it.kept.isNotEmpty() && files.containsAll(it.kept) }
        for (f in files) keptStates[f] = com.waifucave.moss.phone.model.KeptFile(f, com.waifucave.moss.phone.model.KeptFile.State.deleted)
    }
    val botsCreated = mutableListOf<Pair<String, String?>>().also { list ->
        if (scenario == Scenario.botLimit) repeat(BOTS_PER_DAY) { list.add("Earlier $it" to null) }
    }
    override suspend fun newBotOptions(): NewBotOptions {
        maybeFail()
        val models = SampleData.options("moss-code").models.map { it.choice }
        return NewBotOptions(models, models.firstOrNull()?.id)
    }
    override suspend fun createBot(name: String, model: String?, instructions: String?): Bot {
        maybeFail()
        if (botsCreated.size >= BOTS_PER_DAY) throw EngineRefusal("This phone has made $BOTS_PER_DAY bots today, the most a phone may make in a day. Try again tomorrow, or make it on ${SampleData.computerName}.")
        val id = "bot_" + name.lowercase().filter { it.isLetterOrDigit() }.take(12) + botsCreated.size
        val bot = Bot(id, name, model = model, state = BotState.idle, computer = SampleData.computerName, mainSession = "s_$id")
        botsCreated.add(name to model)
        instructions?.let { hostState.instructions[id] = it }
        botList.add(bot)
        val hello = ChatMessage("$id-1", MessageRole.bot, "Hello, I am $name. What would you like to do?", clock())
        conversations[bot.mainSession] = mutableListOf(hello)
        val summary = BotSummary(id, BotSummary.Last(hello.text, BotSummary.From.bot, hello.at), unread = false)
        summaryList.add(summary)
        emit(EngineEvent.BotChanged(bot)); emit(EngineEvent.BotSummaryChanged(summary))
        return bot
    }
    override suspend fun runCommand(session: String, command: String) { maybeFail(); commandsRun.add(command) }
    override suspend fun pendingQuestion(session: String): AskQuestion? {
        maybeFail()
        val q = extraQuestions[session] ?: when (scenario) {
            Scenario.projects -> SampleData.questions[session].takeUnless { session == "c5" }
            Scenario.branches -> null
            Scenario.tallQuestion -> SampleData.tallQuestion
            Scenario.severalQuestions -> SampleData.severalQuestions.takeIf { session == "s_luna" }
            Scenario.codePlan -> if (session == "c1") SampleData.plan else SampleData.questions[session]
            else -> SampleData.questions[session]
        } ?: return null
        return if (q.callId in answeredQuestions) null else q
    }
    override suspend fun answerQuestion(session: String, question: AskQuestion, answers: Map<String, String>) {
        maybeFail()
        answeredQuestions.add(question.callId)
        questionsAnswered.add(session to answers)
        val body = answers.values.joinToString("\n")
        val reply = ChatMessage(
            id = "ans-${questionsAnswered.size}",
            role = MessageRole.user,
            text = body,
            at = clock(),
            answersQuestion = question.callId,
            answersQuestionText = question.questions.firstOrNull()?.text,
        )
        val resolved = ChatMessage(
            id = "qres-${questionsAnswered.size}",
            role = MessageRole.question,
            text = "",
            at = clock(),
            question = AskedQuestion(question.callId, text = "", state = QuestionState.Answered, closing = true),
        )
        val list = conversations.getOrPut(session) { mutableListOf() }
        list.add(resolved)
        list.add(reply)
        emit(EngineEvent.Message(session, resolved))
        emit(EngineEvent.Message(session, reply))
        emit(EngineEvent.QuestionChanged(session))
    }
    /** The questions skipped, by session. */
    val questionsSkipped = mutableListOf<Pair<String, String>>()
    override suspend fun skipQuestion(session: String, question: AskQuestion) {
        maybeFail()
        answeredQuestions.add(question.callId)
        questionsSkipped.add(session to question.callId)
        val resolved = ChatMessage(
            id = "qskip-${questionsSkipped.size}",
            role = MessageRole.question,
            text = "",
            at = clock(),
            question = AskedQuestion(question.callId, text = "", state = QuestionState.Skipped, closing = true),
        )
        conversations.getOrPut(session) { mutableListOf() }.add(resolved)
        emit(EngineEvent.Message(session, resolved))
        emit(EngineEvent.QuestionChanged(session))
    }

    /** Tests: asks a live question in [session] and notifies open conversations. */
    fun askQuestion(session: String, question: AskQuestion) {
        extraQuestions[session] = question
        answeredQuestions.remove(question.callId)
        val parts = question.questions.map { p -> AskedQuestion.Part(p.header, p.text, p.options.map { it.label }) }
        val first = question.questions.firstOrNull()
        if (first != null) {
            val asked = ChatMessage(
                id = "qask-${question.callId}",
                role = MessageRole.question,
                text = first.text,
                at = clock(),
                question = AskedQuestion(question.callId, first.header, first.text, first.options.map { it.label }, parts = parts),
            )
            conversations.getOrPut(session) { mutableListOf() }.add(asked)
            emit(EngineEvent.Message(session, asked))
        }
        emit(EngineEvent.QuestionChanged(session))
    }

    /** Tests: closes an open question from another device. */
    fun closeQuestionElsewhere(session: String, callId: String, state: QuestionState = QuestionState.Answered) {
        answeredQuestions.add(callId)
        val resolved = ChatMessage(
            id = "qelse-$callId",
            role = MessageRole.question,
            text = "",
            at = clock(),
            question = AskedQuestion(callId, text = "", state = state, closing = true),
        )
        conversations.getOrPut(session) { mutableListOf() }.add(resolved)
        emit(EngineEvent.Message(session, resolved))
        emit(EngineEvent.QuestionChanged(session))
    }

    /** Tests: a bot was deleted on the computer. */
    fun removeBot(id: String) {
        botList.removeAll { it.id == id }
        summaryList.removeAll { it.id == id }
        emit(EngineEvent.BotRemoved(id))
    }

    /** Tests: a session was deleted on the computer. */
    private var privateChats = 0
    private fun removePrivate(id: String) { conversations.remove(id) }

    fun removeSession(id: String) {
        sessionList.removeAll { it.id == id }
        emit(EngineEvent.SessionRemoved(id))
    }

    override suspend fun stop(session: String) {
        maybeFail()
        stopped.add(session)
        statusLines.remove(session)
        val m = ChatMessage("stop-${stopped.size}", MessageRole.note, DeliveryWords.interrupted, clock(), forBot = true)
        conversations.getOrPut(session) { mutableListOf() }.add(m)
        emit(EngineEvent.Message(session, m))
        emit(EngineEvent.StatusLine(session, null))
    }

    /** The status line a subject shows now, as the first `events()` snapshot would tell it. */
    fun statusLine(session: String): String? = statusLines[session]

    fun startTurn(session: String) {
        statusLines[session] = "Working"
        emit(EngineEvent.StatusLine(session, "Working"))
    }

    /** What a bot is doing right now; `null` once it answered. */
    fun step(session: String, text: String?) = emit(EngineEvent.TurnStep(session, text))

    /** The next whole bubbles of the answer it is writing. */
    fun bubble(session: String, text: String, first: Boolean = false) = emit(EngineEvent.ReplyBubble(session, text, first))

    /** A reply in the middle of a turn, which goes on. */
    fun reply(session: String, text: String) {
        val m = ChatMessage("reply-${conversations[session]?.size ?: 0}", MessageRole.bot, text, clock())
        conversations.getOrPut(session) { mutableListOf() }.add(m)
        emit(EngineEvent.Message(session, m))
    }

    /** Ends the running turn of a session with a reply. */
    fun finishTurn(session: String, reply: String = "Understood. I will take care of it.") {
        statusLines.remove(session)
        val isBot = botList.any { it.mainSession == session }
        val m = ChatMessage("reply-${conversations[session]?.size ?: 0}", if (isBot) MessageRole.bot else MessageRole.agent, reply, clock())
        conversations.getOrPut(session) { mutableListOf() }.add(m)
        emit(EngineEvent.Message(session, m))
        emit(EngineEvent.StatusLine(session, null))
    }

    // Cards

    override suspend fun cards(): List<Card> { maybeFail(); return cardList.toList() }
    override suspend fun unlockAbout(card: String): UnlockAbout? =
        if (card == SampleData.unlockCard.id) SampleData.unlockAbout.copy(kept = scenario == Scenario.unlockKept) else null

    /** Record only the request. No typed value is retained. */
    val unlockEntries = mutableListOf<String>()
    override suspend fun unlockEnter(card: String, about: UnlockAbout, password: String): String? {
        check(about == unlockAbout(card) && about.field)
        unlockEntries.add(card)
        return if (password == "made up for a test") null else SampleData.wrongPassword
    }

    /** Runs while an answer is in flight (a test re-issues the card then). */
    var beforeAnswer: suspend () -> Unit = {}

    /** The checkboxes each answer carried, by card. */
    val answeredChildren = mutableMapOf<String, List<String>>()

    override suspend fun answer(card: Card, option: CardOption, children: List<String>) {
        answeredChildren[card.id] = children
        beforeAnswer()
        maybeFail()
        if (card.id in answeredElsewhereIDs) { cardList.removeAll { it.id == card.id }; throw CardAnswerException(CardAnswerError.answeredElsewhere) }
        if (card.expiresAt <= clock()) throw CardAnswerException(CardAnswerError.expired)
        if (cardList.none { it.id == card.id }) throw CardAnswerException(CardAnswerError.answeredElsewhere)
        answered.add(card.id to option.id)
        hostCards.remove(card.id)?.let { if (option.kind == CardOption.Kind.approve) hostState.approved(it.method, it.params) }
        cardList.removeAll { it.id == card.id }
        emit(EngineEvent.CardResolved(card.id))
        if (scenario == Scenario.projects) {
            sessionList.firstOrNull { it.id == card.session }?.let { row ->
                val remaining = NeedsYou(cardList.count { it.session == row.id }, row.needsYou?.questions ?: 0)
                changeSession(row.copy(needsYou = remaining.takeIf { it.total > 0 }))
            }
        }
    }

    /** Raises a card as if the computer had just asked. */
    fun raise(card: Card) {
        cardList.add(card)
        emit(EngineEvent.CardRequested(card))
    }

    override suspend fun shows(card: Card, app: PhoneApp): Boolean {
        // One that is neither a bot's nor a session's: both apps show it, as the real client does.
        if (!otherAppInstalled || card.id in hostCards || card.bot == null && card.session == null) return true
        return (card.bot != null) == (app == PhoneApp.moss)
    }
    /** Whether the other phone app is on this phone; when it is not, each app shows every pending card. */
    fun setOtherAppInstalled(installed: Boolean) { otherAppInstalled = installed }

    // Starting a session

    /** What was asked of which environment, and the words another one refuses a start in. */
    val asked = mutableListOf<String?>()
    var startRefusal: String? = null
    /** Starts happen on an environment that can't be reached: what is said, and nothing in the list yet. */
    var startAway: String? = null
    override suspend fun backends(computer: String?): List<AgentBackend> { maybeFail(); asked.add(computer); return SampleData.backends }
    override suspend fun startOptions(backend: String, computer: String?): BackendOptions { maybeFail(); return SampleData.options(backend) }
    private var recent = SampleData.recentStart
    override suspend fun recentStart(): RecentStart { maybeFail(); return recent }
    val started = mutableListOf<StartRequest>()
    override suspend fun startSession(request: StartRequest): String {
        maybeFail()
        startRefusal?.let { throw EnvironmentRefused(it) }
        val root = if (request.chat) "home/chats/c${101 + started.size}-7f3a" else request.root.trim()
        if (if (request.chat) request.root.isNotEmpty() || request.backend != NewSessionModel.MOSS_CODE else root.isEmpty() || root.contains("..") || root.startsWith("home/.moss") || root == ".moss") throw StartException(StartError.folderRefused)
        started.add(request)
        val id = "c${100 + started.size}"
        startAway?.let { throw StartedElsewhere(id, it) }
        val project = request.projectName?.let { CodingProject(id, it) }
        val row = SessionRow(id, computer = request.computer, title = if (request.chat) null else project?.name ?: "New session",
            status = if (project == null) SessionStatus.starting else SessionStatus.ready, startedAt = clock(), updatedAt = clock(),
            backend = request.backend, model = request.model, root = root, codingProject = project, chat = request.chat)
        sessionList.add(row)
        conversations[id] = mutableListOf()
        // A chat's start is not kept, as on an environment.
        if (request.chat) { emit(EngineEvent.SessionChanged(row)); return id }
        val last = RecentStart.Choice(request.backend, request.model, request.effort)
        recent = RecentStart(last = last, byBackend = listOf(last) + recent.byBackend.filter { it.backend != request.backend },
            roots = listOf(root) + recent.roots.filter { it != root })
        emit(EngineEvent.SessionChanged(row))
        return id
    }

    // Watching a tab

    private var tabScript: List<TabPiece>? = null
    /** The pieces the next watches bring (default: [SampleData.tabPieces]). */
    fun setTabScript(pieces: List<TabPiece>?) { tabScript = pieces }
    private var relayedWatches = false
    /** The next watches are over a slow relay (pictures only). */
    fun setRelayed(on: Boolean) { relayedWatches = on }
    private var takeRefused = false
    /** The next watches refuse a take-over. */
    fun setTakeRefused(on: Boolean) { takeRefused = on }
    /** The watches started, in order: tests read what each was acknowledged with. */
    val watches = mutableListOf<FakeTabWatch>()
    private var offersWatching = true
    /** A computer that offers no watching (an older engine): the next [watchableTabs] throws. */
    fun setOffersWatching(on: Boolean) { offersWatching = on }
    /** How many times the tabs were listed. */
    var watchableCalls = 0
        private set

    /** The environments the calls about pages and screens named, in order; "" is the one this phone is connected to. One in [olderPlaces] can't be shown from here. */
    val placesAsked = mutableListOf<String>()
    var olderPlaces = emptySet<String>()
    private fun reaches(on: String?) {
        placesAsked.add(on.orEmpty())
        if (on != null && on in olderPlaces) throw ScreenRefused("$on can't be shown from here. If it is one of your environments, update MOSS on it.")
    }
    override suspend fun watchableTabs(on: String?): List<ViewableTab> {
        reaches(on)
        watchableCalls += 1
        // Not through `maybeFail`: a screen asks this on its own and must not spend a failure meant for another call.
        if (!offersWatching) throw Failure("no such door")
        if (connection is ConnectionState.Unreachable) throw Failure("unreachable")
        if (on != null && on in offPlaces) { kotlinx.coroutines.delay(5_000); throw Failure("not reachable") }
        return tabs ?: if (scenario == Scenario.browserTab) listOf(SampleData.alphaTab) else emptyList()
    }
    private var stills = 1L
    private var still: TabStill? = null
    private var stillSet = false
    /** The agent takes a picture of its tab; null: there is none of the page it is on. */
    fun setTabPicture(jpeg: ByteArray?) { stills += 1; stillSet = true; still = jpeg?.let { TabStill(stills, it) } }
    /** An older engine: no single pictures of a tab. */
    var offersPictures = true
    /** The next calls for a picture find the tab closed, or the environment out of reach. */
    var tabProblem: Exception? = null
    /** What each call for a picture said it had, in order. */
    val pictureAsks = mutableListOf<Long?>()
    /** The plugin's panel that was opened last, by its tab. */
    private var openedPanel: String? = null
    override suspend fun tabPicture(id: String, after: Long?, on: String?): TabStill? {
        reaches(on)
        pictureAsks.add(after)
        tabProblem?.let { throw it }
        if (!offersPictures) throw TabPicturesNotOffered()
        if ((scenario != Scenario.browserTab || id != SampleData.alphaTab.id) && id != openedPanel) throw Failure("no such tab")
        if (!stillSet) { stillSet = true; still = TabStill(1, tabStill()) }
        return (still ?: throw TabPageLoading()).takeIf { it.number != after }
    }
    /** The tab's first picture; a test without the platform's graphics gives its own. */
    var tabStill: () -> ByteArray = { SampleData.tabJPEG(242, "Quarterly report") }
    /** The tabs a test lists; null: the sample's. */
    var tabs: List<ViewableTab>? = null
    override suspend fun watchTab(id: String, on: String?): TabWatching {
        reaches(on)
        maybeFail()
        if ((scenario != Scenario.browserTab || id != SampleData.alphaTab.id) && id != openedPanel) throw Failure("no such tab")
        val w = FakeTabWatch(tabScript ?: SampleData.tabPieces(), relayedWatches)
        w.refusesTake = takeRefused
        if (gatesTakes) w.gateTake()
        watches.add(w)
        return w
    }
    /** The next watches answer a take-over only once `releaseTake()` is called on them. */
    var gatesTakes = false
    /** How often a tab was asked for as pictures alone. */
    var pictureWatches = 0
        private set
    /** What a tab or a screen asked for as pictures sends; null: the sample's own. */
    var pictureScript: List<TabPiece>? = null
    override suspend fun watchTabPictures(id: String, on: String?): TabWatching { pictureWatches += 1; tabScript = pictureScript; return watchTab(id, on) }

    // Watching the computer's screen (the scripts and the watches are in [screens])

    val screens = FakeScreens()

    /** What the bots do on the screen, by bot, as a test or a picture sets it. */
    private val botScreens = mutableMapOf<String, BotScreenNow>()
    fun setBotScreen(bot: String, now: BotScreenNow?) { if (now == null) botScreens.remove(bot) else botScreens[bot] = now; emit(EngineEvent.BotScreenChanged(bot)) }
    /** Environments that are off. */
    val offPlaces = mutableSetOf<String>()
    /** The number each ask came with, and the bots whose screen was given back. */
    val botScreenAsks = mutableListOf<Long?>()
    val givenBack = mutableListOf<String>()
    override suspend fun botScreen(bot: String, after: Long?, on: String?): BotScreenNow? {
        reaches(on)
        // One that is off: the engine dials it for seconds before it says so.
        if (on != null && on in offPlaces) { kotlinx.coroutines.delay(5_000); throw Failure("not reachable") }
        botScreenAsks.add(after)
        if (connectionState() != ConnectionState.Connected) throw Failure("not reachable")
        val now = botScreens[bot] ?: atWork.takeIf { scenario == Scenario.computer && bot == "ember" && on == null } ?: return null
        return if (now.number != after) now else BotScreenNow(now.whole, now.app, now.doing, now.number, null, now.pointer, now.taken)
    }
    /** What the sample computer shows a bot at work. */
    private val atWork by lazy { BotScreenNow(whole = true, app = "Browser", doing = SAMPLE_DOING, number = 1, picture = sampleDesktop, pointer = SAMPLE_POINTER) }
    private val sampleDesktop by lazy { FakeDesktop.jpeg() }
    /** The computers in use, the newest use first, as a test or a picture sets them; Ember's and c2's in `computer`. */
    private val works = mutableListOf<ScreenWork>().apply {
        if (scenario == Scenario.computer) for (w in listOf(ScreenWorker.OfBot("ember"), ScreenWorker.OfSession("c2"))) add(ScreenWork(w, SampleData.computerName, app = "Browser", doing = SAMPLE_DOING, picture = 1, pointer = SAMPLE_POINTER))
    }
    private val workPictures = mutableMapOf<Long, ByteArray>()
    /** The number each picture was asked with. */
    val workAsks = mutableListOf<Long?>()
    /** An older environment, which doesn't know the calls. */
    var olderScreens = false
    fun setWork(work: ScreenWork, jpeg: ByteArray? = null) {
        if (work.picture != null && jpeg != null) workPictures[work.picture] = jpeg
        works.removeAll { it.worker == work.worker && it.computer == work.computer }
        works.add(0, work)
        emit(EngineEvent.ScreenWorkChanged(work.worker, work.computer, work))
    }
    fun endWork(worker: ScreenWorker, computer: String = SampleData.computerName) {
        works.removeAll { it.worker == worker && it.computer == computer }
        emit(EngineEvent.ScreenWorkChanged(worker, computer, null))
    }
    override suspend fun screenWorks(): List<ScreenWork> { if (olderScreens) throw ScreenNotOffered(); return works.toList() }
    override suspend fun screenWork(worker: ScreenWorker, after: Long?, on: String?): ScreenWorkNow? {
        reaches(on.takeIf { it != SampleData.computerName })
        if (on != null && on in offPlaces) { kotlinx.coroutines.delay(5_000); throw Failure("not reachable") }
        if (olderScreens) throw ScreenNotOffered()
        workAsks.add(after)
        val work = works.firstOrNull { it.worker == worker && (on == null || it.computer == on) } ?: return null
        return ScreenWorkNow(work, work.picture?.takeIf { it != after }?.let { n -> (workPictures[n] ?: sampleDesktop.takeIf { scenario == Scenario.computer })?.let { ScreenPicture(n, it) } })
    }
    override suspend fun giveBackScreen(worker: ScreenWorker, on: String?) { givenBack.add(worker.id) }

    private val sharesScreen get() = scenario == Scenario.screenShare || scenario == Scenario.computer || botScreens.isNotEmpty() || works.isNotEmpty()
    override suspend fun computerDisplays(on: String?): ComputerDisplays {
        reaches(on)
        if (!screens.offered) throw ScreenNotOffered()
        maybeFail()
        return if (sharesScreen) ComputerDisplays(screens.displays, away = FakeScreenSamples.away)
        else ComputerDisplays(emptyList(), "screen control is not on this environment yet")
    }
    override suspend fun watchScreen(display: Long, on: String?, codecs: List<String>): ScreenWatching {
        screens.named.add(codecs)
        reaches(on)
        if (!screens.offered) throw ScreenNotOffered()
        maybeFail()
        if (!sharesScreen || screens.displays.none { it.id == display }) throw Failure("no such display")
        screens.asked.add(display)
        screens.refusal?.let { throw ScreenRefused(it) }
        return screens.start()
    }
    /** How often a screen was asked for as pictures alone. */
    var pictureScreens = 0
        private set
    override suspend fun watchScreenPictures(display: Long, on: String?): ScreenWatching { pictureScreens += 1; screens.script = pictureScript; return watchScreen(display, on) }

    // Tab bar: icons, live sessions, the link dropping and coming back

    /** `setSessionIcon` calls, in order. */
    val iconCalls = mutableListOf<Pair<String, String?>>()
    /** The sessions whose newest page was read (`history`), in order: a conversation read once is not read again. */
    val historyCalls = mutableListOf<String>()
    /** The sessions followed live and the order the oldest is let go in (as the real client keeps it). */
    val follow = FollowSet()
    /** The sessions let go because too many were followed, in order. */
    val letGo = mutableListOf<String>()
    /** Each time the link came back: the sessions followed again, each from the last event the phone had heard in it. */
    val attachPasses = mutableListOf<List<Pair<String, Long>>>()
    var networkChangedCount = 0
        private set
    private val seqs = mutableMapOf<String, Long>()
    private var linkDown = false
    private val missed = mutableListOf<Triple<String, Long, EngineEvent>>()

    private fun followSession(session: String) {
        letGo.addAll(follow.follow(session, seqs[session] ?: 0L))
    }

    /** `setSessionLevel` calls, in order: (session, level, confirmed). */
    val levelCalls = mutableListOf<Triple<String, String, Boolean>>()
    /** Plays an older engine: it has no `session.setLevel` (-32601). */
    var olderEngine = false
    override suspend fun setSessionLevel(session: String, level: String, confirmed: Boolean): LevelChange {
        maybeFail()
        if (olderEngine || scenario == Scenario.noLevel) throw LevelNotOffered()
        // The engine refuses fully automatic from a phone without the phone's confirmation.
        if (level.substringAfter(':') == PermissionLevel.Automatic.id && !confirmed) throw Failure("not confirmed")
        levelCalls.add(Triple(session, level, confirmed))
        val i = sessionList.indexOfFirst { it.id == session }
        if (i < 0) return LevelChange()
        // Lowering applies at once; raising, while a turn runs, at the turn's end (the engine's `applies`).
        val order = PermissionLevel.values().map { it.id }
        val raised = order.indexOf(level) > order.indexOf(sessionList[i].level ?: "")
        sessionList[i] = sessionList[i].copy(level = if (level == PermissionLevel.Plan.id) "plan:" + (sessionList[i].level ?: "ask-risky") else level)
        emit(EngineEvent.SessionChanged(sessionList[i]))
        return LevelChange(appliesWhenTurnEnds = raised && statusLines[session] != null)
    }

    override suspend fun setSessionIcon(session: String, icon: String?) {
        maybeFail()
        iconCalls.add(session to icon)
        val i = sessionList.indexOfFirst { it.id == session }
        if (i < 0) return
        sessionList[i] = sessionList[i].copy(icon = icon)
        emit(EngineEvent.SessionChanged(sessionList[i]))
    }
    /** Another device gave the session an icon: only the event comes. */
    fun setIconElsewhere(session: String, icon: String?) {
        val i = sessionList.indexOfFirst { it.id == session }
        if (i < 0) return
        sessionList[i] = sessionList[i].copy(icon = icon)
        emit(EngineEvent.SessionChanged(sessionList[i]))
    }
    /** Replaces the sessions (a test's many sessions on several computers); each gets a conversation. */
    fun setSessions(rows: List<SessionRow>) {
        sessionList.clear(); sessionList.addAll(rows)
        for (r in rows) if (conversations[r.id] == null) conversations[r.id] = SampleData.sessionMessages(r.id).toMutableList()
    }
    /** A session changed on the computer (it started running, finished): the list and the event. */
    fun changeSession(row: SessionRow) {
        val i = sessionList.indexOfFirst { it.id == row.id }
        if (i >= 0) sessionList[i] = row else { sessionList.add(row); conversations.getOrPut(row.id) { mutableListOf() } }
        emit(EngineEvent.SessionChanged(row))
    }
    /** A message happens in a session (the agent's reply, say). While the link is down it is kept until the phone is back. */
    fun inject(session: String, text: String, id: String) {
        val m = ChatMessage(id, MessageRole.agent, text, clock())
        conversations.getOrPut(session) { mutableListOf() }.add(m)
        val seq = (seqs[session] ?: 0L) + 1
        seqs[session] = seq
        if (linkDown) { missed.add(Triple(session, seq, EngineEvent.Message(session, m))); return }
        emit(EngineEvent.Message(session, m))
        if (session in follow) follow.heard(session, seq)
    }
    /** The link goes (the app was put away): events still happen on the computer but are not heard. */
    fun dropLink() {
        linkDown = true
        setConnection(ConnectionState.Unreachable(clock()))
    }
    /** The phone is back and dials again: every followed session is followed again from the last event the phone had heard in it, in one pass, and what was missed is replayed in order. */
    override suspend fun networkChanged() {
        networkChangedCount += 1
        if (!holdsDial) comeBack()
    }
    /** The phone's dial is heard but the computer answers only when the test says so ([comeBack]): the link stays down meanwhile. */
    var holdsDial = false
    /** The computer answers the phone's dial: the link is back. */
    fun comeBack() {
        if (!linkDown) return
        linkDown = false
        connection = ConnectionState.Connected
        val pass = follow.catchUp()
        attachPasses.add(pass)
        for ((s, since) in pass) {
            for (m in missed) if (m.first == s && m.second > since) emit(m.third)
            follow.heard(s, seqs[s] ?: since)
        }
        missed.clear()
        emit(EngineEvent.Connection(ConnectionState.Connected))
    }
    /** What the tab bar asked to keep (each call's list), and the sessions it let go of, in order. */
    val kept = mutableListOf<List<String>>()
    val stoppedFollowing = mutableListOf<String>()
    override fun keepFollowing(sessions: List<String>) {
        kept.add(sessions)
        follow.pin(sessions)
    }
    override suspend fun stopFollowing(session: String) {
        if (follow.stop(session)) stoppedFollowing.add(session)
    }

    // Link

    override suspend fun connectionState(): ConnectionState = connection
    fun setConnection(c: ConnectionState) { connection = c; emit(EngineEvent.Connection(c)) }
    var unpairCount = 0
        private set
    override suspend fun unpair(pressed: String?) {
        if (pressed != null && pressed != activeHostId) return
        unpairCount += 1
        val id = activeHostId
        if (scenario == Scenario.joinedHosts) hostEntries.map { it.paired.id }.sortedBy { it == id }.forEach { removeHost(it) }
        else if (id != null) removeHost(id) else paired = null
    }

    // Events

    override fun events(): Flow<EngineEvent> = callbackFlow {
        subscribers.add(channel)
        // What is true right now, so a subscriber that joins mid-turn still shows it.
        for ((subject, line) in statusLines) {
            trySend(EngineEvent.StatusLine(subject, line))
            // (It stands as long as anyone looks.)
            if (scenario == Scenario.quietLines) trySend(EngineEvent.Retrying(subject, TurnRetry(3, 10, 600_000)))
        }
        if (connection is ConnectionState.Unreachable) trySend(EngineEvent.Connection(connection))
        for (id in answeredElsewhereIDs) trySend(EngineEvent.CardResolved(id))
        awaitClose { subscribers.remove(channel) }
    }.buffer(Channel.UNLIMITED)
}

/** A scripted watch: it brings its pieces in order, then waits (the tab goes on being shown) until stopped. */
class FakeTabWatch(pieces: List<TabPiece>, override val relayed: Boolean = false) : TabWatching {
    private val channel = Channel<TabPiece>(Channel.UNLIMITED)
    override val stream = "tab-stream"
    /** The page's size changed: the stream says the new one, and brings a picture of it. */
    fun resize(width: Int, height: Int, picture: ByteArray) {
        channel.trySend(TabPiece.Config(TabVideoCodec.jpeg, width, height, "jpeg")); channel.trySend(TabPiece.Frame(true, 9_000, picture))
    }
    /** What was acknowledged, in order. */
    val acked = mutableListOf<Long>()
    var stopped = false
        private set
    /** How many times a keyframe was asked for. */
    var keyframeRequests = 0
        private set
    var held = false
        private set
    var takes = 0
        private set
    var giveBacks = 0
        private set
    /** The input sent while held, in order. */
    val inputs = mutableListOf<TabInput>()
    /** The next `take` is refused. */
    var refusesTake = false
    private var takeGate: CompletableDeferred<Unit>? = null

    class TakeRefused : Exception("take refused")
    class NotHeld : Exception("not held")

    init { for (p in pieces) channel.trySend(p) }

    /** The next `take` waits until [releaseTake] (the computer is slow to answer). */
    fun gateTake() { takeGate = CompletableDeferred() }
    fun releaseTake() { takeGate?.complete(Unit); takeGate = null }

    override suspend fun take() {
        // The gate stays set while the take waits on it, so [releaseTake] finds it; a take after the release does not wait.
        takeGate?.await()
        if (refusesTake) throw TakeRefused()
        held = true
        takes += 1
    }
    override suspend fun giveBack() {
        if (held) giveBacks += 1
        held = false
    }
    override fun sendInput(event: TabInput) {
        if (!held) throw NotHeld()
        inputs.add(event)
    }

    override suspend fun nextPiece(): TabPiece? = channel.receiveCatching().getOrNull()
    /** The computer says the page isn't taking the input. */
    fun failInput(message: String, code: String = "input_failed") { channel.trySend(TabPiece.InputFailed(message, code)) }
    /** The computer ends the watch (the tab closed, ...): the next piece is the end. */
    fun end(reason: TabEndReason) { channel.trySend(TabPiece.Ended(reason, null)) }
    /** The link drops: the watch ends with nothing said. */
    fun linkDrops() { channel.close() }
    override fun ack(timestamp: Long) { acked.add(timestamp) }
    override fun requestKeyframe() { keyframeRequests += 1 }
    override fun stop() {
        stopped = true
        channel.close()
    }
}

private const val SAMPLE_DOING = "Looking for a train on Coast Railway"
private val SAMPLE_POINTER = Pt(0.42, 0.55)
