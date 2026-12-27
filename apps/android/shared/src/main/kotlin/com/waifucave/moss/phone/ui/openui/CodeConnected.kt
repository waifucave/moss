package com.waifucave.moss.phone.ui.openui

import com.waifucave.moss.phone.ui.phoneText

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.openui.annotations.OpenUIComponent
import com.openui.annotations.OpenUIName
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType
import androidx.compose.ui.Alignment
import com.waifucave.moss.phone.ui.BasicItem
import com.waifucave.moss.phone.ui.BasicPlaces
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.delay

@Composable
internal fun CodeSnapshot(subject: String, asOf: String, source: String?) {
    Text(phoneText("Snapshot · {0}", asOf), style = MossType.footnote, color = MossTheme.colors.secondary)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CodeLink(source)
        CodeAsk(phoneText("Ask for update"), "Update $subject from a public source, with the time and source. No booking or purchase.")
    }
}

@OpenUIName("Clock")
@OpenUIComponent
@Composable
fun CwClock(zones: List<String>, instant: String? = null) {
    var now by remember(instant) { mutableStateOf(instant?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: Instant.now()) }
    LaunchedEffect(instant) {
        if (instant == null) while (true) { delay(1000); now = Instant.now() }
    }
    val format = remember { DateTimeFormatter.ofPattern("EEE, MMM d · HH:mm:ss O") }
    CodeGroup {
        if (instant != null && runCatching { Instant.parse(instant) }.isFailure) Text(phoneText("Time unavailable"))
        else {
            for (zone in zones.take(12)) {
                Text(zone.replace('_',' '), style = MossType.title)
                Text(runCatching { format.format(now.atZone(ZoneId.of(zone))) }.getOrDefault(phoneText("Time unavailable")))
            }
            if (instant != null) Text(phoneText("Fixed time"), style = MossType.footnote)
        }
    }
}

internal fun convertedAmount(raw: String, rate: Double): String {
    val n = raw.replace(',', '.').toDoubleOrNull() ?: return ""
    return if (rate > 0 && rate.isFinite()) VisualWords.number(n * rate) else ""
}

@OpenUIName("Exchange")
@OpenUIComponent
@Composable
fun CwExchange(base: String, target: String, rate: Double, asOf: String, source: String? = null) {
    var reverse by remember { mutableStateOf(false) }
    var raw by remember { mutableStateOf("1") }
    CodeGroup {
        if (rate > 0 && rate.isFinite()) {
            CodeInput(base, if (reverse) convertedAmount(raw, 1 / rate) else raw) { reverse = false; raw = it }
            CodeInput(target, if (reverse) raw else convertedAmount(raw, rate)) { reverse = true; raw = it }
        } else Text(phoneText("Rate unavailable"))
        CodeSnapshot("Exchange $base to $target", asOf, source)
    }
}

@Composable
private fun Timeline(rows: List<CwReading>) {
    if (rows.isEmpty()) Text(phoneText("No updates"))
    rows.forEachIndexed { index, reading ->
        if (index > 0) HorizontalDivider(color = MossTheme.colors.stroke)
        Text(reading.timestamp, color = MossTheme.colors.secondary, style = MossType.footnote)
        Text(reading.status, style = MossType.title)
        reading.detail?.let { Text(it) }
    }
}

@OpenUIName("Tracking")
@OpenUIComponent
@Composable
fun CwTracking(kind: String, title: String, updates: List<CwReading>, asOf: String, source: String? = null) {
    val ordered = remember(updates) { runCatching { updates.sortedBy { Instant.parse(it.timestamp) } }.getOrDefault(updates) }
    CodeGroup {
        Text(title, style = MossType.title)
        Timeline(ordered)
        CodeSnapshot("$kind $title", asOf, source)
    }
}

@OpenUIName("Weather")
@OpenUIComponent
@Composable
fun CwWeather(place: String, now: String, forecast: List<CwReading>, asOf: String, source: String? = null) {
    CodeGroup {
        Text(place, style = MossType.title)
        Text(now.ifEmpty { phoneText("Observation unavailable") }, style = MaterialTheme.typography.headlineSmall)
        Timeline(forecast)
        CodeSnapshot("Weather in $place", asOf, source)
    }
}

@OpenUIName("Scoreboard")
@OpenUIComponent
@Composable
fun CwScoreboard(home: String, away: String, status: String, asOf: String, homeScore: Double? = null, awayScore: Double? = null, source: String? = null) {
    CodeGroup {
        CwBadge(status)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Text(home, style = MossType.title, modifier = Modifier.weight(1f))
            if (homeScore != null && awayScore != null) {
                Text(VisualWords.number(homeScore) + " – " + VisualWords.number(awayScore),
                    style = MaterialTheme.typography.headlineSmall, modifier = Modifier.padding(horizontal = 10.dp))
            }
            Text(away, style = MossType.title, modifier = Modifier.weight(1f), textAlign = androidx.compose.ui.text.style.TextAlign.End)
        }
        CodeSnapshot("$home versus $away", asOf, source)
    }
}

@OpenUIName("Places")
@OpenUIComponent
@Composable
fun CwPlaces(pins: List<CwPin>, asOf: String, source: String? = null) {
    val rows = pins.filter { it.latitude in -85.0511..85.0511 && it.longitude in -180.0..180.0 }
        .map { BasicItem(it.title, it.detail, it.url, lat = it.latitude, lon = it.longitude) }
    CodeGroup {
        if (rows.isNotEmpty()) BasicPlaces(rows)
        if (rows.size < pins.size) Text(phoneText("Some coordinates are unavailable"))
        pins.forEach { CodeLink(it.url, it.title) }
        CodeSnapshot(pins.joinToString { it.title }, asOf, source)
    }
}

@OpenUIName("Route")
@OpenUIComponent
@Composable
fun CwRoute(title: String, routes: List<CwItem>, asOf: String, source: String? = null) {
    CodeGroup { CwExplorer(title, routes, "grid"); CodeSnapshot("Routes for $title", asOf, source) }
}

@OpenUIName("Offers")
@OpenUIComponent
@Composable
fun CwOffers(kind: String, title: String, items: List<CwItem>, asOf: String, source: String? = null) {
    CodeGroup {
        CwExplorer(title, items, if (kind == "flights") "carousel" else "list")
        Text(phoneText("Check availability and terms at the source."), style = MossType.footnote)
        CodeSnapshot("$kind $title", asOf, source)
    }
}

@OpenUIName("Reservation")
@OpenUIComponent
@Composable
fun CwReservation(title: String, date: String, party: Double, slots: List<CwItem>, asOf: String, source: String? = null) {
    var day by remember(date) { mutableStateOf(date) }
    var guests by remember(party) { mutableStateOf(VisualWords.number(party)) }
    var chosen by remember(day, guests) { mutableStateOf<Int?>(null) }
    CodeGroup {
        Text(title, style = MossType.title)
        CodeDay(day, phoneText("Date")) { day = it }
        CodeInput(phoneText("Guests"), guests) { guests = it }
        if (guests.toDoubleOrNull() == party && day == date) {
            if (slots.isEmpty()) Text(phoneText("No confirmed times"))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                slots.forEachIndexed { i, slot ->
                    FilterChip(selected = chosen == i, enabled = !LocalVisualBlock.current.live, onClick = { chosen = i }, label = { Text(slot.title) })
                }
            }
            chosen?.let { slots.getOrNull(it) }?.let {
                Text(it.title + " · " + it.summary)
                CodeLink(it.url, phoneText("Review on site"))
                Text(phoneText("No reservation made"), style = MossType.footnote)
            }
            CodeSnapshot("Availability at $title on $day for $guests guests", asOf, source)
        } else CodeAsk(phoneText("Check availability"), if ((guests.toIntOrNull() ?: 0) > 0)
            "Check public availability at $title on $day for $guests guests. Do not book." else "")
    }
}
