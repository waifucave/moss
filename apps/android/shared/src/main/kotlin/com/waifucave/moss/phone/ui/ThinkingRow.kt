package com.waifucave.moss.phone.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ThinkingBlock

/**
 * A coding session's reasoning block as one quiet row (the desktop's `ThinkingRow`, in Android's own shape): its title (the
 * action), "Thinking" while it runs or "Thought" once done, then the time it took; a press opens its text in place beside a
 * thin rule, or the one line that says the provider kept it hidden. Plain ink, never a colour; a long title fades at its end.
 */
@Composable
fun ThinkingRow(block: ThinkingBlock, turnRunning: Boolean, modifier: Modifier = Modifier) {
    val c = MossTheme.colors
    val running = block.isRunning(turnRunning)
    val canOpen = block.canOpen(turnRunning)
    val label = when {
        !block.title.isNullOrBlank() -> block.label(turnRunning)
        block.isRunning(turnRunning) -> phoneText(ThinkingBlock.RUNNING)
        else -> block.durationMs?.let { phoneText("Thought it through · {0}", ThinkingBlock.duration(it)) }
            ?: phoneText(ThinkingBlock.DONE)
    }
    var open by rememberSaveable(block.blockId) { mutableStateOf(false) }
    val still = LocalStill.current
    val breath = if (running && !still) {
        rememberInfiniteTransition(label = "thinking").animateFloat(
            1f, 0.55f, infiniteRepeatable(tween(1000, easing = LinearEasing), RepeatMode.Reverse), label = "breath",
        ).value
    } else 1f
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 40.dp)
                .then(if (canOpen) Modifier.clickable(role = Role.Button, onClickLabel = if (open) phoneText("Hide the reasoning") else phoneText("Show the reasoning")) { open = !open } else Modifier)
                // The title is read as the row's words (merged), with its state.
                .semantics(mergeDescendants = true) {
                    if (canOpen) stateDescription = if (open) phoneText("Open") else phoneText("Closed")
                    if (running) liveRegion = LiveRegionMode.Polite
                }
                .testTag("thinking-${block.blockId}"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            // One line faded at its end; at the largest text sizes the whole title, wrapped (the time stays in view).
            val titleModifier = Modifier.weight(1f, fill = false).alpha(breath)
            if (largeText()) Text(label, style = MossType.footnote, color = c.secondary, modifier = titleModifier)
            else NameText(label, MossType.footnote, c.secondary, titleModifier)
            if (canOpen) {
                // The arrow grows with the text.
                val arrow = with(LocalDensity.current) { (MossType.footnote.fontSize * 1.25f).toDp() }
                Icon(MossIcon.ChevronRight.vector, null, tint = c.secondary,
                    modifier = Modifier.size(arrow).rotate(if (open) 90f else 0f))
            }
        }
        if (open && canOpen) {
            val rule = c.stroke
            Column(
                Modifier.fillMaxWidth().padding(start = 2.dp, bottom = 4.dp)
                    .drawBehind { drawRect(rule, size = Size(2.dp.toPx(), size.height)) }
                    .padding(start = 14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                SelectionContainer { Text(if (block.hidden) phoneText(ThinkingBlock.HIDDEN) else block.body, style = MossType.footnote, color = c.secondary) }
                if (block.truncated && !block.hidden) Text(phoneText(ThinkingBlock.TRUNCATED), style = MossType.small, color = c.secondary)
            }
        }
    }
}
