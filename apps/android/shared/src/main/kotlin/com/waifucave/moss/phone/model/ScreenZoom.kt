package com.waifucave.moss.phone.model

import kotlin.math.max
import kotlin.math.min

/**
 * How large the watched screen is drawn, and which part of it is seen. At first it fits; two fingers make it larger, up to six times, and move it. While it is
 * larger than the room for it, it moves with the pointer, so the pointer is never lost. Everything is in the pixels of the room the picture has. A value: each
 * change gives a new one.
 */
data class ScreenZoom(
    val scale: Double = 1.0,
    /** Where the picture's top left corner is in the room. */
    val origin: Pt = Pt.zero,
    /** The room now, and the picture's size in it at [scale] 1. */
    val room: Dim = Dim(0.0, 0.0),
    val fit: Dim = Dim(0.0, 0.0),
    /** The tallest the room was at this width: the keyboard takes a part of it, and the picture then keeps its size and moves instead. */
    private val tall: Double = 0.0,
) {
    /** The picture's size as it is drawn. */
    val size: Dim get() = Dim(fit.width * scale, fit.height * scale)
    /** It is larger than the room, so only a part is seen. */
    val isPart: Boolean get() = size.width > room.width + 0.5 || size.height > room.height + 0.5

    fun lay(next: Dim, display: Dim): ScreenZoom {
        if (next.width <= 0 || next.height <= 0 || display.width <= 0 || display.height <= 0) return this
        val high = if (next.width == room.width) max(tall, next.height) else next.height
        // What was in the middle stays there.
        val middle = if (size.width > 0 && size.height > 0) Pt((room.width / 2 - origin.x) / size.width, (room.height / 2 - origin.y) / size.height) else Pt(0.5, 0.5)
        val k = min(next.width / display.width, high / display.height)
        val laid = copy(room = next, tall = high, fit = Dim(display.width * k, display.height * k))
        return laid.at(Pt(next.width / 2 - middle.x * laid.size.width, next.height / 2 - middle.y * laid.size.height))
    }

    /** Two fingers: larger or smaller by [factor] around [point] of the room, and moved by [by]. */
    fun pinch(factor: Double, point: Pt, by: Pt): ScreenZoom {
        if (factor.isNaN() || factor.isInfinite() || factor <= 0 || size.width <= 0) return this
        val next = min(max(scale * factor, 1.0), MOST)
        val k = next / scale
        return copy(scale = next).at(Pt(point.x - (point.x - origin.x) * k + by.x, point.y - (point.y - origin.y) * k + by.y))
    }

    /** The pointer moved, to this point of the display: the picture moves so that it stays well inside the room. [margin]: the most room kept around it. */
    fun follow(pointer: Pt, display: Dim, margin: Double): ScreenZoom {
        if (!isPart) return this
        val p = ScreenGeometry.surfacePoint(pointer, size, display) ?: return this
        fun moved(at: Double, start: Double, length: Double): Double {
            val edge = min(length * 0.2, margin)
            val seen = start + at
            return if (seen < edge) start + edge - seen else if (seen > length - edge) start - (seen - (length - edge)) else start
        }
        return at(Pt(moved(p.x, origin.x, room.width), moved(p.y, origin.y, room.height)))
    }

    /** No empty room beside a picture that could fill it; one smaller than the room is in the middle. */
    private fun at(o: Pt): ScreenZoom {
        fun kept(start: Double, length: Double, room: Double) = if (length <= room) (room - length) / 2 else min(0.0, max(room - length, start))
        return copy(origin = Pt(kept(o.x, size.width, room.width), kept(o.y, size.height, room.height)))
    }

    /** A touch in the room, as one on the picture (which [size] is the surface of). */
    fun onPicture(g: ScreenGesture): ScreenGesture {
        fun at(p: Pt) = Pt(p.x - origin.x, p.y - origin.y)
        return when (g) {
            is ScreenGesture.Tap -> g.copy(at = at(g.at))
            is ScreenGesture.TwoFingerTap -> g.copy(at = at(g.at))
            is ScreenGesture.Pan -> g.copy(at = at(g.at))
            is ScreenGesture.Press -> g.copy(at = at(g.at))
            is ScreenGesture.Scroll -> g.copy(at = at(g.at))
            is ScreenGesture.Wheel -> g.copy(at = at(g.at))
            is ScreenGesture.Hover -> g.copy(at = at(g.at))
            is ScreenGesture.PointerDown -> g.copy(at = at(g.at))
            is ScreenGesture.PointerUp -> g.copy(at = at(g.at))
            ScreenGesture.Cancelled -> g
        }
    }

    companion object { const val MOST = 6.0 }
}
