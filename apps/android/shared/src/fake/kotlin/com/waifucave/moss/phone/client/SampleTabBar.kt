package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.model.SessionStatus

// The fake build's and the tests' only: sample sessions for MOSS Code's tab bar. The real build has none of this.

/** The sample sessions with four of them running (newest first: c1, c2, c3, c4) and five with an icon of their own. */
val SampleData.tabBarSessions: List<SessionRow>
    get() {
        val icons = mapOf("c1" to "bug", "c2" to "rocket", "c4" to "flask", "c5" to "leaf", "c6" to "moon")
        return sessions.map { r ->
            r.copy(
                status = if (r.id in listOf("c1", "c2", "c3", "c4")) SessionStatus.prompting else r.status,
                icon = icons[r.id],
                // Four running sessions started in this order: c1 is the newest.
                startedAt = when (r.id) { "c1" -> ago(600); "c2" -> ago(1200); "c3" -> ago(1800); "c4" -> ago(2400); else -> r.startedAt },
            )
        }
    }

private val otherComputers = listOf("Studio", "Laptop", "Mac mini")
private val titleWords = listOf("Fix the flaky test", "Move the settings page", "Read the failing build log", "Rename the helper", "Trim the install script",
    "Add a test for pairing", "Check the release notes", "Rebuild the header", "Look into the slow start", "Tidy the docs")
private val projects = listOf("moss", "website", "tools", "docs", "phone", "engine")

/** Many sessions on three computers (ids m1, m2, ...): a few running, the rest idle, spread over the last days. */
fun SampleData.manySessions(count: Int): List<SessionRow> = (1..maxOf(1, count)).map { i ->
    val computer = otherComputers[i % otherComputers.size]
    val project = projects[i % projects.size]
    SessionRow(
        "m$i", computer = computer, title = "${titleWords[i % titleWords.size]} in $project",
        status = if (i % 13 == 0) SessionStatus.prompting else SessionStatus.idle,
        startedAt = ago(40_000L + i * 3_000), updatedAt = ago(8_000L + i * 2_500),
        backend = listOf("claude-code", "codex", "gemini", "opencode")[i % 4], model = "kimi-k3", root = "home/$computer/$project",
        branch = if (i % 3 == 0) "lane/$project-$i" else null, icon = if (i == 1) "chart" else null,
    )
}
