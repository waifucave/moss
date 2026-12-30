package com.waifucave.moss.phone.ui

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.BotFaceSpec
import com.waifucave.moss.phone.model.PhoneApp

internal enum class Daybreak(val mood: FaceMood) {
    Welcome(FaceMood.listening), Reaching(FaceMood.asleep), Waiting(FaceMood.thinking),
    Offline(FaceMood.stuck), Unavailable(FaceMood.stuck)
}

@Composable
internal fun Sunrise(app: PhoneApp, phase: Daybreak) {
    val moving = !LocalStill.current && !animationsOff() && inFront()
    val lift = if (moving) rememberInfiniteTransition(label = "Breathing").animateFloat(
        0f, -5f, infiniteRepeatable(tween(1650), RepeatMode.Reverse), label = phoneText("Lift")
    ) else null
    Box(Modifier.widthIn(max = 345.dp).fillMaxWidth().aspectRatio(5f / 3),
        contentAlignment = Alignment.Center) {
        Canvas(Modifier.matchParentSize()) {
            val gold = Color(0xFFE7A12B)
            scale(size.width / 360, pivot = Offset.Zero) {
                val sun = Offset(180f, 105f)
                drawCircle(Brush.radialGradient(listOf(gold.copy(alpha = .46f), gold.copy(alpha = .055f)), sun, 83f), 83f, sun)
                repeat(3) { index ->
                    val n = index.toFloat()
                    val band = Path().apply {
                        moveTo(4f, 160 + n * 8)
                        quadraticTo(68f, 101 + n * 31, 169f, 157 + n * 8)
                        quadraticTo(270f, 213 - n * 15, 356f, 123 + n * 28)
                        lineTo(356f, 216f)
                        lineTo(4f, 216f)
                        close()
                    }
                    scale(1f, .43f, pivot = Offset(180f, 165f)) {
                        drawPath(band, Brush.radialGradient(listOf(gold.copy(alpha = .22f), Color.Transparent), Offset(180f, 159f), 153f))
                    }
                }
                for ((x,y,r) in listOf(Triple(86f,64f,5f), Triple(251f,47f,7f), Triple(288f,97f,3f),
                    Triple(120f,29f,3f), Triple(59f,122f,2f), Triple(275f,153f,4f))) {
                    drawPath(Path().apply {
                        moveTo(x, y-r)
                        quadraticTo(x,y,x+r,y)
                        quadraticTo(x,y,x,y+r)
                        quadraticTo(x,y,x-r,y)
                        quadraticTo(x,y,x,y-r)
                        close()
                    }, gold)
                }
            }
        }
        Box(Modifier.graphicsLayer { translationY = (lift?.value ?: 0f).dp.toPx() }) {
            if (app == PhoneApp.moss) {
                BotFace("MOSS", BotFaceSpec("tile", "coral", "round", material = "glow"), phase.mood, 88.dp)
            } else PersonalShard(null, 84.dp, working = phase == Daybreak.Waiting,
                preview = when (phase) {
                    Daybreak.Offline, Daybreak.Unavailable -> ShardMood.Asleep
                    Daybreak.Reaching -> ShardMood.Thinking
                    Daybreak.Waiting -> ShardMood.Working
                    Daybreak.Welcome -> ShardMood.Idle
                })
        }
    }
}

@Composable
internal fun DaybreakPage(app: PhoneApp, phase: Daybreak, title: String, detail: String = "",
                          /** What stands at the page's very bottom, below all the rest. */ foot: (@Composable () -> Unit)? = null,
                          actions: @Composable ColumnScope.() -> Unit = {}) {
    val dark = MossTheme.colors.dark
    Column(Modifier.fillMaxSize().background(if (dark) Color(0xFF1C1B19) else Color(0xFFFCFBF7))
        .safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, top = 24.dp, bottom = if (foot == null) 24.dp else 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = if (foot == null) Arrangement.Center else Arrangement.SpaceBetween) {
        // In the page's own column: on a small phone or with large text the foot comes after the rest, by scrolling.
        if (foot != null) Spacer(Modifier)
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Sunrise(app, phase)
            Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineMedium,
                color = MossTheme.colors.text, textAlign = TextAlign.Center)
            if (detail.isNotEmpty()) Text(detail, style = MossType.body, color = MossTheme.colors.text.copy(alpha = .72f), textAlign = TextAlign.Center)
            actions()
        }
        if (foot != null) Box(Modifier.padding(top = 16.dp)) { foot() }
    }
}
