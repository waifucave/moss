import Charts
import SwiftUI

// Bar and line charts with Swift Charts (Apple's own; no new dependency): the desktop's charts.tsx in native form.
// A series wears one of four neutral shades, or, when it has a colour (the bot's for the first, the next palette names for
// the rest, or the agent's own pick: `CardPalette.seriesColours`), that colour; lines keep their dashes and bars their own
// shade step, so hue is never the only difference. A legend shows when there is more than one series. The chart is one
// accessibility element whose label is the desktop's spoken summary.
struct VisualChart: View {
    let kind: VisualStrings.ChartKind
    let labels: [String]
    let series: [VASeries]
    let title: String?
    @Environment(\.visualAccent) private var accent

    /// Each series' colour name: its own pick, else (with a bot's accent) the accent and the next names in the fixed order.
    private var hues: [String?] { CardPalette.seriesColours(accent: accent, picks: series.map { $0.color?.rawValue }) }

    /// A series' colour: its name's value (a bar's or a swatch's stepped toward the text colour, three steps), else its neutral shade.
    private func look(_ i: Int, stepped: Bool) -> Color {
        guard let name = hues[i] else { return VisualTheme.series[i % VisualTheme.series.count] }
        return CardPalette.reply(name, step: stepped ? i % 3 : 0)
    }

    /// The labels the x axis shows: the bot's, else 1, 2, 3… for as many values as the longest series has.
    private var names: [String] {
        let count = Swift.max(labels.count, series.map(\.values.count).max() ?? 0)
        return labels.isEmpty ? (0..<count).map { String($0 + 1) } : labels
    }

    private struct Point: Identifiable {
        let id: Int
        let label: String
        let series: String
        let index: Int
        let value: Double
    }

    private var points: [Point] {
        var out: [Point] = []
        let names = self.names
        for (si, s) in series.enumerated() {
            for (i, v) in s.values.enumerated() where i < names.count && v.isFinite {
                out.append(Point(id: out.count, label: names[i], series: "\(si + 1). \(s.name)", index: si, value: v))
            }
        }
        return out
    }

    var body: some View {
        let keys = series.enumerated().map { "\($0.offset + 1). \($0.element.name)" }
        let colours = series.indices.map { look($0, stepped: kind == .bar) }
        VStack(alignment: .leading, spacing: 8) {
            if let title, !title.isEmpty {
                Text(verbatim: title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.primary)
            }
            Chart(points) { p in
                if kind == .bar {
                    BarMark(x: .value("Label", p.label), y: .value("Value", p.value))
                        .foregroundStyle(by: .value("Series", p.series))
                        .position(by: .value("Series", p.series))
                        .cornerRadius(4)
                } else {
                    LineMark(x: .value("Label", p.label), y: .value("Value", p.value))
                        .foregroundStyle(by: .value("Series", p.series))
                        .lineStyle(by: .value("Series", p.series))
                    PointMark(x: .value("Label", p.label), y: .value("Value", p.value))
                        .foregroundStyle(by: .value("Series", p.series))
                        .symbolSize(26)
                }
            }
            .chartXScale(domain: names)
            .chartXAxis {
                AxisMarks(values: names) { value in
                    AxisValueLabel {
                        if let label = value.as(String.self) {
                            Text(verbatim: label).font(.caption).fadesWhenLong(wrapLines: 1, alwaysFade: true)
                        }
                    }
                }
            }
            .chartForegroundStyleScale(domain: keys, range: colours)
            .chartLineStyleScale(domain: keys, range: keys.indices.map { StrokeStyle(lineWidth: 2, dash: VisualTheme.dashes[$0 % VisualTheme.dashes.count]) })
            .chartLegend(.hidden)
            .frame(height: 180)
            if series.count > 1 {
                VisualFlow(spacing: 12) {
                    ForEach(series.indices, id: \.self) { i in
                        HStack(spacing: 6) {
                            RoundedRectangle(cornerRadius: 2).fill(colours[i]).frame(width: 10, height: 10)
                            Text(verbatim: series[i].name).font(.caption).foregroundStyle(Color.primary)
                        }
                    }
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(VisualStrings.chart(kind, title: title, series: series.map(\.name), labels: names))
        .accessibilityAddTraits(.isImage)
    }
}
