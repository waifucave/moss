package com.waifucave.moss.phone

import android.content.res.Configuration
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.background
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.material3.Text
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.Connecting
import com.waifucave.moss.phone.ui.Daybreak
import com.waifucave.moss.phone.ui.Destination
import com.waifucave.moss.phone.ui.LocalDestination
import com.waifucave.moss.phone.ui.LocalDictationEar
import com.waifucave.moss.phone.ui.BotFace
import com.waifucave.moss.phone.ui.LocalFaceSampleSteps
import com.waifucave.moss.phone.ui.LocalStartHeld
import com.waifucave.moss.phone.ui.LocalStill
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.StartCover
import com.waifucave.moss.phone.ui.StartLink
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.waifucave.moss.phone.client.FakeComposer
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.KeptFileSamples
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.LocalReplyReader
import com.waifucave.moss.phone.ui.ordinaryReader
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.Locale
import java.util.TimeZone

/** One picture: which app, what it was launched to show, and the text scale. `waitFor` is a text the screen shows once its work off the main thread is done. */
data class Picture(val name: String, val code: Boolean, val launch: FakeLaunch, val fontScale: Float = 1f, val press: String? = null, val waitFor: String? = null, val scroll: String? = null, val path: List<String> = emptyList(),
                   /** The last of `path` is only brought into view. */ val show: Boolean = false)

private fun moss(name: String, launch: FakeLaunch, fontScale: Float = 1f, press: String? = null, waitFor: String? = null, path: List<String> = emptyList()) = Picture("moss-$name", false, launch.still(), fontScale, press, waitFor, path = path)
private fun code(name: String, launch: FakeLaunch, fontScale: Float = 1f, waitFor: String? = null) = Picture("code-$name", true, launch.still(), fontScale, waitFor = waitFor)

/** Settings' own pages of the paired environment, opened by pressing their rows. */
private fun host(name: String, vararg path: String, code: Boolean = false) =
    Picture("${if (code) "code" else "moss"}-host-$name", code, FakeLaunch.of(Screen.settings, scenario = Scenario.quiet).still(), path = path.map { "settings-$it" })

/** The Account tab and what else the desktop's Settings has beside its lists: as it is, in Japanese and with the largest letters. */
private fun own(name: String, vararg path: String) = listOf("", "-ja", "-largest").map { how ->
    Picture("code-own-$name$how", true, FakeLaunch.of(Screen.settings, scenario = Scenario.work).still(), fontScale = if (how == "-largest") 2f else 1f, path = path.map { "settings-$it" })
}

private fun setUp(name: String, vararg path: String, scenario: Scenario = Scenario.connectToken) =
    Picture("moss-set-up-$name", false, FakeLaunch.of(Screen.settings, scenario = scenario).still(), path = listOf("settings-tab-plugins") + path.map { "settings-$it" })

private const val CLAUDE_ON_GOOGLE = "plugin-moss/model-vertex-anthropic"
private fun claudeOnGoogle(name: String, code: Boolean, vararg path: String) =
    Picture("${if (code) "code" else "moss"}-claude-google-$name", code, FakeLaunch.of(Screen.settings, scenario = Scenario.claudeOnGoogle).still(), path = path.map { "settings-$it" })

private fun trigger(state: String, routine: String = "anna", bot: String = "tansy") =
    Picture("moss-65-routine-trigger$state", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = bot).still(), fontScale = if (state.endsWith("-largest")) 2f else 1f, press = "Routines", path = listOf("routine-$routine"))

/** A new routine that something else than a time starts: [state] says what, and how far it is. */
private fun starts(state: String) =
    Picture("moss-routine-starts-$state", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet).still(), fontScale = if (state.endsWith("-largest")) 2f else 1f, press = "Routines", path = listOf("routine-new-alpha"))

/** Every screen and state of both apps, as the iPhone's rounds pictured them. */
val PICTURES = listOf(
    Picture("code-work-step", true, FakeLaunch.of(Screen.session, Scenario.work, openID = "c3").still(), waitFor = "Watch folder picker tests"),
    Picture("code-work-output", true, FakeLaunch.of(Screen.session, Scenario.work, openID = "c3").still(), waitFor = "View live output", press = "work-output"),
    Picture("code-work-tasks", true, FakeLaunch.of(Screen.session, Scenario.work, openID = "c3").still(), waitFor = "View live output", press = "work-tasks"),
    Picture("code-work-overview", true, FakeLaunch.of(Screen.session, Scenario.work, openID = "c3").still(), waitFor = "View live output", press = "work-overview"),
    moss("provider-words", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha")),
    moss("provider-words-long", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha")),
    host("settings"),
    host("plugins", "tab-plugins"),
    host("plugin", "tab-plugins", "plugin-weather"),
    // A connector of 25 tools on its own page, from the start and at what can change things; one that isn't connected yet; and on the Tools tab.
    host("connector", "tab-plugins", "plugin-mcp-notes"), host("connector", "tab-plugins", "plugin-mcp-notes", code = true),
    host("connector-changes", "tab-plugins", "plugin-mcp-notes", "tool-row-move_page").copy(show = true), host("connector-changes", "tab-plugins", "plugin-mcp-notes", "tool-row-move_page", code = true).copy(show = true),
    host("connector-end", "tab-plugins", "plugin-mcp-notes", "tool-row-create_view").copy(show = true),
    host("connector-unmarked", "tab-plugins", "plugin-mcp-billing"),
    host("connector-waiting", "tab-plugins", "plugin-moss/slack"),
    // A connector set up by hand: nothing entered yet, from the start and at its field; its key kept; what is left for the environment; Settings before that has answered, and when it is off.
    setUp("empty", "plugin-moss/github"), setUp("empty-field", "plugin-moss/github", "key-plugin:moss/github.token").copy(show = true),
    Picture("moss-set-up-there", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.connectThere, openID = "alpha").still(), press = "set-up"),
    setUp("saved", "plugin-moss/github", "key-plugin:moss/github.token", scenario = Scenario.connectTokenKept).copy(show = true),
    setUp("sign-in", "plugin-moss/slack", "sign-in-there").copy(show = true), setUp("mac-asks", "plugin-moss/mac-calendar"),
    // Claude on Google Cloud: its key's page with the one kept for Gemini, its own page, and the models with what its place doesn't have.
    *listOf(false, true).flatMap { code -> listOf(claudeOnGoogle("key", code, "tab-keys", "add-provider", "provider-moss/model-vertex-anthropic#0"), claudeOnGoogle("page", code, "tab-plugins", "model-plugins", CLAUDE_ON_GOOGLE),
        claudeOnGoogle("models", code, "tab-keys", "choices-model.default")) }.toTypedArray(),
    moss("settings-loading", FakeLaunch.of(Screen.settings, scenario = Scenario.loading)), moss("settings-off", FakeLaunch.of(Screen.settings, scenario = Scenario.unreachable)),
    host("connector-largest", "tab-plugins", "plugin-mcp-notes").copy(fontScale = 2f),
    host("connector-tools", "tab-tools", "tools-notes"),
    host("model-plugins", "tab-plugins", "model-plugins"),
    host("plugin-remove-card", "tab-plugins", "plugin-weather", "plugin-remove"),
    host("tools", "tab-tools"),
    host("tools-plugin", "tab-tools", "tools-web"),
    host("tool", "tab-tools", "tools-web", "tool-WebFetch"),
    host("telemetry", "tab-telemetry"), host("telemetry", "tab-telemetry", code = true),
    host("opensky", "tab-opensky"), host("opensky", "tab-opensky", code = true), host("opensky-ja", "tab-opensky"), host("opensky-largest", "tab-opensky").copy(fontScale = 2f),
    host("privacy", "tab-privacy"),
    host("devices", "tab-devices"),
    host("devices-largest", "tab-devices").copy(fontScale = 2f),
    host("keys", "tab-keys"),
    host("add-provider", "tab-keys", "add-provider"),
    host("provider-key", "tab-keys", "add-provider", "provider-moss/model-mistral#0"),
    host("secret-new", "tab-keys", "add-secret"),
    host("secret", "tab-keys", "secret-calendar"),
    host("devices", "tab-devices"),
    host("device-main", "tab-devices", "device-studio0000000001"), host("device-phone", "tab-devices", "device-phone00000000003"),
    host("device", "tab-devices", "device-laptop0000000002"),
    host("voice", "tab-plugin:moss/voice"),
    host("plugins", "tab-plugins", code = true),
    host("plugin", "tab-plugins", "plugin-weather", code = true),
    host("model-plugins", "tab-plugins", "model-plugins", code = true),
    host("plugin-remove-card", "tab-plugins", "plugin-weather", "plugin-remove", code = true),
    host("tools", "tab-tools", code = true),
    host("tools-plugin", "tab-tools", "tools-web", code = true),
    host("tool", "tab-tools", "tools-web", "tool-WebFetch", code = true),
    host("privacy", "tab-privacy", code = true),
    host("keys", "tab-keys", code = true),
    host("add-provider", "tab-keys", "add-provider", code = true),
    host("provider-key", "tab-keys", "add-provider", "provider-moss/model-mistral#0", code = true),
    host("devices", "tab-devices", code = true),
    host("device", "tab-devices", "device-laptop0000000002", code = true),
    host("voice", "tab-plugin:moss/voice", code = true),
    host("settings", code = true),
    *(own("tab", "tab-account") + own("setup", "tab-account", "setup") + own("file", "tab-account", "file") + own("others", "tab-coding", "others", "others-look")).toTypedArray(),
    *(own("plugins", "tab-plugins", "pick-notes.app") + own("relay", "tab-devices", "row-links.relayAddress")).map { it.copy(show = true) }.toTypedArray(),
    *own("access", "tab-plugins", "plugin-weather", "plugin-access").toTypedArray(),
    Picture("code-project-create", true, FakeLaunch.of(scenario = Scenario.projects).still(), press = "New project"),
    Picture("code-project-finish", true, FakeLaunch.of(Screen.session, Scenario.projects, openID = "c5").still(), press = "finish-project"),
    moss("tab-routines", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "Routines"),
    code("card-held", FakeLaunch.of(Screen.session, Scenario.heldCard, openID = "c1")),
    code("questions-over", FakeLaunch.of(Screen.session, Scenario.codeQuestionsOver, openID = "c1", scrollTop = true)),
    code("closing-card", FakeLaunch.of(Screen.session, Scenario.closingCard, openID = "c1")),
    code("closing-card-largest", FakeLaunch.of(Screen.session, Scenario.closingCard, openID = "c1"), fontScale = 2f),
    code("closing-card-ja", FakeLaunch.of(Screen.session, Scenario.closingCardJa, openID = "c1")),
    code("closing-card-list", FakeLaunch.of(Screen.search, Scenario.closingCard)),
    code("plan", FakeLaunch.of(Screen.session, Scenario.codePlan, openID = "c1")),
    code("questions-over-end", FakeLaunch.of(Screen.session, Scenario.codeQuestionsOver, openID = "c1")),
    code("card-away", FakeLaunch.of(Screen.session, Scenario.cardAway, openID = "c1")),
    code("card-there", FakeLaunch.of(Screen.session, Scenario.answerThere, openID = "c1")),
    code("chats-list", FakeLaunch.of(Screen.search, Scenario.chats)),
    code("chats-open", FakeLaunch.of(Screen.session, Scenario.chats, openID = "chat1")),
    code("chats-start", FakeLaunch.of(scenario = Scenario.chats)),
    code("chats-start-session", FakeLaunch.of()),
    Picture("code-chats-choose", true, FakeLaunch.of(scenario = Scenario.chats).still(), press = "Chat"),
    Picture("code-chats-model", true, FakeLaunch.of(scenario = Scenario.chats).still(), press = "Model, Kimi K3 Medium"),
    Picture("code-chats-start-level", true, FakeLaunch.of(scenario = Scenario.chats).still(), press = "Approval level"),
    Picture("code-chats-start-agent", true, FakeLaunch.of().still(), press = "Agent, Claude Code"),
    Picture("code-chats-menu", true, FakeLaunch.of(Screen.session, Scenario.chats, openID = "chat1").still(), press = "Session actions"),
    code("chats-level", FakeLaunch.of(Screen.session, Scenario.chats, openID = "chat1", composer = FakeComposer(controls = "level"))),
    code("branch-answer", FakeLaunch.of(Screen.session, Scenario.branches, openID = "c2")),
    Picture("code-branch-menu", true, FakeLaunch.of(Screen.session, Scenario.branches, openID = "c2").still(), press = "branch-menu"),
    Picture("code-branch-where", true, FakeLaunch.of(Screen.session, Scenario.branches, openID = "c2").still(), press = "branch-where"),
    Picture("code-branch-made", true, FakeLaunch.of(Screen.session, Scenario.branches, openID = "c2").still(), press = "branch-made"),
    Picture("code-branch-held", true, FakeLaunch.of(Screen.session, Scenario.branches, openID = "c2").still(), press = "branch-held"),
    Picture("code-branch-refused", true, FakeLaunch.of(Screen.session, Scenario.branches, openID = "c4").still(), press = "branch-refused"),
    code("branch-slash", FakeLaunch.of(Screen.session, Scenario.branches, openID = "c2", composer = FakeComposer("/fo", focus = true))),
    code("branch-slash-off", FakeLaunch.of(Screen.session, Scenario.branches, openID = "c5", composer = FakeComposer("/fo", focus = true))),
    Picture("code-side-ask-first", true, FakeLaunch.of(Screen.session, Scenario.branches, openID = "c2").still(), press = "side-ask-first"),
    Picture("code-side-ask-held", true, FakeLaunch.of(Screen.session, Scenario.branches, openID = "c2").still(), press = "branch-held"),
    Picture("code-side-ask-about", true, FakeLaunch.of(Screen.session, Scenario.branches, openID = "c2").still(), press = "side-ask-about"),
    Picture("code-side-ask-begun", true, FakeLaunch.of(Screen.session, Scenario.branches, openID = "c2").still(), press = "side-ask-begun"),
    code("side-ask-slash-off", FakeLaunch.of(Screen.session, Scenario.branches, openID = "c5", composer = FakeComposer("/bt", focus = true))),
    code("nest-list", FakeLaunch.of(Screen.search, Scenario.nested)),
    Picture("code-session-menu", true, FakeLaunch.of(Screen.session, Scenario.nested, openID = "c4").still(), press = "session-menu"),
    Picture("code-nest-menu", true, FakeLaunch.of(Screen.session, Scenario.nested, openID = "c4").still(), press = "nest-menu"),
    Picture("code-nest-under", true, FakeLaunch.of(Screen.session, Scenario.nested, openID = "c4").still(), press = "nest-under"),
    code("chats-versions", FakeLaunch.of(Screen.session, Scenario.chatVersions, openID = "chat1b")),
    code("chats-versions-list", FakeLaunch.of(Screen.search, Scenario.chatVersions)),
    Picture("code-chats-move", true, FakeLaunch.of(Screen.session, Scenario.chatVersions, openID = "chat1b").still(), press = "move"),
    Picture("code-chats-move-ready", true, FakeLaunch.of(Screen.session, Scenario.chatVersions, openID = "chat1b").still(), press = "move-ready"),
    Picture("code-chats-move-session", true, FakeLaunch.of(Screen.session, Scenario.chatVersions, openID = "c1").still(), press = "move-session"),
    Picture("code-chats-move-off", true, FakeLaunch.of(Screen.session, Scenario.chatVersions, openID = "chat2").still(), press = "move-off"),
    Picture("code-chats-folders", true, FakeLaunch.of(Screen.session, Scenario.chatVersions, openID = "chat1b").still(), press = "folders"),
    Picture("code-chats-environments", true, FakeLaunch.of(scenario = Scenario.chats).still(), press = "Environments"),
    code("new-replies-line", FakeLaunch.of(Screen.session, Scenario.newRepliesDone, openID = "c1")),
    code("send-before", FakeLaunch.of(Screen.session, Scenario.quiet, openID = "c2", composer = FakeComposer("Please check the totals again."))),
    code("new-replies-count", FakeLaunch.of(Screen.session, Scenario.newReplies, scrollTo = "c1#2", openID = "c1")),
    code("new-replies-done", FakeLaunch.of(Screen.session, Scenario.newRepliesDone, scrollTo = "c1#2", openID = "c1")),
    code("box-hint", FakeLaunch.of(Screen.session, Scenario.quiet, openID = "c3")),
    code("box-commands", FakeLaunch.of(Screen.session, Scenario.quiet, openID = "c3", composer = FakeComposer("/", focus = true))),
    code("box-found", FakeLaunch.of(Screen.session, Scenario.quiet, openID = "c3", composer = FakeComposer("/re", focus = true))),
    code("box-waiting", FakeLaunch.of(Screen.session, Scenario.messageBox, openID = "c1")),
    code("box-working", FakeLaunch.of(Screen.session, Scenario.messageBox, openID = "c1", composer = FakeComposer("Use the short name", focus = true))),
    code("side-chats-list", FakeLaunch.of(Screen.search, Scenario.sideChats)),
    code("side-chats-session", FakeLaunch.of(Screen.session, Scenario.sideChats, openID = "c1")),
    Picture("code-side-chats-panel", true, FakeLaunch.of(Screen.session, Scenario.sideChats, openID = "c1").still(), press = "side-chats"),
    Picture("code-side-chats-open", true, FakeLaunch.of(Screen.session, Scenario.sideChats, openID = "c1").still(), press = "side-chats", path = listOf("side-chat-side2")),
    code("project-list", FakeLaunch.of(Screen.search, Scenario.projects)),
    code("project-lead", FakeLaunch.of(Screen.session, Scenario.projects, openID = "c5")),
    code("project-approval", FakeLaunch.of(Screen.session, Scenario.projects, openID = "c2")),
    Picture("code-project-canvas", true, FakeLaunch.of(scenario = Scenario.projects).still(), press = "Canvas"),
    moss("77-private-entry-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha"), fontScale = 2f),
    moss("77-private-entry-ja", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha")),
    moss("77-private-entry", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha")),
    Picture("code-64-changes", true, FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2").still(), press = "show-changes"),
    Picture("code-65-files", true, FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2").still(), press = "show-files"),
    Picture("code-92-options", true, FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2").still(), press = "show-options"),
    Picture("code-92-options-largest", true, FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2").still(), fontScale = 2f, press = "show-options"),
    Picture("code-66-patch", true, FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2").still(), press = "show-patch"),
    Picture("code-62-shard-creator", true, FakeLaunch.of(Screen.settings, scenario = Scenario.quiet).still(), press = "Shard"),
    Picture("code-63-shard-places", true, FakeLaunch.of(Screen.settings, scenario = Scenario.quiet).still(), press = "shard-places"),
    Picture("code-60-session-actions", true, FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2").still(), press = "Session actions"),
    Picture("code-61-list-actions", true, FakeLaunch.of(Screen.search, scenario = Scenario.longNames).still(), press = "Session list actions"),
    Picture("code-list-menu", true, FakeLaunch.of(Screen.search, scenario = Scenario.multiHost).still(), press = "Session list actions"),
    Picture("code-list-menu-view", true, FakeLaunch.of(Screen.search, scenario = Scenario.multiHost).still(), press = "Session list actions", path = listOf("list-menu-view")),
    Picture("code-list-menu-more", true, FakeLaunch.of(Screen.search, scenario = Scenario.multiHost).still(), press = "Session list actions", path = listOf("list-menu-more")),
    Picture("code-list-menu-largest", true, FakeLaunch.of(Screen.search, scenario = Scenario.multiHost).still(), fontScale = 2f, press = "Session list actions"),
    moss("daybreak-welcome", FakeLaunch.of(scenario = Scenario.unpaired), waitFor = "Get started"),
    code("daybreak-welcome", FakeLaunch.of(scenario = Scenario.unpaired), waitFor = "Get started"),
    moss("daybreak-pair", FakeLaunch.of(Screen.pairScan), waitFor = "Scan a code"),
    code("daybreak-pair", FakeLaunch.of(Screen.pairScan), waitFor = "Scan a code"),
    Picture("code-58-selected-session", true, FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2").still(), press = "Open the side panel"),
    code("59-working-dots", FakeLaunch.of(Screen.session, scenario = Scenario.midTurn, openID = "c1")),
    code("55-empty-home", FakeLaunch.of(scenario = Scenario.quiet)),
    Picture("code-56-canvas", true, FakeLaunch.of(scenario = Scenario.quiet).still(), press = "Canvas"),
    Picture("code-57-environments", true, FakeLaunch.of(scenario = Scenario.longNames).still(), press = "Environments"),
    moss("places", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More"),
    moss("places-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), fontScale = 2f, press = "tab-More"),
    moss("places-no-code", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("open-moss-code")),
    moss("places-no-code-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), fontScale = 2f, press = "tab-More", path = listOf("open-moss-code")),
    moss("places-menu", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("hold-place")),
    moss("place-agents", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("place-Agents")),
    moss("place-computer", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("place-Computer")),
    moss("place-screen-tab", FakeLaunch.of(Screen.conversation, scenario = Scenario.browserTab), press = "tab-More", path = listOf("place-Screen")),
    moss("place-screen", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("place-Screen")),
    moss("place-plugins", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("place-Plugins")),
    moss("search", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("places-search")),
    moss("search-chats", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("places-search", "search-Chats")),
    moss("search-typed", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("places-search")),
    moss("search-keyboard", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("places-search")),
    moss("search-chats-typed", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("places-search", "search-Chats")),
    moss("search-links", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "tab-More", path = listOf("places-search", "search-Links")),
    // An environment's screen: its row, one this phone isn't paired with, and which one when several are there.
    Picture("code-90-environment-screen-row", true, FakeLaunch.of(scenario = Scenario.longNames).still(), press = "Environments", path = listOf("environment-Studio")),
    Picture("code-91-environment-screen-unpaired", true, FakeLaunch.of(scenario = Scenario.longNames).still(), press = "Environments", path = listOf("environment-Mac mini", "environment-screen")),
    Picture("moss-90-environment-screen-which", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.multiHost).still(), press = "tab-More", path = listOf("place-Computer")),
    moss("76-chat-tabs", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet)),
    moss("68-quoted", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet)),
    moss("69-reply", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, scrollTop = true), press = "swipe-message"),
    moss("70-message-menu", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, scrollTop = true), press = "hold-message"),
    moss("65-routines", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "Routines"),
    Picture("moss-65-routine-edit", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet).still(), press = "Routines", path = listOf("routine-morning")),
    // A name that is longer than its field, also at the largest letters.
    Picture("moss-65-routine-edit-long", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "luna").still(), press = "Routines", path = listOf("routine-statement")),
    Picture("moss-65-routine-edit-long-largest", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "luna").still(), fontScale = 2f, press = "Routines", path = listOf("routine-statement")),
    // One whose time is in another zone, one that didn't run, and a new one; and the same at the largest letters.
    Picture("moss-65-routine-zone", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "juniper").still(), press = "Routines", path = listOf("routine-fares")),
    Picture("moss-65-routine-didnt-run", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "juniper").still(), press = "Routines", path = listOf("routine-passport")),
    Picture("moss-65-routine-new", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet).still(), press = "Routines", path = listOf("routine-new-alpha")),
    Picture("moss-65-routines-largest", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "juniper").still(), fontScale = 2f, press = "Routines", path = listOf("routine-passport"), show = true),
    Picture("moss-65-routine-edit-largest", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "juniper").still(), fontScale = 2f, press = "Routines", path = listOf("routine-fares")),
    Picture("moss-65-routine-thread-largest", false, FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "juniper").still(), fontScale = 2f, press = "Routines", path = listOf("routine-fares", "routine-thread-new"), show = true),
    // One that a Slack message starts: its fields, a change that is still checked, one that was refused, and one whose trigger can only be read.
    trigger(""), trigger("-ja"), trigger("-largest"), trigger("-asks"), trigger("-asks-ja"), trigger("-refused"), trigger("-refused-largest"), trigger("-example-largest"), trigger("-read", "tickets"),
    // What starts a new one: each kind, one whose service isn't connected with its page, one of the Mac's own apps, a check that goes on and a refusal.
    starts("slack"), starts("page"), starts("page-ja"), starts("page-largest"), starts("address"), starts("unconnected"), starts("unconnected-ja"), starts("unconnected-largest"), starts("connect"), starts("calendar"), starts("asks"), starts("refused"), starts("menu"), starts("older"),
    // One a call of its web address starts, and one that has no address yet.
    trigger("-address", "orders", "ember"), trigger("-address-ja", "orders", "ember"), trigger("-address-largest", "orders", "ember"), trigger("-address-none", "door", "ember"),
    moss("66-bot-settings", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "hold-face"),
    moss("bot-settings-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), fontScale = 2f, press = "hold-face"),
    moss("customize", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "press-name"),
    moss("71-jump-arrow", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, scrollTop = true)),
    moss("72-jump-thinking", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, scrollTop = true)),
    moss("73-jump-answer", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, scrollTop = true)),
    moss("74-selected-edge", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "Open the side panel"),
    moss("67-thinking-dots", FakeLaunch.of(Screen.conversation, scenario = Scenario.midTurn)),
    moss("materials-idle-a", FakeLaunch.of(scenario = Scenario.quiet)),
    moss("materials-idle-b", FakeLaunch.of(scenario = Scenario.quiet)),
    moss("materials-thinking-a", FakeLaunch.of(scenario = Scenario.quiet)),
    moss("materials-thinking-b", FakeLaunch.of(scenario = Scenario.quiet)),
    moss("materials-asleep-a", FakeLaunch.of(scenario = Scenario.quiet)),
    moss("materials-asleep-b", FakeLaunch.of(scenario = Scenario.quiet)),
    moss("64-eight-moods", FakeLaunch.of(scenario = Scenario.multiHost)),
    code("54-reply-files", FakeLaunch.of(Screen.session, openID = "c1")),
    code("52-script-closed", FakeLaunch.of(Screen.session, openID = "c1")),
    Picture("code-53-script-open", true, FakeLaunch.of(Screen.session, openID = "c1").still(), press = "Script"),
    Picture("code-67-tool-sets", true, FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1").still(), waitFor = "Browser"),
    code("steps-largest", FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c1"), fontScale = 2f, waitFor = "Browser"),
    moss("63-stored-seed", FakeLaunch.of(Screen.conversation, scenario = Scenario.multiHost, openID = "alpha")),
    moss("61-first-conversation", FakeLaunch.of(scenario = Scenario.multiHost)),
    code("50-first-session", FakeLaunch.of(scenario = Scenario.multiHost)),
    moss("62-face-rail", FakeLaunch.of(scenario = Scenario.multiHost), press = "Open the side panel"),
    Picture("code-51-session-drawer", true, FakeLaunch.of(scenario = Scenario.multiHost).still(), press = "Open the side panel"),
    moss("60-living-faces", FakeLaunch.of(Screen.search, scenario = Scenario.multiHost)),
    code("49-session-shards", FakeLaunch.of(Screen.search, scenario = Scenario.composerControls)),
    moss("01-list", FakeLaunch.of(Screen.search, scenario = Scenario.quiet)),
    moss("02-list-waiting", FakeLaunch.of(Screen.search)),
    moss("03-search", FakeLaunch.of(Screen.search)),
    moss("04-conversation", FakeLaunch.of(Screen.conversation)),
    moss("card-draft", FakeLaunch.of(Screen.conversation, openID = "alpha", composer = FakeComposer("Could you also write up what changed this week"))),
    code("question-draft", FakeLaunch.of(Screen.session, openID = "c4", composer = FakeComposer("Could you also write up what changed this week"))),
    moss("05-conversation-top", FakeLaunch.of(Screen.conversation, scrollTop = true)),
    moss("06-composer-expanded", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet,
        composer = FakeComposer("Can you also check the other docs pages for the same typo, and send me a short list when you are done?", focus = true))),
    moss("07-picker", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, composer = FakeComposer(picker = true))),
    moss("08-stop", FakeLaunch.of(Screen.conversation, scenario = Scenario.midTurn)),
    moss("09-question", FakeLaunch.of(Screen.conversation, openID = "luna")),
    moss("chat-ember", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "ember")),
    moss("chat-ember-card", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "ember")),
    moss("chat-ember-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "ember"), fontScale = 2f),
    moss("chat-thread", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "ember"), press = "reply-line"),
    moss("chat-held", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "ember"), press = "hold-ember"),
    moss("chat-known-sites", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "wren")),
    moss("chat-link-held", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "wren"), press = "hold-link"),
    moss("chat-held-more", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "ember"), press = "hold-ember-more"),
    moss("chat-reactions", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "ember"), press = "react-ember"),
    moss("chat-top-tile", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, scrollBy = -80)),
    moss("chat-top-drop", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, scrollBy = -80)),
    moss("chat-top-ball", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, scrollBy = -80)),
    moss("chat-things", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet)),
    moss("chat-files", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet)),
    moss("chat-attached", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, composer = FakeComposer(draft = "The numbers for the call", file = true))),
    moss("chat-question", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "wren")),
    moss("chat-question-answered", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "wren")),
    moss("kind-command-details", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), press = "Details"),
    moss("kind-command-black", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet)),
    moss("kind-command-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), fontScale = 2f),
    moss("10-needs-you", FakeLaunch.of(Screen.cards)),
    moss("11-card-states", FakeLaunch.of(Screen.cards, scenario = Scenario.cardStates)),
    moss("12-send-failed", FakeLaunch.of(Screen.conversation, scenario = Scenario.sendFails)),
    moss("59-settings-account", FakeLaunch.of(Screen.settings), press = "Account"),
    moss("13-settings", FakeLaunch.of(Screen.settings)),
    // Which app this is: the version, the build, when it was built and from which commit.
    // The software of others in the app: the row under About, the list, and one licence.
    moss("licences", FakeLaunch.of(Screen.settings), press = "About MOSS").copy(path = listOf("settings-licences")),
    moss("licences-ja", FakeLaunch.of(Screen.settings), press = "About MOSS").copy(path = listOf("settings-licences")),
    moss("licences-text", FakeLaunch.of(Screen.settings), press = "About MOSS").copy(path = listOf("settings-licences")),
    moss("licences-largest", FakeLaunch.of(Screen.settings), fontScale = 2f, press = "About MOSS").copy(path = listOf("settings-licences")),
    moss("61-settings-version", FakeLaunch.of(Screen.settings), press = "About MOSS").copy(path = listOf("settings-built")),
    moss("14-unpair-confirm", FakeLaunch.of(Screen.settings, confirmUnpair = true)),
    moss("15-new-bot", FakeLaunch.of(Screen.newBot, scenario = Scenario.quiet, newBotName = "Hazel")),
    moss("16-pair-scan", FakeLaunch.of(Screen.pairScan)),
    moss("17-pair-words", FakeLaunch.of(Screen.pairWords)),
    moss("17-pair-words-largest", FakeLaunch.of(Screen.pairWords), fontScale = 2f),
    moss("18-unreachable", FakeLaunch.of(scenario = Scenario.unreachable)),
    moss("19-loading", FakeLaunch.of(scenario = Scenario.loading)),
    moss("20-empty", FakeLaunch.of(scenario = Scenario.empty)),
    moss("21-largest-text", FakeLaunch.of(Screen.search), fontScale = 2f),
    moss("22-new-bot-empty", FakeLaunch.of(Screen.newBot, scenario = Scenario.quiet)),
    moss("23-file-chip", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, composer = FakeComposer(file = true))),
    moss("24-files-row", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, composer = FakeComposer(picker = true))),
    moss("26-new-bot-refused", FakeLaunch.of(Screen.newBot, scenario = Scenario.botLimit, newBotName = "Hazel"), press = "Create"),
    // The app opened by the phone's own Camera link (the words, as after a scan), and the other app's link (told to open there).
    moss("30-pair-link", FakeLaunch.of(Screen.pairLink)),
    moss("31-pair-link-other", FakeLaunch.of(Screen.pairLinkOther)),
    moss("28-provider-consent", FakeLaunch.of(Screen.cards, scenario = Scenario.providerConsent)),
    moss("61-loose-card", FakeLaunch.of(Screen.conversation, scenario = Scenario.looseCard, openID = "alpha")),
    code("61-loose-card", FakeLaunch.of(Screen.home, scenario = Scenario.looseCard)),
    moss("picture-card", FakeLaunch.of(Screen.conversation, scenario = Scenario.pictureCard, openID = "alpha")),
    moss("picture-card-ja", FakeLaunch.of(Screen.conversation, scenario = Scenario.pictureCard, openID = "alpha")),
    moss("48-no-internet", FakeLaunch.of(Screen.conversation, scenario = Scenario.noInternet, openID = "alpha")),
    moss("60-card-start-old", FakeLaunch.of(Screen.conversation, scenario = Scenario.startAgentOld)),
    moss("60-card-start", FakeLaunch.of(Screen.conversation, scenario = Scenario.startAgent)),
    moss("60-card-start-model", FakeLaunch.of(Screen.conversation, scenario = Scenario.startAgentModel)),
    moss("60-card-connect", FakeLaunch.of(Screen.conversation, scenario = Scenario.connect)),
    moss("60-card-connect-all", FakeLaunch.of(Screen.cards, scenario = Scenario.connectAll)),
    moss("60-card-app", FakeLaunch.of(Screen.conversation, scenario = Scenario.appAccess)),
    moss("60-card-app-more", FakeLaunch.of(Screen.conversation, scenario = Scenario.appAccess), press = "More options"),
    moss("60-card-app-all", FakeLaunch.of(Screen.cards, scenario = Scenario.appAccessAll)),
    moss("60-card-unlock", FakeLaunch.of(Screen.conversation, scenario = Scenario.unlockScreen)),
    moss("60-card-macos", FakeLaunch.of(Screen.conversation, scenario = Scenario.macosAsks)),
    moss("60-card-macos-ja", FakeLaunch.of(Screen.conversation, scenario = Scenario.macosAsks)),
    moss("60-card-macos-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.macosAsks), fontScale = 2f),
    moss("60-card-macos-stays", FakeLaunch.of(Screen.conversation, scenario = Scenario.macosStays)),
    moss("60-card-unlock-kept", FakeLaunch.of(Screen.conversation, scenario = Scenario.unlockKept)),
    moss("60-card-unlock-wrong", FakeLaunch.of(Screen.conversation, scenario = Scenario.unlockWrong)),
    moss("60-card-browser", FakeLaunch.of(Screen.conversation, scenario = Scenario.browserAsks)),
    moss("60-card-browser-refused", FakeLaunch.of(Screen.conversation, scenario = Scenario.browserRefused)),
    moss("60-card-browser-permissions", FakeLaunch.of(Screen.conversation, scenario = Scenario.browserPermissions)),
    moss("60-card-invented", FakeLaunch.of(Screen.conversation, scenario = Scenario.inventedCard)),
    moss("60-card-invented-list", FakeLaunch.of(Screen.cards, scenario = Scenario.inventedCard)),
    moss("60-card-edit-bot", FakeLaunch.of(Screen.conversation, scenario = Scenario.editBot)),
    moss("60-card-wanted", FakeLaunch.of(Screen.conversation, scenario = Scenario.wantedBy)),
    moss("29-card-scroll", FakeLaunch.of(Screen.cards, scenario = Scenario.tallCard)),
    moss("31-several-questions", FakeLaunch.of(Screen.conversation, scenario = Scenario.severalQuestions, openID = "luna")),
    moss("30-question-ends", FakeLaunch.of(Screen.conversation, scenario = Scenario.questionEnds, openID = "luna", scrollTop = true)),
    moss("27-question-tall", FakeLaunch.of(Screen.conversation, scenario = Scenario.tallQuestion, openID = "luna")),
    // The tab Alpha has open: its pictures are decoded off the main thread, so the picture waits for "Live".
    moss("37-browser", FakeLaunch.of(Screen.browser, scenario = Scenario.browserTab), waitFor = "Take over"),
    // The computer's screen (Settings, Screen): its displays, and the live view of the main one (stills, the pointer, the relay line).
    moss("39-screen-watch", FakeLaunch.of(Screen.screenWatch, scenario = Scenario.screenShare), waitFor = "You're in control"),
    moss("25-file-too-big", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, composer = FakeComposer(bigFile = true))),
    moss("32-visual-reply", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply)),
    moss("33-visual-reply-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply), fontScale = 2f),
    moss("34-visual-trip", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v2")),
    moss("35-visual-tip", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v4")),
    moss("36-visual-fallback", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v6")),
    // Cards in colour: the trip card for three bots (coral, sky, violet), a chart in a bot's colours, a text card with formatted words.
    moss("44-colours-trip-coral", FakeLaunch.of(Screen.conversation, scenario = Scenario.cardColours, scrollTo = "t2")),
    moss("45-colours-trip-sky", FakeLaunch.of(Screen.conversation, scenario = Scenario.cardColours, openID = "wren", scrollTo = "t2")),
    moss("46-colours-trip-violet", FakeLaunch.of(Screen.conversation, scenario = Scenario.cardColours, openID = "ember", scrollTo = "t2")),
    moss("47-colours-lines", FakeLaunch.of(Screen.conversation, scenario = Scenario.cardColours, openID = "wren", scrollTo = "l2")),
    moss("48-colours-text", FakeLaunch.of(Screen.conversation, scenario = Scenario.cardColours, scrollTo = "x2")),
    moss("40-approvals", FakeLaunch.of(Screen.conversation, scenario = Scenario.approvals)),
    moss("warnings", FakeLaunch.of(Screen.conversation, scenario = Scenario.warnings)),
    moss("warnings-ja", FakeLaunch.of(Screen.conversation, scenario = Scenario.warnings)),
    moss("warnings-bell", FakeLaunch.of(Screen.notices, scenario = Scenario.warnings), waitFor = "Notifications"),
    moss("warnings-bell-open", FakeLaunch.of(Screen.notices, scenario = Scenario.warnings), waitFor = "Notifications", press = "notice-nw2"),
    moss("warnings-ja-bell", FakeLaunch.of(Screen.notices, scenario = Scenario.warnings), press = "notice-nw3"),
    moss("warnings-ja-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.warnings), fontScale = 2f),
    moss("warnings-top", FakeLaunch.of(Screen.conversation, scenario = Scenario.warnings, scrollTop = true)),
    moss("warnings-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.warnings), fontScale = 2f),
    moss("41-delivery", FakeLaunch.of(Screen.conversation, scenario = Scenario.delivery)),
    moss("43-notices", FakeLaunch.of(Screen.notices, scenario = Scenario.notices), waitFor = "Notifications"),
    moss("notifications", FakeLaunch.of(Screen.notices), waitFor = "Notifications"),
    moss("notifications-largest", FakeLaunch.of(Screen.notices), fontScale = 2f, waitFor = "Notifications"),
    host("coding-levels", "tab-levels", code = true),
    host("coding-levels-largest", "tab-levels", code = true).copy(fontScale = 2f),
    host("bot-levels", "tab-levels"),
    host("bot-levels-largest", "tab-levels").copy(fontScale = 2f),
    moss("settings-largest", FakeLaunch.of(Screen.settings), fontScale = 2f),
    code("settings-largest", FakeLaunch.of(Screen.settings), fontScale = 2f),
    code("notices-largest", FakeLaunch.of(Screen.notices, scenario = Scenario.notices), fontScale = 2f, waitFor = "Dismiss all"),
    code("library-largest", FakeLaunch.of(Screen.search, scenario = Scenario.keptFiles), fontScale = 2f).copy(path = listOf("open-library")),
    code("routines-largest", FakeLaunch.of(Screen.search, scenario = Scenario.multiHost), fontScale = 2f).copy(press = "Session list actions", path = listOf("list-menu-more")),
    moss("routines-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), fontScale = 2f, press = "Routines"),
    // Scrolled under the conversation's top at the largest text (the bot's face and name; a session's title and agent).
    moss("44-visual-trip-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v2"), fontScale = 2f),
    moss("45-conversation-largest", FakeLaunch.of(Screen.conversation), fontScale = 2f),
    code("25-session-largest", FakeLaunch.of(Screen.session), fontScale = 2f),
    // A user's bubble (black in light, white in dark) scrolled under the bot's top and behind the composer: its bottom edge at 112, 90, 72 and 32 dp
    // (the top's solid band ends at 92) and, at the foot, just above the fade, half under the composer and behind it.
    moss("46-under-top-bottom-112", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v2", scrollBy = 0)),
    moss("47-under-top-bottom-90", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v2", scrollBy = 22)),
    moss("48-under-top-bottom-72", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v2", scrollBy = 40)),
    moss("49-under-top-bottom-32", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v2", scrollBy = 80)),
    moss("50-under-composer-above-fade", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v5", scrollBy = -665)),
    moss("51-under-composer-half", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v5", scrollBy = -724)),
    moss("52-under-composer-behind", FakeLaunch.of(Screen.conversation, scenario = Scenario.visualReply, scrollTo = "v5", scrollBy = -760)),
    code("26-session-under-composer-half", FakeLaunch.of(Screen.session, scenario = Scenario.visualReply, openID = "c2", scrollTo = "v5", scrollBy = -724)),
    code("27-session-under-top", FakeLaunch.of(Screen.session, scenario = Scenario.visualReply, openID = "c2", scrollTo = "v2", scrollBy = 40)),
    // The composer at font scale 2.0 with the longest hint a bot can give it; a short conversation; names longer than their rows.
    moss("53-composer-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.longNames, openID = "longbot"), fontScale = 2f),
    code("28-composer-largest", FakeLaunch.of(Screen.session, scenario = Scenario.longNames, openID = "ln1"), fontScale = 2f),
    moss("54-short-chat", FakeLaunch.of(Screen.conversation, scenario = Scenario.shortChat)),
    code("29-short-session", FakeLaunch.of(Screen.session, scenario = Scenario.shortChat, openID = "c3")),
    code("words-in-a-sentence", FakeLaunch.of(Screen.session, scenario = Scenario.codeWords, openID = "c3")),
    moss("fade-list-largest", FakeLaunch.of(Screen.search, scenario = Scenario.longNames), fontScale = 2f),
    moss("55-long-names", FakeLaunch.of(Screen.search, scenario = Scenario.longNames)),
    moss("56-long-name-conversation", FakeLaunch.of(Screen.conversation, scenario = Scenario.longNames, openID = "longbot")),
    code("fade-list-largest", FakeLaunch.of(Screen.search, scenario = Scenario.longNames), fontScale = 2f),
    code("30-long-names", FakeLaunch.of(Screen.search, scenario = Scenario.longNames)),
    code("arabic-title", FakeLaunch.of(Screen.session, scenario = Scenario.longNames, openID = "ln-ar")),
    code("arabic-title-largest", FakeLaunch.of(Screen.session, scenario = Scenario.longNames, openID = "ln-ar"), fontScale = 2f),
    code("31-long-name-session", FakeLaunch.of(Screen.session, scenario = Scenario.longNames, openID = "ln1")),
    moss("58-host-rail", FakeLaunch.of(scenario = Scenario.multiHost), press = "Open the side panel"),
    code("47-session-panel", FakeLaunch.of(Screen.search, scenario = Scenario.multiHost)),
    code("01-sessions", FakeLaunch.of(Screen.search, scenario = Scenario.quiet)),
    code("02-sessions-waiting", FakeLaunch.of(Screen.search)),
    code("03-session", FakeLaunch.of(Screen.session)),
    code("04-composer-expanded", FakeLaunch.of(Screen.session, scenario = Scenario.quiet,
        composer = FakeComposer("Also run the settings tests after each page and tell me which ones fail before you go on.", focus = true))),
    code("05-picker", FakeLaunch.of(Screen.session, scenario = Scenario.quiet, composer = FakeComposer(picker = true))),
    code("06-stop", FakeLaunch.of(Screen.session, scenario = Scenario.midTurn, openID = "c1")),
    code("07-question", FakeLaunch.of(Screen.session, openID = "c4")),
    code("08-new-session", FakeLaunch.of(Screen.newSession)),
    code("09-session-started", FakeLaunch.of(startNew = true)),
    code("10-needs-you", FakeLaunch.of(Screen.cards)),
    code("11-settings", FakeLaunch.of(Screen.settings)),
    code("12-unpair-confirm", FakeLaunch.of(Screen.settings, confirmUnpair = true)),
    code("13-pair-words", FakeLaunch.of(Screen.pairWords)),
    code("14-unreachable", FakeLaunch.of(scenario = Scenario.unreachable)),
    code("15-loading", FakeLaunch.of(scenario = Scenario.loading)),
    code("16-empty", FakeLaunch.of(scenario = Scenario.empty)),
    code("17-largest-text", FakeLaunch.of(Screen.search), fontScale = 2f),
    code("18-file-chip", FakeLaunch.of(Screen.session, scenario = Scenario.quiet, composer = FakeComposer(file = true))),
    // A plugin's OK card is the computer's, no bot's: MOSS Code shows it (the fake's rule for cards of no bot).
    code("20-visual-reply", FakeLaunch.of(Screen.session, scenario = Scenario.visualReply, openID = "c2")),
    code("21-visual-trip", FakeLaunch.of(Screen.session, scenario = Scenario.visualReply, openID = "c2", scrollTo = "v2")),
    code("25-colours-lines-picked", FakeLaunch.of(Screen.session, scenario = Scenario.cardColours, openID = "c2", scrollTo = "l2")),
    code("22-delivery", FakeLaunch.of(Screen.session, scenario = Scenario.delivery, openID = "c2")),
    code("23-notices-row", FakeLaunch.of(Screen.search, scenario = Scenario.notices), waitFor = "Notices"),
    code("24-notices", FakeLaunch.of(Screen.notices, scenario = Scenario.notices), waitFor = "Dismiss all"),
    code("25-pair-link", FakeLaunch.of(Screen.pairLink)),
    code("26-pair-link-other", FakeLaunch.of(Screen.pairLinkOther)),
    code("60-card-wanted", FakeLaunch.of(Screen.cards, scenario = Scenario.wantedBy)),
    code("card-proposal", FakeLaunch.of(Screen.cards, scenario = Scenario.proposal)),
    code("card-proposal-largest", FakeLaunch.of(Screen.cards, scenario = Scenario.proposal), fontScale = 2f),
    code("19-plugin-ok-checkboxes", FakeLaunch.of(Screen.cards, scenario = Scenario.pluginOk)),
    // MOSS Code's tab bar: four running sessions; seven on a bar the person made (the last one shown, so the bar is scrolled to it);
    // the icon picker; Edit bar with a search; and the session list with the bar under it.
    code("30-bar-four", FakeLaunch.of(Screen.session, scenario = Scenario.tabBar)),
    code("31-bar-seven-scrolled", FakeLaunch.of(Screen.session, scenario = Scenario.tabBarMany, openID = "m2")),
    code("32-bar-icons", FakeLaunch.of(Screen.barIcons, scenario = Scenario.tabBar)),
    code("32-bar-icons-largest", FakeLaunch.of(Screen.barIcons, scenario = Scenario.tabBar), fontScale = 2f),
    code("33-bar-edit", FakeLaunch.of(Screen.barEdit, scenario = Scenario.tabBarMany)),
    code("34-bar-home", FakeLaunch.of(scenario = Scenario.tabBar)),
    code("35-bar-four-largest", FakeLaunch.of(Screen.session, scenario = Scenario.tabBar), fontScale = 2f),
    code("36-bar-home-largest", FakeLaunch.of(scenario = Scenario.tabBar), fontScale = 2f),
    // The composer's controls in MOSS Code: the model with its effort and the approval level in the composer (at two levels), the effort
    // slider, the model sheet, the level sheet, the confirmation before fully automatic, the largest text; and a session with no level.
    code("48-controls-open", FakeLaunch.of(Screen.session, scenario = Scenario.composerControls, openID = "c2", composer = FakeComposer(focus = true))),
    code("38-controls-resting", FakeLaunch.of(Screen.session, scenario = Scenario.composerControls, openID = "c2")),
    code("39-controls-resting-ask", FakeLaunch.of(Screen.session, scenario = Scenario.composerControls, openID = "c3")),
    code("40-controls-slider", FakeLaunch.of(Screen.session, scenario = Scenario.composerControls, openID = "c2", composer = FakeComposer(controls = "slider"))),
    code("41-controls-model", FakeLaunch.of(Screen.session, scenario = Scenario.composerControls, openID = "c2", composer = FakeComposer(controls = "model"))),
    code("42-controls-level", FakeLaunch.of(Screen.session, scenario = Scenario.composerControls, openID = "c2", composer = FakeComposer(controls = "level"))),
    code("43-controls-confirm", FakeLaunch.of(Screen.session, scenario = Scenario.composerControls, openID = "c2", composer = FakeComposer(controls = "confirm"))),
    code("44-controls-largest", FakeLaunch.of(Screen.session, scenario = Scenario.composerControls, openID = "c2"), fontScale = 2f),
    code("45-controls-follows", FakeLaunch.of(Screen.session, scenario = Scenario.noLevel, composer = FakeComposer(controls = "level"))),
    // MOSS Code's reasoning rows: titled and done, done with no title, hidden, one still running (its title longer than its row);
    // a done row opened, the hidden one opened; the rows at the largest text.
    code("40-thinking-rows", FakeLaunch.of(Screen.session, scenario = Scenario.thinking, openID = "c1")),
    Picture("code-41-thinking-open", true, FakeLaunch.of(Screen.session, scenario = Scenario.thinking, openID = "c1", scrollTop = true).still(), press = "Reading the pairing test and its fixtures · 6s"),
    Picture("code-42-thinking-hidden-open", true, FakeLaunch.of(Screen.session, scenario = Scenario.thinking, openID = "c1").still(), press = "Thought it through · 3s"),
    code("43-thinking-largest", FakeLaunch.of(Screen.session, scenario = Scenario.thinking, openID = "c1"), fontScale = 2f),
    Picture("code-44-thinking-open-largest", true, FakeLaunch.of(Screen.session, scenario = Scenario.thinking, openID = "c1", scrollTop = true).still(), fontScale = 2f, press = "Reading the pairing test and its fixtures · 6s"),
    // MOSS Code's quiet lines: a compaction, the model out of reach, background tasks that ended and a request tried again; then what can be opened,
    // opened; both again at the largest text.
    code("76-quiet-lines", FakeLaunch.of(Screen.session, scenario = Scenario.quietLines, openID = "c1")),
    Picture("code-77-quiet-lines-open", true, FakeLaunch.of(Screen.session, scenario = Scenario.quietLines, openID = "c1").still(), path = listOf("connection-problem", "finished-tasks")),
    code("78-quiet-lines-largest", FakeLaunch.of(Screen.session, scenario = Scenario.quietLines, openID = "c1"), fontScale = 2f),
    Picture("code-79-quiet-lines-open-largest", true, FakeLaunch.of(Screen.session, scenario = Scenario.quietLines, openID = "c1").still(), fontScale = 2f, path = listOf("connection-problem", "finished-tasks")),
    // Both first screens scrolled: the top row stays at the top and the list passes under its fade.
    Picture("moss-53-list-scrolled", false, FakeLaunch.of(Screen.search).still(), scroll = "bots-list"),
    Picture("code-37-sessions-scrolled", true, FakeLaunch.of(Screen.search).still(), scroll = "sessions-list"),
    // Settings with multiple hosts (Hosts section at top, one settings list below), light and dark.
    moss("files-kept", FakeLaunch.of(Screen.conversation, scenario = Scenario.keptFiles, openID = "alpha")),
    moss("file-zoom", FakeLaunch.of(Screen.conversation, scenario = Scenario.keptFiles, openID = "alpha"), press = "Picture: Harbour.jpg"),
    // Swiped on from a photo of the library to the film: it waits for a press.
    moss("library-swiped", FakeLaunch.of(Screen.conversation, scenario = Scenario.keptFiles, openID = "alpha"), press = "swiped"),
    moss("library-swiped-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.keptFiles, openID = "alpha"), fontScale = 2f, press = "swiped"),
    moss("library", FakeLaunch.of(Screen.conversation, scenario = Scenario.keptFiles, openID = "alpha"), press = "library"),
    moss("library-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.keptFiles, openID = "alpha"), fontScale = 2f, press = "library"),
    moss("files-kept-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.keptFiles, openID = "alpha"), fontScale = 2f),
    moss("settings-hosts-joined", FakeLaunch.of(Screen.settings, scenario = Scenario.joinedHosts), press = "This phone"),
    moss("57-settings-hosts", FakeLaunch.of(Screen.settings, scenario = Scenario.multiHost), press = "This phone"),
    code("46-settings-hosts", FakeLaunch.of(Screen.settings, scenario = Scenario.multiHost)),
) + (basicSamples.keys + chatPages.keys + photoRowPages.keys + "top").map { page ->
    moss("basic-$page", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha", scrollTop = page == "top"), press = when (page) { "held" -> "hold-option"; "reportheld" -> "hold-report"; "reportthread" -> "reply-line"; else -> null })
} + tablePages.keys.map { page ->
    val top = page == "thirty" || page.endsWith("largest")
    moss("tables-$page", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha", scrollTop = top, scrollTo = if (page == "thirtymiddle") "s_alpha#2" else null,
        scrollBy = if (page == "thirtymiddle") 560 else 0), fontScale = if (page.endsWith("largest")) 2f else 1f, press = if (page.endsWith("end")) "table-end" else null)
} + listOf("before", "after").flatMap { state ->
    listOf(moss("reply-read-$state", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha")),
        code("reply-read-$state", FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2")))
} + formulaPages.keys.flatMap { page ->
    val scale = if (page.endsWith("largest")) 2f else 1f
    val top = page.startsWith("grid") || "moved" in page
    val press = if ("moved" in page) "formula-middle" else null
    listOf(moss("formulas-$page", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha", scrollTop = top), fontScale = scale, press = press),
        code("formulas-$page", FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2", scrollTop = top), fontScale = scale).copy(press = press))
} + codeReplyPages.keys.map { page ->
    code("widgets-$page", FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2"))
} + replyPrograms.keys.flatMap { page ->
    listOf(moss("catalogue-$page", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha")),
        code("catalogue-$page", FakeLaunch.of(Screen.session, scenario = Scenario.quiet, openID = "c2")))
} + listOf("idle", "asleep", "done").map { mood ->
    // The neutral bot (black in light mode, white in dark) between two others, in every material.
    moss("materials-$mood-ink", FakeLaunch.of(scenario = Scenario.quiet))
} + listOf(
    moss("new-bot-task", FakeLaunch.of(Screen.newBot, scenario = Scenario.quiet, newBotName = "Cook")),
    moss("bot-instructions", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha"), press = "hold-face"),
    moss("bot-conversation", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha"), press = "hold-face"),
    moss("bot-conversation-ja", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha"), press = "hold-face"),
    moss("bot-conversation-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha"), fontScale = 2f, press = "hold-face"),
    // What the switch for the local network says, behind its question mark.
    moss("bot-conversation-help", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha"), press = "hold-face"),
    moss("bot-conversation-help-ja", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha"), press = "hold-face"),
    moss("bot-conversation-help-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha"), fontScale = 2f, press = "hold-face"),
    moss("kind-proxy-largest", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet), fontScale = 2f),
    moss("bot-memory", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "alpha"), press = "hold-face"),
    moss("ink-rail", FakeLaunch.of(scenario = Scenario.multiHost), press = "Open the side panel"),
    moss("ink-chat", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet, openID = "juniper")),
) + SampleData.kindCards.keys.map { moss("kind-$it", FakeLaunch.of(Screen.conversation, scenario = Scenario.quiet)) } + listOf("coral", "custom", "ink").flatMap { pin ->
    replyPrograms.keys.map { page -> moss("reply-$pin-$page", FakeLaunch.of(scenario = Scenario.quiet)) }
} + listOf(Daybreak.Reaching, Daybreak.Waiting, Daybreak.Offline, Daybreak.Unavailable).flatMap { phase ->
    val launch = FakeLaunch.of(scenario = Scenario.multiHost)
    val name = "daybreak-${phase.name.lowercase()}"
    listOf(moss(name, launch), code(name, launch))
} + FakeLaunch.of(scenario = Scenario.multiHost).let { listOf(moss("daybreak-unpaired", it), code("daybreak-unpaired", it)) } + listOf(300, 480, 580, 720, 920).flatMap { ms ->
    val launch = FakeLaunch.of(scenario = Scenario.quiet)
    listOf(moss("daybreak-connect-$ms", launch), code("daybreak-connect-$ms", launch))
}

/**
 * A PNG per screen in light and dark, drawn on the JVM (Robolectric's native graphics, no emulator), written to
 * `build/outputs/roborazzi/` by `gradle :shared:recordRoborazziDebug`. A phone of 412 by 915 dp at 480 dpi.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class PicturesTest(private val picture: Picture, private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{index}")
        fun pictures(): List<Array<Any>> = PICTURES.flatMap { listOf(arrayOf<Any>(it, false), arrayOf<Any>(it, true)) }
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Before fun fixedClockFace() {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        Locale.setDefault(Locale.US)
    }

    @After fun ownWords() { if (picture.name.endsWith("-ja")) com.waifucave.moss.phone.ui.PhoneWords.choose("system") }

    private var keys by mutableStateOf(false)

    @OptIn(ExperimentalRoborazziApi::class)
    @Test fun picture() {
        // The test activity has a title bar; a phone app has none.
        compose.runOnUiThread {
            compose.activity.actionBar?.hide()
            // A sheet is a window of its own: its letters are the activity's, not those handed down to the page under it.
            if (picture.fontScale != 1f) compose.activity.resources.let { r ->
                @Suppress("DEPRECATION")
                r.updateConfiguration(Configuration(r.configuration).apply { fontScale = picture.fontScale }, r.displayMetrics)
            }
        }
        if ("-formulas-" in picture.name) formulaFonts()
        val sampleClient = picture.launch.client()
        val materials = if (picture.name.startsWith("moss-materials-")) kotlinx.coroutines.runBlocking {
            sampleClient.settingsList(null).flatMap { it.entries }.first { it.id == "bot:alpha.material" }.choices.orEmpty()
        } else null
        if (picture.name == "moss-61-settings-version") {
            // The stamp an app's own build carries (its manifest); this test's host app has none.
            org.robolectric.Shadows.shadowOf(compose.activity.packageManager).getInternalMutablePackageInfo(compose.activity.packageName).apply {
                versionName = "0.124.0"; longVersionCode = 512_694
                applicationInfo!!.metaData = android.os.Bundle().apply { putString("moss.built", "at 1797987249"); putString("moss.commit", "commit 83e38dfb") }
            }
        }
        val reader = if (picture.name.endsWith("-reply-read-after")) throwingReader(ticket) else ordinaryReader
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides compose.activity, LocalDictationEar provides { ScriptedEar() }, LocalReplyReader provides reader) {
                Themed(dark, picture.fontScale) {
                    if (picture.name.contains("-daybreak-") && picture.launch.scenario == Scenario.multiHost) {
                        val gone = picture.name.endsWith("-unpaired")
                        val phase = if (gone) Daybreak.Unavailable else Daybreak.entries.first { it.name.lowercase() == picture.name.substringAfter("-daybreak-") }
                        val app = if (picture.code) PhoneApp.code else PhoneApp.moss
                        val destination = Destination(app, sampleClient, PairedComputer("Studio", "Phone"), picture.launch.launch.sample) {}
                        MossTheme(dark) {
                            CompositionLocalProvider(LocalStill provides true, LocalDestination provides destination) {
                                Connecting(preview = phase, previewGone = gone)
                            }
                        }
                        return@Themed
                    }
                    if ("-daybreak-connect-" in picture.name) {
                        val app = if (picture.code) PhoneApp.code else PhoneApp.moss
                        MossTheme(dark) {
                            CompositionLocalProvider(LocalStill provides true, LocalStartHeld provides picture.name.substringAfterLast('-').toFloat()) {
                                StartCover(app) {
                                    var linked by remember { mutableStateOf(false) }
                                    LaunchedEffect(Unit) { delay(100); linked = true }
                                    StartLink("studio", linked)
                                    if (!linked) Connecting(preview = Daybreak.Reaching)
                                    else if (picture.code) MossCodeApp(sampleClient, picture.launch.launch, dark) else MossApp(sampleClient, picture.launch.launch, dark)
                                }
                            }
                        }
                        return@Themed
                    }
                    if (picture.name.startsWith("moss-reply-") && picture.name.substringAfterLast('-') in replyPrograms) {
                        MossTheme(dark) { CompositionLocalProvider(LocalStill provides true) { ReplyGallery(picture.name) } }
                        return@Themed
                    }
                    if (materials != null) {
                        val mood = BotMood.valueOf(picture.name.removePrefix("moss-materials-").substringBefore("-"))
                        MossTheme(dark) {
                            CompositionLocalProvider(LocalStill provides true, LocalFaceSampleSteps provides 82) {
                                MaterialSheet(materials, mood, picture.name.substringAfterLast("-"))
                            }
                        }
                        return@Themed
                    }
                    if (picture.name == "moss-64-eight-moods") {
                        MossTheme(dark) {
                            CompositionLocalProvider(LocalStill provides true) {
                                Column(Modifier.fillMaxSize().background(MossTheme.colors.background),
                                    verticalArrangement = Arrangement.SpaceEvenly) {
                                    BotMood.entries.forEach { mood ->
                                        Row(Modifier.padding(horizontal = 32.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                                            BotFace("Renamed", BotFaceSpec(seed = 3141592653L), mood, 62.dp)
                                            BotFace("Gold", BotFaceSpec(shape = "ball", color = "gold", material = "glow"), mood, 62.dp)
                                            BotFace("Sky", BotFaceSpec(shape = "drop", color = "sky", material = "glow"), mood, 62.dp)
                                            Text(mood.name, Modifier.padding(start = 24.dp), color = MossTheme.colors.text)
                                        }
                                    }
                                }
                            }
                        }
                        return@Themed
                    }
                    val client = remember {
                        sampleClient.also { fake ->
                            if (picture.name.startsWith("moss-provider-words")) {
                                val long = picture.name.endsWith("-long")
                                val text = if (long) "Your account with Anthropic has no credit left or has reached its spending limit. Add credit there, or choose another model. Anthropic said: Your organization has reached its monthly spending limit for this workspace. The account owner can review the billing settings, increase the budget or add credit before the next billing period begins. No funds were taken for this last call."
                                    else "MOSS couldn't send this chat in a format the provider accepts. Nothing was lost. Shortening the chat summarizes earlier messages so you can continue."
                                val now = com.waifucave.moss.phone.client.SampleData.now
                                fake.setConversation("s_alpha", listOf(
                                    ChatMessage("s_alpha#1", MessageRole.user, "Check the receipts for April.", now - 90000),
                                    ChatMessage("s_alpha#2", MessageRole.bot, "I found six receipts in the April folder.", now - 80000),
                                    ChatMessage("s_alpha#3", MessageRole.user, "Which ones are still missing?", now - 20000),
                                    ChatMessage("s_alpha#4", MessageRole.note, text, now - 10000, shortenChat = !long, turnError = true,
                                        failureDetails = if (long) null else "messages.84.content.0.tool_result: all content must be type `text` if `is_error` is true.")))
                            }
                            if (listOf("chat-", "kind-", "place-", "library").any { picture.name.startsWith("moss-$it") }) chatPicture(picture.name, fake)
                            if (picture.name.startsWith("moss-ink-")) fake.setFace("juniper", BotFaceSpec(shape = "tile", color = "ink", eyes = "round"))
                            if (picture.name == "moss-ink-chat") {
                                val now = com.waifucave.moss.phone.client.SampleData.now
                                fake.setConversation("s_juniper", listOf(
                                    ChatMessage("s_juniper#1", MessageRole.user, "Help me plan a morning walk before work.", now - 90000),
                                    ChatMessage("s_juniper#2", MessageRole.bot, "I can fit a loop along the river into your morning.", now - 60000)))
                            }
                            if (picture.name.startsWith("moss-basic-") && picture.name.substringAfterLast('-') in basicSamples.keys + chatPages.keys + photoRowPages.keys + "top")
                                fake.apply { keepsThreads = "report" in picture.name }.setConversation("s_alpha", basicMessages(picture.name.substringAfterLast('-').let { if (it == "top") "forms" else it }))
                            if ("-reply-read-" in picture.name) fake.setConversation(if (picture.code) "c2" else "s_alpha", ticketPage(picture.code))
                            if ("-formulas-" in picture.name) formulaPages.getValue(picture.name.substringAfterLast('-')).let { page ->
                                if (picture.code) fake.setConversation("c2", page.map { it.copy(id = it.id.replace("s_alpha", "c2"), role = if (it.role == MessageRole.bot) MessageRole.agent else it.role) })
                                else fake.setConversation("s_alpha", page)
                            }
                            if (picture.name.startsWith("moss-tables-")) fake.setConversation("s_alpha", tablePages.getValue(picture.name.substringAfterLast('-')))
                            if (picture.name.startsWith("code-widgets-")) {
                                val page = picture.name.substringAfterLast('-')
                                val (question, program) = codeReplyPages.getValue(page)
                                val files = if (page == "gallery") basicMessages("photos").last().files.map { it.copy(name = "Icon " + it.n) } else emptyList()
                                val now = com.waifucave.moss.phone.client.SampleData.now
                                fake.setConversation("c2", listOf(
                                    ChatMessage("c2#1", MessageRole.user, question, now - 90000),
                                    ChatMessage("c2#2", MessageRole.agent, "```openui-lang\n$program\n```", now - 60000, files = files)))
                            }
                            if ("-catalogue-" in picture.name) {
                                val page = picture.name.substringAfterLast('-')
                                val question = when (page) {
                                    "report" -> "Can you put together a weekend by the coast?"
                                    "charts" -> "How does the weather look this weekend?"
                                    "choices" -> "What can I change about the booking?"
                                    else -> "What details do you need for the hotel?"
                                }
                                val session = if (picture.code) "c2" else "s_alpha"
                                val now = com.waifucave.moss.phone.client.SampleData.now
                                fake.setConversation(session, listOf(
                                    ChatMessage("$session#1", MessageRole.user, question, now - 90000),
                                    ChatMessage("$session#2", if (picture.code) MessageRole.agent else MessageRole.bot,
                                        "```openui-lang\n${replyPrograms.getValue(page)}\n```", now - 60000)))
                            }
                            if (picture.name.startsWith("moss-77-private-entry")) {
                                fake.setConversation("s_alpha", listOf(ChatMessage("previous", MessageRole.note, "WEATHER_KEY", 900, savedSecret = "WEATHER_KEY"), ChatMessage("sample", MessageRole.user, "Connect the sample calendar", 1000)))
                                fake.showPrompts(listOf(SecretPrompt("sample-request", "alpha", "CALENDAR_KEY", "Alpha needs your calendar key to read upcoming events for the morning brief.", false)))
                            }
                            if (picture.name == "moss-68-quoted") {
                                fake.setConversation("s_alpha", listOf(
                                    ChatMessage("s_alpha#1", MessageRole.bot, "Should I send the report now?", 1000),
                                    ChatMessage("s_alpha#2", MessageRole.user, "> Should I send the report now?\n\nYes, please.", 2000)))
                            }
                            if (picture.name == "code-54-reply-files" || picture.name == "moss-75-files") {
                                val bitmap = android.graphics.Bitmap.createBitmap(640, 320, android.graphics.Bitmap.Config.ARGB_8888)
                                val canvas = android.graphics.Canvas(bitmap)
                                canvas.drawColor(0xfff1e7d4.toInt())
                                val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
                                for ((index, height) in listOf(50, 80, 145, 110, 190, 245).withIndex()) {
                                    paint.color = if (index == 5) 0xffb65232.toInt() else 0xff405d50.toInt()
                                    val x = index * 94f + 48f
                                    canvas.drawRoundRect(x, 280f - height, x + 70f, 280f, 8f, 8f, paint)
                                }
                                val bytes = java.io.ByteArrayOutputStream()
                                bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, bytes)
                                val preview = android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP)
                                val session = if (picture.code) "c1" else "s_alpha"
                                fake.setConversation(session, listOf(ChatMessage("$session#14", if (picture.code) MessageRole.agent else MessageRole.bot, "Here are the weekly totals.", com.waifucave.moss.phone.client.SampleData.now,
                                    files = listOf(ChatReplyFile(1, "Weekly totals.jpg", true, "ok", preview = preview),
                                        ChatReplyFile(2, "Weekly report.pdf", false, "ok", 42000L)))))
                            }
                            if (picture.name == "code-67-tool-sets" || picture.name == "code-steps-largest") {
                                val sample = listOf("attach_environment", "Read", "Edit", "Browser", "WebSearch", "Agent", "TaskList")
                                fake.setConversation("c1", sample.flatMapIndexed { i, name ->
                                    val id = "tool-$i"
                                    val seq = i * 2 + 1
                                    listOf(
                                        ChatMessage("c1#$seq", MessageRole.note, "", 1000L + seq,
                                            action = ToolAction(id, null, name, null)),
                                        ChatMessage("c1#${seq + 1}", MessageRole.note, "", 1001L + seq,
                                            action = ToolAction(id, null, null, false)),
                                    )
                                })
                            }
                            if ("-script-" in picture.name) {
                                fun call(seq: Int, id: String, name: String?, parent: String? = null) =
                                    ChatMessage("c1#$seq", MessageRole.note, "", 1000L + seq,
                                        action = ToolAction(id, parent, name, if (name == null) false else null))
                                fake.setConversation("c1", listOf(call(1, "outer", "Script"), call(2, "one", "Read file", "outer"),
                                    call(3, "one", null), call(4, "two", "List files", "outer"), call(5, "two", null), call(6, "outer", null)))
                            }
                        }
                    }
                    if (picture.code) MossCodeApp(client, picture.launch.launch, dark) else MossApp(client, picture.launch.launch, dark)
                    if (keys) DrawnKeyboard(dark)
                }
            }
        }
        compose.waitForIdle()
        if (picture.name.startsWith("moss-provider-words")) {
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("turn-error").fetchSemanticsNodes().isNotEmpty() }
            check(compose.onAllNodesWithTag("turn-error").fetchSemanticsNodes().size == 1)
            check(compose.onAllNodesWithText("tool_result", substring = true).fetchSemanticsNodes().isEmpty())
            check(compose.onAllNodesWithTag("shorten-chat").fetchSemanticsNodes().size == if (picture.name.endsWith("-long")) 0 else 1)
            check(compose.onAllNodesWithTag("retry-turn").fetchSemanticsNodes().isEmpty())
            check(compose.onAllNodesWithText("Try again").fetchSemanticsNodes().isEmpty())
        }
        if (picture.name in setOf("moss-72-jump-thinking", "moss-73-jump-answer")) {
            compose.runOnIdle { sampleClient.startTurn("s_alpha") }
            compose.waitForIdle()
            if (picture.name == "moss-73-jump-answer") compose.runOnIdle { sampleClient.finishTurn("s_alpha") }
            compose.waitForIdle()
        }
        if (picture.name == "code-67-tool-sets" || picture.name == "code-steps-largest") {
            val group = "step-run-c1#1"
            compose.waitUntil(10_000) { compose.onAllNodesWithTag(group).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag(group).performClick()
        }
        picture.waitFor?.let { text -> compose.waitUntil(10_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() } }
        picture.press?.let {
            when (it) {
                "work-output" -> {
                    compose.onNodeWithText("View live output").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("12 passed · 0 failed", substring = true).fetchSemanticsNodes().isNotEmpty() }
                }
                "work-tasks", "work-overview" -> {
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.onNodeWithText(if (it == "work-tasks") "Background tasks" else "Overview").performClick()
                    val ready = if (it == "work-tasks") "Clear finished" else "Reorder"
                    compose.waitUntil(10_000) { compose.onAllNodesWithText(ready).fetchSemanticsNodes().isNotEmpty() }
                }
                "finish-project" -> {
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.onNodeWithText("Organize").performClick()
                    compose.onNodeWithText("Finish project").performClick()
                }
                "set-up" -> {
                    // (A card takes no press in its first moment, by the clock its model reads.)
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Set up").fetchSemanticsNodes().isNotEmpty() }
                    val shown = System.nanoTime()
                    compose.mainClock.advanceTimeBy(2_000)
                    compose.waitUntil(10_000) { (System.nanoTime() - shown) / 1_000_000 >= 2 * com.waifucave.moss.phone.vm.ARM_MS }
                    compose.onNodeWithText("Set up").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Before it works").fetchSemanticsNodes().isNotEmpty() }
                }
                "tab-More" -> compose.onNodeWithTag(it).performClick()
                "library" -> {
                    compose.onNodeWithTag("tab-Library").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Trip plan", substring = true).fetchSemanticsNodes().isNotEmpty() }
                }
                "swiped" -> {
                    compose.onNodeWithTag("tab-Library").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithTag("library-small", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
                    compose.onAllNodesWithTag("library-small", useUnmergedTree = true)[0].performClick()
                    compose.waitUntil(10_000) { compose.waitForIdle(); compose.onAllNodesWithTag("zoom-close").fetchSemanticsNodes().isNotEmpty() }
                    // (The neighbours are laid out too: the one in the middle counts.)
                    fun waits() = compose.onAllNodesWithTag("film-start").fetchSemanticsNodes().any { it.boundsInRoot.center.x in 100f..(compose.activity.window.decorView.width - 100f) }
                    repeat(8) { if (!waits()) { compose.onNodeWithTag("zoom").performTouchInput { swipeLeft() }; compose.waitForIdle() } }
                    check(waits())
                }
                "side-chats" -> {
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.onNodeWithText("Side chats").performClick()
                }
                "show-changes", "show-files", "show-patch" -> {
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.onNodeWithText(if (it == "show-files") "Files" else "Changes").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("notes.md").fetchSemanticsNodes().isNotEmpty() }
                    if (it == "show-patch") compose.onNodeWithText("notes.md").performClick()
                }
                "move", "move-ready", "move-session", "move-off" -> {
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.onNodeWithText("Organize").performClick()
                    compose.onNodeWithText("Move").performClick()
                    val first = if (it == "move-off") hasText("Go on with a copy") else hasTestTag("move-to-Laptop")
                    compose.waitUntil(10_000) { compose.onAllNodes(first).fetchSemanticsNodes().isNotEmpty() }
                    if (it == "move-ready" || it == "move-session") {
                        compose.onNodeWithTag("move-to-Laptop").performClick()
                        if (it == "move-session") compose.onNodeWithText("Continue without asking").performClick()
                        compose.waitUntil(10_000) { compose.onAllNodesWithText("Cancel").fetchSemanticsNodes().isNotEmpty() }
                    }
                }
                "branch-held" -> {
                    compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("branch-answer")).fetchSemanticsNodes().isNotEmpty() }
                    compose.onNodeWithTag("transcript-c2#10", useUnmergedTree = true).performTouchInput { longClick() }
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Go on from here in a new session").fetchSemanticsNodes().isNotEmpty() }
                }
                "branch-menu", "branch-where", "branch-made", "branch-refused" -> {
                    compose.waitForIdle()
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.onNodeWithText("Organize").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Branch off").fetchSemanticsNodes().isNotEmpty() }
                    if (it != "branch-menu") {
                        compose.onNodeWithText("Branch off").performClick()
                        val next = if (it == "branch-refused") hasTestTag("branch-refused") else hasTestTag("branch-worktree")
                        compose.waitUntil(10_000) { compose.onAllNodes(next).fetchSemanticsNodes().isNotEmpty() }
                    }
                    if (it == "branch-made") {
                        compose.onNodeWithTag("branch-worktree").performClick()
                        compose.waitUntil(10_000) { compose.onAllNodesWithText("(branch)", substring = true).fetchSemanticsNodes().isNotEmpty() }
                        // In the list it stands under the session it goes on from.
                        compose.onNodeWithContentDescription("Open the side panel").performClick()
                    }
                }
                "side-ask-first" -> {
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Side chats").fetchSemanticsNodes().isNotEmpty() }
                    compose.onNodeWithText("Side chats").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("side-ask-field")).fetchSemanticsNodes().isNotEmpty() }
                }
                "side-ask-about", "side-ask-begun" -> {
                    compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("branch-answer")).fetchSemanticsNodes().isNotEmpty() }
                    compose.onNodeWithTag("transcript-c2#10", useUnmergedTree = true).performTouchInput { longClick() }
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Ask about this in a side chat").fetchSemanticsNodes().isNotEmpty() }
                    compose.onNodeWithText("Ask about this in a side chat").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("side-ask-field")).fetchSemanticsNodes().isNotEmpty() }
                    compose.onNodeWithTag("side-ask-field").performTextInput("Why that one first?")
                    if (it == "side-ask-begun") {
                        compose.onNodeWithTag("side-ask-send").performClick()
                        compose.waitUntil(10_000) { compose.onAllNodes(hasContentDescription("Why that one first?", substring = true)).fetchSemanticsNodes().isNotEmpty() }
                    }
                }
                "session-menu" -> {
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Organize").fetchSemanticsNodes().isNotEmpty() }
                }
                "nest-menu", "nest-under" -> {
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.onNodeWithText("Organize").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Move to top level").fetchSemanticsNodes().isNotEmpty() }
                    if (it == "nest-under") {
                        compose.onNodeWithText("Nest under").performClick()
                        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("nest-under-c1")).fetchSemanticsNodes().isNotEmpty() }
                    }
                }
                "folders" -> {
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.onNode(hasText("Folders") and hasClickAction()).performClick()
                    compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("folder-add")).fetchSemanticsNodes().isNotEmpty() }
                    compose.onAllNodes(hasTestTag("folder-add"))[1].performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Remove").fetchSemanticsNodes().isNotEmpty() }
                }
                "show-options" -> {
                    compose.onNodeWithContentDescription("Session actions").performClick()
                    compose.onNodeWithText("Options").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithText("Keep awake").fetchSemanticsNodes().isNotEmpty() }
                    if (picture.fontScale > 1f) compose.onNodeWithTag("open-connector-page").performScrollTo()
                    val connector = compose.onNodeWithText("Walks", useUnmergedTree = true).getUnclippedBoundsInRoot()
                    val page = compose.onNodeWithText("Weekly distance", useUnmergedTree = true).getUnclippedBoundsInRoot()
                    check(page.left == connector.left) { "Connector and page names must line up" }
                }
                "shard-places" -> {
                    compose.onNodeWithTag("settings-shard").performClick()
                    compose.onNodeWithTag("shard-shape-egg").performClick()
                    compose.onNodeWithTag("shard-creator").performTouchInput { swipeUp() }
                }
                "table-end" -> repeat(4) { compose.onNodeWithTag("table", useUnmergedTree = true).performTouchInput { swipeLeft() }; compose.waitForIdle() }
                "formula-middle" -> compose.onAllNodesWithTag("reply-formula", useUnmergedTree = true).onFirst().let { formula ->
                    val more = formula.fetchSemanticsNode().config[SemanticsProperties.HorizontalScrollAxisRange].maxValue()
                    formula.performSemanticsAction(SemanticsActions.ScrollBy) { move -> move(more / 2, 0f) }
                }
                "swipe-message" -> compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?").performTouchInput { swipeLeft() }
                "hold-message" -> compose.onNodeWithContentDescription("You: Can you ship the docs fix tonight?").performTouchInput { longClick() }
                "bot-top-face" -> compose.onNodeWithTag(it, useUnmergedTree = true).performClick()
                "reply-line" -> compose.onAllNodesWithTag("reply-line").onLast().performClick()
                "hold-ember", "hold-ember-more", "react-ember" -> {
                    compose.onNode(hasContentDescription("Ember: It's in your calendar.", substring = true) and hasAnyAncestor(hasTestTag("transcript-ember-8"))).performTouchInput { longClick() }
                    compose.waitForIdle()
                    if (it != "hold-ember") compose.onNodeWithContentDescription("Another reaction").performClick()
                    if (it == "react-ember") { compose.waitForIdle(); compose.onNodeWithContentDescription("React with \uD83C\uDF89").performClick() }
                }
                "hold-report" -> compose.onAllNodes(hasText("the guestbook", substring = true), useUnmergedTree = true)[0].performTouchInput { longClick() }
                "hold-option" -> {
                    compose.mainClock.autoAdvance = false
                    compose.onNodeWithText("Start with the default model").performTouchInput { down(center) }
                    compose.mainClock.advanceTimeBy(300)
                }
                "press-name" -> compose.onNodeWithTag("bot-top-title").performClick()
                "notice-nw2", "notice-nw3" -> compose.onNodeWithTag(it).performClick()
                "hold-link" -> {
                    compose.waitUntil(10_000) { compose.onAllNodesWithTag("transcript-s2").fetchSemanticsNodes().isNotEmpty() }
                    // The first line of its first bubble, on the link's words.
                    compose.onNodeWithTag("transcript-s2").performTouchInput { longClick(androidx.compose.ui.geometry.Offset(70.dp.toPx(), 34.dp.toPx())) }
                }
                "hold-face" -> compose.onNodeWithTag("bot-top-face", useUnmergedTree = true).performTouchInput { longClick() }
                "About MOSS", "New project", "Session actions", "Session list actions", "Open the side panel", "Files", "Routines", "Canvas", "Environments", "Chat", "Model, Kimi K3 Medium", "Approval level", "Agent, Claude Code", "Picture: Harbour.jpg" -> {
                    // The page is there once the environment has answered, which idle doesn't wait for.
                    compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription(it).fetchSemanticsNodes().isNotEmpty() }
                    compose.onNodeWithContentDescription(it).performClick()
                }
                else -> compose.onNodeWithText(it).performClick()
            }
            compose.waitForIdle()
        }
        if (picture.name == "moss-new-bot-task") compose.onNodeWithTag("new-bot-task").performTextInput("Plan our meals for the week and write the shopping list. We don't eat fish.")
        if (picture.name == "moss-bot-instructions") { compose.onNodeWithText("Instructions").performClick(); compose.waitForIdle() }
        if (picture.name.startsWith("moss-bot-conversation")) { compose.onNodeWithText("Conversation").performClick(); compose.waitForIdle() }
        if (picture.name.startsWith("moss-bot-conversation-help")) { compose.onNodeWithContentDescription("About Local network").performScrollTo().performClick(); compose.waitForIdle() }
        if (picture.name == "moss-bot-memory") { compose.onNodeWithText("Memory").performScrollTo().performClick(); compose.waitForIdle(); compose.onAllNodesWithTag("memory-file")[0].performClick(); compose.waitForIdle() }
        // (Tansy's card is far down: at the largest letters the list hasn't made it yet.)
        // (And a card at the foot has its plus under the tab bar, which would take a finger's press: it is pressed by its own action.)
        val making = picture.name == "moss-65-routine-new" || picture.name.startsWith("moss-routine-starts-")
        if (making || picture.name.startsWith("moss-65-routine-trigger")) { compose.waitUntil(10_000) { compose.onAllNodesWithTag("routines").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("routines").performScrollToNode(hasTestTag("routines-of-" + if (making) "alpha" else picture.launch.launch.openID)); compose.waitForIdle() }
        if (picture.name == "moss-routine-starts-older") sampleClient.knowsStarts(false)
        picture.path.forEach { tag ->
            if (tag == "hold-place") compose.onNodeWithTag("place-Library").performTouchInput { longClick() }
            else {
                compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
                // (What isn't in anything that scrolls is where it is.)
                if (picture.press != "tab-More") compose.onNodeWithTag(tag).performScrollTo()
                // The last row can be behind the floating search field at either text size.
                if (tag == "settings-tab-levels") {
                    compose.onRoot().performTouchInput { swipeUp(startY = bottom * 0.75f, endY = bottom * 0.35f) }
                    compose.waitForIdle()
                }
                // (Nor does a press there reach the last tab.)
                if (making || tag == "settings-tab-coding") compose.onNodeWithTag(tag).performSemanticsAction(SemanticsActions.OnClick)
                else if (!picture.show || tag != picture.path.last()) compose.onNodeWithTag(tag).performClick()
            }
            compose.waitForIdle()
        }
        if (picture.name.startsWith("code-host-coding-levels")) {
            compose.onNodeWithText("New coding sessions start at").assertIsDisplayed()
        }
        if (picture.name.startsWith("moss-host-bot-levels")) {
            compose.onNodeWithContentDescription("Approval level: Fully automatic").assertIsDisplayed().performClick()
            compose.waitForIdle()
            for (choice in listOf("Ask if risky", "Fully automatic")) {
                compose.onNode(hasText(choice) and hasAnyAncestor(isPopup())).assertIsDisplayed()
            }
        }
        if (picture.name.startsWith("moss-65-routine-trigger")) {
            val typed = when { "-asks" in picture.name -> "words" to "parcel"; "-refused" in picture.name -> "in" to "Anna"; else -> null }
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("routine-name").fetchSemanticsNodes().isNotEmpty() }
            if (typed != null) {
                if ("-asks" in picture.name) sampleClient.checksHeld = kotlinx.coroutines.CompletableDeferred()
                compose.onNodeWithTag("routine-field-" + typed.first).performScrollTo().performTextReplacement(typed.second)
                compose.onNodeWithText("Save").performClick()
                compose.waitUntil(10_000) { compose.onAllNodesWithTag("routine-why").fetchSemanticsNodes().isNotEmpty() }
            }
            // An empty field shows its example once one is about to write in it.
            if ("-example" in picture.name) compose.onNodeWithTag("routine-field-every").performScrollTo().performClick()
            if (picture.name.endsWith("-ja")) compose.runOnIdle { com.waifucave.moss.phone.ui.PhoneWords.choose("ja") }
            compose.waitForIdle()
        }
        if (picture.name == "moss-65-routine-new") compose.waitUntil(10_000) { compose.onAllNodesWithTag("routine-start").fetchSemanticsNodes().isNotEmpty() }
        if (picture.name == "moss-routine-starts-older") compose.waitUntil(10_000) { compose.onAllNodesWithTag("routine-time").fetchSemanticsNodes().isNotEmpty() }
        else if (picture.name.startsWith("moss-routine-starts-")) {
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("routine-start").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("routine-name").performScrollTo().performTextInput("Morning mail")
            compose.onNodeWithTag("routine-instructions").performScrollTo().performTextInput("Tell me what it is about.")
            compose.onNodeWithTag("routine-start").performScrollTo().performClick()
            compose.waitForIdle()
            val state = picture.name.removePrefix("moss-routine-starts-")
            when (state.substringBefore('-')) {
                "menu" -> null
                "page" -> "When a web page changes"
                "address" -> "Web address"
                "unconnected", "connect" -> "When a mail comes in Gmail"
                "calendar" -> "Before an appointment in Calendar"
                else -> "When a Slack message comes"
            }?.let { compose.onNodeWithText(it).performClick(); compose.waitForIdle() }
            fun type(field: String, words: String) = compose.onNodeWithTag("routine-field-$field").performScrollTo().performTextInput(words)
            when (state.substringBefore('-')) {
                "page" -> { type("url", "https://example.com/tickets"); compose.onNodeWithTag("routine-field-browser").performScrollTo().performClick() }
                "slack" -> type("in", "Anna Example")
                "asks", "refused" -> {
                    if (state == "asks") sampleClient.checksHeld = kotlinx.coroutines.CompletableDeferred()
                    type("in", "Anna")
                    compose.onNodeWithText("Create").performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithTag("routine-why").fetchSemanticsNodes().isNotEmpty() }
                }
                "connect" -> {
                    compose.onNodeWithTag("routine-connect").performScrollTo().performClick()
                    compose.waitUntil(10_000) { compose.onAllNodesWithTag("settings-plugin-switch").fetchSemanticsNodes().isNotEmpty() }
                }
            }
            if (picture.name.endsWith("-ja")) compose.runOnIdle { com.waifucave.moss.phone.ui.PhoneWords.choose("ja") }
            compose.waitForIdle()
        }
        if (picture.name == "code-routines-largest") {
            compose.onNode(hasText("Routines") and hasAnyAncestor(isPopup())).performScrollTo().performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("New routine").fetchSemanticsNodes().isNotEmpty() }
        }
        if (picture.name == "code-library-largest") {
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("library-filter").fetchSemanticsNodes().isNotEmpty() }
        }
        // The list is read off the page's own thread, which idle doesn't wait for.
        if (picture.name.startsWith("moss-licences")) {
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("licence-row").fetchSemanticsNodes().isNotEmpty() }
            if ("-text" in picture.name) compose.onAllNodesWithTag("licence-row")[0].performClick()
            if (picture.name.endsWith("-ja")) compose.runOnIdle { com.waifucave.moss.phone.ui.PhoneWords.choose("ja") }
            compose.waitForIdle()
        }
        if (picture.name.startsWith("code-own-") && picture.name.endsWith("-ja") || picture.name in setOf("code-closing-card-ja", "moss-77-private-entry-ja", "moss-host-opensky-ja", "moss-60-card-macos-ja", "moss-bot-conversation-ja", "moss-bot-conversation-help-ja", "moss-picture-card-ja") || picture.name.startsWith("moss-warnings-ja")) { compose.runOnIdle { com.waifucave.moss.phone.ui.PhoneWords.choose("ja") }; compose.waitForIdle() }
        // The small pictures are read off the page's own thread, which idle doesn't wait for: five of them stand on the first screen.
        if (picture.name.startsWith("moss-library") && "swiped" !in picture.name) compose.waitUntil(10_000) { compose.onAllNodesWithTag("library-small", useUnmergedTree = true).fetchSemanticsNodes().size >= if (picture.name == "moss-library") 5 else 2 }
        if (picture.name == "moss-place-screen-tab") compose.waitUntil(10_000) { compose.onAllNodesWithText("Take over").fetchSemanticsNodes().isNotEmpty() }
        if (picture.name in setOf("moss-search-typed", "moss-search-keyboard", "moss-search-chats-typed")) { compose.onNodeWithTag("panel-search").performTextInput("the"); compose.waitForIdle() }
        if (picture.name == "moss-search-keyboard") {
            // No keyboard is there to be drawn: its room is told to the window, and a plain one stands in it.
            compose.runOnUiThread {
                val room = (KEYBOARD.value * compose.activity.resources.displayMetrics.density).toInt()
                val ime = androidx.core.view.WindowInsetsCompat.Type.ime()
                // Told to the app's own view: the window's frame keeps such words to itself.
                val page = compose.activity.findViewById<android.view.ViewGroup>(android.R.id.content).getChildAt(0)
                androidx.core.view.ViewCompat.dispatchApplyWindowInsets(page, androidx.core.view.WindowInsetsCompat.Builder()
                    .setInsets(ime, androidx.core.graphics.Insets.of(0, 0, 0, room)).setVisible(ime, true).build())
                keys = true
            }
            compose.waitForIdle()
            val foot = compose.onNodeWithTag("panel-search").getUnclippedBoundsInRoot().bottom
            val above = compose.onRoot().getUnclippedBoundsInRoot().bottom - KEYBOARD
            org.junit.Assert.assertTrue("The search field ends at $foot, the keyboard begins at $above.", foot <= above)
        }
        picture.scroll?.let { tag -> compose.onNodeWithTag(tag).performTouchInput { swipeUp(startY = bottom * 0.8f, endY = bottom * 0.55f, durationMillis = 800) }; compose.waitForIdle() }
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitForIdle()
        if ("-reply-read-" in picture.name) {
            val beginning = if (picture.name.endsWith("-after")) "**The 9:40 train**" else "The 9:40 train leaves"
            compose.onNodeWithText(beginning, substring = true, useUnmergedTree = true).assertExists()
            compose.onNodeWithText("Yes, they’re side by side.", useUnmergedTree = true).assertExists()
        }
        captureScreenRoboImage("build/outputs/roborazzi/${picture.name}-${if (dark) "dark" else "light"}.png")
        if (picture.name == "code-send-before") {
            compose.onNodeWithContentDescription("Send").performClick()
            compose.waitUntil(10_000) { compose.onAllNodes(hasContentDescription("Please check the totals again.", substring = true)).fetchSemanticsNodes().isNotEmpty() }
            compose.waitForIdle()
            captureScreenRoboImage("build/outputs/roborazzi/code-send-after-${if (dark) "dark" else "light"}.png")
        }
        val lastFilter = when (picture.name) {
            "moss-routines-largest" -> "routines-Done"
            "moss-library-largest", "code-library-largest" -> "library-Other"
            else -> null
        }
        if (lastFilter != null) {
            val filter = compose.onNodeWithTag(lastFilter).assertIsDisplayed().getUnclippedBoundsInRoot()
            val page = compose.onNodeWithTag(lastFilter.substringBefore('-')).getUnclippedBoundsInRoot()
            check(filter.left >= page.left && filter.right <= page.right) {
                "$lastFilter is cut off at double size: $filter"
            }
        }
        if (picture.name in setOf("moss-kind-command-largest", "code-78-quiet-lines-largest", "code-steps-largest", "moss-settings-largest",
                "code-settings-largest", "moss-library-largest", "code-library-largest", "moss-routines-largest",
                "code-routines-largest", "moss-notifications-largest", "code-notices-largest")) {
            // Read the merged tree that supplies TalkBack. A test tag is never a spoken name.
            val actions = compose.onAllNodes(hasClickAction()).fetchSemanticsNodes()
            check(actions.isNotEmpty()) { "No controls on ${picture.name}" }
            for (action in actions) {
                val info = action.config
                val named = info.getOrNull(SemanticsProperties.ContentDescription).orEmpty().any { it.isNotBlank() } ||
                    info.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text.isNotBlank() }
                if (info.getOrNull(SemanticsProperties.Role) == Role.Button) {
                    check(named) { "Unnamed button on ${picture.name} at ${action.boundsInRoot}" }
                }
            }
        }
        if (picture.name == "code-steps-largest") {
            val hide = compose.onNodeWithTag("step-run-c1#1").assertIsDisplayed()
            val header = compose.onNodeWithTag("session-top", useUnmergedTree = true).getUnclippedBoundsInRoot()
            check(hide.getUnclippedBoundsInRoot().top >= header.bottom) { "Hide steps is behind the header" }
            hide.performClick()
            compose.onNodeWithTag("step-run-c1#1").assertIsDisplayed()
        }
        if (picture.name == "moss-chat-files") com.waifucave.moss.phone.vm.Fetches.shared.pose(emptyMap())
    }
}

/** What the pictures of a bot's chat in the approved design hold. */
private fun chatPicture(name: String, fake: FakeEngineClient) {
    val now = SampleData.now
    fun say(session: String, vararg all: Pair<MessageRole, String>) = fake.setConversation(session, all.mapIndexed { i, (who, words) ->
        ChatMessage("$session#${i + 1}", who, words, now - (all.size - i) * 60_000L) })
    val me = MessageRole.user; val bot = MessageRole.bot
    when {
        name.startsWith("moss-chat-top-") -> { fake.keepsThreads = true; fake.setFace("alpha", BotFaceSpec(shape = name.removePrefix("moss-chat-top-"), color = "coral", eyes = "round")) }
        listOf("ember", "thread", "held", "reactions").any { name.startsWith("moss-chat-$it") } -> {
            fake.setFace("ember", BotFaceSpec(shape = "tile", color = "violet", eyes = "round"))
            fake.keepsThreads = true
            fake.setConversation("s_ember", SampleData.threadConversation)
            if (name == "moss-chat-ember-card") fake.raise(SampleData.kindCards.getValue("mail").copy(bot = "ember", session = "s_ember"))
        }
        name == "moss-chat-things" -> fake.setConversation("s_alpha", listOf(
            ChatMessage("s_alpha#1", me, "How far are you with the site?", now - 90_000),
            ChatMessage("s_alpha#2", bot, "The settings page has its new form. The agent is on the tests now.\n\n```moss-bot\n{\"type\":\"session\",\"id\":\"c2\",\"title\":\"Settings page\"}\n```\n\nTwo pages to read on the way:\n\n" +
                "```moss-bot\n{\"type\":\"links\",\"items\":[{\"title\":\"Forms that forgive\",\"caption\":\"What to check, and when\",\"url\":\"https://example.org/forms\"},{\"title\":\"Names of things in a settings page, all of them\",\"url\":\"https://example.org/names\"}]}\n```", now - 60_000)))
        name == "moss-place-agents" -> fake.startAgents(SampleData.botAgents)
        name == "moss-chat-known-sites" || name == "moss-chat-link-held" -> fake.setConversation("s_wren", listOf(
            ChatMessage("s1", MessageRole.user, "Which commit had the broken links, and is there a video of the fix?", SampleData.now - 120_000),
            ChatMessage("s2", MessageRole.bot, "https://github.com/example/garden/commit/1a2b3c4d5e6f708192a3b4c5d6e7f80912345678 has them.\n\nThe fix is https://github.com/example/garden/pull/42, and the video is at https://youtu.be/dQw4w9WgXcQ. The rest is in [the notes](https://example.com/notes).", SampleData.now - 60_000)))
        name.startsWith("moss-library") -> {
            // Older files too, and small pictures of the pictures.
            val day = 86_400_000L
            fun item(n: Int, file: String, kind: String, of: String, days: Int, size: Long) = LibraryItem("x$n", file, kind, SampleData.now - days * day, size, "Studio", of = of)
            fake.libraryItems = (fake.libraryItems + listOf(item(1, "View from the porch.jpg", "picture", "Juniper", 0, 620_000), item(2, "Album page.png", "picture", "Tansy", 1, 540_000),
                item(3, "Receipts December.csv", "sheet", "Luna", 3, 48_000), item(4, "Dentist form.pdf", "document", "Ember", 4, 190_000), item(5, "Harbour house.jpg", "picture", "Juniper", 5, 240_000),
                item(6, "Shelf plan.png", "picture", "Fig", 8, 410_000), item(7, "Broken links.md", "document", "Wren", 12, 6_200))).sortedByDescending { it.at }
            fake.smallPictures += fake.libraryItems.filter { it.kind == "picture" }.withIndex().associate { (n, it) ->
                val b = android.graphics.Bitmap.createBitmap(240, 240, android.graphics.Bitmap.Config.ARGB_8888); val cv = android.graphics.Canvas(b); val p = android.graphics.Paint()
                fun shade(s: Float, v: Float) = android.graphics.Color.HSVToColor(floatArrayOf((n * 95f + 200f) % 360f, s, v))
                cv.drawColor(shade(0.3f, 1f)); p.color = android.graphics.Color.WHITE; cv.drawCircle(180f, 60f, 22f, p)
                p.color = shade(0.55f, 0.8f); cv.drawOval(-60f, 130f, 190f, 330f, p); p.color = shade(0.65f, 0.62f); cv.drawOval(80f, 160f, 330f, 360f, p)
                it.id.removePrefix("k.") to java.io.ByteArrayOutputStream().also { o -> b.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, o) }.toByteArray()
            }
        }
        name == "moss-chat-files" -> {
            KeptFileSamples.states.forEach { fake.keptStates[it.id] = it }
            fake.setConversation("s_alpha", KeptFileSamples.statesConversation)
            com.waifucave.moss.phone.vm.Fetches.shared.pose(KeptFileSamples.coming)
        }
        name.startsWith("moss-chat-question") -> {
            val asked = AskQuestion("ask_day", text = "Which day should I book the table for?", options = listOf(AskQuestion.Option("Friday"), AskQuestion.Option("Saturday"), AskQuestion.Option("Sunday, for lunch")))
            say("s_wren", me to "Book us a table by the water", bot to "The place on the quay has room this weekend.")
            fake.askQuestion("s_wren", asked)
            if (name.endsWith("answered")) kotlinx.coroutines.runBlocking { fake.answerQuestion("s_wren", asked, mapOf(asked.questions[0].text to "Saturday")) }
        }
        name.startsWith("moss-kind-") -> {
            if (name.endsWith("-black")) fake.setFace("alpha", BotFaceSpec(shape = "tile", color = "ink", eyes = "round"))
            say("s_alpha", me to "Clean up the site's folder", bot to "I found an old build from last year in it.")
            fake.raise(SampleData.kindCards.getValue(name.removePrefix("moss-kind-").removeSuffix("-black").removeSuffix("-details").removeSuffix("-largest")))
        }
    }
}

/** The phone in light or dark (so resources such as a mark's dark file follow), at a text scale. */
@Composable
internal fun Themed(dark: Boolean, fontScale: Float, content: @Composable () -> Unit) {
    val base = LocalContext.current
    val context = remember(dark) {
        val config = Configuration(base.resources.configuration)
        config.uiMode = (config.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
            (if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
        config.fontScale = fontScale
        base.createConfigurationContext(config)
    }
    val density = LocalDensity.current
    CompositionLocalProvider(
        LocalContext provides context,
        LocalConfiguration provides context.resources.configuration,
        LocalDensity provides Density(density.density, fontScale),
    ) { content() }
}

@Composable
private fun MaterialSheet(choices: List<SettingChoice>, mood: BotMood, sheet: String) {
    val bodies = when (sheet) {
        "a" -> listOf("tile" to "coral", "drop" to "gold")
        "ink" -> listOf("tile" to "coral", "dome" to "ink", "drop" to "sky")
        else -> listOf("dome" to "mint", "loaf" to "orchid")
    }
    val size = if (sheet == "ink") 78 else 120
    Column(Modifier.fillMaxSize().background(MossTheme.colors.background),
        horizontalAlignment = androidx.compose.ui.Alignment.CenterHorizontally, verticalArrangement = Arrangement.SpaceEvenly) {
        Text("Living bots · ${mood.name} · $size + 24", color = MossTheme.colors.text)
        choices.forEach { choice ->
            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(choice.title, Modifier.width(54.dp), color = MossTheme.colors.text)
                bodies.forEach { (shape, color) ->
                    val face = BotFaceSpec(shape, color, "round", "steady", material = choice.value.editableText)
                    BotFace(shape, face, mood, size.dp)
                    BotFace(shape, face, mood, 24.dp)
                }
            }
        }
    }
}

private val KEYBOARD = 300.dp
/** A plain keyboard, for a picture of what stands over it. */
@Composable
private fun DrawnKeyboard(dark: Boolean) = Box(Modifier.fillMaxSize()) {
    val key = if (dark) androidx.compose.ui.graphics.Color(0xFF3A3A3C) else androidx.compose.ui.graphics.Color.White
    androidx.compose.foundation.Canvas(Modifier.align(androidx.compose.ui.Alignment.BottomCenter).fillMaxWidth().height(KEYBOARD).background(if (dark) androidx.compose.ui.graphics.Color(0xFF1C1C1E) else androidx.compose.ui.graphics.Color(0xFFE3E4E8))) {
        for ((row, n) in listOf(10, 9, 7, 5).withIndex()) {
            val w = size.width / if (n == 5) 5 else 10; val h = 56.dp.toPx(); val from = (size.width - n * w) / 2
            for (i in 0 until n) drawRoundRect(key, androidx.compose.ui.geometry.Offset(from + i * w + 3.dp.toPx(), 16.dp.toPx() + row * h), androidx.compose.ui.geometry.Size(w - 6.dp.toPx(), h - 10.dp.toPx()), androidx.compose.ui.geometry.CornerRadius(6.dp.toPx()))
        }
    }
}
