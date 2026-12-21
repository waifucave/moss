package com.waifucave.moss.phone.model

/** The project id is the main session id. Names and folders can be shared by unrelated projects. */
data class CodingProject(val id: String, val name: String)

data class ProjectGroup(val project: CodingProject, val rows: List<SessionRow>) {
    val lead: SessionRow? get() = rows.firstOrNull { it.isProjectLead }
}

/** Preserve filtering and sort order, with the lead first when it is visible. */
fun projectGroups(ordered: List<SessionRow>): List<ProjectGroup> =
    ordered.filter { it.codingProject != null }.groupBy { it.codingProject!!.id }.values.map { rows ->
        val sorted = rows.sortedByDescending { it.isProjectLead }
        ProjectGroup(sorted.first().codingProject!!, sorted)
    }

val ChatMessage.memberActivityLine: String?
    get() = when (role) {
        MessageRole.agent, MessageRole.user, MessageRole.bot ->
            text.lineSequence().firstOrNull { it.isNotBlank() }?.trim()?.take(180)
        else -> null
    }
