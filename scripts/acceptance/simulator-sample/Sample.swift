// A small app for the simulator tool's check on a real simulator (scripts/acceptance/simulator-real.ts): a field, buttons, two of one name, a switch,
// a disabled button, a long press, a list longer than the screen, a second page to pinch and a link that opens the app.
import SwiftUI
import UIKit.UIGestureRecognizerSubclass

@main
struct SampleApp: App {
  var body: some Scene { WindowGroup { Home() } }
}

/** Follow UITouch identity, including simultaneous lifts. A recognizer that can be prevented
 *  stops hearing the touches as soon as the real pan or pinch wins. */
final class TouchLog: UIGestureRecognizer {
  private var ids: [ObjectIdentifier: Int] = [:]
  private var next = 0
  private static let file: FileHandle? = {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("sample-touches.log")
    FileManager.default.createFile(atPath: url.path, contents: nil)
    return try? FileHandle(forWritingTo: url)
  }()
  static func mark(_ line: String) {
    let record = "\(Int64(Date().timeIntervalSince1970 * 1000)) \(line)\n"
    file?.write(Data(record.utf8))
  }
  override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
  override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
  private func say(_ what: String, _ touches: Set<UITouch>, _ event: UIEvent) {
    for t in touches.sorted(by: { $0.location(in: view).x < $1.location(in: view).x }) {
      let key = ObjectIdentifier(t)
      if what == "began" { next += 1; ids[key] = next }
      let id = ids[key] ?? -1
      let samples = what == "moved" ? (event.coalescedTouches(for: t) ?? [t]) : [t]
      for sample in samples {
        let p = sample.location(in: view)
        Self.mark("\(what) \(id) \(Int(p.x.rounded())) \(Int(p.y.rounded())) \(Int64(sample.timestamp * 1000))")
      }
      if what == "ended" || what == "cancelled" { ids.removeValue(forKey: key) }
    }
    if ids.isEmpty { Self.mark("idle"); state = .failed }
  }
  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { say("began", touches, event) }
  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) { say("moved", touches, event) }
  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { say("ended", touches, event) }
  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { say("cancelled", touches, event) }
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
      .onAppear {
        TouchLog.mark("home")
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
      .gesture(MagnifyGesture().onEnded {
        zoom = $0.magnification > 1.2 ? "larger" : "smaller"
        TouchLog.mark("pinch-\(zoom)")
      })
      .onAppear { TouchLog.mark("second") }
      .onDisappear { TouchLog.mark("back") }
      .navigationTitle("Second")
  }
}
