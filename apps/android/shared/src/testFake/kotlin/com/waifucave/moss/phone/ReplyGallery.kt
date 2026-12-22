package com.waifucave.moss.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.BotFaceSpec
import com.waifucave.moss.phone.ui.*
import com.waifucave.moss.phone.ui.openui.ReplyBlocks
import com.waifucave.moss.phone.ui.openui.VisualBlock

// The same four programs as the iPhone gallery.
internal val replyPrograms = mapOf(
    "report" to """
        root = Card([title, summary, note, Separator(), forecast, rows, prices])
        title = CardHeader("A weekend on the coast", "Friday to Sunday · two guests")
        summary = Stack([Stat("Stay", "€320"), Stat("Total", "€404")], "row")
        note = TextContent("The **morning train** leaves time for lunch. [Timetable](https://example.org)")
        forecast = Callout("Pack a jacket", "The wind picks up on Sunday.", "info")
        rows = List([ListItem("Harbour walk", "Friday · 4 pm"), ListItem("See the island route", "Saturday · 10 am", @ToAssistant("Island route"))])
        prices = Table(["Room", "Nights", "Total"], [["Garden", 2, 320], ["Sea view", 2, 380]])
    """.trimIndent(),
    "charts" to """
        root = Card([sun, wind])
        sun = BarChart(["Fri", "Sat", "Sun"], [Series("Sunshine", [6, 9, 5])], "Hours of sun")
        wind = LineChart(["Fri", "Sat", "Sun"], [Series("Wind", [12, 16, 24])], "Wind speed (km/h)")
    """.trimIndent(),
    "choices" to """
        ${'$'}room = "garden"
        ${'$'}extras = ["breakfast"]
        ${'$'}nights = 2
        root = Card([CardHeader("Plan your stay"), request])
        request = Form("Stay", [room, extras, nights], Buttons([Button("Update plan", null, "primary"), Button("Show alternatives", null, "secondary")]))
        room = FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")], ${'$'}room))
        extras = FormControl("Extras", CheckBoxGroup("extras", [Option("breakfast", "Breakfast"), Option("bike", "Bike hire")], ${'$'}extras))
        nights = FormControl("Nights", Slider("nights", 1, 5, 1, ${'$'}nights))
    """.trimIndent(),
    "fields" to """
        ${'$'}guests = "two"
        root = Card([CardHeader("Guest details"), request])
        request = Form("Details", [name, guests, notes], Buttons([Button("Continue")]))
        name = FormControl("Name", Input("name", "Guest name"))
        guests = FormControl("Guests", Select("guests", [Option("one", "One"), Option("two", "Two")], "Guests", ${'$'}guests))
        notes = FormControl("Notes", TextArea("notes", "Any special requests?"), "Optional")
    """.trimIndent(),

)

@Composable
internal fun ReplyGallery(page: String) {
    val custom = page.contains("-custom-"); val neutral = page.contains("-ink-")
    val name = if (custom || neutral) "Fern" else "Juniper"
    val face = BotFaceSpec(shape = "tile", color = if (neutral) "ink" else if (custom) "#22765B" else "coral", eyes = "round")
    val blocks = remember { ReplyBlocks() }
    DisposableEffect(blocks) { onDispose { blocks.close() } }
    Column(Modifier.fillMaxSize().background(MossTheme.colors.background).padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            BotFace(name, face, size = 32.dp)
            Text(name, style = MossType.title, color = MossTheme.colors.text)
        }
        VisualBlock(code = replyPrograms.getValue(page.substringAfterLast('-')), key = page, live = false, canSend = true,
            send = { true }, blocks = blocks, accent = CardPalette.replyAccent(name, face), fallback = { Text("Unavailable") })
    }
}
