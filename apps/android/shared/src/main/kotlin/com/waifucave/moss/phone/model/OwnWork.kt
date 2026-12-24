package com.waifucave.moss.phone.model

/** What a bot does by itself (`bot.looks`): its looks for something to do over the last 30 days, the newest first. The iPhone's `OwnWork.swift` is the same. */
data class OwnWorkListing(val looks: List<OwnWorkLook>)

/** [outcome]: `running`, `nothing`, `did`, `stopped`, `failed`; one this build doesn't know reads as nothing. [found]: what it found to do; [said]: how what it then wrote begins. */
data class OwnWorkLook(val at: Long, val outcome: String, val found: String? = null, val said: String? = null) {
    /** What came of it, in words; null where what it found says it all. */
    private val end: String? get() = when (outcome) {
        "running" -> "Looking now"
        "did" -> null
        "stopped" -> "Stopped at its limit"
        "failed" -> "Didn’t finish"
        else -> "Nothing to do"
    }
    val line: String get() = found ?: end ?: "Nothing to do"
    /** Under the line: how it ended, or what it wrote. */
    val under: String? get() = when {
        outcome == "did" -> said?.let { "Wrote: $it" } ?: "Done, without a message to you"
        found == null -> null
        else -> end
    }
}
