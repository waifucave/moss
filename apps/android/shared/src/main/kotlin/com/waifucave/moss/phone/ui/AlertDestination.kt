package com.waifucave.moss.phone.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** A cold-start tap waits for the host list. Only the private notification activity supplies a route. */
object AlertDestination {
    /** `card`: one that is no bot's and no session's. */
    class Route(val host: String, val bot: String?, val session: String?, val card: String? = null)
    var route by mutableStateOf<Route?>(null)
}
