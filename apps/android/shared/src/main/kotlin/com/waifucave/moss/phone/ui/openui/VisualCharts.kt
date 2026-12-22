package com.waifucave.moss.phone.ui.openui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.openui.annotations.OpenUIComponent
import com.openui.annotations.OpenUIModel
import com.openui.annotations.OpenUIName
import com.waifucave.moss.phone.ui.CardPalette
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

// Bar and line charts drawn on a Canvas (no chart library): a port of the desktop's charts.tsx. A series is a neutral shade of
// the theme, told apart by shade and, for lines, by dash, or, when it has a colour (the bot's for the first, the next palette
// names for the rest, or the agent's own pick: CardPalette.seriesColours), that colour. Colour is never the only difference: a
// line keeps its dash, a bar its own shade step. The chart is one element for a screen reader, whose words are the desktop's
// spoken summary.

// A null value in a series is a gap.
/** One named row of numbers for a chart, one per label. color sets this series' colour; without it the first series wears the card's accent and the rest take the next colours in a fixed order. Names: gold, coral, sky, mint, violet, lagoon, lime, orchid, ember, iris. Use one only when colour carries meaning; left out, the default stands. */
@OpenUIName("Series")
@OpenUIModel
data class VaSeries(val name: String, val values: List<Double?>, val color: VaColor? = null)

/** Bars per label; several series sit side by side. */
@OpenUIName("BarChart")
@OpenUIComponent
@Composable
fun VaBarChart(labels: List<String>, series: List<VaSeries>, title: String? = null) {
    VisualChart(VisualStrings.ChartKind.bar, labels, series, title)
}

/** Lines across the labels, one per series. */
@OpenUIName("LineChart")
@OpenUIComponent
@Composable
fun VaLineChart(labels: List<String>, series: List<VaSeries>, title: String? = null) {
    VisualChart(VisualStrings.ChartKind.line, labels, series, title)
}

/** The chart's numbers: the desktop's `niceStep`, `scale`, `short` and `tickText`, as pure functions. */
object ChartMath {
    /** A round step for about `count` gridlines over `span`. */
    fun niceStep(span: Double, count: Int): Double {
        val raw = span / max(1, count)
        val mag = 10.0.pow(floor(log10(raw)))
        val norm = raw / mag
        return (if (norm <= 1) 1.0 else if (norm <= 2) 2.0 else if (norm <= 5) 5.0 else 10.0) * mag
    }

    class Scale(val lo: Double, val hi: Double, val ticks: List<Double>)

    /** The y range, from zero (or below it) to a round top, and its gridlines. */
    fun scale(values: List<Double>): Scale {
        val finite = values.filter { it.isFinite() }
        var lo = min(0.0, finite.minOrNull() ?: 0.0)
        var hi = max(0.0, finite.maxOrNull() ?: 0.0)
        if (lo == hi) hi = lo + 1
        val step = niceStep(hi - lo, 4)
        lo = floor(lo / step) * step
        hi = ceil(hi / step) * step
        val ticks = ArrayList<Double>()
        var t = lo
        while (t <= hi + step / 2) {
            ticks.add(VisualWords.rounded12(t))
            t += step
        }
        return Scale(lo, hi, ticks)
    }

    /** A label cut at a code point. The painter fades its last glyphs when cut. */
    fun short(label: String, room: Double): String {
        val most = max(3, floor(room / 6.5).toInt())
        return if (label.codePointCount(0, label.length) > most) label.substring(0, label.offsetByCodePoints(0, most)) else label
    }

    /** A gridline's number: 1.5k, 2M, 3B, else the number to six digits. */
    fun tickText(v: Double): String {
        val a = abs(v)
        fun sig(x: Double, digits: Int) = VisualWords.number(roundSig(x, digits))
        return when {
            a >= 1e9 -> sig(v / 1e9, 3) + "B"
            a >= 1e6 -> sig(v / 1e6, 3) + "M"
            a >= 1e4 -> sig(v / 1e3, 3) + "k"
            else -> sig(v, 6)
        }
    }

    private fun roundSig(x: Double, digits: Int): Double =
        if (x == 0.0 || !x.isFinite()) x else java.math.BigDecimal(x).round(java.math.MathContext(digits, java.math.RoundingMode.HALF_UP)).toDouble()
}

private val DASHES = listOf(null, floatArrayOf(6f, 3f), floatArrayOf(2f, 3f), floatArrayOf(8f, 3f, 2f, 3f))

/** How many shade steps a coloured bar series cycles through, and how much of the colour each step keeps (the rest is the text's colour). */
private const val SHADE_STEPS = 3
private val STEP_KEEPS = floatArrayOf(1f, 0.76f, 0.54f)

@Composable
private fun seriesColors(): List<Color> {
    val c = MossTheme.colors
    return listOf(c.text, c.secondary, c.text.copy(alpha = 0.45f), c.text.copy(alpha = 0.25f))
}

@Composable
private fun VisualChart(kind: VisualStrings.ChartKind, labels: List<String>, series: List<VaSeries>, title: String?) {
    val c = MossTheme.colors
    val colors = seriesColors()
    // Each series' colour name: its own pick, else (with a bot's accent) the accent and the next names in the fixed order.
    val hues = if (LocalNeutralReply.current) List<String?>(series.size) { null } else CardPalette.seriesColours(LocalCardAccent.current, series.map { it.color?.name })
    val dark = c.dark
    /** A series' line and legend colour: its name's value, else its neutral shade. */
    fun line(si: Int): Color = hues[si]?.let { CardPalette.colour(it, dark) } ?: colors[si % colors.size]
    /** A series' bar and swatch colour: the same, a coloured one stepped toward the text colour so bars stay apart without their hue. */
    fun bar(si: Int): Color = hues[si]?.let { lerp(c.text, CardPalette.colour(it, dark), STEP_KEEPS[si % SHADE_STEPS]) } ?: colors[si % colors.size]
    val count = max(labels.size, series.maxOfOrNull { it.values.size } ?: 0)
    val names = if (labels.isNotEmpty()) labels else List(count) { (it + 1).toString() }
    val summary = VisualStrings.chart(kind, title, series.map { it.name }, names)
    val scale = ChartMath.scale(series.flatMap { s -> s.values.map { it ?: Double.NaN } })
    val measurer = rememberTextMeasurer()
    val tick = TextStyle(fontSize = 11.sp, color = c.secondary)
    Column(Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = summary; role = Role.Image }, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (!title.isNullOrEmpty()) Text(title, style = MossType.line.copy(fontWeight = FontWeight.SemiBold), color = c.text)
        Canvas(Modifier.fillMaxWidth().height(180.dp)) {
            val left = 40.dp.toPx(); val right = 8.dp.toPx(); val top = 10.dp.toPx(); val bottom = 24.dp.toPx()
            val plotW = size.width - left - right
            val plotH = size.height - top - bottom
            fun y(v: Double) = (top + plotH - ((v - scale.lo) / (scale.hi - scale.lo)) * plotH).toFloat()
            val band = if (count > 0) plotW / count else plotW
            fun x(i: Int) = (left + band * i + band / 2).toFloat()
            for (t in scale.ticks) {
                drawLine(if (t == 0.0) c.secondary else c.stroke, Offset(left, y(t)), Offset(size.width - right, y(t)), strokeWidth = 1.dp.toPx())
                val laid = measurer.measure(ChartMath.tickText(t), tick)
                drawText(laid, topLeft = Offset(left - 6.dp.toPx() - laid.size.width, y(t) - laid.size.height / 2f))
            }
            for (i in 0 until count) {
                val label = ChartMath.short(names[i], (band / density).toDouble())
                val laid = measurer.measure(label, tick, softWrap = false)
                val origin = Offset(x(i) - laid.size.width / 2f, size.height - bottom + 6.dp.toPx())
                if (label == names[i]) drawText(laid, topLeft = origin)
                else drawText(laid, brush = Brush.horizontalGradient(listOf(c.secondary, c.secondary.copy(alpha = 0f)),
                    startX = (laid.size.width - 14.dp.toPx()).coerceAtLeast(0f), endX = laid.size.width.toFloat().coerceAtLeast(1f)),
                    topLeft = origin)
            }
            if (kind == VisualStrings.ChartKind.bar) {
                series.forEachIndexed { si, s ->
                    val group = band * 0.7
                    val w = group / max(1, series.size)
                    s.values.take(count).forEachIndexed { i, v ->
                        if (v != null && v.isFinite()) {
                            val x0 = left + band * i + (band - group) / 2 + w * si
                            drawRoundRect(
                                bar(si), Offset(x0.toFloat(), min(y(v), y(0.0))),
                                Size(max(1.0, w - 2.dp.toPx()).toFloat(), abs(y(v) - y(0.0))), CornerRadius(2.dp.toPx()),
                            )
                        }
                    }
                }
            } else {
                series.forEachIndexed { si, s ->
                    val color = line(si)
                    val points = s.values.take(count).mapIndexedNotNull { i, v -> if (v != null && v.isFinite()) Offset(x(i), y(v)) else null }
                    if (points.size > 1) {
                        val path = Path().apply { points.forEachIndexed { i, p -> if (i == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) } }
                        val dash = DASHES[si % DASHES.size]?.map { it * density }?.toFloatArray()
                        drawPath(path, color, style = Stroke(width = 2.dp.toPx(), pathEffect = dash?.let { PathEffect.dashPathEffect(it) }))
                    }
                    for (p in points) drawCircle(color, 2.5.dp.toPx(), p)
                }
            }
        }
        if (series.size > 1) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                series.forEachIndexed { si, s ->
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Box(Modifier.size(10.dp).background(if (kind == VisualStrings.ChartKind.bar) bar(si) else line(si), RoundedCornerShape(2.dp)))
                        Text(s.name, style = MossType.caption, color = c.text)
                    }
                }
            }
        }
    }
}
