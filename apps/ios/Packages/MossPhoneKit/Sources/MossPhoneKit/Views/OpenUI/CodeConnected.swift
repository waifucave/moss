import OpenUI
import SwiftUI

struct CodeSnapshot: View {
    let subject: String
    let time: String
    let source: String?
    var body: some View {
        VisualFlow {
            Text(verbatim: phoneText("Snapshot · {0}", time)).foregroundStyle(Theme.subtle).font(.footnote)
            CodeLink(url: source)
            CodeAsk(label: phoneText("Ask for update"), message: "Update \(subject) from a public source, with the time and source. No booking or purchase.")
        }
    }
}

@OpenUIName("Clock")
@OpenUIComponent
struct CWClock: View {
    var zones: [String]
    var instant: String?
    var body: some View {
        if let instant {
            if let date = ISO8601DateFormatter().date(from: instant) ?? (try? Date(instant, strategy: .iso8601.time(includingFractionalSeconds: true))) {
                times(date)
                Text("Fixed time").font(.caption)
            } else { Text("Time unavailable") }
        } else {
            TimelineView(.periodic(from: .now, by: 1)) { times($0.date) }
        }
    }
    private func times(_ date: Date) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(zones.prefix(12), id: \.self) { zone in
                VStack(alignment: .leading) {
                    Text(verbatim: zone.replacingOccurrences(of: "_", with: " ")).font(.subheadline.bold())
                    if let tz = TimeZone(identifier: zone) {
                        Text(verbatim: Self.format(date, tz)).monospacedDigit()
                    } else { Text("Time unavailable") }
                }
            }
        }
    }
    static func format(_ date: Date, _ zone: TimeZone) -> String {
        let f = DateFormatter()
        f.timeZone = zone
        f.setLocalizedDateFormatFromTemplate("EEE MMM d jmmss OOOO")
        return f.string(from: date)
    }
}

@OpenUIName("Exchange")
@OpenUIComponent
struct CWExchange: View {
    var base: String
    var target: String
    var rate: Double
    var asOf: String
    var source: String?
    @State private var reverse = false
    @State private var raw = "1"

    static func converted(_ raw: String, rate: Double) -> String {
        guard rate.isFinite, rate > 0, let n = Double(raw.replacingOccurrences(of: ",", with: ".")) else { return "" }
        return VisualWords.number(n * rate)
    }
    private func amount(_ side: Bool) -> Binding<String> {
        Binding(get: { reverse == side ? raw : Self.converted(raw, rate: side ? rate : 1 / rate) },
                set: { reverse = side; raw = $0 })
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if rate > 0 && rate.isFinite {
                Text(verbatim: base).font(.subheadline)
                TextField(base, text: amount(false))
                Text(verbatim: target).font(.subheadline)
                TextField(target, text: amount(true))
            } else { Text("Rate unavailable") }
            CodeSnapshot(subject: "Exchange \(base) to \(target)", time: asOf, source: source)
        }.keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
    }
}

struct CodeTimeline: View {
    let rows: [CWReading]
    var body: some View {
        if rows.isEmpty { Text("No updates") }
        ForEach(rows.indices, id: \.self) { i in
            if i > 0 { Divider() }
            let r = rows[i]
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: r.when).font(.footnote).foregroundStyle(Theme.subtle)
                Text(verbatim: r.status).font(.headline)
                if let detail = r.detail { Text(verbatim: detail) }
            }
        }
    }
}

@OpenUIName("Tracking")
@OpenUIComponent
struct CWTracking: View {
    var kind: String
    var title: String
    var updates: [CWReading]
    var asOf: String
    var source: String?
    private var ordered: [CWReading] {
        let f = ISO8601DateFormatter()
        let stamps = updates.compactMap { f.date(from: $0.when) }
        guard stamps.count == updates.count else { return updates }
        return updates.indices.sorted { stamps[$0] < stamps[$1] }.map { updates[$0] }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: title).font(.headline)
            CodeTimeline(rows: ordered)
            CodeSnapshot(subject: kind + " " + title, time: asOf, source: source)
        }
    }
}

@OpenUIName("Weather")
@OpenUIComponent
struct CWWeather: View {
    var place: String
    var now: String
    var forecast: [CWReading]
    var asOf: String
    var source: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: place).font(.headline)
            Text(verbatim: now.isEmpty ? phoneText("Observation unavailable") : now).font(.title2.bold())
            CodeTimeline(rows: forecast)
            CodeSnapshot(subject: "Weather in " + place, time: asOf, source: source)
        }
    }
}

@OpenUIName("Scoreboard")
@OpenUIComponent
struct CWScoreboard: View {
    var home: String
    var away: String
    var status: String
    var asOf: String
    var homeScore: Double?
    var awayScore: Double?
    var source: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: status).font(.footnote.weight(.medium))
            HStack {
                Text(verbatim: home).frame(maxWidth: .infinity, alignment: .leading)
                if let a = homeScore, let b = awayScore {
                    Text(verbatim: VisualWords.number(a) + " – " + VisualWords.number(b)).font(.title2.bold()).monospacedDigit()
                }
                Text(verbatim: away).frame(maxWidth: .infinity, alignment: .trailing)
            }.font(.headline)
            CodeSnapshot(subject: home + " versus " + away, time: asOf, source: source)
        }
    }
}

@OpenUIName("Places")
@OpenUIComponent
struct CWPlaces: View {
    var pins: [CWPin]
    var asOf: String
    var source: String?
    private var valid: [BasicPart.Item] {
        pins.compactMap {
            guard abs($0.latitude) <= 90, abs($0.longitude) <= 180 else { return nil }
            return BasicPart.Item(title: $0.title, caption: $0.detail, url: $0.url, file: nil, lat: $0.latitude, lon: $0.longitude)
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !valid.isEmpty { BasicPlaces(rows: valid, accent: nil) }
            if valid.count < pins.count { Text("Some coordinates are unavailable").font(.footnote) }
            ForEach(pins.indices, id: \.self) { i in CodeLink(url: pins[i].url, label: pins[i].title) }
            CodeSnapshot(subject: pins.map(\.title).joined(separator: ", "), time: asOf, source: source)
        }
    }
}

@OpenUIName("Route")
@OpenUIComponent
struct CWRoute: View {
    var title: String
    var routes: [CWItem]
    var asOf: String
    var source: String?
    var body: some View {
        VStack(alignment: .leading) {
            CodeResults(title: title, items: routes, mode: "grid")
            CodeSnapshot(subject: "Routes for " + title, time: asOf, source: source)
        }
    }
}

@OpenUIName("Offers")
@OpenUIComponent
struct CWOffers: View {
    var kind: String
    var title: String
    var items: [CWItem]
    var asOf: String
    var source: String?
    var body: some View {
        VStack(alignment: .leading) {
            CodeResults(title: title, items: items, mode: kind == "flights" ? "carousel" : "list")
            Text("Check availability and terms at the source.").font(.footnote)
            CodeSnapshot(subject: kind + " " + title, time: asOf, source: source)
        }
    }
}

@OpenUIName("Reservation")
@OpenUIComponent
struct CWReservation: View {
    var title: String
    var date: String
    var party: Double
    var slots: [CWItem]
    var asOf: String
    var source: String?
    @State private var day: String? = nil
    @State private var guests: Double? = nil
    @State private var selected: Int? = nil

    var body: some View {
        let count = guests ?? party
        let when = day ?? date
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: title).font(.headline)
            CodeDay(label: phoneText("Date"), day: Binding(get: { when }, set: { day = $0; selected = nil }))
            Stepper(phoneText("Guests · {0}", VisualWords.number(count)), value: Binding(get: { count }, set: { guests = $0; selected = nil }), in: 1...100)
            if count == party && date == when {
                if slots.isEmpty { Text("No confirmed times") }
                VisualFlow {
                    ForEach(slots.indices, id: \.self) { i in
                        Button(slots[i].title) { selected = i }.buttonStyle(.bordered)
                    }
                }
                if let selected, slots.indices.contains(selected) {
                    let slot = slots[selected]
                    Text(verbatim: slot.title + " · " + slot.summary)
                    CodeLink(url: slot.url, label: phoneText("Review on site"))
                    Text("No reservation made").font(.footnote)
                }
                CodeSnapshot(subject: "Availability at \(title) on \(date) for \(VisualWords.number(count)) guests", time: asOf, source: source)
            } else {
                CodeAsk(label: phoneText("Check availability"), message: "Check public availability at \(title) on \(when) for \(VisualWords.number(count)) guests. Do not book.")
            }
        }
    }
}
