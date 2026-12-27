package com.waifucave.moss.phone.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.SessionEdit
import com.waifucave.moss.phone.model.SessionRow
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.launch

internal fun SessionRow.deletionRefusal(reason: String): String =
    if (reason == computer + " is offline, so this session can’t be deleted now.") {
        phoneText("{0} is offline, so this session can’t be deleted now.", Sealed.visible(computer))
    } else Sealed.visible(phoneText(reason))

/** One native question from the action menu or a swipe. Hold the same row for the whole question. */
@Composable
internal fun DeleteSessionDialog(row: SessionRow, sessions: SessionsListModel, close: () -> Unit) {
    val target = remember(row.id) { row }
    val op = rememberSheetOperation()
    val name = Sealed.visible(target.title?.takeIf { it.isNotBlank() } ?: phoneText(target.untitled))
    val separator = if (PhoneWords.language == "ja") "" else " "
    AlertDialog(
        modifier = Modifier.testTag("delete-session-question"),
        onDismissRequest = { if (!op.busy) close() },
        title = { Text(phoneText("Delete?")) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(name, style = MossType.name, modifier = Modifier.testTag("delete-session-name"))
                Text(Sealed.visible(target.computer) + " · " + target.id, style = MossType.footnote)
                Text(phoneText("Work will stop.") + separator +
                    phoneText("Messages, attachments, outputs, side chats and the agents it started will be deleted for good."))
                if (target.isProjectLead) Text(phoneText("This also deletes the project."))
                Text(if (target.chat) phoneText("All versions of this chat and its chat folder will be deleted.")
                    else phoneText("Files in your working folders will stay."))
                Text(phoneText("This can’t be undone."))
                if (op.busy) LinearProgressIndicator()
                op.notice?.let { CodeNote(target.deletionRefusal(it)) }
            }
        },
        confirmButton = {
            TextButton(
                enabled = !op.busy && op.notice == null, modifier = Modifier.testTag("delete-session-confirm"),
                onClick = {
                    op.run(phoneText("The environment didn’t confirm deletion.") + separator + phoneText("Check your session list.")) {
                        sessions.delete(target, confirmed = true)
                        close()
                    }
                }
            ) { Text(phoneText("Delete"), color = MossTheme.colors.destructive) }
        },
        dismissButton = { TextButton(enabled = !op.busy, onClick = close) { Text(if (op.notice == null) phoneText("Cancel") else phoneText("Close")) } },
    )
}

/** A swipe exposes actions. It never removes the row. */
@Composable
internal fun SwipeSessionRow(row: SessionRow, sessions: SessionsListModel, remove: () -> Unit, content: @Composable () -> Unit) {
    val state = rememberScrollState()
    val scope = rememberCoroutineScope()
    val op = rememberSheetOperation()
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val width = maxWidth
        Row(Modifier.horizontalScroll(state), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.width(width)) { content() }
            TextButton(enabled = !op.busy, onClick = {
                op.run(if (row.archived == true) phoneText("Couldn’t restore the session") else phoneText("Couldn’t archive this session")) {
                    sessions.organize(row.id, SessionEdit.Archived(row.archived != true))
                    state.scrollTo(0)
                }
            }) { Text(if (row.archived == true) phoneText("Restore") else phoneText("Archive")) }
            TextButton(onClick = { remove(); scope.launch { state.scrollTo(0) } },
                modifier = Modifier.testTag("delete-session-action-" + row.id)) {
                Text(phoneText("Delete"), color = MossTheme.colors.destructive)
            }
        }
    }
    op.notice?.let { CodeNote(Sealed.visible(phoneText(it))) }
}
