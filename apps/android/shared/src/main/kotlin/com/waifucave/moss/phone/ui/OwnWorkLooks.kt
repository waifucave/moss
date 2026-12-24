package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.Bot
import com.waifucave.moss.phone.model.OwnWorkListing
import com.waifucave.moss.phone.vm.SettingsModel
import kotlinx.coroutines.delay

/**
 * On a bot's page, under its switch "starts things by itself": its last looks for something to do and what came of them. Ten, and all of the last 30 days when
 * asked for. An environment that doesn't offer them shows nothing here.
 */
@Composable
internal fun OwnWorkLooks(bot: Bot, model: SettingsModel) {
    val c = MossTheme.colors
    var listing by remember(bot.id) { mutableStateOf<OwnWorkListing?>(null) }
    var all by remember(bot.id) { mutableStateOf(false) }
    val front = inFront()
    // A look runs for minutes: while the page is open its list follows.
    LaunchedEffect(bot.id, front) { while (front) { model.looks(bot)?.let { listing = it }; delay(10_000) } }
    val looks = listing?.looks ?: return
    SettingsSectionHeader("Last looks")
    SettingsGroup {
        if (looks.isEmpty()) Text("${bot.name} hasn’t looked for anything yet.", color = c.secondary, modifier = Modifier.padding(16.dp))
        for (look in if (all) looks else looks.take(10)) Column(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 9.dp).semantics(mergeDescendants = true) {}.testTag("look-row-${look.outcome}")) {
            Text(look.line, color = if (look.found == null) c.secondary else c.text, style = MossType.body)
            look.under?.let { Text(it, color = c.secondary, style = MossType.footnote) }
            Text(moment(look.at), color = c.secondary, style = MossType.footnote)
        }
        if (!all && looks.size > 10) TextButton(onClick = { all = true }, Modifier.padding(horizontal = 4.dp).testTag("looks-all")) { Text("Show all ${looks.size}", color = c.text) }
    }
}
