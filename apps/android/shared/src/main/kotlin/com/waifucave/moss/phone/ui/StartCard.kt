package com.waifucave.moss.phone.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * What the connecting screen has to say, and what the person can do about it. [gone]: the environment says the pairing is gone. It is
 * told in the same state as "can't reach", so it is said even to someone who closed that card.
 */
internal class StartWords(val phase: Daybreak, val title: String, val detail: String, val gone: Boolean, val actions: @Composable () -> Unit)

/**
 * Material's own bottom sheet for those words. One sheet stays up while they change, and goes down on its own when there is nothing
 * left to say. Closed by the person it stays away until the state changes.
 */
@Composable
internal fun StartSheet(words: StartWords?, up: (Boolean) -> Unit = {}) {
    val c = MossTheme.colors
    var closed by remember { mutableStateOf<Daybreak?>(null) }
    var present by remember { mutableStateOf(false) }
    val last = remember { arrayOfNulls<StartWords>(1) }
    if (words != null) last[0] = words
    LaunchedEffect(words?.phase) { if (closed != words?.phase) closed = null }
    LaunchedEffect(words?.gone) { if (words?.gone == true) closed = null }
    val want = words != null && words.phase != Daybreak.Reaching && closed != words.phase
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    LaunchedEffect(want) {
        if (want) present = true
        else if (present) {
            sheet.hide()
            present = false
        }
    }
    LaunchedEffect(present) { up(present) }
    val said = last[0]
    if (!present || said == null) return
    val close = { closed = said.phase }
    val shape = RoundedCornerShape(32.dp)
    ModalBottomSheet(onDismissRequest = close, modifier = Modifier.navigationBarsPadding().padding(start = 8.dp, end = 8.dp, bottom = 8.dp),
        sheetState = sheet, shape = shape, containerColor = c.card, scrimColor = Color.Transparent, dragHandle = null,
        contentWindowInsets = { WindowInsets(0) }) {
        // The page under it is as white as the card: an edge sets it apart.
        Box(Modifier.fillMaxWidth().border(1.dp, c.stroke, shape).testTag("start-card")) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 48.dp, bottom = 16.dp),
                horizontalAlignment = Alignment.CenterHorizontally) {
                Text(said.title, Modifier.semantics { heading(); liveRegion = LiveRegionMode.Polite }, style = MossType.title.copy(fontSize = 19.sp), color = c.text, textAlign = TextAlign.Center)
                Spacer(Modifier.height(6.dp))
                Text(said.detail, style = MossType.body, color = c.text.copy(alpha = .72f), textAlign = TextAlign.Center)
                Spacer(Modifier.height(20.dp))
                said.actions()
            }
            Box(Modifier.align(Alignment.TopEnd).padding(8.dp)) { RoundButton(MossIcon.Close.vector, phoneText("Close"), onClick = close) }
        }
    }
}

/** A full-width pill: ink for the first thing to try, soft for the rest. */
@Composable
internal fun StartPill(title: String, primary: Boolean = false, onClick: () -> Unit) {
    val c = MossTheme.colors
    Button(onClick, Modifier.fillMaxWidth().heightIn(min = 48.dp), colors = ButtonDefaults.buttonColors(
        containerColor = if (primary) c.inverse else c.softButton, contentColor = if (primary) c.onInverse else c.text)) {
        Text(title, style = MossType.body)
    }
}
