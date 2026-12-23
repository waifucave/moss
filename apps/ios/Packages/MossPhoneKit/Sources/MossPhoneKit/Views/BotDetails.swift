import SwiftUI

struct BotPreferences: View {
    let bot: Bot
    let simulated: Bool
    let onLookSaved: (String, String) -> Void
    @State private var model: SettingsModel
    @Environment(\.dismiss) private var dismiss

    init(bot: Bot, client: any EngineClient, simulated: Bool, onLookSaved: @escaping (String, String) -> Void) {
        self.onLookSaved = onLookSaved
        self.bot = bot
        self.simulated = simulated
        _model = State(initialValue: SettingsModel(client: client, app: .moss))
    }

    var body: some View {
        SettingsScreen(model: model, appName: "MOSS", bot: bot, onLookSaved: onLookSaved, simulatedCamera: simulated,
                       onUnpaired: { dismiss() }, onDone: { dismiss() })
    }
}
