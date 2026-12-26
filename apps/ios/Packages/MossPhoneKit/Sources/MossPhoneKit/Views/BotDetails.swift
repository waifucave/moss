import SwiftUI

struct BotPreferences: View {
    let bot: Bot
    /// Its look and its name, a page of their own; else its settings.
    let look: Bool
    let simulated: Bool
    let onLookSaved: (String, String) -> Void
    @State private var model: SettingsModel
    @Environment(\.dismiss) private var dismiss

    init(bot: Bot, look: Bool = false, client: any EngineClient, simulated: Bool, onLookSaved: @escaping (String, String) -> Void) {
        self.onLookSaved = onLookSaved
        self.bot = bot
        self.look = look
        self.simulated = simulated
        _model = State(initialValue: SettingsModel(client: client, app: .moss))
    }

    var body: some View {
        SettingsScreen(model: model, appName: "MOSS", bot: bot, botLook: look, onLookSaved: onLookSaved, simulatedCamera: simulated,
                       onUnpaired: { dismiss() }, onDone: { dismiss() })
    }
}
