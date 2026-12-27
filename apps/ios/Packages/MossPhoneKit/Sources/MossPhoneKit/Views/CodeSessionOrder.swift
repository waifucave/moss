import SwiftUI

enum CodeSessionOrder: String, CaseIterable {
    case priority = "Priority", project = "By folder", time = "By time", label = "By label"

    var symbol: MossIcon {
        switch self {
        case .priority: .bell
        case .project: .folder
        case .time: .clock
        case .label: .tag
        }
    }

    func ordered(_ rows: [SessionRow], waiting: Set<String>, newestFirst: Bool) -> [SessionRow] {
        func rank(_ row: SessionRow) -> Int {
            if waiting.contains(row.id) || row.badge == .needsYou { return 0 }
            switch row.badge {
            case .failed: return 1
            case .running, .waiting: return 2
            default: return 3
            }
        }
        return rows.sorted { a, b in
            if (a.pinned == true) != (b.pinned == true) { return a.pinned == true }
            if self == .label, a.label != b.label {
                if a.label == nil { return false }
                if b.label == nil { return true }
                return (a.label ?? "").localizedStandardCompare(b.label ?? "") == .orderedAscending
            }
            if self == .priority, rank(a) != rank(b) { return rank(a) < rank(b) }
            if a.updatedAt == b.updatedAt { return a.id < b.id }
            return newestFirst ? a.updatedAt > b.updatedAt : a.updatedAt < b.updatedAt
        }
    }
}

struct CodeSessionOrderMenu: View {
    @Binding var order: CodeSessionOrder
    @Binding var newestFirst: Bool

    var body: some View {
        Section {
            Picker("Order", selection: $order) {
                ForEach(CodeSessionOrder.allCases, id: \.self) { choice in
                    Label(phoneText(choice.rawValue), moss: choice.symbol, size: CodeMark.menuSide).tag(choice)
                }
            }.pickerStyle(.inline)
        }
        Section {
            Toggle(isOn: $newestFirst) { Label(phoneText("Newest first"), moss: .sort, size: CodeMark.menuSide) }
        }
    }
}
