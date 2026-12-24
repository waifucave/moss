import MapKit
import SwiftUI

struct BasicPlaces: View {
    let rows: [BasicPart.Item]
    let accent: String?
    @State private var picked = 0
    @State private var camera: MapCameraPosition = .automatic

    private func coordinate(_ i: Int) -> CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: rows[i].lat ?? 0, longitude: rows[i].lon ?? 0)
    }

    var body: some View {
        BlockColumn {
            Map(position: $camera, interactionModes: [.pan, .zoom]) {
                ForEach(rows.indices, id: \.self) { i in
                    Annotation(rows[i].title ?? "", coordinate: coordinate(i), anchor: .bottom) {
                        Button { picked = i } label: {
                            Text("\(i + 1)").font(.headline.monospacedDigit()).frame(width: 34, height: 34)
                                .foregroundStyle(i == picked ? CardPalette.reply(accent, .ink) : Color.primary)
                                .background(i == picked ? CardPalette.reply(accent) : Color(uiColor: .systemBackground), in: Circle())
                                .overlay(Circle().stroke(.background, lineWidth: 2))
                                .shadow(color: .black.opacity(0.18), radius: 4, y: 2)
                        }.buttonStyle(.plain).accessibilityLabel(rows[i].title ?? "")
                    }
                }
            }
            .mapStyle(.standard(emphasis: .muted, pointsOfInterest: .excludingAll))
            .frame(height: 236).clipShape(BubbleRim.shape).bubbleRim()
            ForEach(rows.indices, id: \.self) { i in place(i) }
        }
    }

    /// A place looks as a link does: its number, its name and a line under it. The block shows it on the map; the arrow opens it in Apple Maps.
    private func place(_ i: Int) -> some View {
        let title = rows[i].title ?? "", on = i == picked
        return HStack(spacing: 0) {
            Button {
                picked = i
                withAnimation { camera = .region(MKCoordinateRegion(center: coordinate(i), latitudinalMeters: 950, longitudinalMeters: 950)) }
            } label: {
                HStack(spacing: 12) {
                    Text("\(i + 1)").font(.subheadline.weight(.semibold)).monospacedDigit().frame(minWidth: 26, minHeight: 26)
                        .foregroundStyle(on ? CardPalette.reply(accent, .ink) : Color.primary)
                        .background(on ? CardPalette.reply(accent) : Color.primary.opacity(0.12), in: Circle())
                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: title).font(.body.weight(.medium)).foregroundStyle(Color.primary).fadesWhenLong(wrapLines: 1)
                        if let caption = rows[i].caption { Text(verbatim: caption).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.leading, ChatRhythm.horizontal).padding(.vertical, 11).frame(minHeight: 60).contentShape(.rect)
            }
            .buttonStyle(.plain).multilineTextAlignment(.leading).accessibilityAddTraits(on ? .isSelected : []).accessibilityHint("Shows it on the map")
            Button {
                let item = MKMapItem(location: CLLocation(latitude: rows[i].lat ?? 0, longitude: rows[i].lon ?? 0), address: nil)
                item.name = title
                item.openInMaps()
            } label: {
                MossGlyph(.open, size: 17).foregroundStyle(Theme.subtle).frame(width: 17 + 2 * ChatRhythm.horizontal).frame(maxHeight: .infinity).contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityLabel("Open \(title) in Maps")
        }
        .fixedSize(horizontal: false, vertical: true)
        .background(Color(uiColor: .systemBackground), in: BubbleRim.shape).bubbleRim()
    }
}
