package com.waifucave.moss.phone.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.Dp
import com.waifucave.moss.phone.face.LivingBots.Rng
import com.waifucave.moss.phone.model.SessionMotion
import com.waifucave.moss.phone.model.SessionRow
import kotlinx.coroutines.delay
import kotlin.math.*

// Shard v1. Keep the independent random streams and the order of each draw in sync with the desktop.
internal data class ShardPoint(val x: Double, val y: Double, val crack: Boolean = false) {
    operator fun plus(p: ShardPoint) = ShardPoint(x + p.x, y + p.y)
    operator fun minus(p: ShardPoint) = ShardPoint(x - p.x, y - p.y)
    operator fun times(t: Double) = ShardPoint(x * t, y * t)
    fun cross(p: ShardPoint) = x * p.y - y * p.x
    fun dot(p: ShardPoint) = x * p.x + y * p.y
    fun turn(a: Double) = ShardPoint(x * cos(a) - y * sin(a), x * sin(a) + y * cos(a))
    val normal get() = ShardPoint(y, -x)
    val length get() = hypot(x, y)
}

internal typealias ShardPolygon = List<ShardPoint>
private fun ShardPolygon.next(i: Int) = get((i + 1) % size)
private fun ShardPolygon.area() = abs(indices.sumOf { get(it).cross(next(it)) }) / 2
private fun ShardPolygon.center(): ShardPoint {
    var sum = 0.0
    var g = ShardPoint(0.0, 0.0)
    forEachIndexed { i, a ->
        val k = a.cross(next(i))
        sum += k
        g += (a + next(i)) * k
    }
    return g * (1 / (3 * sum))
}

private fun ShardPolygon.clip(n: ShardPoint, q: ShardPoint, gap: Double): ShardPolygon = buildList {
    val c = n.dot(q) - gap
    this@clip.forEachIndexed { i, a ->
        val b = this@clip.next(i)
        val u = n.dot(a) - c
        val v = n.dot(b) - c
        if (u <= 0) add(a)
        if ((u <= 0) != (v <= 0)) add((a + (b - a) * (u / (u - v))).copy(crack = u <= 0 || a.crack))
    }
}

internal val shapeNames = listOf("disc", "egg", "tile", "dome", "pebble", "lozenge")

internal data class ShardDesign(val seed: String = personalShardSeed(), val shape: String? = null,
                                val pieces: Int? = null, val seam: String? = null)

internal fun ShardDesign.wire(): String? {
    val json = org.json.JSONObject().put("seed", seed)
    shape?.let { json.put("shape", it) }
    pieces?.let { json.put("pieces", it) }
    seam?.let { json.put("seam", it) }
    return json.toString().takeIf { it.length <= 8192 && readShard(it) == this }
}

internal fun ShardDesign.actualShape() = shape ?: Rng("v1/$seed/shape").pick(shapeNames)

internal val LocalShard = compositionLocalOf { ShardDesign() }

internal fun readShard(text: String?): ShardDesign {
    if (text.isNullOrBlank() || text.length > 8192) return ShardDesign()
    if (!text.trimStart().startsWith("{")) return ShardDesign(text)
    return try {
        val json = org.json.JSONObject(text)
        val seed = (json.opt("seed") as? String)?.takeIf { it.isNotBlank() } ?: return ShardDesign()
        val shape = (json.opt("shape") as? String)?.takeIf { it in shapeNames }
        val count = (json.opt("pieces") as? Number)?.toDouble()
        val pieces = (3..5).firstOrNull { it.toDouble() == count }
        val seam = (json.opt("seam") as? String)?.takeIf { it.matches(Regex("#[0-9a-fA-F]{6}")) }
        ShardDesign(seed, shape, pieces, seam)
    } catch (_: org.json.JSONException) { ShardDesign() }
}

private fun outline(key: String, preferred: String?): ShardPolygon {
    val shapes = listOf(
        listOf(2.0, 2.0, 1.0, 1.0, 1.0, 0.0, .007, 0.0, 0.0),
        listOf(2.0, 2.0, .86, 1.1, 1.1, .17, 0.0, 0.0, 5.0),
        listOf(4.6, 4.6, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 3.0),
        listOf(2.0, 6.0, 1.0, .94, .56, 0.0, 0.0, 0.0, 2.0),
        listOf(2.0, 2.0, 1.12, .84, .84, 0.0, .055, -11.0, 12.0),
        listOf(1.55, 1.55, .94, 1.1, 1.1, 0.0, 0.0, 0.0, 4.0),
    )
    val shape = shapes.getOrNull(shapeNames.indexOf(preferred.orEmpty())) ?: Rng("$key/shape").pick(shapes)
    val r = Rng("$key/outline")
    val s = List(5) { val f = if (it < 2) .06 else .045; shape[it] * (1 + r.range(-f, f)) }
    val skew = if (shape[5] == 0.0) 0.0 else shape[5] + r.range(-.03, .03)
    val tilt = (shape[7] + r.range(-shape[8], shape[8])) * PI / 180
    val phase = List(3) { r.range(0.0, 6.283) }
    val smooth = List(720) {
        val t = it / 720.0 * 2 * PI
        val top = sin(t) < 0
        fun unit(v: Double) = sign(v) * abs(v).pow(2 / s[if (top) 0 else 1])
        val y = unit(sin(t))
        val k = 1 + shape[6] * (cos(2*t + phase[0]) + .66*cos(3*t + phase[1]) + .27*cos(5*t + phase[2]))
        ShardPoint(s[2] * unit(cos(t)) * (1 + skew*y) * k, s[if (top) 3 else 4] * y * k).turn(tilt)
    }
    val g = smooth.center()
    val pts = smooth.map { it - g }
    val scale = min(sqrt(PI / pts.area()), 1.06 / pts.maxOf { max(abs(it.x), abs(it.y)) }) * 390
    val snip = Rng("$key/snip")
    val start = (snip() * pts.size).toInt()
    val cuts = mutableListOf(pts[start])
    var turn = 0.0
    var run = 0.0
    var target = snip.range(3.8, 7.2)
    var prev = 0.0
    for (i in pts.indices) {
        val j = (start + i) % pts.size
        val d = pts.next(j) - pts[j]
        val angle = atan2(d.y, d.x)
        if (i > 0) turn += abs(Math.IEEEremainder(angle - prev, 2*PI)) * 180 / PI
        prev = angle
        run += d.length * scale
        if ((turn >= target || run >= 150) && i < pts.lastIndex) {
            cuts.add(pts.next(j))
            turn = 0.0
            run = 0.0
            target = snip.range(3.8, 7.2)
        }
    }
    val points = cuts.map { it * scale + ShardPoint(snip.range(-.7,.7), snip.range(-.7,.7)) }.sortedWith(compareBy({ it.x }, { it.y }))
    fun half(list: ShardPolygon): ShardPolygon {
        val out = mutableListOf<ShardPoint>()
        for (p in list) {
            while (out.size >= 2) {
                val a = out[out.lastIndex - 1]
                if ((out.last() - a).cross(p - a) > 0) break
                out.removeAt(out.lastIndex)
            }
            out.add(p)
        }
        return out.dropLast(1)
    }
    return half(points) + half(points.asReversed())
}

private data class Cut(val q: ShardPoint, val d: ShardPoint)
private fun ShardPolygon.split(cut: Cut, half: Double) = listOf(clip(cut.d.normal, cut.q, half), clip(cut.d.normal * -1.0, cut.q, half))
private fun ShardPolygon.rimExit(q: ShardPoint, d: ShardPoint): Boolean {
    var best = Double.POSITIVE_INFINITY
    var rim = false
    forEachIndexed { i, a ->
        val e = next(i) - a
        val den = d.cross(e)
        if (abs(den) > 1e-9) {
            val t = (a - q).cross(e) / den
            val u = (a - q).cross(d) / den
            if (t > 30 && u in 0.0..1.0 && t < best) { best = t; rim = !a.crack }
        }
    }
    return rim
}

private fun fracture(sil: ShardPolygon, r: Rng, gap: Double, pieces: Int?): List<ShardPolygon> {
    val total = sil.area()
    val radius = sqrt(total / PI)
    val bx = sil.maxOf { abs(it.x) }
    val by = sil.maxOf { abs(it.y) }
    fun valid(cells: List<ShardPolygon>, share: Double, rim: Double) = cells.all { p ->
        val area = p.area()
        val lengths = p.indices.map { (p.next(it) - p[it]).length }
        p.size >= 3 && area / total >= share && 4*PI*area / lengths.sum().pow(2) >= .3 &&
            p.indices.filter { !p[it].crack }.sumOf { lengths[it] } >= rim * radius
    }
    fun wedges(q: ShardPoint, rays: List<Double>, half: Double): MutableList<ShardPolygon> {
        fun normal(deg: Double) = ShardPoint(0.0, -1.0).turn(deg * PI / 180)
        return MutableList(3) { i ->
            sil.clip(normal(rays[i]), q, half).clip(normal(rays[(i+1)%3]) * -1.0, q, half)
        }
    }
    repeat(80) {
        val rho = r.range(.1, .3)
        val phi = r() * 2 * PI
        val q = ShardPoint(bx*rho*cos(phi), by*rho*sin(phi))
        val straight = r() < .7
        val a = if (straight) r.range(160.0,174.0) else r.range(138.0,152.0)
        val b = if (straight) r.range(64.0,116.0) else r.range(86.0,104.0)
        val turns = mutableListOf(a,b,360-a-b)
        for (i in 2 downTo 1) java.util.Collections.swap(turns, i, (r()*(i+1)).toInt())
        val base = r()*360
        val rays = listOf(base, base+turns[0], base+turns[0]+turns[1])
        val roll = r()
        val extra = if (pieces != null) pieces - 3 else if (roll < .22) 0 else if (roll < .72) 1 else 2
        val picks = List(2) { r.range(.34,.66) to r.range(8.0,28.0) * (if (r() < .5) -1 else 1) }
        val full = wedges(q, rays, 14.0)
        val mid = wedges(q, rays, 23.0)
        if (!valid(full,.14,.5)) return@repeat
        for ((ratio, angle) in picks.take(extra)) {
            val k = full.indices.maxBy { full[it].area() }
            val cell = full[k]
            val e = cell.indices.filter { cell[it].crack }.maxByOrNull { (cell.next(it) - cell[it]).length } ?: return@repeat
            val edge = cell.next(e) - cell[e]
            if (edge.length < .5 * radius) return@repeat
            val at = cell[e] + edge * ratio
            val n = edge.normal * (-1 / edge.length)
            val d = n.turn(angle * PI / 180)
            if (!cell.rimExit(at,d)) return@repeat
            val cut = Cut(at - n * 14.0, d)
            full.addAll(k, full.removeAt(k).split(cut,14.0))
            val probe = cut.q + d * 37.0
            val j = mid.indexOfFirst { p -> p.indices.all { (p.next(it)-p[it]).cross(probe-p[it]) >= -1e-9 } }
            if (j < 0) return@repeat
            mid.addAll(j, mid.removeAt(j).split(cut,23.0))
        }
        if (!valid(full,.065,.3) || !valid(mid,.045,.22) || !valid(wedges(q,rays,43.0),.1,.3)) return@repeat
        return when (gap) { 28.0 -> full; 46.0 -> mid; else -> wedges(q,rays,gap/2) }
    }
    return wedges(ShardPoint(0.0,0.0), listOf(20.0,188.0,290.0), gap/2)
}

private fun seam(r: Rng): Color {
    val h = r() * 2 * PI
    val light = .67 + .1 * max(0.0, cos(h - 92 * PI / 180))
    for (i in 0..30) {
        val c = .15 - i * .005
        val a = c*cos(h)
        val b = c*sin(h)
        val l = (light + .3963377774*a + .2158037573*b).pow(3)
        val m = (light - .1055613458*a - .0638541728*b).pow(3)
        val s = (light - .0894841775*a - 1.291485548*b).pow(3)
        val rgb = listOf(4.0767416621*l - 3.3077115913*m + .2309699292*s,
            -1.2684380046*l + 2.6097574011*m - .3413193965*s, -.0041960863*l - .7034186147*m + 1.707614701*s)
        if (rgb.all { it in -.0005..1.0005 }) {
            val v = rgb.map { val u = it.coerceIn(0.0,1.0); ((if (u <= .0031308) 12.92*u else 1.055*u.pow(1/2.4)-.055)*255).roundToInt() }
            return Color(v[0], v[1], v[2])
        }
    }
    return Color(0xffe5a72e)
}

private data class Temper(val period: Double, val stagger: Double, val reach: Double, val turn: Double, val rock: Int = 0)
private fun temper(r: Rng): Temper {
    fun draw(a: Double, b: Double) = round(r.range(a,b)*10)/10
    val t = r()
    return when {
        t < .22 -> Temper(draw(4.2,5.4),0.0,draw(8.0,10.0),draw(.4,.7))
        t < .38 -> Temper(draw(3.2,4.0),0.0,draw(5.0,7.0),.6,4)
        t < .54 -> Temper(draw(5.0,6.2),draw(.5,.8),draw(9.0,11.0),0.0)
        t < .70 -> Temper(draw(6.8,8.0),0.0,draw(13.0,16.0),.7)
        t < .85 -> Temper(draw(1.7,2.2),draw(.2,.32),draw(6.0,8.0),draw(2.2,3.0))
        else -> Temper(draw(4.0,4.8),0.0,draw(6.0,8.0),.5,7)
    }
}

private fun ShardPolygon.path() = Path().also { path ->
    forEachIndexed { index, p ->
        val x = (round(p.x*10)/10).toFloat()
        val y = (round(p.y*10)/10).toFloat()
        if (index == 0) path.moveTo(x,y) else path.lineTo(x,y)
    }
    path.close()
}

internal fun ShardDesign.seamColor() = seam?.let(::hex) ?: seam(Rng("v1/$seed/seam"))

@Composable
internal fun codeAccent(): Color {
    val design = LocalShard.current
    val color = remember(design) { design.seamColor() }
    // A blue seam stays in the design itself. Keep action colours warm.
    return if (color.blue > color.red && color.blue > color.green) Color(0xffe76f81) else color
}

internal class ShardGeometry(id: String, cut: String, design: ShardDesign = ShardDesign(id)) {
    private val key = "v1/$id"
    val color = design.seamColor()
    val back: ShardPolygon
    val parts: List<Pair<ShardPolygon,ShardPoint>>
    init {
        val sil = outline(key, design.shape)
        var inset = sil
        sil.forEachIndexed { i, p ->
            val edge = sil.next(i) - p
            if (edge.length > 1e-6) inset = inset.clip(edge.normal * (1 / edge.length), p, 7.0)
        }
        back = inset
        val gap = when (cut) { "tiny" -> 86.0; "small" -> 64.0; "mid" -> 46.0; else -> 28.0 }
        val r = Rng("$key/settle/$cut")
        fun gaussian() = sqrt(-2 * ln(max(r(),1e-9))) * cos(2 * PI * r())
        parts = fracture(sil, Rng("$key/break" + (design.pieces?.toString() ?: "")), gap, design.pieces).map { poly ->
            val center = poly.center()
            val angle = gaussian() * .28 * PI / 180
            val offset = ShardPoint(gaussian()*1.5, gaussian()*1.5)
            val settled = poly.map { center + (it-center).turn(angle) + offset }
            val g = settled.center()
            settled to (g * (1 / max(.0001,g.length)))
        }.sortedBy { atan2(it.second.y, it.second.x) }
    }
}

private class Shard(design: ShardDesign, cut: String) {
    private val id = design.seed
    val motion = temper(Rng("v1/$id/temper"))
    val back: Path
    val parts: List<Pair<Path,ShardPoint>>
    val color: Color
    init {
        val geometry = ShardGeometry(id, cut, design)
        back = geometry.back.path()
        parts = geometry.parts.map { (polygon, direction) -> polygon.path() to direction }
        color = geometry.color
    }
}

/** Shared default from the desktop shard library. The session controls motion only. */
internal fun personalShardSeed() = "session-5"

@Composable
internal fun PersonalShard(row: SessionRow?, size: Dp, working: Boolean = false, preview: ShardMood? = null) {
    val still = LocalStill.current || LocalInspectionMode.current || animationsOff()
    val cut = when { !still || size.value >= 56 -> "full"; size.value >= 32 -> "mid"; size.value >= 20 -> "small"; else -> "tiny" }
    val design = LocalShard.current
    val shard = remember(design, cut) { Shard(design, cut) }
    val ink = MossTheme.colors.text
    val asleep = preview == ShardMood.Asleep || row?.motion == SessionMotion.ended
    val active = preview == ShardMood.Thinking || !asleep && (row?.needsYou?.total ?: 0) == 0 && row?.motion == SessionMotion.running
    var wasBusy by remember(row?.id) { mutableStateOf(false) }
    var finished by remember(row?.id) { mutableStateOf(false) }
    val done = preview == ShardMood.Done || (preview == null && finished)
    LaunchedEffect(row?.id,active,working,asleep,still) {
        finished = wasBusy && !active && !working && !asleep && !still
        wasBusy = active || working
        if (finished) { delay(3400); finished = false }
    }
    var time by remember(row?.id,active,working,asleep,still,done) { mutableDoubleStateOf(0.0) }
    var visible by remember { mutableStateOf(false) }
    val front = inFront()
    if (visible && !still && front) LaunchedEffect(row?.id,active,working,asleep,done) {
        val start = android.os.SystemClock.uptimeMillis()
        while (true) {
            delay(if (active || working || done) 33L else 250L)
            time = (android.os.SystemClock.uptimeMillis()-start)/1000.0
        }
    }
    Canvas(Modifier.size(size).trackVisibility { visible = it }) {
        val t = time
        val motion = shard.motion
        val factor = this.size.minDimension / 880f
        fun wave(period: Double, shift: Double = 0.0) = .5 - .5*cos((t+shift)*2*PI/period)
        val rotation = when {
            asleep -> -13.0
            still || active || working || done -> 0.0
            else -> motion.rock * (2*wave(if (motion.rock == 4) 2.6 else 6.4)-1)
        }
        val origin = center
        withTransform({
            translate(origin.x, origin.y)
            scale(factor, factor, Offset.Zero)
            rotate(rotation.toFloat(), if (motion.rock == 4 && !asleep) Offset(0f,290f) else Offset.Zero)
        }) {
            drawPath(shard.back, shard.color, alpha = if (asleep) .4f else 1f)
            shard.parts.forEachIndexed { i, (path, out) ->
                val (reach, turn) = when {
                    still -> 0.0 to 0.0
                    asleep -> 4*wave(7.5) to 0.0
                    done -> {
                        val phase = (t % 3.4) / 3.4
                        val k = (1 - phase / .15).coerceIn(0.0,1.0).pow(2)
                        (65*k - 3*((.22-phase)/.07).coerceIn(0.0,1.0)) to 8*k
                    }
                    working -> {
                        val phase = (t + 2 - i*.5) % 2
                        (if (phase <= .52) 22*wave(.52, 2-i*.5) else 0.0) to 0.0
                    }
                    active -> { val w = wave(2.8,i*.6); (40 + 16*w) to (5 - 10*w) }
                    else -> { val w = wave(motion.period,i*motion.stagger); motion.reach*w to motion.turn*w }
                }
                withTransform({
                    translate((out.x*reach).toFloat(), (out.y*reach).toFloat())
                    rotate(turn.toFloat() * (if (i%2 == 0) 1 else -1), path.getBounds().center)
                }) { drawPath(path,ink) }
            }
        }
    }
}
