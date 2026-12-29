package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.text.AnnotatedString
import com.waifucave.moss.phone.client.EngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.model.CodeTools
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.AppLaunch.Screen
import com.waifucave.moss.phone.ui.MossApp
import com.waifucave.moss.phone.ui.MossCodeApp
import com.waifucave.moss.phone.ui.PhoneWords
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.ParameterizedRobolectricTestRunner.Parameters
import org.robolectric.annotation.Config
import java.lang.reflect.InvocationHandler
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import kotlin.random.Random

/** One place a walk starts from. [lost]: the link goes away once the first screen is up, and every call after that fails. */
internal data class Start(val app: PhoneApp, val screen: Screen, val scenario: Scenario, val lost: Boolean = false) {
    override fun toString() = "${app.name}-${screen.name}-${scenario.name}" + if (lost) "-lost" else ""
}

internal class LinkLost : RuntimeException("The link is down")

/** [target] while the link is up; with [down] true, every call that goes to the environment throws, as the real client's do. */
private fun <T : Any> overLink(type: Class<T>, target: T, down: () -> Boolean): T {
    // What the real client answers by itself, with no environment.
    val local = setOf("events", "connectionState", "linkReach", "inFront", "networkChanged", "stopFollowing", "keepFollowing", "getCode", "pairedComputer", "hosts", "shows", "toString", "hashCode", "equals")
    val handler = InvocationHandler { _, method, args ->
        // (Nor do its properties: they are what it already knows.)
        val property = method.name.startsWith("get") && method.parameterTypes.isEmpty()
        if (down() && method.name !in local && !property) throw LinkLost()
        try { method.invoke(target, *(args ?: emptyArray())) }
        catch (e: InvocationTargetException) { throw e.targetException }
    }
    @Suppress("UNCHECKED_CAST")
    return Proxy.newProxyInstance(type.classLoader, arrayOf(type), handler) as T
}

internal fun cut(target: EngineClient, down: () -> Boolean): EngineClient {
    val tools = overLink(CodeTools::class.java, target.code, down)
    val client = overLink(EngineClient::class.java, target, down)
    return object : EngineClient by client { override val code: CodeTools get() = tools }
}

private val WORDS = listOf("こんにちは、今日もよろしくお願いします。", "🎉🧑🏽‍🚀👨‍👩‍👧‍👦🇯🇵", "Pneumonoultramicroscopicsilicovolcanoconiosis".repeat(6), "",
    "  ", "a", "1234567890123456789012345", "-1", "line one\nline two\n\n", "/", "@", "https://example.com/a?b=c#d", "* [x](y) `z` | $ |", "0 9 * * 1-5", "../..")

/**
 * A walk through one app from one start: whatever stands in the topmost window is tapped, held, typed into, scrolled, dismissed or
 * gone back from, in an order a seed gives. It fails on anything that would end the app, with the last things done before it.
 */
internal abstract class Walk(private val start: Start) {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private var generation by mutableIntStateOf(0)
    private var down by mutableStateOf(false)
    private val long = System.getenv("MOSS_WALK") != null
    private val trail = ArrayDeque<String>()
    private val done = HashMap<String, Int>()

    /** A file opened from a test resumes off the main thread, where this JVM can't show the toast that no app opens it: not walked. */
    private val opensAFile = Regex("""(File|Picture|Video): |\.(pdf|md|zip|jpg|png|mp4|xlsx|txt)\b""")

    /**
     * This JVM never lays out the window of MOSS Code's question for a session's name, so the walk would wait on it for ever. It is
     * not walked; `RenameFromSessionTest` asks it on an emulator.
     */
    private val renamesASession = Regex("""^(tap|tap twice) (Rename|名前を変更)$|^own action (Rename|名前を変更) """)

    private var japanese: Set<String> = emptySet()
    private val untranslated = mutableSetOf<String>()

    /** On a Japanese phone, a line that stands there word for word as an English key of the app's own words was drawn without them. */
    private fun words() {
        // (The walk may pick English in Settings itself.)
        if (japanese.isEmpty() || PhoneWords.language != "ja") return
        nodes().forEach { n -> n.config.getOrNull(SemanticsProperties.Text)?.forEach { line ->
            if (line.text in japanese && untranslated.add(line.text)) println("WALK-ENGLISH $start: ${line.text}")
        } }
    }

    private fun settle() {
        compose.mainClock.advanceTimeBy(400)
        compose.waitForIdle()
    }

    /** The native fields for keys and passwords, which Compose's tree can't type into. */
    private fun privateFields(): List<android.widget.EditText> {
        val roots = if (android.os.Build.VERSION.SDK_INT >= 29) android.view.inspector.WindowInspector.getGlobalWindowViews() else listOf(compose.activity.window.decorView)
        fun find(v: android.view.View): List<android.widget.EditText> = when {
            v is android.widget.EditText -> listOf(v)
            v is android.view.ViewGroup -> (0 until v.childCount).flatMap { find(v.getChildAt(it)) }
            else -> emptyList()
        }
        return roots.lastOrNull()?.let(::find).orEmpty()
    }

    private fun said(line: String) { trail.addLast(line); if (trail.size > 40) trail.removeFirst() }

    private fun nodes(): List<SemanticsNode> {
        val all = compose.onAllNodes(SemanticsMatcher("any") { true }).fetchSemanticsNodes(atLeastOneRootRequired = false)
        // Only the window on top: a person can't reach behind a sheet or a dialog.
        val top = all.lastOrNull()?.root ?: return emptyList()
        return all.filter { it.root === top }
    }

    private fun name(n: SemanticsNode): String {
        val c = n.config
        return c.getOrNull(SemanticsProperties.TestTag)
            ?: c.getOrNull(SemanticsProperties.ContentDescription)?.joinToString()?.take(40)
            ?: c.getOrNull(SemanticsProperties.Text)?.joinToString { it.text }?.take(40)
            ?: c.getOrNull(SemanticsProperties.EditableText)?.text?.take(20)
            ?: n.children.mapNotNull { it.config.getOrNull(SemanticsProperties.Text)?.firstOrNull()?.text }.firstOrNull()?.take(40)
            ?: "node"
    }

    private class Move(val key: String, val act: () -> Unit)

    private fun moves(random: Random): List<Move> = compose.runOnUiThread { privateFields() }.map { field ->
        Move("type in a private field") { field.setText(WORDS[random.nextInt(WORDS.size)]) }
    } + nodes().flatMap { n ->
        val c = n.config
        if (c.getOrNull(SemanticsProperties.Disabled) != null) return@flatMap emptyList()
        val name = name(n)
        buildList {
            c.getOrNull(SemanticsActions.OnClick)?.action?.let { press ->
                add(Move("tap $name") { press() })
                // Twice before the screen could answer the first.
                add(Move("tap twice $name") { press(); press() })
            }
            c.getOrNull(SemanticsActions.OnLongClick)?.action?.let { hold -> add(Move("hold $name") { hold() }) }
            c.getOrNull(SemanticsActions.SetText)?.action?.let { write ->
                add(Move("type in $name") { write(AnnotatedString(WORDS[random.nextInt(WORDS.size)])) })
            }
            c.getOrNull(SemanticsActions.OnImeAction)?.action?.let { enter -> add(Move("enter in $name") { enter() }) }
            c.getOrNull(SemanticsActions.ScrollBy)?.action?.let { by ->
                add(Move("scroll $name") { by(0f, if (random.nextBoolean()) 900f else -900f) })
            }
            c.getOrNull(SemanticsActions.Dismiss)?.action?.let { away -> add(Move("dismiss $name") { away() }) }
            c.getOrNull(SemanticsActions.SetProgress)?.action?.let { to -> add(Move("slide $name") { to(random.nextFloat()) }) }
            c.getOrNull(SemanticsActions.CustomActions)?.forEach { own -> add(Move("own action ${own.label} on $name") { own.action() }) }
            c.getOrNull(SemanticsActions.Expand)?.action?.let { open -> add(Move("expand $name") { open() }) }
            c.getOrNull(SemanticsActions.Collapse)?.action?.let { shut -> add(Move("collapse $name") { shut() }) }
        }.filterNot { opensAFile.containsMatchIn(it.key) || start.app == PhoneApp.code && renamesASession.containsMatchIn(it.key) }
    }

    private fun content(fresh: () -> EngineClient) {
        val launch = FakeLaunch.of(start.screen, start.scenario).still().launch
        compose.setContent {
            key(generation) {
                val client = androidx.compose.runtime.remember { fresh() }
                if (start.app == PhoneApp.moss) MossApp(client, launch) else MossCodeApp(client, launch)
            }
        }
    }

    @Test fun nothingAPersonDoesThereEndsTheApp() {
        val random = Random(start.toString().hashCode())
        val steps = if (long) 500 else 40
        try {
            compose.mainClock.autoAdvance = false
            content { cut(FakeLaunch.of(start.screen, start.scenario).client()) { down } }
            repeat(4) { settle() }
            if (compose.activity.resources.configuration.locales[0].language == "ja") {
                val all = org.json.JSONObject(compose.activity.assets.open("locales/ja.json").bufferedReader().use { it.readText() })
                japanese = all.keys().asSequence().filter { all.getString(it) != it && ' ' in it }.toSet()
            }
            var stuck = 0
            for (step in 0 until steps) {
                if (start.lost && step == 3) { down = true; said("the link is lost") }
                // Now and then, and when there is nothing left to do, the app is opened anew.
                if (step > 0 && (step % 140 == 0 || stuck > 3)) { said("opened anew"); down = false; generation++; repeat(4) { settle() }; if (start.lost) { down = true }; stuck = 0 }
                val moves = moves(random)
                if (random.nextInt(12) == 0 || moves.isEmpty()) {
                    val back = compose.activity.onBackPressedDispatcher
                    if (compose.runOnUiThread { back.hasEnabledCallbacks() }) { said("back"); compose.runOnUiThread { back.onBackPressed() }; settle(); continue }
                    if (moves.isEmpty()) { stuck++; settle(); continue }
                }
                // What was done least often goes first.
                val fewest = moves.minOf { done[it.key] ?: 0 }
                val pick = if (random.nextInt(4) == 0) moves[random.nextInt(moves.size)] else moves.filter { (done[it.key] ?: 0) == fewest }.let { it[random.nextInt(it.size)] }
                done[pick.key] = (done[pick.key] ?: 0) + 1
                said(pick.key)
                compose.runOnUiThread { pick.act() }
                settle()
                words()
            }
        } catch (e: Throwable) {
            val last = trail.joinToString("\n  ")
            println("WALK-FOUND $start: ${e.javaClass.name}: ${e.message}\n  $last")
            e.printStackTrace(System.out)
            throw AssertionError("$start: ${e.javaClass.simpleName}: ${e.message}\n  $last", e)
        }
    }
}

private val MOSS_STARTS: List<Start> = listOf(
    Screen.home to Scenario.idle, Screen.home to Scenario.unpaired, Screen.home to Scenario.empty, Screen.home to Scenario.unreachable,
    Screen.home to Scenario.multiHost, Screen.home to Scenario.longNames, Screen.conversation to Scenario.idle, Screen.conversation to Scenario.midTurn,
    Screen.conversation to Scenario.delivery, Screen.conversation to Scenario.visualReply, Screen.conversation to Scenario.quietLines,
    Screen.conversation to Scenario.connectToken, Screen.conversation to Scenario.composerControls, Screen.conversation to Scenario.approvals,
    Screen.conversation to Scenario.warnings, Screen.conversation to Scenario.severalQuestions, Screen.conversation to Scenario.connectorPage,
    Screen.conversation to Scenario.keptFiles, Screen.cards to Scenario.idle, Screen.cards to Scenario.inventedCard, Screen.cards to Scenario.unlockScreen,
    Screen.cards to Scenario.pluginOk, Screen.cards to Scenario.appAccessAll, Screen.cards to Scenario.editBot, Screen.cards to Scenario.connectAll,
    Screen.settings to Scenario.idle, Screen.settings to Scenario.multiHost, Screen.settings to Scenario.olderSettings, Screen.settings to Scenario.claudeOnGoogle,
    Screen.newBot to Scenario.idle, Screen.browser to Scenario.browserTab, Screen.screenWatch to Scenario.screenShare, Screen.notices to Scenario.notices,
    Screen.pairScan to Scenario.idle, Screen.pairLink to Scenario.idle,
).map { Start(PhoneApp.moss, it.first, it.second) }

private val CODE_STARTS: List<Start> = listOf(
    Screen.home to Scenario.idle, Screen.home to Scenario.empty, Screen.home to Scenario.unreachable, Screen.home to Scenario.multiHost,
    Screen.home to Scenario.tabBar, Screen.home to Scenario.tabBarMany, Screen.home to Scenario.projects, Screen.home to Scenario.nested,
    Screen.home to Scenario.chatVersions, Screen.home to Scenario.branches, Screen.home to Scenario.heldCard, Screen.session to Scenario.idle,
    Screen.session to Scenario.work, Screen.session to Scenario.sideChats, Screen.session to Scenario.messageBox,
    Screen.session to Scenario.codePlan, Screen.session to Scenario.thinking, Screen.session to Scenario.composerControls,
    Screen.session to Scenario.codeWords, Screen.session to Scenario.visualReply, Screen.cards to Scenario.proposal,
    Screen.cards to Scenario.wantedBy, Screen.settings to Scenario.idle, Screen.newSession to Scenario.idle, Screen.search to Scenario.idle,
    Screen.barEdit to Scenario.tabBarMany, Screen.barIcons to Scenario.tabBar, Screen.screenWatch to Scenario.screenShare,
    Screen.browser to Scenario.browserTab, Screen.pairScan to Scenario.idle,
).map { Start(PhoneApp.code, it.first, it.second) }

/** A few of the starts walk on every run; all of them, much longer and also with a lost link, with `MOSS_WALK` set (the walk's workflow). */
private fun starts(): List<Array<Any>> {
    val all = MOSS_STARTS + CODE_STARTS
    val some = when (System.getenv("MOSS_WALK")) {
        "lost" -> all.map { it.copy(lost = true) }
        null ->  listOf(all.first { it.app == PhoneApp.moss && it.screen == Screen.settings }, all.first { it.app == PhoneApp.code && it.screen == Screen.session })
        else -> all
    }
    return some.map { arrayOf<Any>(it) }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
internal class WalkTest(start: Start) : Walk(start) {
    companion object {
        @JvmStatic @Parameters(name = "{0}") fun data() = starts()
    }
}

/** The oldest Android the apps support, on a small phone, in Japanese and dark. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@Config(sdk = [26], qualifiers = "ja-rJP-w320dp-h568dp-night-xhdpi")
internal class WalkOldestTest(start: Start) : Walk(start) {
    companion object {
        @JvmStatic @Parameters(name = "{0}") fun data() = starts()
    }
}
