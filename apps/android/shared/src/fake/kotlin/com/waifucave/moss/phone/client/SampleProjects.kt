package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.*

internal object SampleProjects {
    val project = CodingProject("c5", "Settings refresh")
    private val roles = mapOf(project.id to project.name, "c1" to "Pairing", "c2" to "Settings", "c3" to "Review")
    val sessions = SampleData.sessions.map { row ->
        roles[row.id]?.let { row.copy(title = it, codingProject = project, waiting = null) } ?: row
    }
}
