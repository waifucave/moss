// A small app for the simulator tool's check on a real simulator (scripts/acceptance/simulator-real.ts): a field, buttons, two of one name, a switch,
// a disabled button, a long press, a list longer than the screen, a second page to pinch and a link that opens the app.
import SwiftUI

@main
struct SampleApp: App {
  var body: some Scene { WindowGroup { Home() } }
}

struct Home: View {
  @State private var name = ""
  @State private var greeting = "Nobody yet"
  @State private var loud = false
  @State private var link = "none"
  @State private var held = 0

  var body: some View {
    NavigationStack {
      List {
        Text(greeting).accessibilityIdentifier("greeting")
        TextField("Your name", text: $name).accessibilityIdentifier("name-field").autocorrectionDisabled().textInputAutocapitalization(.never)
        Button("Greet") { greeting = "Hello, \(name)" }
        Toggle("Loud", isOn: $loud)
        Button("Not now") {}.disabled(true)
        HStack {
          Button("Delete") { greeting = "First gone" }.buttonStyle(.bordered)
          Button("Delete") { greeting = "Second gone" }.buttonStyle(.bordered)
        }
        Text("Hold me \(held)").frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle()).onLongPressGesture(minimumDuration: 0.6) { held += 1 }
        Text("Link \(link)")
        NavigationLink("More") { Second() }
        ForEach(1..<41) { Text("Row \($0)") }
      }
      .navigationTitle("Sample")
      .onOpenURL { link = $0.host() ?? "empty" }
    }
  }
}

struct Second: View {
  @State private var zoom = "as it was"

  var body: some View {
    Text("Size \(zoom)")
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .contentShape(Rectangle())
      .gesture(MagnifyGesture().onEnded { zoom = $0.magnification > 1.2 ? "larger" : "smaller" })
      .navigationTitle("Second")
  }
}
