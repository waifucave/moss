import Charts
import SwiftUI

/// What each day used, as bars in the page's width; the day tapped, or the latest, in words above them. A screen reader reads each day.
struct UsageChart: View {
    let days: [UsageDay]
    @State private var chosen: String?
    private var shown: UsageDay? { days.first { $0.key == chosen } ?? days.last }

    var body: some View {
        let most = days.map(\.value).max() ?? 0
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: shown?.words ?? "").monospacedDigit().fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("usage-day-chosen")
            Chart(days) { day in
                // A day with little use still has a bar one can see.
                BarMark(x: .value("Day", day.key), y: .value("Used", day.value > 0 ? max(day.value, most * 0.02) : 0))
                    .foregroundStyle(day.key == shown?.key ? Color.primary : Theme.subtle.opacity(0.55))
                    .accessibilityLabel(Text(verbatim: day.date))
                    .accessibilityValue(Text(verbatim: day.amount))
            }
            .chartXScale(domain: days.map(\.key))
            .chartYScale(domain: 0...max(most, .leastNonzeroMagnitude))
            .chartXAxis(.hidden)
            .chartYAxis(.hidden)
            .chartOverlay { proxy in
                GeometryReader { space in
                    Rectangle().fill(.clear).contentShape(.rect)
                        .onTapGesture { at in
                            guard let plot = proxy.plotFrame, let key = proxy.value(atX: at.x - space[plot].origin.x, as: String.self) else { return }
                            chosen = key
                        }
                        .accessibilityHidden(true)
                }
            }
            .frame(height: 120)
            .accessibilityIdentifier("usage-chart")
            HStack {
                Text(verbatim: days.first?.date ?? "")
                Spacer(minLength: 8)
                if days.count > 1 { Text(verbatim: days.last?.date ?? "") }
            }
            .font(.footnote).foregroundStyle(Theme.subtle).lineLimit(1).minimumScaleFactor(0.5).accessibilityHidden(true)
        }
    }
}
