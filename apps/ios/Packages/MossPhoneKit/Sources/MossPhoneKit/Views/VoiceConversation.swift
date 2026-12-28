import SwiftUI

extension Bot {
    @MainActor var voiceAccent: String? {
        CardPalette.customPin(face?.color) ?? CardPalette.botAccent(name: name, face: face)
    }
}

struct VoiceConversation: View {
    private let title: String
    private let environment: String?
    private let botClient: (any VoiceTalkClient)?
    @State private var available: Bool?
    @State private var model: VoiceConversationModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene

    init(client: EngineClient, row: SessionRow) {
        title = row.title ?? row.untitled
        environment = row.computer
        botClient = nil
        _model = State(initialValue: VoiceConversationModel(client: client, session: row.id))
    }

    init(client: any VoiceTalkClient, bot: Bot) {
        title = bot.name
        environment = bot.computer
        botClient = client
        #if DEBUG
        if client is FakeEngineClient {
            _model = State(initialValue: VoiceConversationModel(client: client, bot: bot, permit: { true }, make: { SilentTalkDevice() }))
            return
        }
        #endif
        _model = State(initialValue: VoiceConversationModel(client: client, bot: bot))
    }

    var body: some View {
        List {
            Section {
                Label(Sealed.visible(title), moss: .voiceWave)
                    .font(.headline).frame(minHeight: 44)
                if let environment { LabeledContent("Environment", value: Sealed.visible(environment)) }
            }
            Section {
                switch model.phase {
                case .ready:
                    if botClient == nil { Text("Start to speak with this session.") }
                    else if available == nil { ProgressView("Connecting voice") }
                    else if available == false { Text("Check Voice in Settings on your linked environment.") }
                case .asking: ProgressView("Waiting for microphone access")
                case .opening: ProgressView("Connecting voice")
                case .permission: Text("Allow microphone access in Settings to use voice.")
                case .failed: Text("Voice stopped. Check the link and voice provider on your environment.")
                case .ended: Text("Voice conversation ended.")
                case .live:
                    Text(model.muted ? phoneText("Microphone muted") : phoneText("Listening")).accessibilityAddTraits(.updatesFrequently)
                    Button(model.muted ? phoneText("Unmute") : phoneText("Mute"), moss: model.muted ? .microphoneOff : .microphone) {
                        model.toggleMute()
                    }.frame(minHeight: 44)
                }
                if model.phase == .live || model.phase == .opening || model.phase == .asking {
                    if botClient == nil || model.phase != .live {
                        Button("End voice conversation", role: .destructive) { model.stop() }.frame(minHeight: 44)
                    }
                } else if botClient == nil || available == true {
                    Button(phoneText("Start voice conversation"), moss: .microphone) { Task { await model.begin() } }
                        .frame(minHeight: 44).disabled(scene != .active)
                }
            } footer: {
                if botClient != nil {
                    Text("Your linked environment sends audio to your chosen voice provider. Your words become chat messages. Voice stays on when the screen locks or you use another app. Close this sheet to end it.")
                } else {
                    Text("Your linked environment sends audio to the voice provider you chose. Your words become session messages. Approvals still need a tap. Leaving this screen ends voice.")
                }
            }
        }
        .navigationTitle("Voice conversation").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if botClient != nil {
                ToolbarItem(placement: .confirmationAction) {
                    if model.phase == .live {
                        Button("End", role: .destructive) { model.stop(); dismiss() }
                    } else {
                        Button("Done") { dismiss() }
                    }
                }
            }
        }
        .task(id: scene) {
            guard scene == .active, let botClient, model.phase == .ready else { return }
            let ready = (try? await botClient.voiceReady()) == true
            if !Task.isCancelled { available = ready }
        }
        .onChange(of: scene) { _, phase in
            if phase != .active { model.leaveForeground(background: phase == .background) }
        }
        .onDisappear { model.stop() }
    }
}
