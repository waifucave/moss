// A small app for the simulator tool's check on a real simulator (scripts/acceptance/simulator-real.ts): a field, buttons, two of one name, a switch,
// a disabled button, a long press, a list longer than the screen, a second page to pinch and a link that opens the app.
import SwiftUI
import UIKit.UIGestureRecognizerSubclass

@main
struct SampleApp: App {
  var body: some Scene { WindowGroup { Home() } }
}

/** Every touch the app gets, in its log, as each change of the field: the check reads them when a row is red. It takes part in no gesture. */
final class TouchLog: UIGestureRecognizer {
  private func say(_ what: String, _ touches: Set<UITouch>, _ event: UIEvent) {
    guard let t = touches.first else { return }
    NSLog("TOUCH %@ x=%.0f y=%.0f of=%d at=%.3f", what, t.location(in: view).x, t.location(in: view).y, event.allTouches?.count ?? 0, t.timestamp)
  }
  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { say("began", touches, event) }
  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) { say("moved", touches, event) }
  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { say("ended", touches, event); state = .failed }
  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { say("cancelled", touches, event); state = .failed }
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
          .onChange(of: name) { NSLog("TEXT %ld characters", name.count) }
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
      .onAppear {
        guard let window = (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.windows.first, !(window.gestureRecognizers ?? []).contains(where: { $0 is TouchLog }) else { return }
        let log = TouchLog()
        log.cancelsTouchesInView = false
        log.delaysTouchesEnded = false
        window.addGestureRecognizer(log)
      }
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
