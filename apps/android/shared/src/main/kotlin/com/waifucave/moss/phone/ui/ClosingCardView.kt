package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ClosingCard
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.launch

/**
 * The card a session's agent left as it ended its turn, over the message box: where things stand and, where the person has something to
 * decide, its question with the answers it offers. A press sends that answer as their message. It is read in that order, the cross last.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ClosingCardView(card: ClosingCard, model: ConversationModel) {
    val c = MossTheme.colors
    val scope = rememberCoroutineScope()
    // Answered or put away here: gone at once, before the session's view says so.
    var over by remember(card.id) { mutableStateOf(false) }
    val op = rememberSheetOperation()
    if (over) return
    val shape = RoundedCornerShape(24.dp)
    Column(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 8.dp).fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().background(c.background, shape).border(1.dp, c.stroke, shape)
                .semantics { isTraversalGroup = true; contentDescription = phoneText("Where things stand") }.testTag("closing-card"),
            verticalAlignment = Alignment.Top,
        ) {
            Column(Modifier.weight(1f).heightIn(max = (LocalConfiguration.current.screenHeightDp * 0.4f).dp).verticalScroll(rememberScrollState())
                .padding(start = 16.dp, top = 14.dp, bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(card.recap, style = MossType.line, color = c.secondary)
                card.ask?.let { Text(it, style = MossType.line, color = c.text) }
                if (card.actions.isNotEmpty()) FlowRow(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    card.actions.forEachIndexed { i, words ->
                        val ready = model.canPress && !model.reconnecting
                        Box(Modifier.alpha(if (ready) 1f else 0.5f).clip(RoundedCornerShape(22.dp)).background(if (i == 0) c.inverse else c.softButton)
                            .clickable(enabled = ready, role = Role.Button) { scope.launch { if (model.sendPress(words)) over = true } }
                            .heightIn(min = 48.dp).padding(horizontal = 18.dp, vertical = 10.dp).testTag("closing-answer-$i"), contentAlignment = Alignment.Center) {
                            Text(words, style = MossType.line, fontWeight = FontWeight.Medium, color = if (i == 0) c.onInverse else c.text)
                        }
                    }
                }
            }
            Box(Modifier.size(48.dp).clip(CircleShape)
                .clickable(enabled = !op.busy, role = Role.Button) { op.run(phoneText("Couldn’t put that away.")) { model.putAway(card.id); over = true } }
                .semantics { contentDescription = phoneText("Dismiss"); traversalIndex = 1f }.testTag("closing-away"), contentAlignment = Alignment.Center) {
                Icon(MossIcon.Close.vector, null, tint = c.quiet, modifier = Modifier.size(18.dp))
            }
        }
        op.Status()
    }
}
