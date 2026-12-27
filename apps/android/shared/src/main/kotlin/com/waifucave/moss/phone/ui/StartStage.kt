package com.waifucave.moss.phone.ui

import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.os.Build
import android.os.SystemClock
import androidx.annotation.RequiresApi
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.PhoneApp
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.pow

/**
 * One opening of the app, from the first plain page to the app itself: the link, then whatever the first screen still reads. One
 * logo stays in place over all of it, and leaves once.
 */
@Stable
internal class StartStage {
    enum class Step { Waiting, Leaving, Done }

    var step by mutableStateOf(Step.Waiting)
    /** The logo has been on the screen: only then is there anything to turn gold. */
    var shown by mutableStateOf(false)
        private set
    var resting by mutableStateOf(false)
    var card by mutableStateOf<StartWords?>(null)
    var cardUp by mutableStateOf(false)
    var connected by mutableStateOf(false)
        private set
    var waits by mutableIntStateOf(0)
        private set

    private var leftAt = 0L

    val covers get() = step == Step.Leaving || (step == Step.Waiting && (connected || waits > 0))

    fun link(on: Boolean) {
        if (on) {
            // Connected before the logo would even show: nothing to see off.
            if (step == Step.Waiting) if (shown) connected = true else step = Step.Done
            return
        }
        step = Step.Waiting
        shown = false
        resting = false
        connected = false
    }
    fun came() {
        // Something else stood here meanwhile, pairing for one: this wait is a new one.
        if (waits == 0 && !connected && SystemClock.uptimeMillis() - leftAt > SETTLE) shown = false
        waits++
    }
    fun left() {
        waits--
        leftAt = SystemClock.uptimeMillis()
    }
    fun show(resting: Boolean) {
        if (step != Step.Waiting) return
        shown = true
        this.resting = resting
    }

    companion object {
        /** How long the first screen may keep the page after the link is there. Then the app shows what it has. */
        const val PATIENCE = 1500L
        /** One screen follows another within a moment: the page waits for the next before it goes. */
        const val SETTLE = 40L
    }
}

internal val LocalStartStage = staticCompositionLocalOf<StartStage?> { null }
/** Pictures only: the leaving held at this moment, in milliseconds. */
internal val LocalStartHeld = staticCompositionLocalOf<Float?> { null }

/** Tells the opening whether the link is there. Another environment, or none, opens the app afresh. */
@Composable
internal fun StartLink(host: String?, connected: Boolean) {
    val stage = LocalStartStage.current ?: return
    // With the change itself, so no frame of the app shows between the last wait and the page's leaving.
    DisposableEffect(host, connected) { stage.link(connected); onDispose {} }
}

/** Holds a place in the opening or, later in the app, draws the quiet logo where it stands. */
@Composable
internal fun StartWait(app: PhoneApp, phase: Daybreak, visible: Boolean, words: String) {
    val stage = LocalStartStage.current
    val resting = phase == Daybreak.Unavailable || phase == Daybreak.Offline
    if (stage != null) {
        DisposableEffect(stage) { stage.came(); onDispose { stage.left() } }
        LaunchedEffect(visible, resting) { if (visible) stage.show(resting) }
    }
    Box(Modifier.fillMaxSize().background(MossTheme.colors.background).semantics { contentDescription = words }, contentAlignment = Alignment.Center) {
        if (visible && stage?.covers != true) StartMarkView(app, resting)
    }
}

/** The leaving's times, sizes and curves, as the desktop and the iPhone have them. Lengths in dp. */
internal data class StartWarpPose(val gold: Float, val ring: Float, val radius: Float, val scale: Float, val logo: Float, val bend: Float, val light: Float) {
    companion object {
        const val END = 1160f
        private fun soft(t: Float) = t * t * (3 - 2 * t)
        fun at(ms: Float, reach: Float): StartWarpPose {
            val gold = soft((ms / 300).coerceIn(0f, 1f))
            val ring = ((ms - 400) / 760).coerceIn(0f, 1f)
            val out = 1 - (1 - ring).pow(2.4f)
            val radius = out * reach * 1.3f
            return StartWarpPose(gold, ring, radius, if (ring > 0) .94f + .34f * out else 1 - .06f * gold, 1 - soft(min(1f, ring / .42f)),
                if (ring > 0) 12 * min(1f, radius / 150) * (1 - ring).pow(.8f) else 0f, if (ring > 0) (1 - ring) * .55f / 3 else 0f)
        }
    }
}

/** The page over the app while it opens, and the way it leaves: the logo turns gold and a soft ring runs out from it, the app inside. */
@Composable
internal fun StartCover(app: PhoneApp, content: @Composable () -> Unit) {
    val stage = remember { StartStage() }
    val held = LocalStartHeld.current
    val calm = animationsOff() || (LocalStill.current && held == null)
    var time by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(stage.connected, stage.waits == 0, stage.cardUp) {
        if (!stage.connected || stage.step != StartStage.Step.Waiting) return@LaunchedEffect
        delay(if (stage.waits == 0 && !stage.cardUp) StartStage.SETTLE else StartStage.PATIENCE)
        stage.step = StartStage.Step.Leaving
    }
    val leaving = stage.step == StartStage.Step.Leaving
    LaunchedEffect(leaving) {
        time = held ?: 0f
        if (!leaving) return@LaunchedEffect
        if (held != null) awaitCancellation()
        val began = withFrameNanos { it }
        while (time < if (calm) 600f else StartWarpPose.END) withFrameNanos { time = (it - began) / 1e6f }
        stage.step = StartStage.Step.Done
    }
    CompositionLocalProvider(LocalStartStage provides stage) {
        Box(Modifier.fillMaxSize()) {
            // The app is live under the page from the first moment of the leaving: only what the ring passes is drawn bent.
            val bend = if (leaving && !calm && Build.VERSION.SDK_INT >= 33) Modifier.bent { time } else Modifier
            val hidden = if (stage.covers && !leaving) Modifier.semantics { hideFromAccessibility() } else Modifier
            Box(Modifier.fillMaxSize().then(hidden).then(bend)) { content() }
            if (stage.covers) StartPage(app, stage, calm) { time }
        }
        StartSheet(stage.card) { stage.cardUp = it }
    }
}

@Composable
private fun StartPage(app: PhoneApp, stage: StartStage, calm: Boolean, time: () -> Float) {
    val page = MossTheme.colors.background
    val ink = StartLight.ink(MossTheme.colors.dark)
    val leaving = stage.step == StartStage.Step.Leaving
    val level = startLevel(stage.resting || leaving)
    val last = remember { mutableFloatStateOf(StartLight.LOW) }
    val block = if (leaving) Modifier else Modifier.semantics { contentDescription = phoneText("Connecting") }.pointerInput(Unit) {
        awaitPointerEventScope { while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() } }
    }
    Box(Modifier.fillMaxSize().then(block).graphicsLayer {
        compositingStrategy = CompositingStrategy.Offscreen
        if (leaving && calm) alpha = 1 - ((time() - 350) / 250).coerceIn(0f, 1f)
    }.drawBehind {
        drawRect(page)
        if (!stage.shown) return@drawBehind
        // The grey stays as bright as it was when the gold came.
        if (!leaving) last.floatValue = level.value
        val pose = if (leaving) StartWarpPose.at(if (calm) min(time(), 399f) else time(), hypot(size.width, size.height) / 2 / density) else StartWarpPose.at(0f, 1f)
        with(StartMark) {
            mark(center, StartMark.SIZE.toPx() * if (calm) 1f else pose.scale) {
                drawPath(path(app), ink, last.floatValue * (1 - pose.gold))
                if (pose.gold > 0) gold(app, pose.gold * pose.logo)
            }
        }
        if (pose.ring > 0) ring(pose)
    })
}

private fun DrawScope.ring(pose: StartWarpPose) {
    val edge = pose.radius.dp.toPx().coerceAtLeast(1f)
    val inner = ((pose.radius - 70).dp.toPx() / edge).coerceIn(0f, .999f)
    // Where the ring is only starting its middle is not open yet.
    val middle = (pose.radius / 70).coerceAtMost(1f)
    drawRect(Brush.radialGradient(0f to Color.Black.copy(alpha = middle), inner to Color.Black.copy(alpha = middle), 1f to Color.Transparent,
        center = center, radius = edge), blendMode = BlendMode.DstOut)
    val far = (pose.radius + 16).dp.toPx()
    fun at(length: Float) = ((pose.radius - length).dp.toPx() / far).coerceIn(0f, 1f)
    val glow = StartMark.Gold.copy(alpha = pose.light)
    val clear = StartMark.Gold.copy(alpha = 0f)
    drawRect(Brush.radialGradient(at(95f) to clear, at(34f) to glow, 1f to clear, center = center, radius = far))
}

@RequiresApi(33)
@Composable
private fun Modifier.bent(time: () -> Float): Modifier {
    val shader = remember { RuntimeShader(BEND) }
    return graphicsLayer {
        val pose = StartWarpPose.at(time(), hypot(size.width, size.height) / 2 / density)
        if (pose.bend <= 0f) return@graphicsLayer
        shader.setFloatUniform("centre", size.width / 2, size.height / 2)
        shader.setFloatUniform("radius", (pose.radius * density).coerceAtLeast(1f))
        shader.setFloatUniform("bend", pose.bend * density)
        renderEffect = RenderEffect.createRuntimeShaderEffect(shader, "app").asComposeRenderEffect()
    }
}

private const val BEND = """
uniform shader app;
uniform float2 centre;
uniform float radius;
uniform float bend;
half4 main(float2 p) {
    float2 from = p - centre;
    float far = max(length(from), 0.001);
    float along = far / radius - 1.0;
    float push = bend * exp(-(along / 0.22) * (along / 0.22)) * (1.0 - smoothstep(0.36, 0.47, along));
    return app.eval(p - from / far * push);
}
"""
