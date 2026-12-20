package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.*
import kotlinx.coroutines.delay

internal fun SessionRow.projectState(hasCard: Boolean) = when {
    hasCard || (needsYou?.cards ?: 0) > 0 -> "Approval needed"
    badge == SessionBadge.needsYou -> "Waiting for you"
    badge == SessionBadge.running -> "Working"
    badge != SessionBadge.none -> badge.text
    status == SessionStatus.idle -> "Done"
    else -> "Ready"
}

@Composable
internal fun projectBarHeight(lead: Boolean) = with(LocalDensity.current) {
    if (lead) MossType.name.lineHeight.toDp() + MossType.footnote.lineHeight.toDp() + 34.dp
    else maxOf(48.dp, MossType.line.lineHeight.toDp() + 20.dp)
}

@Composable
internal fun ProjectMembers(row: SessionRow, sessions: SessionsListModel, cards: CardsModel, open: (SessionRow) -> Unit) {
    val project = row.codingProject ?: return
    val c = MossTheme.colors
    val height = projectBarHeight(row.isProjectLead)
    val rows = sessions.sessions.filter { it.codingProject?.id == project.id && it.archived != true && it.kind == "coding" }
    if (!row.isProjectLead) {
        val lead = rows.firstOrNull { it.isProjectLead }
        Box(Modifier.fillMaxWidth().height(height), contentAlignment = Alignment.Center) {
            TextButton(onClick = { if (lead != null) open(lead) }, enabled = lead != null, modifier = Modifier.testTag("project-back")) {
                Icon(Icons.Outlined.Groups, null)
                Spacer(Modifier.width(8.dp))
                NameText(project.name, MossType.line, c.text)
            }
        }
        return
    }
    val pending = cards.cards.filter { cards.note(it) == null }.mapNotNull { it.session }.toSet()
    val members = rows.filterNot { it.isProjectLead }.sortedWith(
        compareByDescending<SessionRow> { it.id in pending || it.badge == SessionBadge.needsYou }.thenBy { it.startedAt }.thenBy { it.id })
    if (members.isEmpty()) {
        Box(Modifier.fillMaxWidth().height(height).padding(horizontal = 20.dp), contentAlignment = Alignment.CenterStart) {
            FadingText("Ask the main agent to delegate work.", MossType.line, c.secondary, maxLines = 2)
        }
    } else {
        LazyRow(Modifier.fillMaxWidth().height(height).testTag("project-members"),
            horizontalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(horizontal = 20.dp, vertical = 6.dp)) {
            items(members, key = { it.id }) { member ->
                var activity by remember(member.id) { mutableStateOf<String?>(null) }
                LaunchedEffect(member.updatedAt, sessions.connection) {
                    if (activity != null) delay(350)
                    sessions.memberActivity(member.id)?.let { activity = it }
                }
                val state = member.projectState(member.id in pending)
                val width = with(LocalDensity.current) { (220.dp * fontScale).coerceIn(220.dp, 340.dp) }
                Surface(onClick = { open(member) }, modifier = Modifier.width(width).fillParentMaxHeight().testTag("project-member-" + member.id),
                    shape = RoundedCornerShape(18.dp), color = c.softButton) {
                    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.Center) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            NameText(member.title ?: AgentLook.of(member.backend).name, MossType.name, c.text, Modifier.weight(1f))
                            val attention = member.id in pending || member.badge == SessionBadge.needsYou
                            NameText(state, MossType.caption, if (attention) c.destructive else c.secondary)
                        }
                        Spacer(Modifier.height(3.dp))
                        NameText(activity ?: member.computer, MossType.footnote, c.secondary)
                    }
                }
            }
        }
    }
}
