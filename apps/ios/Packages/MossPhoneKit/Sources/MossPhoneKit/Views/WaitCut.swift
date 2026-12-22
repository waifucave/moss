import SwiftUI

/// Temporary: leaves one part of the conversation out, to find what the clipped-text check never gets past.
enum WaitCut {
    static func has(_ part: String) -> Bool { ProcessInfo.processInfo.arguments.contains("-cut-" + part) }
}
extension View {
    @ViewBuilder func uncut(_ part: String) -> some View { if WaitCut.has(part) { EmptyView() } else { self } }
}
