import SwiftUI

extension CodeTab {
    static let icons: [(CodeTab, String, String)] = [
        (.home, "Home", "house"), (.canvas, "Canvas", "square.grid.2x2"),
        (.environments, "Environments", "desktopcomputer")
    ]
}

struct ShardPreview: View {
    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                FormHeader("Conversation header")
                VStack(spacing: -12) {
                    SessionShard(working: true, size: BotTopBar.faceSize)
                    Text("Session").font(.headline)
                        .padding(.horizontal, 16).padding(.vertical, 6)
                        .glassEffect(.regular, in: .capsule)
                }
                FormHeader("Home").padding(.top, 22)
                ShardFrame(size: BotTopBar.faceSize, time: nil)
                Text("What shall we work on?").font(.headline).foregroundStyle(Theme.subtle)
                FormHeader("Tab row").padding(.top, 22)
                PhoneTabRow(selection: .constant(CodeTab.home), items: CodeTab.icons, shardChoice: .home)
                    .allowsHitTesting(false)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Shard on the Home tab")
            }
            .frame(maxWidth: .infinity).padding(.vertical, 24)
        }
        .navigationTitle("Shard")
        .navigationBarTitleDisplayMode(.inline)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
    }
}
