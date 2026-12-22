package com.waifucave.moss.phone.model

import kotlin.math.max
import kotlin.math.min

/**
 * Where the watched screen and its buttons go on a phone lying on its side. A computer has its menus and scroll bars at its edges, so the buttons get a strip
 * of their own beside the picture wherever that costs the picture nothing: on the side away from the phone's camera, whose own edge may be in the way. Where the
 * picture needs the whole width they lie over it, and the view lets them go while he works.
 *
 * [left] and [right] are what is kept free of the picture's room at each edge of the page.
 */
data class ScreenSide(val beside: Boolean, val onLeft: Boolean, val left: Double, val right: Double) {
    companion object {
        /** What a column of round buttons takes, in dp. */
        const val STRIP = 64.0

        /** [page] is the whole page; [left] and [right] are the edges the phone's own shape needs; [strip] is [STRIP] in the page's unit. */
        fun of(page: Dim, left: Double, right: Double, display: Dim, strip: Double = STRIP): ScreenSide {
            // A phone with a plain edge at both sides has them at the right.
            val onLeft = right > left
            val own = max(strip, if (onLeft) left else right)
            val other = if (onLeft) right else left
            val most = page.width - left - right
            // How wide the picture is with nothing beside it.
            val picture = if (display.height > 0) min(most, display.width * page.height / display.height) else most
            val beside = page.width - other - own >= picture - 0.5
            return ScreenSide(beside, onLeft, if (beside && onLeft) own else left, if (beside && !onLeft) own else right)
        }
    }
}
