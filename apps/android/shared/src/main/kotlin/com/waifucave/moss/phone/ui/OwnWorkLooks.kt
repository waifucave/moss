package com.waifucave.moss.phone.ui

import android.text.format.DateFormat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.OwnWorkListing
import com.waifucave.moss.phone.model.OwnWorkLook
import com.waifucave.moss.phone.model.SettingValue
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.delay

/**
 * On a bot's page, under its switch "starts things by itself": what it did by itself over the last 30 days, and when it looks next. The looks that found nothing
 * are one quiet line between, opened by a press. An environment that doesn't offer them shows nothing here.
 */
@Composable
internal fun OwnWorkLooks(bot: Bot, model: SettingsModel) {
    val c = MossTheme.colors
    val now = nowMs()
    val whole24 = DateFormat.is24HourFormat(LocalContext.current)
    var listing by remember(bot.id) { mutableStateOf<OwnWorkListing?>(null) }
    var open by remember(bot.id) { mutableStateOf(emptySet<Long>()) }
    var all by remember(bot.id) { mutableStateOf(false) }
    val front = inFront()
    // A look runs for minutes: while the page is open its list follows.
    LaunchedEffect(bot.id, front) { while (front) { model.looks(bot)?.let { listing = it }; delay(10_000) } }
    val shown = listing ?: return
    val lines = shown.lines
    val on = model.entry("bot:${bot.id}.ownWork")?.value != SettingValue.Bool(false)
    val quiet = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp)
    SettingsSectionHeader(phoneText("What it did"))
    SettingsGroup {
        shown.next?.takeIf { on }?.let {
            Text(OwnWorkListing.nextWords(it, now, whole24 = whole24), color = c.secondary, style = MossType.footnote, modifier = quiet.testTag("look-next"))
        }
        if (lines.isEmpty()) Text(phoneText("{0} hasn’t done anything by itself yet.", bot.name), color = c.secondary, modifier = Modifier.padding(16.dp))
        (if (all) lines else lines.take(10)).forEachIndexed { i, line ->
            if (i > 0 || shown.next != null && on) RowLine(16.dp)
            when (line) {
                is OwnWorkListing.Line.One -> LookRow(line.look, now, whole24)
                is OwnWorkListing.Line.Quiet -> {
                    val unfolded = line.id in open
                    Row(Modifier.clickable(role = Role.Button) { open = if (unfolded) open - line.id else open + line.id }.semantics { stateDescription = if (unfolded) phoneText("Open") else phoneText("Closed") }.then(quiet).testTag("looks-quiet"),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(line.words, Modifier.weight(1f), color = c.secondary, style = MossType.footnote)
                        Icon(MossIcon.ChevronDown.vector, null, Modifier.size(18.dp).rotate(if (unfolded) 180f else 0f), tint = c.quiet)
                    }
                    if (unfolded) line.looks.forEach { RowLine(16.dp); LookRow(it, now, whole24) }
                }
            }
        }
        if (!all && lines.size > 10) TextButton(onClick = { all = true }, Modifier.padding(horizontal = 4.dp).testTag("looks-all")) { Text(phoneText("Show all"), color = c.text) }
    }
}

@Composable
private fun LookRow(look: OwnWorkLook, now: Long, whole24: Boolean) {
    val c = MossTheme.colors
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).semantics(mergeDescendants = true) {}.testTag("look-row-${look.outcome}")) {
        Text(look.day(now, whole24 = whole24), color = c.secondary, style = MossType.footnote)
        Text(look.line, color = if (look.found == null) c.secondary else c.text, style = MossType.body)
        look.under?.let { Text(it, color = c.secondary, style = MossType.footnote) }
    }
}
