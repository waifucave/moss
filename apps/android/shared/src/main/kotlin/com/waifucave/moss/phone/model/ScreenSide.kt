package com.waifucave.moss.phone.model

import kotlin.math.max
import kotlin.math.min

/**
 * Where the watched screen and its buttons go on a phone lying on its side. A computer has its menus and scroll bars at its edges, so the buttons get a strip
 * of their own at the picture's right, whichever way the phone lies, wherever that costs the picture nothing. Where the picture needs the whole width they lie
 * over it, and the view lets them go while he works.
 *
 * [left] and [right] are what is kept free of the picture's room at each edge of the page; [off] is what of the right one the buttons keep free too.
 */
data class ScreenSide(val beside: Boolean, val left: Double, val right: Double, val off: Double = 0.0) {
    companion object {
        /** What a column of round buttons takes, in dp. */
        const val STRIP = 64.0

        /** A cut-out at the right side of [page] is not in the middle of that side, but within [end] of one of its ends, where the buttons stand. */
        fun cutAtAnEnd(cuts: List<Place>, page: Dim, end: Double): Boolean =
            cuts.any { it.left > page.width / 2 && it.height < page.height / 2 && (it.top < end || it.top + it.height > page.height - end) }

        /**
         * [page] is the whole page; [left] and [right] are the edges the phone's own shape needs; [strip] is [STRIP] in the page's unit. The buttons stand at the
         * ends of their strip, so a camera in the middle of that side is between them; one at an end ([cutAtAnEnd]) has them beside it.
         */
        fun of(page: Dim, left: Double, right: Double, display: Dim, strip: Double = STRIP, cutAtAnEnd: Boolean = false): ScreenSide {
            val off = if (cutAtAnEnd) right else 0.0
            val own = if (cutAtAnEnd) strip + right else max(strip, right)
            val most = page.width - left - right
            // How wide the picture is with nothing beside it.
            val picture = if (display.height > 0) min(most, display.width * page.height / display.height) else most
            val beside = page.width - left - own >= picture - 0.5
            return ScreenSide(beside, left, if (beside) own else right, if (beside) off else 0.0)
        }
    }
}
