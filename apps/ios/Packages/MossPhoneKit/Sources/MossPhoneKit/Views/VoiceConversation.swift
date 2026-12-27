import SwiftUI

struct VoiceConversation: View {
    private let row: SessionRow
    @State private var model: VoiceConversationModel
    @Environment(\.scenePhase) private var scene

    init(client: EngineClient, row: SessionRow) {
        self.row = row
        _model = State(initialValue: VoiceConversationModel(client: client, session: row.id))
    }

    var body: some View {
        List {
            Section {
                Label(Sealed.visible(row.title ?? row.untitled), moss: .voiceWave)
                    .font(.headline).frame(minHeight: 44)
                LabeledContent("Environment", value: Sealed.visible(row.computer))
            }
            Section {
                switch model.phase {
                case .ready: Text("Start to speak with this session.")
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
                    Button("End voice conversation", role: .destructive) { model.stop() }.frame(minHeight: 44)
                } else {
                    Button(phoneText("Start voice conversation"), moss: .microphone) { Task { await model.begin() } }
                        .frame(minHeight: 44).disabled(scene != .active)
                }
            } footer: {
                Text("Your linked environment sends audio to the voice provider you chose. Your words become session messages. Approvals still need a tap. Leaving this screen ends voice.")
            }
        }
        .navigationTitle("Voice conversation").navigationBarTitleDisplayMode(.inline)
        .onChange(of: scene) { _, phase in
            if phase == .background || (phase != .active && model.phase != .asking) { model.stop() }
        }
        .onDisappear { model.stop() }
    }
}
