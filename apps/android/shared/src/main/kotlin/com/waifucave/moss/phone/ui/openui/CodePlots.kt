package com.waifucave.moss.phone.ui.openui

import com.waifucave.moss.phone.ui.phoneText

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.openui.annotations.OpenUIComponent
import com.openui.annotations.OpenUIName
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.*
import kotlin.math.*

private typealias XY = Pair<Double, Double>

@Composable
private fun Graph(series: List<List<XY>>, line: Boolean, label: String, selected: Int? = null,
                  xRange: XY? = null, yRange: XY? = null) {
    val ink = MossTheme.colors.text
    val data = series.flatten().filter { it.first.isFinite() && it.second.isFinite() }
    if (data.isEmpty()) { Text(phoneText("No readings available")); return }
    val left = xRange?.first ?: data.minOf { it.first }
    val right = xRange?.second ?: data.maxOf { it.first }
    val low = yRange?.first ?: data.minOf { it.second }
    val high = yRange?.second ?: data.maxOf { it.second }
    val w = if (right == left) 1.0 else right - left
    val h = if (high == low) 1.0 else high - low
    if (!w.isFinite() || !h.isFinite()) { Text(phoneText("Range unavailable")); return }
    val scale = { x: Double -> VisualWords.number(java.math.BigDecimal.valueOf(x).round(java.math.MathContext(4)).toDouble()) }
    Text(phoneText("y · {0} to {1}", scale(low), scale(high)), style = MossType.footnote, color = MossTheme.colors.secondary)
    Canvas(Modifier.fillMaxWidth().padding(6.dp).height(174.dp).semantics { contentDescription = label }) {
        fun x(v: Double) = ((v - left) / w).toFloat() * size.width
        fun y(v: Double) = (1 - (v - low) / h).toFloat() * size.height
        for (i in 0..4) {
            val at = i * size.height / 4
            drawLine(ink.copy(alpha = .14f), Offset(0f, at), Offset(size.width, at))
        }
        if (left < 0 && right > 0) drawLine(ink.copy(alpha = .4f), Offset(x(0.0),0f), Offset(x(0.0),size.height))
        if (low < 0 && high > 0) drawLine(ink.copy(alpha = .4f), Offset(0f,y(0.0)), Offset(size.width,y(0.0)))
        series.forEachIndexed { k, points ->
            val trail = androidx.compose.ui.graphics.Path()
            var connected = false
            points.forEachIndexed { i, p ->
                if (!p.first.isFinite() || p.second !in low..high) connected = false
                else {
                    val pos = Offset(x(p.first), y(p.second))
                    if (connected) trail.lineTo(pos.x, pos.y) else trail.moveTo(pos.x, pos.y)
                    connected = true
                    if (selected != null) drawCircle(ink, (if (selected == i) 6 else 3).dp.toPx(), pos)
                }
            }
            val effect = if (k == 0) null else PathEffect.dashPathEffect(floatArrayOf((if (k == 1) 7 else 2).dp.toPx(), 4.dp.toPx()))
            if (line) drawPath(trail, ink, style = Stroke(width = 2.dp.toPx(), pathEffect = effect))
        }
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(scale(left), style = MossType.footnote); Text("x"); Text(scale(right), style = MossType.footnote)
    }
}

@Composable
private fun PointChart(title: String, points: List<CwPoint>, line: Boolean, xLabel: String?, yLabel: String?, last: Boolean) {
    var selected by remember(points.size) { mutableIntStateOf(if (last) points.lastIndex else 0) }
    Text(title, style = MossType.title)
    Graph(listOf(points.map { it.x to (it.y ?: Double.NaN) }), line, title, selected)
    if (points.size > 1) Slider(selected.toFloat(), { selected = it.roundToInt() }, valueRange = 0f..points.lastIndex.toFloat(),
        steps = if (points.size > 202) 0 else points.size - 2, enabled = !LocalVisualBlock.current.live, modifier = Modifier.semantics { contentDescription = phoneText("Inspect point") })
    points.getOrNull(selected)?.let { p ->
        Text(listOfNotNull(p.label, (xLabel ?: "x") + " " + VisualWords.number(p.x),
            (yLabel ?: "y") + " " + (p.y?.let(VisualWords::number) ?: phoneText("Unavailable"))).joinToString(" · "), style = MossType.footnote)
    }
    val missing = points.count { it.y == null }
    if (missing > 0) Text(phoneText("{0} missing", missing), style = MossType.footnote)
}

@OpenUIName("Plot")
@OpenUIComponent
@Composable
fun CwPlot(title: String, points: List<CwPoint>, kind: String? = null, xLabel: String? = null, yLabel: String? = null) {
    CodeGroup { PointChart(title, points, kind == "line", xLabel, yLabel, false) }
}

@OpenUIName("Stock")
@OpenUIComponent
@Composable
fun CwStock(title: String, prices: List<CwPoint>, asOf: String, source: String? = null) {
    val sorted = prices.sortedBy { it.x }
    var recent by remember { mutableStateOf(false) }
    CodeGroup {
        if (sorted.size > 5) FilterChip(recent, enabled = !LocalVisualBlock.current.live, onClick = { recent = !recent }, label = { Text(phoneText("Last five")) })
        PointChart(title, if (recent) sorted.takeLast(5) else sorted, true, null, phoneText("Price"), true)
        CodeSnapshot(title, asOf, source)
    }
}

@OpenUIName("Breakdown")
@OpenUIComponent
@Composable
fun CwBreakdown(title: String, parts: List<CwSlice>, kind: String) {
    val ink = MossTheme.colors.text
    val values = parts.mapNotNull { it.amount }
    val total = values.sum()
    val lo = min(0.0, values.minOrNull() ?: 0.0)
    val hi = max(0.0, values.maxOrNull() ?: 0.0)
    val span = (hi - lo).takeIf { it > 0 && it.isFinite() } ?: 1.0
    val pie = kind == "pie"
    var ranked by remember { mutableStateOf(false) }
    CodeGroup {
        Text(title, style = MossType.title)
        if (pie && (lo < 0 || total <= 0 || !total.isFinite())) { Text(phoneText("No positive breakdown available")); return@CodeGroup }
        if (pie) Canvas(Modifier.fillMaxWidth().height(160.dp)) {
            var start = -90f
            val radius = size.minDimension * .4f
            val origin = center - Offset(radius, radius)
            parts.forEachIndexed { i, p ->
                val degrees = (((p.amount ?: 0.0) / total) * 360).toFloat()
                drawArc(ink.copy(alpha = 1f - .16f * (i % 5)), start, degrees, false, origin,
                    androidx.compose.ui.geometry.Size(radius*2, radius*2), style = Stroke(radius * .35f))
                start += degrees
            }
        } else TextButton(enabled = !LocalVisualBlock.current.live, onClick = { ranked = !ranked }) { Text(if (ranked) phoneText("Original order") else phoneText("Largest first")) }
        val ordered = if (ranked) parts.sortedByDescending { it.amount } else parts
        for (p in ordered) {
            val amount = p.amount
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(p.label, Modifier.weight(1f))
                Text(if (amount == null) phoneText("Unavailable") else VisualWords.number(amount) + if (pie) " · %.1f%%".format(amount / total * 100) else "")
            }
            if (!pie && amount != null) Canvas(Modifier.fillMaxWidth().height(8.dp)) {
                val zero = (-lo / span).toFloat() * size.width
                val end = ((amount - lo) / span).toFloat() * size.width
                drawLine(ink, Offset(zero, center.y), Offset(end, center.y), size.height)
            }
        }
    }
}

@OpenUIName("Equation")
@OpenUIComponent
@Composable
fun CwEquation(tex: String) {
    SelectionContainer { Text(codeNotation(tex), style = MaterialTheme.typography.titleLarge, fontFamily = androidx.compose.ui.text.font.FontFamily.Serif) }
}

@OpenUIName("Grapher")
@OpenUIComponent
@Composable
fun CwGrapher(expressions: List<String>) {
    val rows = remember(expressions) { expressions.take(3).toMutableStateList() }
    var radius by remember { mutableDoubleStateOf(10.0) }
    val functions = rows.map(::codeExpression)
    CodeGroup {
        for (i in rows.indices) {
            CodeInput(listOf(phoneText("Solid"), phoneText("Dashed"), phoneText("Dotted"))[i] + " · y =", rows[i]) { rows[i] = it }
            if (functions[i] == null) Text(phoneText("Check expression"), style = MossType.footnote)
        }
        Graph(functions.map { f -> (-100..100).map { i ->
            val x = i * radius / 100
            x to (f?.invoke(x) ?: Double.NaN)
        } }, true, rows.joinToString(), xRange = -radius to radius, yRange = -radius to radius)
        FlowRow {
            TextButton(onClick = { rows.add("x") }, enabled = !LocalVisualBlock.current.live && rows.size < 3) { Text(phoneText("Add function")) }
            TextButton(onClick = { radius /= 2 }, enabled = !LocalVisualBlock.current.live && radius > .1) { Text(phoneText("Zoom in")) }
            TextButton(onClick = { radius *= 2 }, enabled = !LocalVisualBlock.current.live && radius < 1000) { Text(phoneText("Zoom out")) }
        }
    }
}

@OpenUIName("Trajectory")
@OpenUIComponent
@Composable
fun CwTrajectory(speed: Double, angle: Double) {
    var v by remember(speed) { mutableDoubleStateOf(speed.coerceIn(1.0, 100.0)) }
    var a by remember(angle) { mutableDoubleStateOf(angle.coerceIn(1.0, 89.0)) }
    val rise = v * sin(a * PI / 180)
    val duration = 2 * rise / 9.81
    val distance = v * cos(a * PI / 180) * duration
    val height = rise * rise / 19.62
    CodeGroup {
        Text(phoneText("Speed · {0} m/s", VisualWords.number(v)))
        Slider(v.toFloat(), { v = it.roundToInt().toDouble() }, valueRange = 1f..100f, enabled = !LocalVisualBlock.current.live, modifier = Modifier.semantics { contentDescription = phoneText("Speed") })
        Text(phoneText("Angle · {0}°", VisualWords.number(a)))
        Slider(a.toFloat(), { a = it.roundToInt().toDouble() }, valueRange = 1f..89f, enabled = !LocalVisualBlock.current.live, modifier = Modifier.semantics { contentDescription = phoneText("Angle") })
        Graph(listOf((0..80).map { val t = it / 80.0; distance*t to 4*height*t*(1-t) }), true,
            phoneText("Height by distance"), xRange = 0.0 to v*v/9.81, yRange = 0.0 to v*v/19.62)
        Text(phoneText("Range {0} m · Peak {1} m · Flight {2} s", "%.2f".format(distance), "%.2f".format(height), "%.2f".format(duration)), style = MossType.footnote)
    }
}
