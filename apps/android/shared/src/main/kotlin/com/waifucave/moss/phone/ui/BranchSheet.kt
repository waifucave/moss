package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.vm.BranchModel
import com.waifucave.moss.phone.vm.ConversationModel
import com.waifucave.moss.phone.vm.SessionsListModel
import kotlinx.coroutines.launch

/** Going on from an answer in a new session: where it works. The session itself stays as it is, whichever is chosen. */
@Composable
internal fun BranchSheet(model: BranchModel, open: (String) -> Unit, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    BottomSheet(phoneText(Branches.TITLE), "branch-sheet", close) {
        SheetGroup {
            model.places.forEach { place ->
                SheetRow(phoneText(place.said), phoneText(place.about), false, "branch-" + place.name, (if (place == BranchPlace.folder) MossIcon.Folder else MossIcon.Worktree).vector, enabled = model.going == null) {
                    scope.launch { model.go(place)?.let { close(); open(it) } }
                }
            }
        }
        model.note?.let { Text(phoneText(it), style = MossType.footnote, color = MossTheme.colors.secondary, modifier = Modifier.padding(top = 12.dp).testTag("branch-refused")) }
    }
}

/**
 * A press of "Branch off", of the mark under an answer, or `/fork`: with a choice of place it is asked, else the new session is made at once.
 * Either way it opens; one that couldn't be made says why, and can be tried again there.
 */
@Composable
internal fun BranchesOff(model: ConversationModel, row: SessionRow, sessions: SessionsListModel, open: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    var asked by remember(model) { mutableStateOf<BranchModel?>(null) }
    // Made at once, with nothing to choose: a second press meanwhile makes no second one.
    var going by remember(model) { mutableStateOf(false) }
    val now by rememberUpdatedState(row)
    LaunchedEffect(model.branching) {
        val from = model.branching ?: return@LaunchedEffect
        model.branching = null
        val can = model.branches
        if (can == null || going) return@LaunchedEffect
        val branch = sessions.branching(now, from.seq, can)
        if (branch.places.size > 1) { asked = branch; return@LaunchedEffect }
        going = true
        scope.launch { try { branch.go(branch.places[0])?.let(open) ?: run { asked = branch } } finally { going = false } }
    }
    asked?.let { BranchSheet(it, open) { asked = null } }
}
