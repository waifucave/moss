package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.ChatMessage
import com.waifucave.moss.phone.model.Warning
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.launch

/** The card of a failed turn and of a warning: a bubble's shape in a thin red, or orange, with a rim of it. */
private fun Modifier.alertCard(ground: Color, rim: Color) = background(ground, BUBBLE_SHAPE).border(1.dp, rim, BUBBLE_SHAPE)
    .padding(horizontal = BubbleSize.horizontal, vertical = BubbleSize.vertical)

/** The colours of a failed turn's card and of a warning's, in the chat and behind the bell. */
internal class CardTint(val ink: Color, val rim: Color, val ground: Color)
@Composable
internal fun Warning.tint(): CardTint = MossTheme.colors.let { if (this == Warning.modelEnded) CardTint(it.errorInk, it.errorRim, it.errorGround) else CardTint(it.warningInk, it.warningRim, it.warningGround) }

/** What the bot can't say itself: no internet, an allowance or a plan used up, and in red a model that has ended. */
@Composable
internal fun WarningCard(warning: Warning, words: String, modifier: Modifier) {
    val tint = warning.tint()
    val red = warning == Warning.modelEnded
    val said = phoneText("Warning. ") + words
    Row(modifier.fillMaxWidth().alertCard(tint.ground, tint.rim).testTag(if (red) "warning-red" else "warning-orange"),
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Icon(MossIcon.Alert.vector, null, tint = tint.ink, modifier = Modifier.size(20.dp))
        Text(words, style = MossType.chat, color = tint.ink, modifier = Modifier.weight(1f).semantics { contentDescription = said; liveRegion = LiveRegionMode.Polite })
    }
}

@Composable
internal fun TurnFailure(message: ChatMessage, model: ConversationModel, card: Boolean, modifier: Modifier) {
    val c = MossTheme.colors
    val ink = if (card) c.errorInk else c.secondary
    val words = if (card) MossType.chat else MossType.footnote
    val done = model.shortenedAfter == message.id
    val scope = rememberCoroutineScope()
    var open by remember(message.id) { mutableStateOf(false) }
    val surface = if (card) Modifier.alertCard(c.errorGround, c.errorRim) else Modifier
    Row(modifier.fillMaxWidth().then(surface), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (card) Icon(MossIcon.Alert.vector, null, tint = ink, modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(if (done) phoneText("Chat shortened. Send a message to continue.") else PhoneWords.failure(message.failureCode, message.text), style = words, color = ink,
                modifier = Modifier.testTag("turn-error").semantics { liveRegion = LiveRegionMode.Polite })
            if (!done && model.messages.lastOrNull()?.id == message.id && !model.isRunning && !model.gone) {
                if (message.shortenChat) Text(phoneText("Shorten chat"), style = words, color = ink, fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.testTag("shorten-chat").clickable(enabled = model.canPress, role = Role.Button) { scope.launch { model.shortenChat(message.id) } })
                // (In a bot's chat the person writes again.)
                else if (!card && message.retryTurn && model.retriedAfter != message.id) Text(phoneText("Try again"), style = words, color = ink, fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.testTag("retry-turn").clickable(enabled = model.canPress, role = Role.Button) { scope.launch { model.retryTurn(message.id) } })
            }
            message.failureDetails?.let {
                Text(if (open) phoneText("Hide details") else phoneText("Details"), style = MossType.footnote, color = ink, modifier = Modifier.clickable(role = Role.Button) { open = !open })
                if (open) Text(it, style = MossType.footnote, color = ink)
            }
        }
    }
}
