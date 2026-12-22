package com.waifucave.moss.phone.ui

import android.annotation.SuppressLint
import android.provider.Settings
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.geometry.Offset
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.boundsInWindow
import android.content.Context
import android.content.ContextWrapper
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import com.waifucave.moss.phone.face.LivingBots
import com.waifucave.moss.phone.model.BotFaceSpec
import com.waifucave.moss.phone.model.BotState
import kotlinx.coroutines.isActive
import kotlin.coroutines.coroutineContext
import kotlin.math.max
import kotlin.math.min

typealias FaceMood = com.waifucave.moss.phone.model.BotMood

val BotState.faceMood: FaceMood
    get() = when (this) { BotState.idle -> FaceMood.idle; BotState.thinking -> FaceMood.thinking; BotState.asleep, BotState.paused -> FaceMood.asleep }

/** The system's "remove animations" setting (Settings > Accessibility): the faces then hold still, as Reduce Motion on iPhone. */
@Composable
internal fun animationsOff(): Boolean {
    val context = LocalContext.current
    return remember { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
}

/** Whether the app is in front (its activity resumed): a face asks for no frames while it is not. */
@Composable
internal fun inFront(): Boolean {
    var ctx: Context? = LocalContext.current
    while (ctx != null && ctx !is LifecycleOwner) ctx = (ctx as? ContextWrapper)?.baseContext
    val owner = ctx as? LifecycleOwner ?: return true
    var on by remember(owner) { mutableStateOf(owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    DisposableEffect(owner) {
        val o = LifecycleEventObserver { _, _ -> on = owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) }
        owner.lifecycle.addObserver(o)
        onDispose { owner.lifecycle.removeObserver(o) }
    }
    return on
}

internal fun Modifier.trackVisibility(change: (Boolean) -> Unit) = onGloballyPositioned {
    change(it.isAttached && !it.boundsInWindow().isEmpty)
}

/** Schedule on display frames and retain the deadline across refresh-rate changes and missed frames. */
internal fun faceFrameIntervalNanos(mood: FaceMood): Long = 1_000_000_000L / when (mood) {
    FaceMood.idle -> 30
    FaceMood.asleep -> 15
    else -> 60
}

internal class FaceClock(start: Long) {
    private var due = start
    fun advance(now: Long, interval: Long): Boolean {
        if (now < due) return false
        due = now + interval - (now - due) % interval
        return true
    }
}

/** No frames are asked for while animations are off (or in a picture), or while the app is not in front. A face scrolled off a
 *  list is not composed, so it asks for none either. */
internal fun faceFramesPaused(still: Boolean, inFront: Boolean): Boolean = still || !inFront

private class FaceFit(var made: Boolean = false, var fit: Double = 1.0, var ax: Double = 500.0, var ay: Double = 500.0)

/** Optional fixed time for a still comparison sheet. Normal stills keep the quiet pose. */
internal val LocalFaceSampleSteps = androidx.compose.runtime.staticCompositionLocalOf { 0 }

/** The canvas is a little larger than the face's box, so a squash or a bounce is not cut off (the iPhone's `canvasScale`). */
private const val CANVAS_SCALE = 1.12f

/**
 * A bot's own living face, drawn by the kit ([LivingBots]) as the desktop draws it. Still when animations are off, and in
 * pictures. Decorative to TalkBack: the row or button it sits in names the bot.
 */
@Composable
fun BotFace(name: String, face: BotFaceSpec?, mood: FaceMood = FaceMood.idle, size: Dp, modifier: Modifier = Modifier, onRail: Boolean = false) {
    val bot = remember(name, face) { FaceLooks.get(name, face) }
    val outline = remember(bot) {
        Path().apply {
            bot.outline.forEachIndexed { index, p ->
                if (index == 0) moveTo(p[0].toFloat(), p[1].toFloat()) else lineTo(p[0].toFloat(), p[1].toFloat())
            }
            close()
        }
    }
    val paint = remember(outline, face?.material) { FaceGlow.forMaterial(face?.material, outline.getBounds()) }
    val eyePath = remember { Path() }
    val life = remember(bot) { LivingBots.wake(bot, mood.name) }
    val fit = remember(bot) { FaceFit() }
    var frame by remember { mutableLongStateOf(0L) }
    val still = LocalStill.current || LocalInspectionMode.current || animationsOff()
    val front = inFront()
    val dark = MossTheme.colors.dark
    val px = size.value.toDouble()

    val sampleSteps = LocalFaceSampleSteps.current
    LaunchedEffect(life, mood, sampleSteps) {
        LivingBots.setMood(life, mood.name)
        if (still) {
            if (sampleSteps > 0) repeat(sampleSteps) { LivingBots.step(bot, life, 1.0 / 30) }
            else repeat(12) { LivingBots.step(bot, life, .025, calm = true) }
            frame++
        }
    }
    var visible by remember { mutableStateOf(false) }
    var reaction by remember(life) { mutableLongStateOf(0L) }
    if (visible && !faceFramesPaused(still, front)) {
        LaunchedEffect(life, mood, reaction) {
            var last = withFrameNanos { it }
            val clock = FaceClock(last)
            while (coroutineContext.isActive) {
                val now = withFrameNanos { it }
                val reacting = reaction != 0L && android.os.SystemClock.uptimeMillis() - reaction < 1400
                val interval = faceFrameIntervalNanos(if (reacting) FaceMood.working else mood)
                if (!clock.advance(now, interval)) continue
                var elapsed = min(.15, (now - last) / 1e9)
                while (elapsed > 0) {
                    val dt = min(elapsed, .025)
                    LivingBots.step(bot, life, dt)
                    elapsed -= dt
                }
                last = now
                frame = now
            }
        }
    }

    Box(modifier.size(size).trackVisibility { visible = it }.pointerInput(life, still, front) {
        if (!still && front) awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false)
            if (waitForUpOrCancellation() != null) {
                LivingBots.poke(life)
                reaction = android.os.SystemClock.uptimeMillis()
            }
        }
    }, contentAlignment = Alignment.Center) {
        Canvas(Modifier.requiredSize(size * CANVAS_SCALE).clearAndSetSemantics {}) {
            if (frame < 0L) return@Canvas
            val bodyColor = if (face?.material == "glow" && bot.colorName == "gold") "#F6A217" else null
            val pose = LivingBots.poseOf(bot, life, px, dark, bodyColor = bodyColor)
            if (!fit.made) {
                fit.made = true
                val xs = pose.outline.map { it[0] }; val ys = pose.outline.map { it[1] }
                val ext = max((xs.max() - xs.min()) * pose.sx, (ys.max() - ys.min()) * pose.sy)
                fit.fit = if (ext > 1) (1000 / CANVAS_SCALE) / ext else 1.0
                fit.ax = pose.x + ((xs.min() + xs.max()) / 2 - 500) * pose.sx
                fit.ay = pose.y + ((ys.min() + ys.max()) / 2 - pose.foot) * pose.sy
            }
            val factor = (this.size.minDimension / 1000 * fit.fit).toFloat()
            val middle = center
            withTransform({
                translate(middle.x, middle.y)
                scale(factor, factor, Offset.Zero)
                translate((pose.x - fit.ax).toFloat(), (pose.y - fit.ay).toFloat())
                rotate(Math.toDegrees(pose.roll).toFloat(), Offset.Zero)
                scale(pose.sx.toFloat(), pose.sy.toFloat(), Offset.Zero)
                translate(-500f, -pose.foot.toFloat())
            }) {
                if (paint == null) drawPath(outline, fillColor(pose.fill))
                else paint.draw(this, outline, pose.fill)
                if (onRail && !dark && fillColor(pose.fill).luminance() > .65f) {
                    drawPath(outline, Color.Black.copy(alpha = .3f), style = androidx.compose.ui.graphics.drawscope.Stroke(.75.dp.toPx() / factor))
                }
                val eyeColor = hex(pose.eye)
                for (eye in pose.eyes) {
                    eyePath.reset()
                    var i = 0
                    while (i + 1 < eye.size) {
                        if (i == 0) eyePath.moveTo(eye[i].toFloat(), eye[i + 1].toFloat())
                        else eyePath.lineTo(eye[i].toFloat(), eye[i + 1].toFloat())
                        i += 2
                    }
                    eyePath.close()
                    drawPath(eyePath, eyeColor)
                }
            }
        }
    }
}

/** The kit gives a `#rrggbb` or an `rgb(r,g,b)` fill. */
private fun fillColor(s: String): Color {
    if (s.startsWith("#")) return hex(s)
    val n = s.filter { it.isDigit() || it == ',' || it == '.' }.split(',').mapNotNull { it.toFloatOrNull() }
    return if (n.size >= 3) Color(n[0] / 255f, n[1] / 255f, n[2] / 255f) else Color.Gray
}

/** How an agent is named and drawn, as `agent.backends` serves it (`docs/agent-marks.md`). */
data class AgentLook(val id: String, val name: String, val colorHex: String?, /** One-colour marks are tinted. */ val template: Boolean) {
    val initial: String get() = name.firstOrNull()?.uppercase() ?: "?"

    companion object {
        const val mossCode = "moss-code"
        private val known = listOf(
            AgentLook("moss-code", "MOSS Code", "#E5A72E", false), AgentLook("claude-code", "Claude Code", "#D97757", false),
            AgentLook("codex", "Codex", "#484FF6", true), AgentLook("gemini", "Gemini", "#3488FB", false),
            AgentLook("antigravity", "Antigravity", "#3186FF", false), AgentLook("cursor", "Cursor", null, true),
            AgentLook("opencode", "OpenCode", null, true), AgentLook("deepseek", "DeepSeek", "#4D6BFE", false),
            AgentLook("grok", "Grok", null, true), AgentLook("copilot", "Copilot", "#218BFF", true),
            AgentLook("kimi", "Kimi", "#1783FF", false), AgentLook("qwen", "Qwen", "#082DFF", false), AgentLook("devin", "Devin", null, true),
        ).associateBy { it.id }

        fun of(backend: String?): AgentLook {
            if (backend == null) return AgentLook("", "Agent", null, false)
            return known[backend] ?: AgentLook(backend, backend.replaceFirstChar { it.uppercase() }, null, false)
        }
    }
}

/**
 * An agent's mark: the shipped file `res/drawable-nodpi/agent_<id>.png` (and its `drawable-night-nodpi` twin where the mark
 * has a dark one), looked up by name so deleting a mark's file needs no code change; without one, the first letter of the
 * agent's name on its colour, as the desktop's `look.ts` does.
 */
@SuppressLint("DiscouragedApi")
@Composable
fun AgentMark(backend: String?, size: Dp, modifier: Modifier = Modifier) {
    val look = AgentLook.of(backend)
    val context = LocalContext.current
    val res = remember(look.id) {
        if (look.id.isEmpty()) 0 else context.resources.getIdentifier("agent_" + look.id.replace('-', '_'), "drawable", context.packageName)
    }
    val desc = Modifier.semantics { contentDescription = look.name }
    if (res != 0) {
        Image(
            painterResource(res), contentDescription = null,
            colorFilter = if (look.template) ColorFilter.tint(look.colorHex?.let(::hex) ?: MossTheme.colors.text) else null,
            modifier = modifier.then(desc).size(size).padding(size * 0.03f),
        )
    } else {
        Box(
            modifier.then(desc).size(size).background(look.colorHex?.let(::hex) ?: Color(0xFF8E8E93), RoundedCornerShape(size * 0.28f)),
            contentAlignment = Alignment.Center,
        ) {
            Text(look.initial, color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = (size.value * 0.5f).sp)
        }
    }
}
