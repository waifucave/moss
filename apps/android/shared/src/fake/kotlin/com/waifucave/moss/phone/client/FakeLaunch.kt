package com.waifucave.moss.phone.client

import android.os.Bundle
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.ViewableTab
import com.waifucave.moss.phone.ui.AppLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.ComposerPreset
import com.waifucave.moss.phone.ui.PresetFile
import com.waifucave.moss.phone.ui.Sample

/**
 * The fake build's start: a [FakeEngineClient] in a scenario, and the [AppLaunch] a picture or a test asks for. Only the
 * `fake` source set has this, so only the fake build reads an Intent's extras; the real build starts on `AppLaunch()` alone.
 */
data class FakeLaunch(val launch: AppLaunch, val scenario: FakeEngineClient.Scenario = FakeEngineClient.Scenario.idle) {
    /** The pairing screens start unpaired whatever the scenario. */
    val effectiveScenario: FakeEngineClient.Scenario
        get() = if (launch.screen in UNPAIRED_SCREENS) FakeEngineClient.Scenario.unpaired else scenario

    fun client(): FakeEngineClient = FakeEngineClient(effectiveScenario).also { it.waitingForComputer = launch.screen == Screen.pairWords || launch.screen == Screen.pairLink }
    fun still(): FakeLaunch = copy(launch = launch.copy(still = true))

    companion object {
        /** The screens of the pairing flow start unpaired whatever the scenario. */
        internal val UNPAIRED_SCREENS = setOf(Screen.pairScan, Screen.pairWords, Screen.pairLink, Screen.pairLinkOther)

        /** The sample file a picture stages, and one over the limit for the refusal. */
        val SAMPLE_FILE = PresetFile("Quarterly report.pdf", 1_240_000)
        val BIG_FILE = PresetFile("Site backup.zip", 60_000_000)

        fun of(
            screen: Screen = Screen.home,
            scenario: FakeEngineClient.Scenario = FakeEngineClient.Scenario.idle,
            startNew: Boolean = false, confirmUnpair: Boolean = false, scrollTop: Boolean = false, scrollTo: String? = null, openID: String? = null, scrollBy: Int = 0,
            composer: FakeComposer = FakeComposer(), newBotName: String? = null,
        ): FakeLaunch {
            val sample = SampleComputer(scenario, screen)
            return FakeLaunch(
                AppLaunch(screen, startNew, confirmUnpair, scrollTop, scrollTo, openID = openID, composer = composer.preset(), newBotName = newBotName, sample = sample, scrollBy = scrollBy),
                scenario,
            )
        }

        /** A picture of one state on a device: the iPhone's launch arguments as extras (`--es screen conversation`). */
        fun fromExtras(b: Bundle?): FakeLaunch {
            if (b == null) return of()
            return of(
                screen = b.getString("screen")?.let { s -> Screen.entries.firstOrNull { it.name == s } } ?: Screen.home,
                scenario = b.getString("scenario")?.let { s -> FakeEngineClient.Scenario.entries.firstOrNull { it.name == s } } ?: FakeEngineClient.Scenario.idle,
                startNew = b.getBoolean("startNew"), confirmUnpair = b.getBoolean("confirmUnpair"), scrollTop = b.getBoolean("scrollTop"), scrollTo = b.getString("scrollTo"),
                openID = b.getString("open"),
                composer = FakeComposer(b.getString("draft"), b.getBoolean("focus"), b.getBoolean("picker"), b.getBoolean("file"), b.getBoolean("bigFile"), b.getString("controls")),
                newBotName = b.getString("newBotName"),
            )
        }
    }
}

/** What a picture's composer starts with: a draft, the picker open, the sample file staged, or the big one refused. */
data class FakeComposer(val draft: String? = null, val focus: Boolean = false, val picker: Boolean = false, val file: Boolean = false, val bigFile: Boolean = false, val controls: String? = null) {
    fun preset() = ComposerPreset(draft, focus, picker, if (file) FakeLaunch.SAMPLE_FILE else null, if (bigFile) FakeLaunch.BIG_FILE else null, controls)
}

/** The sample computer the fake client serves ([SampleData]). */
private class SampleComputer(private val scenario: FakeEngineClient.Scenario, private val screen: Screen) : Sample {
    override val now: Long = SampleData.now
    override val computerName: String = SampleData.computerName
    override val pinned: List<String> = SampleData.pinned
    override val bots: List<Bot> = SampleData.bots + SampleData.longNameBots
    override val sessions: List<SessionRow> = when (scenario) {
        FakeEngineClient.Scenario.tabBar -> SampleData.tabBarSessions
        FakeEngineClient.Scenario.tabBarMany -> SampleData.tabBarSessions + SampleData.manySessions(60)
        FakeEngineClient.Scenario.projects -> SampleProjects.sessions
        FakeEngineClient.Scenario.nested -> SampleData.nested
        FakeEngineClient.Scenario.chats -> SampleChats.sessions
        FakeEngineClient.Scenario.chatVersions -> SampleChats.versions
        FakeEngineClient.Scenario.branches -> SampleData.sessions.map { it.copy(needsYou = null, waiting = null) }
        FakeEngineClient.Scenario.heldCard -> SampleHeldCard.sessions(there = false)
        FakeEngineClient.Scenario.cardAway, FakeEngineClient.Scenario.answerThere -> SampleHeldCard.sessions(there = true)
        FakeEngineClient.Scenario.newReplies, FakeEngineClient.Scenario.newRepliesDone -> SampleNewReplies.sessions(scenario == FakeEngineClient.Scenario.newReplies)
        FakeEngineClient.Scenario.codePlan -> SampleData.sessions.map { if (it.id == "c1") it.copy(level = "plan:ask-risky") else it }
        FakeEngineClient.Scenario.closingCard, FakeEngineClient.Scenario.closingCardJa ->
            SampleData.sessions.map { if (it.id == "c1") SampleData.withClosing(it, scenario == FakeEngineClient.Scenario.closingCardJa) else it }
        FakeEngineClient.Scenario.noLevel -> SampleData.sessions.map { it.copy(level = null) } + SampleData.longNameSessions
        else -> SampleData.sessions + SampleData.longNameSessions
    }
    override val barSeed: List<String>? = if (scenario == FakeEngineClient.Scenario.tabBarMany) listOf("c1", "c2", "c3", "c4", "c5", "m1", "m2") else null
    override val chatLast: Boolean = scenario == FakeEngineClient.Scenario.chats
    override val pairCode: String = "moss-pair:sample"
    override val unpaired: Boolean = screen in FakeLaunch.UNPAIRED_SCREENS || scenario == FakeEngineClient.Scenario.unpaired
    override val sendsOnOpen: String? = if (scenario == FakeEngineClient.Scenario.sendFails) "Can you also look at the invoice?" else null
    override val browserTab: ViewableTab? = if (scenario == FakeEngineClient.Scenario.browserTab) SampleData.alphaTab else null
}
