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
        VStack(spacing: 0) {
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
            .frame(height: 236).clipShape(RoundedRectangle(cornerRadius: 20))
            ForEach(rows.indices, id: \.self) { i in
                Button {
                    picked = i
                    camera = .region(MKCoordinateRegion(center: coordinate(i), latitudinalMeters: 950, longitudinalMeters: 950))
                } label: {
                    HStack(spacing: 12) {
                        Text("\(i + 1)").font(.subheadline.bold()).monospacedDigit().frame(width: 30, height: 30)
                            .background(CardPalette.reply(accent).opacity(i == picked ? 0.18 : 0.06), in: Circle())
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: rows[i].title ?? "").font(.body.weight(.medium)).foregroundStyle(Color(uiColor: .label))
                            if let text = rows[i].caption { Text(verbatim: text).foregroundStyle(BasicReplyView.detailColor).font(.footnote) }
                        }
                        Spacer()
                        if i == picked { Image(systemName: "checkmark") }
                    }.frame(minHeight: 54).contentShape(Rectangle())
                }.multilineTextAlignment(.leading).accessibilityAddTraits(i == picked ? .isSelected : [])
                if i < rows.count - 1 { Divider().padding(.leading, 42) }
            }
            Button("Show all places") { camera = .automatic }.font(.subheadline)
        }
    }
}
