import CoreText
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Where a column's cells stand.
enum ColumnEnd: String, Equatable, Hashable, Sendable { case start, center, end }

/// One row of a table as the parser gives it: its cells by column, whether it is the heads, and the writer's alignment of each column.
struct TableRow: Equatable, Sendable {
    var cells: [AttributedString]
    var header: Bool
    var ends: [ColumnEnd?]

    /// Read from a cell's presentation: the table around it knows how many columns there are.
    init?(_ parts: [PresentationIntent.IntentType]) {
        var columns: [PresentationIntent.TableColumn] = [], header = false
        for part in parts {
            switch part.kind {
            case .tableHeaderRow: header = true
            case .table(let all): if columns.isEmpty { columns = all }
            default: break
            }
        }
        guard !columns.isEmpty else { return nil }
        cells = Array(repeating: AttributedString(), count: columns.count)
        self.header = header
        ends = columns.map { switch $0.alignment { case .center: .center; case .right: .end; default: nil } }
    }
}

/// A table's words, its columns set: a column of numbers at the end, so they can be compared; any other as the writer says, else at the
/// start. The first column says what a row is about, and stays at the start. The rules are the desktop's (`replyTables.ts`) and
/// Android's (`MarkdownTables`); bubble-cases.json is the table all three are read against.
struct BotTableWords: Hashable {
    let head: [AttributedString]
    let rows: [[AttributedString]]
    let ends: [ColumnEnd]
    var columns: Int { ends.count }

    init(head: [AttributedString], rows: [[AttributedString]], own: [ColumnEnd?]) {
        self.head = head; self.rows = rows
        ends = own.indices.map { at in
            let column = rows.map { row in row.indices.contains(at) ? Self.words(row[at]) : "" }
            let number = at > 0 && own[at] != .center && column.contains(where: Self.isNumber) && column.allSatisfy { Self.isNumber($0) || Self.isNothing($0) }
            return number ? .end : own[at] ?? .start
        }
    }
    /// The table these blocks begin with; nil when they begin with anything else.
    init?(_ blocks: [MarkdownBlock]) {
        guard let first = blocks.first?.row, first.header else { return nil }
        self.init(head: first.cells, rows: blocks.dropFirst().prefix { $0.row?.header == false }.compactMap { $0.row?.cells }, own: first.ends)
    }

    static func words(_ cell: AttributedString) -> String { String(cell.characters).trimmingCharacters(in: .whitespacesAndNewlines) }
    static func spoken(_ cell: AttributedString) -> String { cell.spoken.trimmingCharacters(in: .whitespacesAndNewlines) }
    var spokenHeading: String { phoneText("Table: ") + head.map(Self.spoken).joined(separator: ", ") }
    private static func isNumber(_ s: String) -> Bool {
        s.range(of: #"^[~≈<>≤≥±+−-]*\s?[$€£¥₹]?\s?[+−-]?\d[\d.,:/'’\s]*(?:[%$€£¥₹×°]|\p{L}{1,4})?$"#, options: .regularExpression) != nil
    }
    private static func isNothing(_ s: String) -> Bool { s.range(of: #"^(?:[-–—?]|[nN]/?[aA])?$"#, options: .regularExpression) != nil }

    /// A row as it is read out: what it is about, then each cell after its head.
    func said(_ row: [AttributedString]) -> String {
        row.indices.compactMap { i in
            let cell = Self.spoken(row[i]), name = head.indices.contains(i) ? Self.spoken(head[i]) : ""
            return cell.isEmpty ? nil : name.isEmpty ? cell : "\(name): \(cell)"
        }.joined(separator: ". ")
    }

    /// How wide the columns are, their padding left out: as wide as what is in them where there is `room`; else the columns of words
    /// give way, never under their longest word nor so far that a cell becomes a tower of lines; and where that isn't enough the table is
    /// wider than the room, with a first column that leaves the others most of it. `natural`: each column on one line; `word`: its
    /// longest word; `numbers`: what never wraps; `letter`: a letter's usual width; `view`: what the
    /// first column could take of what is seen, and `pad` what the next one keeps free around it.
    static func widths(natural: [CGFloat], word: [CGFloat], numbers: [Bool], room: CGFloat, letter: CGFloat, view: CGFloat? = nil, pad: CGFloat = 0) -> [CGFloat] {
        guard !natural.isEmpty, natural.count == word.count, natural.count == numbers.count else { return [] }
        let all = natural.reduce(0, +)
        if all <= room { return natural }
        func least(_ i: Int, _ letters: CGFloat) -> CGFloat {
            numbers[i] ? natural[i] : min(natural[i], max(min(word[i], 24 * letter), letters * letter, min(natural[i] / 5, 30 * letter)))
        }
        let low = natural.indices.map { least($0, 12) }, spare = room - low.reduce(0, +)
        if spare >= 0 { return low.indices.map { low[$0] + spare * (natural[$0] - low[$0]) / (all - low.reduce(0, +)) } }
        // Close to fitting, the widest give way first, never the one that says what a row is about: a few words on two lines are read
        // sooner than what is out of sight.
        let two = natural.indices.map { numbers[$0] ? natural[$0] : $0 == 0 ? low[0] : min(low[$0], max(min(word[$0], 24 * letter), natural[$0] / 2)) }
        if two.reduce(0, +) <= room {
            func cut(_ at: CGFloat) -> [CGFloat] { natural.indices.map { min(natural[$0], max(two[$0], at)) } }
            var fits: CGFloat = 0, over = natural.max() ?? 0
            for _ in 0..<24 { let at = (fits + over) / 2; if cut(at).reduce(0, +) <= room { fits = at } else { over = at } }
            return cut(fits)
        }
        // Beside the first there is always room for a whole column of words.
        let view = view ?? room, first = min(natural[0], max(view * 0.42, min(word[0], room * 0.6))), beside = max(view - first - pad, 12 * letter)
        return natural.indices.map { $0 == 0 ? first : numbers[$0] ? natural[$0] : min(least($0, 18), beside) }
    }

    /// How far the columns of a table wider than its `room` stand apart, so that its edge cuts a column and one sees that there is more: as
    /// near the usual (`gaps`' first) as does it. `edge`: the table's own sides; `seen`: how much of the cut column is to be seen.
    static func gap(_ widths: [CGFloat], room: CGFloat, edge: CGFloat, gaps: [CGFloat], seen: CGFloat) -> CGFloat {
        gaps.first { gap in
            var x = edge
            return widths.indices.contains { i in
                let start = x
                x += widths[i] + 2 * gap
                return i > 0 && start <= room - seen && start + widths[i] > room
            }
        } ?? gaps.first ?? 0
    }
}

/// The columns of one table at one text size and room. Measured once: a table is drawn again as it moves.
final class TableMeasure {
    let widths: [CGFloat]
    private final class Key: NSObject {
        let words: BotTableWords, size: DynamicTypeSize, room: CGFloat, view: CGFloat
        init(_ words: BotTableWords, _ size: DynamicTypeSize, _ room: CGFloat, _ view: CGFloat) { self.words = words; self.size = size; self.room = room; self.view = view }
        override var hash: Int { var h = Hasher(); h.combine(words); h.combine(size); h.combine(room); return h.finalize() }
        override func isEqual(_ other: Any?) -> Bool { (other as? Key).map { $0.words == words && $0.size == size && $0.room == room && $0.view == view } ?? false }
    }
    nonisolated(unsafe) private static let kept: NSCache<Key, TableMeasure> = { let c = NSCache<Key, TableMeasure>(); c.countLimit = 64; return c }()

    static func of(_ words: BotTableWords, size: DynamicTypeSize, room: CGFloat, view: CGFloat, pad: CGFloat) -> TableMeasure {
        let key = Key(words, size, room, view)
        if let hit = kept.object(forKey: key) { return hit }
        let made = TableMeasure(words, size, room, view, pad)
        kept.setObject(made, forKey: key)
        return made
    }

    private init(_ words: BotTableWords, _ size: DynamicTypeSize, _ room: CGFloat, _ view: CGFloat, _ pad: CGFloat) {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
        let cell = UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: traits), small = UIFont.preferredFont(forTextStyle: .footnote, compatibleWith: traits)
        let digits = UIFont(descriptor: cell.fontDescriptor.addingAttributes([.featureSettings: [[UIFontDescriptor.FeatureKey.type: kNumberSpacingType, UIFontDescriptor.FeatureKey.selector: kMonospacedNumbersSelector]]]), size: cell.pointSize)
        func wide(_ text: AttributedString, _ base: UIFont, _ weight: UIFont.Weight) -> CGFloat {
            var sum: CGFloat = 0
            for run in text.runs {
                if let formula = run[ReplyFormulaKey.self], let drawing = FormulaDrawing.of(formula, letters: base.pointSize, dark: false) { sum += drawing.image.size.width; continue }
                let how = run.inlinePresentationIntent ?? [], size = run.swiftUI.font == nil ? base.pointSize : small.pointSize
                let strong = how.contains(.stronglyEmphasized) ? UIFont.Weight.bold : weight
                // The figures of a cell are all of one width, in every weight.
                let set = base === digits ? UIFont.monospacedDigitSystemFont(ofSize: size, weight: strong) : UIFont.systemFont(ofSize: size, weight: strong)
                let font = how.contains(.code) ? UIFont.monospacedSystemFont(ofSize: size, weight: strong) : strong == .regular ? base.withSize(size) : set
                sum += (String(text[run.range].characters) as NSString).size(withAttributes: [.font: font]).width
            }
            return sum == 0 ? 0 : ceil(sum) + 2
        }
        /// Each word with its own look; a line may also end after a hyphen.
        func longest(_ text: AttributedString, _ base: UIFont, _ weight: UIFont.Weight) -> CGFloat {
            var most: CGFloat = 0, from = text.startIndex
            for i in text.characters.indices where (text.characters[i].isWhitespace || text.characters[i] == "-") && text[i..<text.characters.index(after: i)].runs.first?[ReplyFormulaKey.self] == nil {
                let end = text.characters[i] == "-" ? text.characters.index(after: i) : i
                most = max(most, wide(AttributedString(text[from..<end]), base, weight))
                from = text.characters.index(after: i)
            }
            return max(most, wide(AttributedString(text[from...]), base, weight))
        }
        func column(_ at: Int, _ measure: (AttributedString, UIFont, UIFont.Weight) -> CGFloat) -> CGFloat {
            let head = words.head.indices.contains(at) ? measure(words.head[at], small, .semibold) : 0
            return words.rows.reduce(head) { $1.indices.contains(at) ? max($0, measure($1[at], digits, at == 0 ? .medium : .regular)) : $0 }
        }
        let all = 0..<words.columns
        /// A column that holds a formula wider than words ever make it keeps all of it in sight.
        func formulas(_ at: Int) -> Bool {
            ([words.head] + words.rows).contains { row in
                row.indices.contains(at) && row[at].runs.contains { run in
                    run[ReplyFormulaKey.self].flatMap { FormulaDrawing.of($0, letters: cell.pointSize, dark: false) }.map { $0.image.size.width > cell.pointSize * 6 } ?? false
                }
            }
        }
        widths = BotTableWords.widths(natural: all.map { column($0, wide) }, word: all.map { column($0, longest) }, numbers: words.ends.enumerated().map { $1 == .end || formulas($0) }, room: room, letter: cell.pointSize * 0.54, view: view, pad: pad)
    }
}

/// Code uses the same measured cells, frozen column, scrolling and accessible rows as a bot.
struct CodeTable: View {
    let words: BotTableWords
    @Environment(\.threadHead) private var top
    @Environment(\.dynamicTypeSize) private var size
    @State private var room: CGFloat?
    @State private var heads: CGFloat = 0

    var body: some View {
        let kept = words.rows.count >= BotTable.long && !size.isAccessibilitySize
        let line = Color.primary.opacity(0.13)
        BotTable(words: words, edge: 10, keepsHeads: kept, headsHigh: { heads = $0 }, code: true, available: room)
            .background(Color(uiColor: .systemBackground))
            .overlay {
                Rectangle().strokeBorder(line, lineWidth: 1)
                    .visualEffect { [top, heads] border, place in
                        border.offset(y: kept ? min(max(0, top - place.frame(in: .global).minY), max(0, place.size.height - heads)) : 0)
                    }
            }
            .mask {
                Rectangle().visualEffect { [top, heads] mask, place in
                    mask.offset(y: kept ? min(max(0, top - place.frame(in: .global).minY), max(0, place.size.height - heads)) : 0)
                }
            }
            .overlay(alignment: .bottom) { if kept { line.frame(height: 1) } }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text(verbatim: words.spokenHeading),
                                isEnabled: size.isAccessibilitySize && !words.rows.isEmpty)
            .accessibilityIdentifier("code-table")
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { if $0 > 0 { room = $0 } }
    }
}

/// A bot's table in a bubble of its own: the bubble's ground, with the table to its edges. A long one that is scrolled past keeps its
/// heads under the bot's name, and its ground's top edge with them.
struct TableBubble: View {
    let words: BotTableWords
    @State private var heads: CGFloat = 0
    @Environment(\.pageBounds) private var bounds
    @Environment(\.threadHead) private var threadHead
    var body: some View {
        let limit = threadHead > 0 ? threadHead : BotTable.top(bounds), kept = words.rows.count >= BotTable.long
        BotTable(words: words, edge: ChatRhythm.horizontal, keepsHeads: kept, headsHigh: { heads = $0 })
            .clipShape(RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous))
            .replyBubble(style: .bubbles, wide: true, horizontal: 0, vertical: 0, rim: true)
            .modifier(CutAtTop(on: kept, limit: limit, heads: heads))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("bot-table")
    }
}

private struct CutAtTop: ViewModifier {
    let on: Bool, limit: CGFloat, heads: CGFloat
    func body(content: Content) -> some View {
        if on {
            content.mask {
                RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous).visualEffect { [limit, heads] shape, place in
                    shape.offset(y: min(max(0, limit - place.frame(in: .global).minY), max(0, place.size.height - heads)))
                }
            }
            // The rim goes over the ground's edge where it is now.
            .overlay {
                BubbleRim.line.visualEffect { [limit, heads] line, place in
                    let down = min(max(0, limit - place.frame(in: .global).minY), max(0, place.size.height - heads))
                    return line.offset(y: down).opacity(down > 0 ? 1 : 0)
                }
                .clipShape(BubbleRim.shape)
            }
        } else { content }
    }
}

/// A table: columns as wide as what is in them, a line between rows and no grid. Wider than its room it moves sideways by itself: the
/// first column, which says what a row is about, stays, and the far edge fades while there is more. At the largest text sizes there is
/// no room for columns: each row is a list of its own, a head beside every value.
struct BotTable: View {
    let words: BotTableWords
    /// How far the words stand from the table's sides, and how much of the page's width isn't the table's.
    var edge: CGFloat = 0
    var taken: CGFloat = ChatRhythm.horizontal * 2
    var keepsHeads = false
    var headsHigh: ((CGFloat) -> Void)? = nil
    var code = false
    var available: CGFloat? = nil
    @Environment(\.threadHead) private var threadHead
    private var ground: Color { code ? Color(uiColor: .systemBackground) : Theme.botBubble }
    private var raised: Color { code ? Theme.softButton : Theme.botBubble }
    @Environment(\.pageBounds) private var bounds
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.openURL) private var openURL
    @State private var moved = false
    @State private var ended = false

    /// The room beside a column; and what it may be so that the edge of a wide table cuts one (`BotTableWords.gap`).
    static let gap: CGFloat = 10, gaps: [CGFloat] = [10, 9, 11, 8, 12, 7, 13, 14, 15], shade: CGFloat = 10, fade: CGFloat = 28
    /// From this many rows on the heads are kept in sight.
    static let long = 9
    /// The bot header's fallback position when the conversation has not been measured.
    static func top(_ page: CGRect) -> CGFloat { page.minY + BotTopBar.faceSize + 24 }

    #if DEBUG
    /// A picture's table shows its last column.
    private static let endFirst = ProcessInfo.processInfo.arguments.contains { $0.hasPrefix("basic-table-") && $0.hasSuffix("-end") }
    #else
    private static let endFirst = false
    #endif

    var body: some View {
        if size.isAccessibilitySize || words.columns == 0 { lists } else { columns }
    }

    private func before(_ column: Int, _ gap: CGFloat = BotTable.gap) -> CGFloat { column == 0 ? edge : gap }
    private func after(_ column: Int, _ gap: CGFloat = BotTable.gap) -> CGFloat { column == words.columns - 1 ? edge : gap }

    private var columns: some View {
        let page = bounds.isEmpty ? 393 : bounds.width
        let proposed = (code ? min(page, ReadingColumn.width) : page) - 2 * ComposerMetrics.chatSide - (edge > 0 ? 0 : taken)
        let room = max(1, available ?? max(120, proposed))
        let pads = (0..<words.columns).reduce(0) { $0 + before($1) + after($1) }
        let widths = TableMeasure.of(words, size: size, room: room - pads, view: room - before(0) - after(0), pad: Self.gap + edge).widths
        let wider = widths.reduce(pads, +) > room + 0.5
        let gap = wider ? BotTableWords.gap(widths, room: room, edge: edge, gaps: Self.gaps, seen: 34) : Self.gap
        let total = widths.indices.reduce(0) { $0 + before($1, gap) + widths[$1] + after($1, gap) }
        return ScrollView(.horizontal, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 0) {
                if !words.head.isEmpty { heads(widths, gap) }
                ForEach(words.rows.indices, id: \.self) { row($0, widths, gap) }
            }
            .coordinateSpace(.named("bot-table"))
        }
        .scrollDisabled(!wider)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .defaultScrollAnchor(Self.endFirst ? .trailing : .leading)
        .onScrollGeometryChange(for: [Bool].self) { [$0.contentOffset.x > 1, $0.contentOffset.x + $0.containerSize.width >= $0.contentSize.width - 1] } action: { _, now in
            moved = now[0]; ended = now[1]
        }
        .frame(width: min(total, room))
        .mask {
            HStack(spacing: 0) {
                Rectangle()
                LinearGradient(colors: [.black, .black.opacity(wider && !ended ? 0 : 1)], startPoint: .leading, endPoint: .trailing).frame(width: Self.fade)
            }
        }
        .overlay(alignment: .trailing) {
            LinearGradient(colors: [.primary.opacity(0), .primary.opacity(wider && !ended ? 0.1 : 0)], startPoint: .leading, endPoint: .trailing)
                .frame(width: Self.fade / 2).allowsHitTesting(false).accessibilityHidden(true)
        }
    }

    private func heads(_ widths: [CGFloat], _ gap: CGFloat) -> some View {
        let limit = threadHead > 0 ? threadHead : Self.top(bounds), keeps = keepsHeads
        return line(words.head, widths, gap, bottom: true) { cell, _ in
            CellWords(words: cell, letters: .footnote).font(.footnote.weight(.semibold)).foregroundStyle(code ? Color.primary : Theme.subtle)
        }
        .background(raised)
        .overlay(alignment: .bottom) { Color.primary.opacity(code ? 0.13 : 0.2).frame(height: 1) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words.spokenHeading)
        .accessibilityAddTraits(.isHeader)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headsHigh?($0) }
        .visualEffect { [limit, keeps] heads, place in
            let whole = place.bounds(of: .named("bot-table"))?.height ?? 0
            return heads.offset(y: keeps ? min(max(0, limit - place.frame(in: .global).minY), max(0, whole - place.size.height)) : 0)
        }
        .zIndex(2)
    }

    private func row(_ at: Int, _ widths: [CGFloat], _ gap: CGFloat) -> some View {
        let cells = words.rows[at], last = at == words.rows.count - 1
        let links = cells.flatMap { $0.runs.compactMap(\.link) }
        return line(cells, widths, gap, bottom: false) { cell, column in
            CellWords(words: cell, letters: .subheadline).font(.subheadline.weight(column == 0 ? .medium : .regular)).monospacedDigit().foregroundStyle(.primary).tint(Theme.link)
        }
        .overlay(alignment: .bottom) { if !last { Color.primary.opacity(code ? 0.13 : 0.09).frame(height: 1) } }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words.said(cells))
        .accessibilityActions { ForEach(links.indices, id: \.self) { i in Button("Open " + Markdown.host(of: links[i])) { openURL(links[i]) } } }
        .accessibilityIdentifier(code ? "code-table-row" : "bot-table-row")
    }

    /// SwiftUI counts the full image above the line, including the part it then lowers.
    /// Use the same offset for a tall formula in a heading and in an ordinary cell.
    static func baselineOffsets(_ cells: [AttributedString], letters: UIFont.TextStyle, size: DynamicTypeSize) -> [CGFloat] {
        guard cells.contains(where: \.hasFormula) else { return [] }
        let points = FormulaWords.points(letters, size)
        let ascender = UIFont.systemFont(ofSize: points).ascender
        let rises = cells.map { max(ascender, $0.formulasRise(letters: points)) }
        let most = rises.max() ?? 0
        return rises.map { most - $0 }
    }

    /// The cells of a row side by side. The first stays where it is while the others go under it.
    private func line<Cell: View>(_ cells: [AttributedString], _ widths: [CGFloat], _ gap: CGFloat, bottom: Bool, @ViewBuilder cell: @escaping (AttributedString, Int) -> Cell) -> some View {
        let offsets = Self.baselineOffsets(cells, letters: bottom ? .footnote : .subheadline, size: size)
        let alignment: Alignment = bottom && offsets.isEmpty ? .bottom : .top
        return HStack(alignment: .top, spacing: 0) {
            ForEach(widths.indices, id: \.self) { column in
                let end = (code && column == 0) || !words.ends.indices.contains(column) ? ColumnEnd.start : words.ends[column]
                let shown = cell(cells.indices.contains(column) ? cells[column] : AttributedString(), column)
                    .multilineTextAlignment(end == .start ? .leading : end == .center ? .center : .trailing)
                    .lineLimit(end == .end ? 1 : nil)
                    .fixedSize(horizontal: end == .end, vertical: true)
                    .frame(width: widths[column], alignment: end == .start ? .leading : end == .center ? .center : .trailing)
                    .padding(.leading, before(column, gap)).padding(.trailing, after(column, gap))
                    .padding(.top, code ? 6 : 9).padding(.bottom, code ? 6 : (bottom ? 7 : 9))
                    .padding(.top, offsets.indices.contains(column) ? offsets[column] : 0)
                    .frame(maxHeight: .infinity, alignment: alignment)
                    .overlay(alignment: .trailing) {
                        if code && column + 1 < words.columns { Color.primary.opacity(0.13).frame(width: 1) }
                    }
                if column == 0 {
                    shown.background(bottom ? raised : ground, in: Rectangle())
                        .overlay(alignment: .trailing) {
                            LinearGradient(colors: [bottom ? raised : ground, (bottom ? raised : ground).opacity(0)], startPoint: .leading, endPoint: .trailing)
                                .frame(width: Self.shade).offset(x: Self.shade).opacity(moved ? 1 : 0).allowsHitTesting(false)
                        }
                        .visualEffect { first, place in first.offset(x: max(0, -place.frame(in: .scrollView(axis: .horizontal)).minX)) }
                        .zIndex(1)
                } else { shown }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var headingOnly: AttributedString {
        var line = AttributedString()
        for (index, cell) in words.head.enumerated() {
            if index > 0 { line.append(AttributedString(", ")) }
            line.append(cell)
        }
        return line
    }

    private var lists: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(words.rows.indices, id: \.self) { at in
                let cells = words.rows[at]
                if at > 0 { Color.primary.opacity(0.16).frame(height: 1) }
                VStack(alignment: .leading, spacing: 8) {
                    if let first = cells.first, !first.characters.isEmpty { CellWords(words: first, letters: .body, alone: true).font(.body.weight(.semibold)) }
                    ForEach(cells.indices.dropFirst(), id: \.self) { column in
                        if !cells[column].characters.isEmpty {
                            VStack(alignment: .leading, spacing: 0) {
                                if words.head.indices.contains(column) { CellWords(words: words.head[column], letters: .footnote, alone: true).font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle) }
                                CellWords(words: cells[column], letters: .body, alone: true).font(.body).tint(Theme.link)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(words.said(cells))
                .accessibilityIdentifier(code ? "code-table-row" : "bot-table-row")
            }
            // Nothing written under them yet.
            if words.rows.isEmpty {
                CellWords(words: headingOnly, letters: .footnote, alone: true)
                    .font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle)
                    .accessibilityElement(children: .ignore).accessibilityLabel(words.spokenHeading)
                    .accessibilityAddTraits(.isHeader)
            }
        }
        .padding(.horizontal, edge).padding(.vertical, edge > 0 ? ChatRhythm.vertical : 0)
    }
}

/// A cell's words, the formulas in them drawn. `alone`: one wider than the page has a line of its own, to be moved sideways.
private struct CellWords: View {
    let words: AttributedString
    let letters: UIFont.TextStyle
    var alone = false
    @Environment(\.pageBounds) private var bounds
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        if !words.hasFormula { Text(words) }
        else if alone { FormulaWords(words: words, letters: letters, room: max(120, min(bounds.isEmpty ? 393 : bounds.width, 760) - 60)) { Text($0) } }
        else { Text.formulas(words, letters: FormulaWords.points(letters, size), dark: scheme == .dark) { Text($0) } }
    }
}

extension ChatMessage {
    /// The message with the table it ends in made whole while it is still being written (`Markdown.wholeTable`).
    var withWholeTable: ChatMessage { var m = self; m.text = Markdown.wholeTable(text); return m }
}

extension Markdown {
    /// A row's cells as written; a bar after a backslash belongs to its cell.
    private static func cells(_ line: Substring) -> [String] {
        var out: [String] = [], cell = "", escaped = false
        let s = Array(line.trimmingCharacters(in: .whitespaces))
        for (i, ch) in s.enumerated() {
            if ch == "|", !escaped {
                if i > 0 { out.append(cell.trimmingCharacters(in: .whitespaces)) }
                cell = ""
                if i == s.count - 1, i > 0 { return out }
            } else { cell.append(ch) }
            escaped = ch == "\\" && !escaped
        }
        out.append(cell.trimmingCharacters(in: .whitespaces))
        return out
    }

    /// The answer with the table it ends in made whole while it is still being written: the heads stand as soon as they come, and the bars
    /// and dashes under them are never seen as words. Any other text as it is.
    static func wholeTable(_ text: String) -> String {
        func fits(_ s: some StringProtocol, _ pattern: String) -> Bool { s.range(of: pattern, options: .regularExpression) != nil }
        guard text.contains("|") else { return text }
        var end = text[...]
        while let last = end.last, last.isWhitespace { end.removeLast() }
        let lines = end.split(separator: "\n", omittingEmptySubsequences: false), bar = #"^ {0,3}\|"#, dashes = "^:?-+:?$"
        guard let last = lines.last, fits(last, bar), !fits(text, #"\n[ \t]*\n[ \t]*$"#) else { return text }
        var top = lines.count - 1
        while top > 0, fits(lines[top - 1], bar) { top -= 1 }
        let before = lines[..<top], own = Array(lines[top...])
        if before.filter({ fits($0, "^ {0,3}(?:`{3}|~{3})") }).count % 2 == 1 { return text }
        if own.count == 1 {
            if last.trimmingCharacters(in: .whitespaces) == "|" { return before.joined(separator: "\n") }
            // The size of a number, not a head: |x| = 3.
            if fits(last, #"^\s*\|[^|\s]+\|\s*[^|\s\w]"#) { return text }
        }
        if own.count > 2 { return last.trimmingCharacters(in: .whitespaces) == "|" ? lines.dropLast().joined(separator: "\n") : text }
        let heads = cells(own[0]), rule = own.count > 1 ? cells(own[1]) : []
        if rule.count == heads.count, rule.allSatisfy({ fits($0, dashes) }) { return text }
        if own.count == 2, !own[1].allSatisfy({ $0.isWhitespace || "|:-".contains($0) }) { return text }
        let whole = "|" + heads.indices.map { rule.indices.contains($0) && fits(rule[$0], dashes) ? rule[$0] : "---" }.joined(separator: "|") + "|"
        return (before + [own[0], whole[...]]).joined(separator: "\n")
    }

    /// Keep a partially written data row out of the width calculation. A newline or
    /// the last cell's closing bar commits it. Never touch the answer used by Copy.
    static func writingTable(_ text: String) -> String {
        guard text.utf8.count <= maxChars * 4 else { return text }
        guard text.contains("|"), !text.hasSuffix("\n") else { return wholeTable(text) }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        guard let last = lines.last, last.trimmingCharacters(in: .whitespaces).hasPrefix("|"),
              lines.count >= 3 else { return wholeTable(text) }
        var first = lines.count - 1
        while first > 0 && lines[first - 1].trimmingCharacters(in: .whitespaces).hasPrefix("|") { first -= 1 }
        guard lines.count - first >= 3 else { return wholeTable(text) }
        let prefix = lines.dropLast().joined(separator: "\n")
        let tail = last.trimmingCharacters(in: .whitespaces)
        if (!tail.hasSuffix("|") || cells(last).count < cells(lines[first]).count),
           cachedBlocks(prefix).last?.row != nil { return prefix }
        return wholeTable(text)
    }

    /// What a copied answer puts on the pasteboard: its words as they were written, and with a table in it its page as well, so that
    /// pasted where tables are it is one.
    static func copied(_ text: String) -> [String: Any] {
        var out: [String: Any] = [UTType.utf8PlainText.identifier: text]
        let blocks = cachedBlocks(text)
        if blocks.contains(where: { $0.row != nil }) { out[UTType.html.identifier] = Data(page(blocks).utf8) }
        return out
    }

    private static func escaped(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }
    private static func page(_ words: AttributedString) -> String {
        words.runs.map { run in
            // The host noted beside a link is the phone's own.
            if run.swiftUI.font != nil { return "" }
            var s = escaped(String(words[run.range].characters)).replacingOccurrences(of: "\n", with: "<br>")
            let how = run.inlinePresentationIntent ?? []
            if how.contains(.code) { s = "<code>\(s)</code>" }
            if how.contains(.strikethrough) { s = "<s>\(s)</s>" }
            if how.contains(.emphasized) { s = "<em>\(s)</em>" }
            if how.contains(.stronglyEmphasized) { s = "<strong>\(s)</strong>" }
            if let link = run.link { s = "<a href=\"\(escaped(link.absoluteString))\">\(s)</a>" }
            return s
        }.joined()
    }

    /// The answer as a page.
    static func page(_ blocks: [MarkdownBlock]) -> String {
        var out = "", lists: [String] = [], quoted = false, inTable = false
        func close(to depth: Int) { while lists.count > depth { out += "</li></\(lists.removeLast())>" } }
        func endTable() { if inTable { out += "</tbody></table>"; inTable = false } }
        for b in blocks {
            if b.row == nil || b.row?.header == true { endTable() }
            if (b.quoteDepth > 0) != quoted { close(to: 0); out += quoted ? "</blockquote>" : "<blockquote>"; quoted.toggle() }
            close(to: b.listDepth)
            if let marker = b.marker {
                let tag = marker.hasSuffix(".") ? "ol" : "ul"
                if lists.count == b.listDepth { if lists.last == tag { out += "</li><li>" } else { close(to: b.listDepth - 1) } }
                while lists.count < b.listDepth { out += "<\(tag)><li>"; lists.append(tag) }
            }
            if let row = b.row {
                func cells(_ tag: String) -> String { "<tr>" + row.cells.map { "<\(tag)>\(page($0))</\(tag)>" }.joined() + "</tr>" }
                if row.header { out += "<table><thead>\(cells("th"))</thead><tbody>"; inTable = true } else { out += cells("td") }
                continue
            }
            switch b.style {
            case .heading(let level): out += "<h\(level)>\(page(b.text))</h\(level)>"
            case .code: out += "<pre>\(escaped(String(b.text.characters)))</pre>"
            case .rule: out += "<hr>"
            case .paragraph, .tableRow: out += b.listDepth > 0 ? page(b.text) : "<p>\(page(b.text))</p>"
            }
        }
        endTable(); close(to: 0)
        return out + (quoted ? "</blockquote>" : "")
    }
}
