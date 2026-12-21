import SwiftUI

struct BasicPlaces: View {
    let rows: [BasicPart.Item]
    let accent: String?
    @State private var picked = 0
    @State private var zoom: Int?
    @State private var requested = false
    @State private var loading = false
    @State private var tiles: [Tile] = []
    private struct Tile: Identifiable {
        let x: Int, y: Int
        let image: UIImage
        var id: String { "\(x),\(y)" }
    }
    private func point(_ i: Int, _ level: Int) -> CGPoint {
        let n = exp2(Double(level))
        let p = rows[i]
        return CGPoint(x: ((p.lon ?? 0) + 180) * n / 360,
                       y: (1 - asinh(tan((p.lat ?? 0) * .pi / 180)) / .pi) * n / 2)
    }
    private var initial: Int {
        let n = (1...15).reversed().first { level in
            let first = point(0, level)
            return rows.indices.allSatisfy {
                let p = point($0, level)
                return abs(p.x - first.x) < 0.45 && abs(p.y - first.y) < 0.32
            }
        }
        return n ?? 1
    }
    var body: some View {
        let level = zoom ?? initial
        let selected = min(picked, rows.count - 1)
        let center = point(selected, level)
        VStack(alignment: .leading, spacing: 8) {
            GeometryReader { rect in
                let x = rect.size.width / 2, y = rect.size.height / 2
                ZStack {
                    Theme.softButton
                    Canvas { canvas, size in
                        var grid = Path()
                        for column in stride(from: 0.0, through: size.width, by: 32) {
                            grid.move(to: CGPoint(x: column, y: 0))
                            grid.addLine(to: CGPoint(x: column, y: size.height))
                        }
                        for row in stride(from: 0.0, through: size.height, by: 32) {
                            grid.move(to: CGPoint(x: 0, y: row))
                            grid.addLine(to: CGPoint(x: size.width, y: row))
                        }
                        canvas.stroke(grid, with: .color(Color.primary.opacity(0.10)), lineWidth: 0.5)
                    }.accessibilityHidden(true)
                    ForEach(tiles) { tile in
                        Image(uiImage: tile.image).resizable().frame(width: 256, height: 256)
                            .position(x: x + (CGFloat(tile.x) + 0.5 - center.x) * 256, y: y + (CGFloat(tile.y) + 0.5 - center.y) * 256)
                            .accessibilityHidden(true)
                    }
                    ForEach(rows.indices, id: \.self) { i in
                        let p = point(i, level)
                        Button { picked = i } label: {
                            Text("\(i + 1)").font(.subheadline.bold()).frame(width: 32, height: 32)
                                .foregroundStyle(i == selected ? CardPalette.reply(accent, .ink) : Color.primary)
                                .background(i == selected ? CardPalette.reply(accent) : Color(uiColor: .systemBackground), in: Circle())
                        }.buttonStyle(.plain).accessibilityHidden(true)
                            .position(x: x + (p.x - center.x) * 256, y: y + (p.y - center.y) * 256)
                            .zIndex(i == selected ? 1 : 0)
                    }
                }
                .overlay(alignment: .topTrailing) {
                    VStack {
                        Button { zoom = level + 1 } label: { Image(systemName: "plus") }.disabled(level >= 18).accessibilityLabel("Zoom in")
                        Button { zoom = level - 1 } label: { Image(systemName: "minus") }.disabled(level <= 1).accessibilityLabel("Zoom out")
                    }.buttonStyle(.glass).padding(8)
                }
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .task(id: "\(requested)-\(selected)-\(level)-\(rect.size.width)") {
                    guard requested else { return }
                    tiles = []; loading = true
                    let count = 1 << level
                    for i in Int(floor(center.x - x / 256))...Int(floor(center.x + x / 256)) {
                        for j in Int(floor(center.y - y / 256))...Int(floor(center.y + y / 256)) where j >= 0 && j < count {
                            guard !Task.isCancelled else { return }
                            let u = "https://tile.openstreetmap.org/\(level)/\((i + count) % count)/\(j).png"
                            guard let url = URL(string: u) else { continue }
                            var request = URLRequest(url: url, timeoutInterval: 8)
                            request.setValue("MOSS-iOS/1.0 (+https://github.com/waifucave/moss)", forHTTPHeaderField: "User-Agent")
                            guard let (data, response) = try? await URLSession.shared.data(for: request),
                                  response.mimeType == "image/png", data.count <= 524288, let image = UIImage(data: data), !Task.isCancelled else { continue }
                            tiles.append(Tile(x: i, y: j, image: image))
                        }
                    }
                    if !Task.isCancelled { loading = false }
                }
            }.frame(height: 206)
            if !tiles.isEmpty {
                Link("© OpenStreetMap contributors", destination: URL(string: "https://www.openstreetmap.org/copyright")!).font(.caption)
            } else if loading {
                Text("Loading streets").font(.footnote)
            } else {
                Button(requested ? "Streets unavailable · Reset map" : "Show streets with OpenStreetMap") { requested.toggle() }.font(.footnote)
            }
            ForEach(rows.indices, id: \.self) { i in
                Button { picked = i } label: {
                    HStack {
                        Text("\(i + 1)").monospacedDigit()
                        VStack(alignment: .leading) {
                            Text(verbatim: rows[i].title ?? "").font(.body.weight(.medium)).foregroundStyle(Color(uiColor: .label))
                            if let text = rows[i].caption { Text(verbatim: text).foregroundStyle(BasicReplyView.detailColor).font(.footnote) }
                        }
                        Spacer()
                        if i == selected { Image(systemName: "checkmark") }
                    }.frame(minHeight: 44).contentShape(Rectangle())
                }.multilineTextAlignment(.leading).accessibilityAddTraits(i == selected ? .isSelected : [])
            }
        }
    }
}
