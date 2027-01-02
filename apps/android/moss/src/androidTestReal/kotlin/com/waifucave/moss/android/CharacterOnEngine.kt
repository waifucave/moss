package com.waifucave.moss.android

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.util.Log
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.WindowRecomposerFactory
import androidx.compose.ui.platform.WindowRecomposerPolicy
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.waifucave.moss.phone.ui.ScrollSteps
import java.io.File
import org.junit.Assert.assertTrue

/** A bot that has the repository's figure, on the runner's engine and in the app's own screen: she stands at the top of its chat, a 2D one and a 3D one,
 *  drawn by the page the environment brings. */
class CharacterOnEngine(private val compose: ComposeTestRule) {
    private val ui = InstrumentationRegistry.getInstrumentation().uiAutomation
    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(command)).use { it.readBytes() }

    /** How many clearly different colours stand in the middle of `circle`, each in more than a few of its pixels. */
    private fun colours(screen: Bitmap, circle: Rect): Int {
        val seen = HashMap<Int, Int>(); val inset = circle.width / 5
        val soft = screen.copy(Bitmap.Config.ARGB_8888, false)
        for (y in (circle.top + inset).toInt() until (circle.bottom - inset).toInt()) for (x in (circle.left + inset).toInt() until (circle.right - inset).toInt()) {
            val p = soft.getPixel(x, y)
            seen.merge((Color.red(p) shr 5 shl 6) or (Color.green(p) shr 5 shl 3) or (Color.blue(p) shr 5), 1, Int::plus)
        }
        // (One pixel in seventy: 20 of the circle at the top on a screen of one pixel to a point, 8 of the one in the panel.)
        val few = seen.values.sum() / 70; val many = seen.count { it.value > few }
        Log.i("MossE2E", "$many colours in the circle")
        return many
    }

    private fun node(of: AccessibilityNodeInfo?, fits: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? =
        if (of == null || fits(of)) of else (0 until of.childCount).firstNotNullOfOrNull { node(of.getChild(it), fits) }
    /** Set where the frames are applied, so none is under way while it changes. */
    private fun clockGoesOnByItself(on: Boolean) = compose.runOnUiThread { compose.mainClock.autoAdvance = on }

    /** The app's time goes on under the rule only as it is told to. */
    private fun waits(ms: Long) { val until = SystemClock.uptimeMillis() + ms; while (SystemClock.uptimeMillis() < until) { compose.mainClock.advanceTimeBy(48); SystemClock.sleep(48) } }
    /** Her row in the side panel shows the same drawing, and it moves. (Read as a person's screen reader does: while she moves the screen is never idle, which is
     *  what the rule waits for.) */
    private fun inThePanel(dir: File, figure: String, says: String, name: String) {
        fun find(fits: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
            val until = SystemClock.uptimeMillis() + 30_000
            while (SystemClock.uptimeMillis() < until) { node(ui.rootInActiveWindow, fits)?.let { return it }; waits(300) }
            throw AssertionError("not on the screen ($says)")
        }
        clockGoesOnByItself(false)
        find { it.contentDescription?.toString() == "Open the side panel" }.let { door -> generateSequence(door) { it.parent }.first { it.isClickable }.performAction(AccessibilityNodeInfo.ACTION_CLICK) }
        waits(4_000)
        val place = android.graphics.Rect().also { find { n -> n.contentDescription?.startsWith("$name, ") == true }.getBoundsInScreen(it) }
        // (Her circle has 40 points of the row's 56.)
        val inset = place.width() / 7f; val at = Rect(place.left + inset, place.top + inset, place.right - inset, place.bottom - inset); val first = ui.takeScreenshot()
        File(dir, "moss-engine-character-$figure-panel.png").outputStream().use { check(first.compress(Bitmap.CompressFormat.PNG, 100, it)) }
        val colours = colours(first, at)
        assertTrue("her circle in the panel is empty ($says): $colours colours", colours >= 4)
        fun circle(b: Bitmap) = Bitmap.createBitmap(b.copy(Bitmap.Config.ARGB_8888, false), at.left.toInt(), at.top.toInt(), at.width.toInt(), at.height.toInt())
        val until = SystemClock.uptimeMillis() + 15_000; var moved = false
        while (!moved && SystemClock.uptimeMillis() < until) { waits(500); moved = !circle(ui.takeScreenshot()).sameAs(circle(first)) }
        assertTrue("she doesn't move in the panel ($says)", moved)
        Log.i("MossE2E", "a bot's character moves in the side panel: $says")
    }

    fun standsAtTheTop(context: Context, name: String, bot: String) {
        val dir = File(requireNotNull(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir"))).also { it.mkdirs() }
        val scale = String(shell("settings get global animator_duration_scale")).trim()
        try {
            // (Where the emulator has no animations she stands still, as for a person who turned them off.)
            shell("settings put global animator_duration_scale 1")
            for ((figure, says, dark) in listOf(Triple("alpha", "MOSS", false), Triple("alpha", "MOSS", true), Triple("alpha-vrm", "MOSS (3D)", false), Triple("alpha-vrm", "MOSS (3D)", true))) {
                Runner.json("/character?bot=$bot&figure=$figure")
                shell("cmd uimode night ${if (dark) "yes" else "no"}")
                ActivityScenario.launch<MainActivity>(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)).use {
                    val top = hasTestTag("bot-top-title") and hasContentDescription(name)
                    compose.waitUntil(90_000) { compose.onAllNodes(top).fetchSemanticsNodes().isNotEmpty() }
                    compose.waitUntil(120_000) { compose.onAllNodes(top and hasStateDescription(says)).fetchSemanticsNodes().isNotEmpty() }
                    compose.waitForIdle()
                    SystemClock.sleep(1_000)
                    val picture = ui.takeScreenshot()
                    File(dir, "moss-engine-character-${if (figure == "alpha") "2d" else "3d"}-${if (dark) "dark" else "light"}.png").outputStream().use { check(picture.compress(Bitmap.CompressFormat.PNG, 100, it)) }
                    // What a person sees, not what the page says of itself: her picture in the circle, never the empty ground of it.
                    val colours = colours(picture, compose.onNode(hasTestTag("bot-character"), useUnmergedTree = true).fetchSemanticsNode().boundsInWindow)
                    assertTrue("the circle is empty ($says, dark $dark): $colours colours", colours >= 4)
                    Log.i("MossE2E", "a bot's character stands at the top of its chat: $says")
                    if (!dark) try { inThePanel(dir, if (figure == "alpha") "2d" else "3d", says, name) } finally { clockGoesOnByItself(true) }
                }
            }
        } finally {
            shell("cmd uimode night no")
            shell(if (scale == "null") "settings delete global animator_duration_scale" else "settings put global animator_duration_scale $scale")
            Runner.json("/character?bot=$bot")
        }
    }

    private fun find(what: String, ms: Long = 60_000, fits: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
        val until = SystemClock.uptimeMillis() + ms
        // (Read anew at each look: Android keeps what it last read of the screen, and once kept the bot's name from before its character stood.)
        while (SystemClock.uptimeMillis() < until) { fresh(); node(ui.rootInActiveWindow, fits)?.let { return it }; SystemClock.sleep(300) }
        val there = mutableListOf<String>()
        fun read(n: AccessibilityNodeInfo?) { if (n == null) return; val words = listOfNotNull(n.contentDescription, n.text, n.stateDescription).joinToString(" / ") { it.take(40) }; if (words != "") there += words + if (n.isClickable) " (press)" else ""; for (i in 0 until n.childCount) read(n.getChild(i)) }
        read(ui.rootInActiveWindow)
        throw AssertionError("not on the screen: $what. There is: ${there.take(60)}")
    }
    private fun fresh() { if (android.os.Build.VERSION.SDK_INT >= 34) ui.clearCache() }
    private fun says(n: AccessibilityNodeInfo, words: String) = n.text?.contains(words) == true || n.contentDescription?.contains(words) == true
    private fun press(n: AccessibilityNodeInfo) { generateSequence(n) { it.parent }.first { it.isClickable }.performAction(AccessibilityNodeInfo.ACTION_CLICK) }

    /** Seconds of processor and MB the app (`page` false) or the program that draws web pages has used. */
    private fun used(pkg: String, page: Boolean): Pair<Double, Int> {
        var cpu = 0.0; var mb = 0
        for (line in String(shell("ps -A -o PID,RSS,TIME+,NAME")).lines()) {
            val (pid, held, time, name) = line.trim().split(Regex("\\s+"), 4).takeIf { it.size == 4 && it[0].all(Char::isDigit) } ?: continue
            if (if (page) "webview" !in name || "sandboxed" !in name else name != pkg) continue
            cpu += time.split(":").fold(0.0) { sum, part -> sum * 60 + (part.toDoubleOrNull() ?: 0.0) }
            // (The page's program is never asked for its own account of its memory: it is walled off, and being asked ended it.)
            mb += if (page) (held.toIntOrNull() ?: 0) / 1024 else (Regex("TOTAL PSS:\\s+(\\d+)").find(String(shell("dumpsys meminfo $pid")))?.groupValues?.get(1)?.toInt() ?: 0) / 1024
        }
        return cpu to mb
    }
    /** Seconds of processor the program that draws her page uses in five seconds. */
    private fun draws(pkg: String): Double {
        val from = used(pkg, true).first; val began = SystemClock.uptimeMillis()
        SystemClock.sleep(5_000)
        return (used(pkg, true).first - from) / (SystemClock.uptimeMillis() - began) * 5_000
    }

    private companion object {
        const val SWIPES = 12
        /** So few steps of the list in a swipe say nothing: a phone is known as slow by its fourth late one, and that takes five. Chosen before the first run that counts steps. */
        const val LEAST = 5
    }

    /** A long chat read back with her at its top, a 2D one and a 3D one, beside the same chat without her: the app stays up, the chat goes its steps as without her, and she
     *  draws nothing while the chat is away or the app is behind another. What the app takes of the memory is said, for a page of the chat and for all of it.
     *  (The app's own clock runs here, not the rule's: what is measured is how it draws for a person.) */
    @OptIn(androidx.compose.ui.InternalComposeUiApi::class)
    fun longChatIsReadBack(context: Context) {
        val name = "Fern"; val bot = Runner.json("/longchat?name=$name&messages=240").getString("id"); val pkg = context.packageName
        val size = Regex("(\\d+)x(\\d+)").findAll(String(shell("wm size"))).last().destructured.let { (w, h) -> w.toInt() to h.toInt() }
        val middle = size.first / 2; val high = size.second * 2 / 5; val low = size.second * 7 / 10
        fun step(what: String) { Log.i("MossE2E", "long chat, step: $what") }
        var byFinger = false
        /** A swipe as a touch screen gives it: a place every 8 ms on the clock, whether the app is ready for it or not. */
        fun finger(ms: Int) {
            val down = SystemClock.uptimeMillis()
            fun touch(action: Int, at: Long, y: Float) { val e = MotionEvent.obtain(down, at, action, middle.toFloat(), y, 0); e.source = InputDevice.SOURCE_TOUCHSCREEN; ui.injectInputEvent(e, false); e.recycle() }
            touch(MotionEvent.ACTION_DOWN, down, high.toFloat())
            while (true) {
                SystemClock.sleep(8)
                val now = SystemClock.uptimeMillis(); val gone = ((now - down).toFloat() / ms).coerceAtMost(1f)
                touch(MotionEvent.ACTION_MOVE, now, high + (low - high) * gone)
                if (gone == 1f) { touch(MotionEvent.ACTION_UP, now, low.toFloat()); return }
            }
        }
        fun back(times: Int, ms: Int = 120) = repeat(times) { if (byFinger) finger(ms) else shell("input swipe $middle $high $middle $low $ms"); SystemClock.sleep(250) }
        fun head() = find("the top of the chat") { it.contentDescription?.toString() == name || it.text?.toString() == name }
        fun stands(says: String?, at: String) { if (says != null) find("her at the top, $at ($says)", 120_000) { it.stateDescription?.toString() == says } }
        /** What the system counts while the chat is read back: the middle frame's time in ms, and how many there were. It counts the pauses between the swipes too, where she
         *  herself or the bot's own face brings frames: it is printed and not judged. */
        fun frames(what: String): Pair<Int, Int> {
            shell("dumpsys gfxinfo $pkg reset")
            step("$what: it is read back")
            back(SWIPES)
            val said = String(shell("dumpsys gfxinfo $pkg"))
            fun number(words: String) = Regex("$words:?\\s+(\\d+)").find(said)?.groupValues?.get(1)?.toInt() ?: -1
            return number("50th percentile") to number("Total frames rendered")
        }
        /** The steps the chat's list went while `block` runs: from when until when, in ms, each pair of frames after one another between which its position changed. The app has
         *  to be opened after `ScrollSteps.hears` is set. */
        val seen = java.util.concurrent.ConcurrentLinkedQueue<Triple<Double, Int, Int>>()
        fun steps(block: () -> Unit): List<Pair<Double, Double>> {
            val w = ChatWatch.front()
            seen.clear(); block()
            val all = seen.toList().zipWithNext().filter { (a, b) -> a.second != b.second || a.third != b.third }.map { (a, b) -> a.first to b.first }
            SystemClock.sleep(100)
            val touches = w.touches.toList()
            val downs = touches.filter { it.action == MotionEvent.ACTION_DOWN }
            downs.forEachIndexed { i, d ->
                val next = downs.getOrNull(i + 1)?.made ?: Long.MAX_VALUE
                val its = touches.filter { it.made >= d.made && it.made < next }; val up = its.firstOrNull { it.action == MotionEvent.ACTION_UP } ?: return@forEachIndexed
                val moves = its.filter { it.action == MotionEvent.ACTION_MOVE }
                val mine = all.filter { (_, b) -> b >= d.made && b < next }; val after = mine.filter { (_, b) -> b > up.came + 17 }
                val last = mine.lastOrNull()?.second ?: up.came.toDouble()
                Log.i("MossE2E", "swipe ${i + 1}${if (byFinger) " by a finger" else ""}: up after ${up.made - d.made} ms, ${moves.size} moves with ${moves.sumOf { it.places }} places at ${moves.joinToString(",") { "${it.made - d.made}" }}, came ${its.maxOf { it.came - it.made }} ms late at most; " +
                    "${mine.size - after.size} steps under it, ${after.size} after it for ${if (after.isEmpty()) 0 else (last - up.came).toInt()} ms, the longest ${mine.maxOfOrNull { (a, b) -> b - a }?.toInt()} ms; " + w.between(d.made.toDouble(), maxOf(last, up.came.toDouble()) + 20))
            }
            w.end()
            return seen.toList().zipWithNext().filter { (a, b) -> a.second != b.second || a.third != b.third }.map { (a, b) -> a.first to b.first }
        }
        fun List<Pair<Double, Double>>.middleStep(): Int = map { (a, b) -> b - a }.sorted().let { if (it.isEmpty()) 0 else it[it.size / 2].toInt() }
        fun List<Pair<Double, Double>>.aSecond(): Int = if (isEmpty()) 0 else (this.size * 1000 / sumOf { (a, b) -> b - a }).toInt()
        /** From when until when her picture stood in her place since `from`, as the app's log has it. */
        fun held(from: Long): List<Pair<Long, Long>> {
            val out = mutableListOf<Pair<Long, Long>>()
            for ((what, at) in Regex("(her picture stands in|she is drawn again), at (\\d+)").findAll(String(shell("logcat -d -s MossCharacter:I"))).map { it.groupValues[1] to it.groupValues[2].toLong() }) {
                if (at < from) continue
                if (what.startsWith("her")) out += at to Long.MAX_VALUE else if (out.isNotEmpty()) out[out.size - 1] = out.last().first to at
            }
            return out
        }
        /** When the app found that the frames don't keep up, and had her hold her pose from there on. */
        fun decided() = Regex("she holds her pose while the chat is scrolled, at (\\d+)").findAll(String(shell("logcat -d -s MossCharacter:I"))).map { it.groupValues[1].toLong() }.lastOrNull()
        fun opened(figure: String?, block: () -> Unit) {
            Runner.json("/character?bot=$bot" + if (figure == null) "" else "&figure=$figure")
            step("the app is opened, ${figure ?: "without her"}")
            WindowRecomposerPolicy.withFactory(WindowRecomposerFactory.LifecycleAware) {
                ActivityScenario.launch<MainActivity>(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)).use {
                    find("the way to the panel", 90_000) { it.contentDescription?.toString() == "Open the side panel" }
                    step("the app is there")
                    if (node(ui.rootInActiveWindow) { it.contentDescription?.toString() == name || it.text?.toString() == name } == null) {
                        press(find("the way to the panel") { it.contentDescription?.toString() == "Open the side panel" })
                        press(find("$name in the panel") { it.contentDescription?.startsWith("$name, ") == true })
                    }
                    head()
                    find("the chat's end") { says(it, "Message 240.") }
                    step("the chat is there")
                    block()
                }
            }
        }
        fun earlier() = node(ui.rootInActiveWindow) { n -> says(n, "Show earlier messages") }
        fun first() = node(ui.rootInActiveWindow) { n -> says(n, "Message 1. ") }
        /** The chat's list, which goes back a screen at a time as a screen reader has it do: a finger's swipes got nowhere in minutes on a slow emulator. */
        fun list(): AccessibilityNodeInfo? {
            val found = mutableListOf<AccessibilityNodeInfo>()
            node(ui.rootInActiveWindow) { n -> if (n.actionList.contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD)) found += n; false }
            return found.maxByOrNull { n -> android.graphics.Rect().also(n::getBoundsInScreen).height() }
        }
        /** The way to earlier messages is pressed until the chat's first message is there. */
        fun allOfIt() {
            val until = SystemClock.uptimeMillis() + 240_000; var pages = 0; var screens = 0
            fresh()
            while (first() == null && SystemClock.uptimeMillis() < until) {
                val way = earlier()
                if (way != null) { press(way); pages++; step("page $pages asked for, after $screens screens"); SystemClock.sleep(2_000) }
                else { list()?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD); screens++; SystemClock.sleep(500) }
                fresh()
            }
            find("the chat's first message, after $pages pages and $screens screens", 5_000) { n -> says(n, "Message 1. ") }
            step("all of it is read")
        }
        val scale = String(shell("settings get global animator_duration_scale")).trim()
        try {
            shell("settings put global animator_duration_scale 1")
            // What is judged is judged at the end, all of it: nothing here keeps the memory's part from being measured.
            val judged = mutableListOf<Pair<String, Boolean>>()
            ScrollSteps.hears = { at, item, offset -> seen += Triple(at / 1e6, item, offset) }
            // Where the frames fall behind while the list moves (four late ones, more than a quarter of them), the app has her hold her pose, within the first swipe.
            opened("alpha") {
                stands("MOSS", "before the first swipe")
                val from = SystemClock.uptimeMillis()
                val went = steps { back(1); SystemClock.sleep(3_000) }
                val late = went.count { (a, b) -> b - a > 25 }; val over = went.lastOrNull()?.second; val stood = held(from).firstOrNull()?.first; val holds = decided()
                Log.i("MossE2E", "long chat, the first swipe: $late of ${went.size} steps late, the list stands after ${over?.let { it.toLong() - from }} ms; she holds from ${holds?.let { it - from }} ms on, her picture stands in after ${stood?.let { it - from }} ms")
                judged += "the first swipe: too few steps to say anything, ${went.size}" to (went.size >= LEAST)
                judged += "the first swipe: $late of ${went.size} steps came late, and she doesn't hold her pose" to (late < 4 || late * 4 <= went.size || holds != null && over != null && holds <= over)
            }
            opened(null) {
                val short = used(pkg, false).second
                allOfIt()
                Log.i("MossE2E", "long chat, without her: the app $short MB with 60 messages, ${used(pkg, false).second} MB with 240")
            }
            for ((figure, says) in listOf("alpha" to "MOSS", "alpha-vrm" to "MOSS (3D)")) {
                opened(figure) {
                    stands(says, "before")
                    val short = used(pkg, false).second; val shortPage = used(pkg, true).second
                    allOfIt()
                    stands(says, "at the chat's beginning")
                    Log.i("MossE2E", "long chat, $says: the app $short MB with 60 messages, ${used(pkg, false).second} MB with 240; her page's program $shortPage and ${used(pkg, true).second} MB")
                    val front = draws(pkg)
                    press(find("Routines") { n -> n.contentDescription?.toString() == "Routines" || n.text?.toString() == "Routines" })
                    SystemClock.sleep(2_000)
                    val tab = draws(pkg)
                    press(find("Chat") { n -> n.contentDescription?.toString() == "Chat" || n.text?.toString() == "Chat" })
                    stands(says, "back from another tab")
                    shell("input keyevent KEYCODE_HOME")
                    SystemClock.sleep(3_000)
                    val behind = draws(pkg)
                    context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
                    stands(says, "back in front")
                    Log.i("MossE2E", "long chat, $says: her page used $front s of processor in 5 s in front, $tab s behind another tab, $behind s behind another app")
                    judged += "$says: she draws in front ($front s)" to (front > 0.05)
                    judged += "$says: she draws behind another tab ($tab s, $front s in front)" to (tab < front / 4)
                    judged += "$says: she draws behind another app ($behind s, $front s in front)" to (behind < front / 4)
                }
            }
            // One start differs from another by more than she costs: three of each, by turns, and the middle one of each three is judged.
            // Each of her twice: as the app has it, where she holds her pose while the chat is scrolled if the frames don't keep up, and moving on all the same.
            data class Kind(val figure: String?, val says: String?, val on: Boolean = false)
            val kinds = listOf(Kind(null, null), Kind("alpha", "MOSS"), Kind("alpha", "MOSS", true), Kind("alpha-vrm", "MOSS (3D)"), Kind("alpha-vrm", "MOSS (3D)", true))
            // The steps the list went: how many, and the middle one's time. Beside them what the system counted over the whole time, which isn't judged.
            val took = kinds.associateWith { mutableListOf<Int>() }; val drawn = kinds.associateWith { mutableListOf<Int>() }
            val tookAll = kinds.associateWith { mutableListOf<Int>() }; val drawnAll = kinds.associateWith { mutableListOf<Int>() }
            fun called(k: Kind) = k.says?.let { "$it at the top" + if (k.on) ", moving on" else "" } ?: "without her"
            repeat(3) { for (k in kinds) {
                System.setProperty("moss.character.scrolled", if (k.on) "moves" else "")
                opened(k.figure) {
                    stands(k.says, "before")
                    val from = SystemClock.uptimeMillis(); var all = 0 to 0
                    val went = steps { all = frames(called(k)) }; val stood = held(from)
                    val inPicture = went.filter { (a, b) -> stood.any { (since, until) -> a >= since && b <= until } }
                    took.getValue(k) += went.middleStep(); drawn.getValue(k) += went.size; tookAll.getValue(k) += all.first; drawnAll.getValue(k) += all.second
                    Log.i("MossE2E", "long chat, ${called(k)}: the list went ${went.size} steps, middle ${went.middleStep()} ms, ${went.aSecond()} a second" +
                        (if (k.says != null && !k.on) "; ${inPicture.size} of them with her picture in her place, middle ${inPicture.middleStep()} ms, ${inPicture.aSecond()} a second, it came ${stood.size} times" else "") +
                        " | over the whole time ${all.second} frames, middle ${all.first} ms")
                    judged += "${called(k)}: too few steps to say anything, ${went.size}" to (went.size >= SWIPES * LEAST)
                    stands(k.says, "read back")
                }
            } }
            // (Measured beside it: the same read back with a finger's touches.)
            byFinger = true
            repeat(2) { for (k in kinds) {
                System.setProperty("moss.character.scrolled", if (k.on) "moves" else "")
                opened(k.figure) {
                    stands(k.says, "before")
                    val from = SystemClock.uptimeMillis(); var all = 0 to 0
                    val went = steps { all = frames(called(k)) }; val stood = held(from)
                    val inPicture = went.filter { (a, b) -> stood.any { (since, until) -> a >= since && b <= until } }
                    Log.i("MossE2E", "by a finger, ${called(k)}: the list went ${went.size} steps, middle ${went.middleStep()} ms, ${went.aSecond()} a second; ${inPicture.size} in her picture, ${inPicture.aSecond()} a second, it came ${stood.size} times | over the whole time ${all.second} frames, middle ${all.first} ms")
                }
            } }
            byFinger = false
            System.clearProperty("moss.character.scrolled")
            fun middle(k: Kind) = took.getValue(k).sorted()[1]
            fun pictures(k: Kind) = drawn.getValue(k).sorted()[1]
            for (k in kinds) Log.i("MossE2E", "long chat, ${called(k)}: steps ${drawn.getValue(k).joinToString()}, judged by ${pictures(k)}; the middle step ${took.getValue(k).joinToString()} ms, judged by ${middle(k)}" +
                " | over the whole time ${drawnAll.getValue(k).joinToString()} frames, ${tookAll.getValue(k).joinToString()} ms")
            // OPEN, to be measured on a real slow phone: what holding her brings. The one run that counted the list's steps (2026-12-31), three reads back of each kind:
            //   without her 83, 127, 113; the 2D one held 107, 136, 135, moving on 123, 134, 108; the 3D one held 87, 88, 91, moving on 60, 68, 63.
            // So the chat went further with the 3D one held, and for the 2D one no gain is shown; the app has one rule for both. What these numbers can't carry:
            //   They are one run on one runner, an emulator without a graphics chip.
            //   They are steps the app moved the list, not pictures seen on the glass.
            //   The first swipe tested no hold there (one late step of five): that she holds within a scroll whose frames fall behind is shown by the unit row alone (BotFigureTest).
            //   The limit on the middle step can hardly be missed: it was 16 ms in all fifteen, the least this display has.
            // The runs before counted all of the app's frames, those of the pauses between the swipes too, where she herself or the bot's own face moves: they show nothing of this.
            // Judged is what the app itself does, holding or moving on. That she moves on against the app's choice is only measured, to compare with.
            for (k in kinds.filter { it.says != null && !it.on }) {
                judged += "${called(k)}: the chat goes fewer steps: $drawn" to (pictures(k) * 4 >= pictures(kinds[0]) * 3)
                judged += "${called(k)}: the chat's steps take longer: $took" to (middle(k) <= middle(kinds[0]) + 17)
            }
            // With less motion (a phone without animations) she stands still at the top: the edge of her hair beside her face, which a blink and her mouth leave as it
            // is, is the same picture again and again. (The 3D one: of the 2D one nothing moves by itself but her eyes, her mouth and her shoulders, which the chat's top
            // doesn't show. That she is told is for her page's own rows.)
            for ((figure, says) in listOf("alpha-vrm" to "MOSS (3D)")) {
                fun looked(motion: Int): Boolean {
                    shell("settings put global animator_duration_scale $motion")
                    var moves = false
                    opened(figure) {
                        stands(says, "animations $motion"); SystemClock.sleep(3_000)
                        val at = android.graphics.Rect().also { find("her") { n -> n.stateDescription?.toString() == says }.getBoundsInScreen(it) }
                        fun hair() = ui.takeScreenshot().copy(Bitmap.Config.ARGB_8888, false).let { Bitmap.createBitmap(it, at.centerX() + at.width() / 3, at.top + at.height() / 10, at.width() / 6, at.height() / 2) }
                        val first = hair()
                        repeat(12) { SystemClock.sleep(400); if (!hair().sameAs(first)) moves = true }
                        Log.i("MossE2E", "long chat, $says, animations $motion: her hair moves: $moves, her page uses ${draws(pkg)} s of processor in 5 s")
                    }
                    return moves
                }
                judged += "$says: she moves although less motion is asked for" to !looked(0)
                judged += "$says: this row can't see her move" to looked(1)
            }
            val missed = judged.filter { !it.second }.map { it.first }
            assertTrue("${missed.size} missed:\n${missed.joinToString("\n")}", missed.isEmpty())
        } finally {
            System.clearProperty("moss.character.scrolled"); ScrollSteps.hears = null
            shell(if (scale == "null") "settings delete global animator_duration_scale" else "settings put global animator_duration_scale $scale")
            Runner.json("/character?bot=$bot")
        }
    }
}
