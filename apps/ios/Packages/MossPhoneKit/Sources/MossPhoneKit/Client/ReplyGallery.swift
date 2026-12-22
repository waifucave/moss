#if DEBUG
import SwiftUI

/// Stable gallery inputs on both revisions. Only the fake app hosts this view.
struct ReplyGallery: View {
    let page: String
    nonisolated static let programs = [
        "wa": """
            root = Card([Buttons([Button("Book", null, "primary")])])
            """,
        "wb": """
            root = Card([Buttons([Button("Book", null, "secondary")])])
            """,
        "wc": """
            root = Card([Form("a", [FormControl("Name", Input("name", "Your name"))], Buttons([Button("One", null, "secondary"), Button("Two", null, "secondary")]))])
            """,
        "wd": """
            root = Card([Form("a", [FormControl("Guests", Select("guests", [Option("1", "One"), Option("2", "Two")], "How many?"))], Buttons([Button("One", null, "secondary"), Button("Two", null, "secondary")]))])
            """,
        "we": """
            root = Card([Form("a", [FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")]))], Buttons([Button("One", null, "secondary"), Button("Two", null, "secondary")]))])
            """,
        "wf": """
            root = Card([CardHeader("Your booking"), TextContent("Pick a weekend.")])
            """,
        "report": """
            root = Card([title, summary, note, Separator(), forecast, rows, prices])
            title = CardHeader("A weekend on the coast", "Friday to Sunday · two guests")
            summary = Stack([Stat("Stay", "€320"), Stat("Total", "€404")], "row")
            note = TextContent("The **morning train** leaves time for lunch. [Timetable](https://example.org)")
            forecast = Callout("Pack a jacket", "The wind picks up on Sunday.", "info")
            rows = List([ListItem("Harbour walk", "Friday · 4 pm"), ListItem("See the island route", "Saturday · 10 am", @ToAssistant("Island route"))])
            prices = Table(["Room", "Nights", "Total"], [["Garden", 2, 320], ["Sea view", 2, 380]])
            """,
        "charts": """
            root = Card([sun, wind])
            sun = BarChart(["Fri", "Sat", "Sun"], [Series("Sunshine", [6, 9, 5])], "Hours of sun")
            wind = LineChart(["Fri", "Sat", "Sun"], [Series("Wind", [12, 16, 24])], "Wind speed (km/h)")
            """,
        "choices": """
            $room = "garden"
            $extras = ["breakfast"]
            $nights = 2
            root = Card([CardHeader("Plan your stay"), request])
            request = Form("Stay", [room, extras, nights], Buttons([Button("Update plan", null, "primary"), Button("Show alternatives", null, "secondary")]))
            room = FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")], $room))
            extras = FormControl("Extras", CheckBoxGroup("extras", [Option("breakfast", "Breakfast"), Option("bike", "Bike hire")], $extras))
            nights = FormControl("Nights", Slider("nights", 1, 5, 1, $nights))
            """,
        "fields": """
            $guests = "two"
            root = Card([CardHeader("Guest details"), request])
            request = Form("Details", [name, guests, notes], Buttons([Button("Continue")]))
            name = FormControl("Name", Input("name", "Guest name"))
            guests = FormControl("Guests", Select("guests", [Option("one", "One"), Option("two", "Two")], "Guests", $guests))
            notes = FormControl("Notes", TextArea("notes", "Any special requests?"), "Optional")
            """,

    ]

    var body: some View {
        let custom = page.contains("-custom-"), neutral = page.contains("-ink-")
        let name = custom || neutral ? "Fern" : "Juniper"
        let face = BotFaceSpec(shape: "tile", color: neutral ? "ink" : custom ? "#22765B" : "coral", eyes: "round")
        let program = Self.programs[String(page.split(separator: "-").last ?? "")] ?? ""
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 10) {
                    BotFaceView(name: name, face: face, size: 32)
                    Text(name).font(.headline)
                }
                VisualBlock(code: program, live: false, canSend: true, send: { _ in true },
                            accent: CardPalette.customPin(face.color) ?? CardPalette.botAccent(name: name, face: face)) { Text("Unavailable") }
            }
            .padding(20)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
    }
}
#endif
