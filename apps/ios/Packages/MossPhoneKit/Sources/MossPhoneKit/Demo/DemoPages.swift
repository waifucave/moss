import SwiftUI

/// The two switches belong to this visit. Nothing schedules work or asks a device for access.
@MainActor @Observable final class DemoExamples {
    var fares = true
    var morning = true
}
extension EnvironmentValues {
    @Entry var demoExamples: DemoExamples? = nil
}

struct DemoExamplePage: View {
    @Bindable var examples: DemoExamples
    var routine = false

    var body: some View {
        List {
            Section {
                if routine {
                    Toggle(isOn: Binding(get: { examples.fares && examples.morning }, set: { examples.morning = $0 })) {
                        Text("Check the morning trains to the coast")
                        Text("Every day at 8:00")
                    }.disabled(!examples.fares).accessibilityIdentifier("demo-morning")
                } else {
                    Toggle(isOn: $examples.fares) {
                        Text("Train fares")
                        Text("Lets Poppy check train prices.")
                    }.accessibilityIdentifier("demo-fares")
                }
            } header: {
                Text(routine ? "Poppy" : phoneText("Installed plugins"))
            } footer: {
                if routine {
                    if !examples.fares { Text("Turn on Train fares in Plugins to use this routine.") }
                    else { Text("Demo only. No checks run and no reminders are sent.") }
                } else { Text("Changes here last until you leave the demo.") }
            }
        }
        .tint(.primary)
    }
}

/// A real screen or call would require a paired environment. Never start discovery, capture or retries.
struct DemoConnection: View {
    var voice = false
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        ContentUnavailableView {
            Label(voice ? phoneText("Voice conversation") : phoneText("Screen"), moss: voice ? .voiceWave : .monitor, size: 44)
        } description: {
            Text(voice ? phoneText("Voice conversations need a paired environment. You can type a message in the demo.") :
                    phoneText("Pair this phone with your own environment to see and control its screen. The demo has no live screen."))
            Text("Leave the demo and tap Get started to pair.")
        }
        .toolbar { ScreenClose { dismiss() } }
    }
}

/// The instructions entered while making a bot can be read and edited here.
struct DemoBotTask: View {
    let bot: Bot
    let engine: DemoEngineClient
    let close: () -> Void
    @State private var draft = ""
    @State private var saved: String?

    var body: some View {
        Form {
            Section {
                TextField("What should it do?", text: $draft, axis: .vertical)
                    .lineLimit(3...10).disabled(saved == nil)
            } header: { Text("Instructions") } footer: {
                Text("Changes here last until you leave the demo.")
            }
        }
        .navigationTitle(bot.name)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: close) }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { Task { await engine.saveTask(draft, for: bot.id); close() } }
                    .disabled(saved == nil || draft == saved)
            }
        }
        .task(id: bot.id) {
            let text = await engine.task(for: bot.id)
            guard !Task.isCancelled else { return }
            draft = text; saved = text
        }
    }
}
