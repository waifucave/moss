package com.waifucave.moss.phone.model

/** What `routine.list` answers for one bot. [away]: the environments that couldn't be asked now: their routines aren't in the list. */
data class RoutineListing(val routines: List<PhoneRoutine>, val away: List<String> = emptyList()) {
    /** The line under the list, when an environment is away. */
    val awayWords: String? get() = when (away.size) {
        0 -> null
        1 -> "${away[0]} is off. Its routines aren’t shown here."
        2 -> "${away[0]} and ${away[1]} are off. Their routines aren’t shown here."
        else -> "${away.dropLast(1).joinToString(", ")}, and ${away.last()} are off. Their routines aren’t shown here."
    }
}
