package com.waifucave.moss.phone.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** A cold-start tap waits for the host list. Only the private notification activity supplies a route. */
object AlertDestination {
    class Route(val host: String, val bot: String?, val session: String?)
    var route by mutableStateOf<Route?>(null)
}
