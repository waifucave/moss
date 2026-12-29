import Charts
import OpenUI
import SwiftUI

struct CodeDatum: Identifiable {
    let id: Int
    let x: Double
    let y: Double
    let series: Int
    let run: Int
}

struct CodePlot: View {
    let title: String
    let points: [CWPoint]
    var line = true
    var xName: String?
    var yName: String?
    var latest = false
    @State private var selection: Double? = nil
    private var data: [CodeDatum] {
        var run = 0
        return points.indices.compactMap { i in
            guard let y = points[i].y, y.isFinite, points[i].x.isFinite else { run += 1; return nil }
            return CodeDatum(id: i, x: points[i].x, y: y, series: 0, run: run)
        }
    }
    var body: some View {
        let shown = data
        let last = max(0, points.count - 1)
        let index = min(last, Int(selection ?? (latest ? Double(last) : 0)))
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: title).font(.headline)
            if shown.isEmpty { Text("No readings available") }
            else {
                Chart(shown) { p in
                    if line {
                        LineMark(x: .value("x", p.x), y: .value("y", p.y), series: .value("Run", p.run))
                    }
                    PointMark(x: .value("x", p.x), y: .value("y", p.y)).symbolSize(index == p.id ? 85 : 25)
                }.foregroundStyle(Color.primary).frame(height: 185)
                if last > 0 {
                    StepSlider(value: Binding(get: { Double(index) }, set: { selection = $0 }), range: 0...Double(last), step: 1) { EmptyView() }
                        .accessibilityLabel("Inspect point")
                }
                let p = points[index]
                let value = p.y.map(VisualWords.number) ?? phoneText("Unavailable")
                Text(verbatim: [p.label, (xName ?? "x") + " " + VisualWords.number(p.x), (yName ?? "y") + " " + value].compactMap { $0 }.joined(separator: " · "))
                    .monospacedDigit().font(.footnote)
                if shown.count != points.count { Text("\(points.count - shown.count) missing").font(.caption) }
            }
        }
    }
}

@OpenUIName("Plot")
@OpenUIComponent
struct CWPlot: View {
    var title: String
    var points: [CWPoint]
    var kind: String?
    var xLabel: String?
    var yLabel: String?
    var body: some View {
        CodePlot(title: title, points: points, line: kind == "line", xName: xLabel, yName: yLabel)
    }
}

@OpenUIName("Stock")
@OpenUIComponent
struct CWStock: View {
    var title: String
    var prices: [CWPoint]
    var asOf: String
    var source: String?
    @State private var recent = false
    var body: some View {
        let sorted = prices.sorted { $0.x < $1.x }
        VStack(alignment: .leading) {
            if sorted.count > 5 {
                Picker("Range", selection: $recent) { Text("All").tag(false); Text("Last five").tag(true) }.pickerStyle(.segmented)
            }
            CodePlot(title: title, points: recent ? Array(sorted.suffix(5)) : sorted, yName: phoneText("Price"), latest: true).id(recent)
            CodeSnapshot(subject: title, time: asOf, source: source)
        }
    }
}

@OpenUIName("Breakdown")
@OpenUIComponent
struct CWBreakdown: View {
    var title: String
    var parts: [CWSlice]
    var kind: String
    @State private var ranked = false
    var body: some View {
        let values = parts.compactMap(\.amount).filter(\.isFinite)
        let total = values.reduce(0, +)
        let order = ranked ? parts.sorted { ($0.amount ?? -.infinity) > ($1.amount ?? -.infinity) } : parts
        let pie = kind == "pie"
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: title).font(.headline)
            if pie && (values.contains(where: { $0 < 0 }) || total <= 0 || !total.isFinite) {
                Text("No positive breakdown available")
            } else {
                if pie {
                    Chart(parts.indices, id: \.self) { i in
                        if let amount = parts[i].amount, amount > 0 {
                            SectorMark(angle: .value("Amount", amount), innerRadius: .ratio(0.66), angularInset: 1)
                                .foregroundStyle(Color.primary.opacity(1 - Double(i % 5) * 0.16))
                        }
                    }.frame(height: 160)
                } else {
                    Button(ranked ? phoneText("Original order") : phoneText("Largest first")) { ranked.toggle() }.font(.subheadline)
                }
                ForEach(order.indices, id: \.self) { i in
                    let part = order[i]
                    HStack {
                        Text(verbatim: part.label)
                        Spacer()
                        if let amount = part.amount {
                            Text(verbatim: VisualWords.number(amount) + (pie ? String(format: " · %.1f%%", amount / total * 100) : ""))
                        } else { Text(phoneText("Unavailable")) }
                    }.font(.subheadline).monospacedDigit()
                    if !pie, let amount = part.amount {
                        let lo = min(0, values.min() ?? 0)
                        let hi = max(0, values.max() ?? 0)
                        let span = hi > lo ? hi - lo : 1
                        GeometryReader { geo in
                            Capsule().frame(width: geo.size.width * abs(amount) / span)
                                .offset(x: geo.size.width * (min(amount, 0) - lo) / span)
                        }.frame(height: 8)
                    }
                }
            }
        }
    }
}

@OpenUIName("Equation")
@OpenUIComponent
struct CWEquation: View {
    var tex: String
    var body: some View {
        Text(verbatim: codeNotation(tex)).font(.system(.title2, design: .serif)).textSelection(.enabled).accessibilityLabel(tex)
    }
}

@OpenUIName("Grapher")
@OpenUIComponent
struct CWGrapher: View {
    var expressions: [String]
    @State private var changes: [Int: String] = [:]
    @State private var added = 0
    @State private var radius = 10.0

    private func equation(_ i: Int) -> String { changes[i] ?? (i < expressions.count ? expressions[i] : "x") }
    private func samples(_ count: Int) -> [CodeDatum] {
        var data: [CodeDatum] = []
        for i in 0..<count {
            guard let f = CodeExpression.parse(equation(i)) else { continue }
            var run = i * 1000
            for j in -100...100 {
                let x = Double(j) * radius / 100
                let y = f(x)
                if !y.isFinite || abs(y) > radius { run += 1; continue }
                data.append(CodeDatum(id: data.count, x: x, y: y, series: i, run: run))
            }
        }
        return data
    }
    var body: some View {
        let count = min(3, expressions.count + added)
        VStack(alignment: .leading, spacing: 10) {
            ForEach(0..<count, id: \.self) { i in
                HStack {
                    Text(verbatim: [phoneText("Solid"), phoneText("Dashed"), phoneText("Dotted")][i] + " · y =").font(.footnote)
                    TextField("Expression", text: Binding(get: { equation(i) }, set: { changes[i] = $0 }))
                        .textInputAutocapitalization(.never).autocorrectionDisabled().textFieldStyle(.roundedBorder)
                }
                if CodeExpression.parse(equation(i)) == nil { Text("Check expression").font(.caption) }
            }
            Chart(samples(count)) { point in
                LineMark(x: .value("x", point.x), y: .value("y", point.y), series: .value("Run", point.run))
                    .lineStyle(StrokeStyle(lineWidth: 2, dash: VisualTheme.dashes[point.series]))
            }.chartXScale(domain: -radius...radius).chartYScale(domain: -radius...radius)
                .foregroundStyle(Color.primary).frame(height: 220)
            VisualFlow {
                Button("Add function") { added += 1 }.disabled(count >= 3)
                Button("Zoom in") { radius /= 2 }.disabled(radius <= 0.1)
                Button("Zoom out") { radius *= 2 }.disabled(radius >= 1000)
            }.buttonStyle(.bordered)
        }
    }
}

@OpenUIName("Trajectory")
@OpenUIComponent
struct CWTrajectory: View {
    var speed: Double
    var angle: Double
    @State private var velocity: Double? = nil
    @State private var degrees: Double? = nil
    var body: some View {
        let v = velocity ?? min(100, max(1, speed))
        let a = degrees ?? min(89, max(1, angle))
        let rise = v * sin(a * .pi / 180)
        let time = 2 * rise / 9.81
        let distance = v * cos(a * .pi / 180) * time
        let height = rise * rise / 19.62
        VStack(alignment: .leading) {
            Text(verbatim: phoneText("Speed · {0} m/s", VisualWords.number(v)))
            Slider(value: Binding(get: { v }, set: { velocity = $0 }), in: 1...100, step: 1).accessibilityLabel("Speed")
            Text(verbatim: phoneText("Angle · {0}°", VisualWords.number(a)))
            Slider(value: Binding(get: { a }, set: { degrees = $0 }), in: 1...89, step: 1).accessibilityLabel("Angle")
            Chart(0...80, id: \.self) { i in
                let t = Double(i) / 80
                LineMark(x: .value("Distance", distance * t), y: .value("Height", 4 * height * t * (1-t)))
            }.chartXScale(domain: 0...(v*v/9.81)).chartYScale(domain: 0...(v*v/19.62))
                .foregroundStyle(Color.primary).frame(height: 170)
            Text(verbatim: phoneText("Range {0} m · Peak {1} m · Flight {2} s", String(format: "%.2f", distance), String(format: "%.2f", height), String(format: "%.2f", time))).font(.footnote)
        }
    }
}
