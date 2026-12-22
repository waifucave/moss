import SwiftUI

/// Temporary: the smallest view the system's clipped-text check never gets past.
struct ClipScene: View {
    let page: String
    @State private var text = ""
    @State private var edges = TranscriptEdges()
    private var n: Int { Int(page.dropFirst(5)) ?? 0 }

    var name: some View {
        Text("Alpha").font(.headline)
    }
    @ViewBuilder var field: some View {
        ZStack {
            if n == 3 { Text("Message") } else { Text("Message").accessibilityHidden(true) }
            if n == 1 { TextField("", text: $text) } else { TextField("", text: $text, axis: .vertical).textFieldStyle(.plain) }
        }.padding()
    }
    var body: some View {
        switch n {
        case 1, 2, 3: VStack { name; Spacer(); field }
        case 4: ScrollView { Text("One line of a chat") }.safeAreaInset(edge: .top) { name }.safeAreaInset(edge: .bottom) { field }
        case 5: ScrollView { Text("One line of a chat") }.safeAreaBar(edge: .top) { name }.safeAreaBar(edge: .bottom) { field }
        case 6: ScrollView { Text("One line of a chat") }
                .safeAreaBar(edge: .top) { VStack { name }.accessibilityElement(children: .ignore).accessibilityLabel("Alpha") }
                .safeAreaBar(edge: .bottom) { field }
        case 7: ScrollView { Text("One line of a chat") }
                .safeAreaBar(edge: .top) { VStack { name.padding().background { TranscriptGlass(interaction: edges.top) } }.accessibilityElement(children: .ignore).accessibilityLabel("Alpha") }
                .safeAreaBar(edge: .bottom) { field.background { TranscriptGlass(interaction: edges.bottom) } }
        case 8: ScrollView { Text("One line of a chat") }
                .safeAreaBar(edge: .top) { name.padding().glassEffect(.regular, in: .capsule) }
                .safeAreaBar(edge: .bottom) { field.glassEffect(.regular, in: .capsule) }
        default: VStack { name; Spacer(); Text("Message") }
        }
    }
}
