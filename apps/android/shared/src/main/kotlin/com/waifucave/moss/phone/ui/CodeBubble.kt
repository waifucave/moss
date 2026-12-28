package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

/** A block of code in a bot's answer: a bubble of its own with the rim, its language and the button that copies it above, the code
 *  below in its colours. It is as wide as its longest line, and at most as wide as the conversation: there a long line runs on under
 *  the edge and the code moves sideways by itself. */
@Composable
internal fun CodeBubble(block: MdBlock.Code, /** The ground, and the code on it, while the thinking bubble becomes them. */ ground: Modifier? = null, comes: Modifier = Modifier) {
    val c = MossTheme.colors
    val quiet = c.text.copy(alpha = SESSION_LINE)
    @Suppress("DEPRECATION") val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1_600); copied = false } }
    val look = LocalCodeAppearance.current
    val drawn = remember(block, c.dark, quiet, look) { CodeColours.coloured(block.text, block.language, c.dark, quiet, look?.theme ?: "theme") }
    Box(Modifier.width(IntrinsicSize.Max).testTag("code-bubble").then(ground ?: Modifier.background(c.botBubble, BUBBLE_SHAPE).bubbleRim()).clip(BUBBLE_SHAPE)) {
        Column(comes.fillMaxWidth()) {
            Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(start = BubbleSize.horizontal, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(MossIcon.Code.vector, null, Modifier.size(18.dp), tint = quiet)
                FadingText(CodeColours.name(block.language), MossType.footnote.copy(fontWeight = FontWeight.Medium), quiet, // However short the code, its language and the button stand well apart.
                    Modifier.weight(1f).padding(start = 8.dp, end = 24.dp))
                IconButton(onClick = { clipboard.setText(AnnotatedString(block.text)); copied = true }, modifier = Modifier.size(44.dp)) {
                    Icon((if (copied) MossIcon.Check else MossIcon.Copy).vector, if (copied) phoneText("Copied") else phoneText("Copy code"), Modifier.size(18.dp), tint = quiet)
                }
            }
            Text(drawn, Modifier.fillMaxWidth().testTag("code-lines").horizontalScroll(rememberScrollState()).padding(start = BubbleSize.horizontal, end = BubbleSize.horizontal, top = 2.dp, bottom = 16.dp),
                style = MossType.footnote.copy(fontFamily = look?.font ?: FontFamily.Monospace, color = c.text, fontSize = 13.sp, lineHeight = 19.sp), softWrap = false)
        }
    }
}
