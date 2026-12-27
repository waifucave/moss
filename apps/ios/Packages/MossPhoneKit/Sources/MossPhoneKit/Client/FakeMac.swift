import SwiftUI
import UIKit

// Debug only: a Release build carries no fake and no sample data (see Roots.swift `Fake`).
#if DEBUG
/// A small computer that isn't one, for looking at the remote screen (`-scenario everything`): a desktop with a few apps that take clicks, drags,
/// scrolling and typing. It is drawn anew after each change, and what is drawn is what can be pressed. Everything on it is made up.
@MainActor final class FakeMac {
    static let size = CGSize(width: 1440, height: 900)
    /// The person's own computer.
    static let own = FakeMac(name: "Studio", bot: nil)
    private static var bots: [String: FakeMac] = [:]
    /// The screen a bot works on, and the number it is watched by.
    static func of(bot: Bot) -> FakeMac {
        if let there = bots[bot.id] { return there }
        let made = FakeMac(name: bot.name, bot: bot, id: UInt32(1000 + bots.count)); bots[bot.id] = made
        return made
    }
    static func with(id: UInt32) -> FakeMac? { id == 1 ? own : bots.values.first { $0.id == id } }

    enum App: String, CaseIterable { case browser = "Browser", files = "Files", notes = "Notes", pictures = "Pictures", terminal = "Terminal"
        var icon: MossIcon { switch self { case .browser: .browser; case .files: .folder; case .notes: .edit; case .pictures: .image; case .terminal: .terminal } }
        var ground: (UInt32, UInt32) { switch self { case .browser: (0x4FA3E8, 0x2A6FC9); case .files: (0x6FC3D8, 0x2F8FA8); case .notes: (0xF9CF5B, 0xE9A52F); case .pictures: (0xE58BB0, 0xB65A9A); case .terminal: (0x3A3C44, 0x17181C) } }
        var first: CGRect { switch self { case .browser: CGRect(x: 70, y: 66, width: 860, height: 690); case .files: CGRect(x: 250, y: 150, width: 740, height: 480); case .notes: CGRect(x: 800, y: 190, width: 570, height: 470)
            case .pictures: CGRect(x: 380, y: 110, width: 680, height: 560); case .terminal: CGRect(x: 420, y: 320, width: 640, height: 400) } }
    }
    enum Page: Equatable { case trains, seats(Int), booked(Int), found(String) }
    enum Focus { case none, note, terminal, address }
    enum Act: Hashable { case desk, dock(App), front(App), title(App), corner(App), close(App), small(App), large(App), train(Int), seat(Int), book, back, address, result, note(Int), newNote, noteText, file(Int), nextPicture(Int), spread(App), seek(App), menu(Int), menuItem(String), nothing }
    struct Window { var app: App; var rect: CGRect; var before: CGRect? }
    struct Train { let from, to, way, price: String }

    let id: UInt32
    let name: String
    let bot: Bot?
    private var windows: [Window] = [.init(app: .browser, rect: App.browser.first), .init(app: .notes, rect: App.notes.first)]
    private var page = Page.trains
    private var seats: Set<Int> = []
    private var notes = ["Weekend at the coast\n\nTrain on Friday\nBring the good camera\nAsk about the room with the balcony", "Shopping\n\nCoffee\nLemons\nBread for Sunday", "Ideas\n\nA shelf for the hall"]
    private var note = 0
    private var focus = Focus.none
    private var address = ""
    private var lines = ["Welcome back.", ""]
    private var command = ""
    private var picked: Int?
    private var picture = 0
    private var openMenu: Int?
    /// Where the menu of a right-click stands.
    private var asked: CGPoint?
    private var copied = ""
    private var before: [[String]] = []
    /// All windows beside each other, to pick one.
    private var spread = false
    /// What is written in the search over the desktop; nil while it is closed.
    private var sought: String?
    private var foundApps: [App] { let s = sought ?? ""; return App.allCases.filter { s.isEmpty || $0.rawValue.lowercased().hasPrefix(s.lowercased()) } }
    private var sceneNight = false
    private var scrolled: [App: CGFloat] = [:]
    private var longest: [App: CGFloat] = [:]
    private var pointer = CGPoint(x: 720, y: 450)
    private var held: (act: Act, from: CGPoint, rect: CGRect)?
    /// What was drawn last can be pressed, the topmost last.
    private var spots: [(rect: CGRect, act: Act, shape: String)] = []
    private var watchers: [ObjectIdentifier: () -> Void] = [:]
    /// What a bot does now, in words.
    private(set) var doing = "Coast Railway: trains on Friday"
    /// What the bot's page shows of it: a new picture each time it is asked.
    var now: BotScreenNow {
        begin()
        let browsing = !doing.hasPrefix("Notes")
        return BotScreenNow(picture: frame(scale: 1, marked: true).base64EncodedString(), title: browsing ? doing : String(doing.dropFirst(7)), address: browsing ? "coastrailway.example" : "", app: browsing ? "Browser" : "Notes", display: display)
    }
    private var work: Task<Void, Never>?

    private static let trains: [Train] = [.init(from: "9:40", to: "11:32", way: "2 changes", price: "24.00"), .init(from: "10:10", to: "11:58", way: "Direct", price: "31.50"), .init(from: "12:40", to: "14:31", way: "1 change", price: "22.00"),
                                          .init(from: "15:10", to: "16:57", way: "Direct", price: "35.00"), .init(from: "17:25", to: "19:20", way: "1 change", price: "26.00"), .init(from: "19:05", to: "20:51", way: "Direct", price: "29.00")]
    private static let taken: Set<Int> = [3, 4, 9, 14, 15, 16, 21, 22, 27, 30, 39, 40, 44]
    private static let files: [(name: String, hue: CGFloat?)] = [("Harbour house.jpg", 0.54), ("Dunes.jpg", 0.1), ("Lighthouse.jpg", 0.62), ("Evening.jpg", 0.94), ("Meadow.jpg", 0.3), ("Budget.xlsx", nil), ("Tickets.pdf", nil), ("Travel notes.docx", nil)]
    private static let drawn: [UIImage] = files.compactMap { f in f.hue.flatMap { Data(base64Encoded: SampleData.picture($0)) }.flatMap(UIImage.init(data:)) }

    /// What each key writes, alone and with Shift.
    private static let keys: [UInt16: (String, String)] = {
        var all: [UInt16: (String, String)] = [:]
        for c in "abcdefghijklmnopqrstuvwxyz1234567890 -=[]\\;'`,./!@#$%^&*()_+{}|:\"~<>?" { if let k = ScreenKeys.key(for: c) { if k.shift { all[k.code]?.1 = String(c) } else { all[k.code] = (String(c), String(c).uppercased()) } } }
        return all
    }()

    private init(name: String, bot: Bot?, id: UInt32 = 1) { self.name = name; self.bot = bot; self.id = id }

    var display: ComputerDisplay { ComputerDisplay(id: id, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2, main: true, os: .macos) }

    // MARK: Watching

    func watched(by one: AnyObject, _ changed: @escaping () -> Void) { watchers[ObjectIdentifier(one)] = changed; pause() }
    func left(by one: AnyObject) { watchers[ObjectIdentifier(one)] = nil; held = nil; if watchers.isEmpty, bot != nil { begin() } }
    private func changed() { for tell in watchers.values { tell() } }
    var cursor: (CGPoint, String) { (pointer, shape(at: pointer)) }
    private func shape(at p: CGPoint) -> String { spots.last { $0.rect.contains(p) }?.shape ?? "arrow" }

    /// The desktop as it is now; `marked`: with the bot's own pointer on it.
    func frame(scale: CGFloat, marked: Bool = false) -> Data {
        let format = UIGraphicsImageRendererFormat(); format.scale = scale; format.opaque = true
        return UIGraphicsImageRenderer(size: Self.size, format: format).jpegData(withCompressionQuality: 0.86) { c in
            draw(c.cgContext)
            if marked, let bot { mark(c.cgContext, bot) }
        }
    }

    // MARK: Input

    func take(_ input: ScreenInput) {
        switch input {
        case .move(let x, let y):
            pointer = CGPoint(x: x, y: y)
            if held != nil { drag() }
        case .down(let button, let x, let y, let clicks):
            pointer = CGPoint(x: x, y: y)
            let spot = spots.last { $0.rect.contains(pointer) }
            if button == .right { openMenu = nil; asked = pointer; changed(); return }
            press(spot?.act ?? .desk, clicks: clicks)
        case .up(_, let x, let y, _): pointer = CGPoint(x: x, y: y); held = nil
        case .wheel(_, let dy):
            guard let w = windows.last(where: { $0.rect.contains(pointer) }) else { return }
            let now = scrolled[w.app] ?? 0
            scrolled[w.app] = min(max(0, now - dy), longest[w.app] ?? 0)
            if scrolled[w.app] != now { changed() }
        case .text(let words): write(words)
        case .keyDown(let code, let flags): key(code, flags)
        case .keyUp: break
        }
    }

    private func press(_ act: Act, clicks: Int = 1) {
        let menu = openMenu
        asked = nil
        if spread { spread = false; if case .spread(let app) = act { raise(app) }; changed(); return }
        if sought != nil { sought = nil; if case .seek(let app) = act { open(app) }; changed(); return }
        if case .menuItem = act {} else { openMenu = nil }
        switch act {
        case .desk: focus = .none; picked = nil
        case .dock(let app): open(app)
        case .front(let app): raise(app)
        case .title(let app), .corner(let app):
            raise(app)
            if clicks == 2, case .title = act { grow(app) } else if let w = windows.last { held = (act, pointer, w.rect) }
        case .close(let app), .small(let app): windows.removeAll { $0.app == app }; focus = .none
        case .large(let app): raise(app); grow(app)
        case .train(let n): raise(.browser); page = .seats(n); seats = []; scrolled[.browser] = 0
        case .seat(let n): raise(.browser); if seats.remove(n) == nil { if seats.count == 2, let first = seats.min() { seats.remove(first) }; seats.insert(n) }
        case .book: raise(.browser); if case .seats(let n) = page, !seats.isEmpty { page = .booked(n) }
        case .back: raise(.browser); page = { if case .booked(let n) = page { .seats(n) } else { .trains } }(); scrolled[.browser] = 0
        case .result: raise(.browser); page = .trains
        case .address: raise(.browser); focus = .address; address = ""
        case .note(let n): raise(.notes); note = n; focus = .note
        case .newNote: raise(.notes); notes.insert("", at: 0); note = 0; focus = .note
        case .noteText: raise(.notes); focus = .note
        case .file(let n):
            raise(.files)
            if clicks >= 2 || picked == n {
                if Self.files[n].hue != nil { picture = n; open(.pictures) } else { notes.insert(Self.files[n].name + "\n\nNothing written here yet.", at: 0); note = 0; open(.notes) }
                picked = nil
            } else { picked = n }
        case .nextPicture(let by): raise(.pictures); picture = (picture + by + Self.drawn.count) % Self.drawn.count
        case .menu(let n): openMenu = menu == n ? nil : n
        case .menuItem(let what): openMenu = nil; choose(what)
        case .nothing, .spread, .seek: break
        }
        changed()
    }

    private func raise(_ app: App) {
        guard let at = windows.firstIndex(where: { $0.app == app }) else { return }
        windows.append(windows.remove(at: at))
        focus = app == .terminal ? .terminal : app == .notes ? .note : .none
    }
    private func open(_ app: App) {
        if !windows.contains(where: { $0.app == app }) { windows.append(.init(app: app, rect: app.first)) }
        raise(app)
    }
    private func grow(_ app: App) {
        guard let at = windows.firstIndex(where: { $0.app == app }) else { return }
        if let before = windows[at].before { windows[at].rect = before; windows[at].before = nil } else { windows[at].before = windows[at].rect; windows[at].rect = CGRect(x: 0, y: 30, width: 1440, height: 776) }
    }
    private func drag() {
        guard let held, !windows.isEmpty else { return }
        let dx = pointer.x - held.from.x, dy = pointer.y - held.from.y
        switch held.act {
        case .title: windows[windows.count - 1].rect.origin = CGPoint(x: held.rect.minX + dx, y: max(30, min(850, held.rect.minY + dy)))
        case .corner: windows[windows.count - 1].rect.size = CGSize(width: max(440, held.rect.width + dx), height: max(300, held.rect.height + dy))
        default: return
        }
        windows[windows.count - 1].before = nil
        changed()
    }
    private func write(_ words: String) {
        if sought != nil { sought? += words; changed(); return }
        if focus == .note { before.append(notes) }
        switch focus {
        case .note: notes[note] += words
        case .terminal: command += words
        case .address: address += words
        case .none: return
        }
        changed()
    }
    private func key(_ code: UInt16, _ flags: [ScreenModifier]) {
        if flags.contains(.command) {
            switch Self.keys[code]?.0 { case "w": choose("Close window"); case "n": choose("New note")
            case "c": copied = focus == .note ? notes[note] : focus == .terminal ? command : "coastrailway.example"
            case "v": write(copied)
            case "z": if let was = before.popLast() { notes = was; note = min(note, was.count - 1); open(.notes); changed() }
            case " ": spread = false; sought = sought == nil ? "" : nil; changed()
            default: break }
            return
        }
        if flags.contains(.control), code == ScreenKeys.up { sought = nil; spread.toggle(); changed(); return }
        if sought != nil, code == ScreenKeys.returnKey { let first = foundApps.first; sought = nil; if let first { open(first) }; changed(); return }
        if sought != nil, code == ScreenKeys.delete { _ = sought?.popLast(); changed(); return }
        switch code {
        case ScreenKeys.returnKey:
            if focus == .terminal { run() } else if focus == .address { page = .found(address.isEmpty ? "trains" : address); focus = .none; scrolled[.browser] = 0 } else { write("\n") }
        case ScreenKeys.delete:
            switch focus {
            case .note: before.append(notes); _ = notes[note].popLast()
            case .terminal: _ = command.popLast()
            case .address: _ = address.popLast()
            case .none: return
            }
        case ScreenKeys.escape: openMenu = nil; asked = nil; spread = false; sought = nil; focus = .none
        case ScreenKeys.left: if windows.last?.app == .pictures { press(.nextPicture(-1)) }
        case ScreenKeys.right: if windows.last?.app == .pictures { press(.nextPicture(1)) }
        // A keyboard at the phone sends its keys, not words.
        default: if let c = Self.keys[code] { write(flags.contains(.shift) ? c.1 : c.0) }
        }
        changed()
    }
    private func run() {
        lines.append("studio % " + command)
        switch command.split(separator: " ").first.map(String.init) ?? "" {
        case "": break
        case "ls": lines.append(Self.files.map(\.name).joined(separator: "   "))
        case "date": lines.append(Date().formatted(date: .abbreviated, time: .standard))
        case "echo": lines.append(String(command.dropFirst(5)))
        case "whoami": lines.append("studio")
        case "clear": lines = []
        case "help": lines.append("ls  date  echo  whoami  clear")
        case let other: lines.append("command not found: " + other)
        }
        command = ""
    }
    private func choose(_ what: String) {
        switch what {
        case "New note": open(.notes); notes.insert("", at: 0); note = 0; focus = .note
        case "Close window": if !windows.isEmpty { windows.removeLast() }; focus = .none
        case "Full size": if let app = windows.last?.app { grow(app) }
        case "Change the wallpaper": sceneNight.toggle()
        default: if let app = App(rawValue: what) { open(app) }
        }
        changed()
    }

    // MARK: The bot at work

    func begin() { if work == nil, watchers.isEmpty { work = Task { while !Task.isCancelled { await day() } } } }
    private func pause() { work?.cancel(); work = nil }
    private func wait(_ s: Double) async { try? await Task.sleep(for: .seconds(s)) }
    private func click(_ act: Act) async {
        guard !Task.isCancelled else { return }
        if spots.isEmpty { _ = frame(scale: 1) }
        if let r = spots.last(where: { $0.act == act })?.rect { pointer = CGPoint(x: r.midX, y: r.midY) }
        await wait(1)
        guard !Task.isCancelled else { return }
        press(act); held = nil
        _ = frame(scale: 1)
        await wait(1.2)
    }
    /// Looks for a train, takes two seats and writes it down; then once more.
    private func day() async {
        windows = [.init(app: .notes, rect: App.notes.first), .init(app: .browser, rect: App.browser.first)]
        page = .trains; seats = []; note = 0; focus = .none; scrolled = [:]
        notes[0] = "Weekend at the coast\n\nBring the good camera"
        doing = "Coast Railway: trains on Friday"; _ = frame(scale: 1)
        await wait(2)
        await click(.train(0)); if Task.isCancelled { return }
        doing = "Coast Railway: choosing seats"
        await click(.seat(35)); await click(.seat(36)); await click(.book); if Task.isCancelled { return }
        doing = "Coast Railway: seats booked"
        await wait(1.5)
        await click(.noteText); if Task.isCancelled { return }
        doing = "Notes: Weekend at the coast"
        for word in "\n\nTrain on Friday, 9:40\nCoach 4, seats 35 and 36".split(separator: " ", omittingEmptySubsequences: false) {
            if Task.isCancelled { return }
            write(notes[note].hasSuffix("camera") ? String(word) : " " + word); await wait(0.45)
        }
        await wait(5)
    }

    // MARK: Drawing

    private var ink: CGContext!
    private var clip: CGRect = .infinite

    private func color(_ c: UInt32, _ a: CGFloat = 1) -> UIColor { UIColor(red: CGFloat(c >> 16 & 255) / 255, green: CGFloat(c >> 8 & 255) / 255, blue: CGFloat(c & 255) / 255, alpha: a) }
    private func box(_ r: CGRect, _ c: UInt32, _ a: CGFloat = 1, round: CGFloat = 0) { color(c, a).setFill(); UIBezierPath(roundedRect: r, cornerRadius: round).fill() }
    private func rim(_ r: CGRect, _ c: UInt32, _ a: CGFloat = 1, round: CGFloat = 0, width: CGFloat = 1) {
        color(c, a).setStroke(); let p = UIBezierPath(roundedRect: r.insetBy(dx: width / 2, dy: width / 2), cornerRadius: round); p.lineWidth = width; p.stroke()
    }
    private func attributes(_ size: CGFloat, _ weight: UIFont.Weight, _ c: UInt32, mono: Bool) -> [NSAttributedString.Key: Any] {
        let style = NSMutableParagraphStyle(); style.lineSpacing = size * 0.35; style.lineBreakMode = .byWordWrapping
        return [.font: mono ? UIFont.monospacedSystemFont(ofSize: size, weight: weight) : UIFont.systemFont(ofSize: size, weight: weight), .foregroundColor: color(c), .paragraphStyle: style]
    }
    @discardableResult private func say(_ s: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ weight: UIFont.Weight = .regular, _ c: UInt32 = 0x1D1D20, middle: CGFloat? = nil, end: CGFloat? = nil, mono: Bool = false) -> CGFloat {
        let a = attributes(size, weight, c, mono: mono), w = (s as NSString).size(withAttributes: a).width
        (s as NSString).draw(at: CGPoint(x: middle.map { $0 - w / 2 } ?? end.map { $0 - w } ?? x, y: y), withAttributes: a)
        return w
    }
    private func text(_ s: String, in r: CGRect, _ size: CGFloat, _ c: UInt32 = 0x1D1D20, mono: Bool = false) -> CGFloat {
        let a = attributes(size, .regular, c, mono: mono)
        let high = (s as NSString).boundingRect(with: CGSize(width: r.width, height: 9_999), options: .usesLineFragmentOrigin, attributes: a, context: nil).height
        (s as NSString).draw(with: CGRect(x: r.minX, y: r.minY, width: r.width, height: high + 4), options: .usesLineFragmentOrigin, attributes: a, context: nil)
        return high
    }
    private func icon(_ i: MossIcon, _ r: CGRect, _ c: UInt32, _ width: CGFloat = 1.6) {
        ink.saveGState(); ink.translateBy(x: r.minX, y: r.minY); ink.scaleBy(x: r.width / 24, y: r.width / 24)
        ink.addPath(i.outline.cgPath); ink.setStrokeColor(color(c).cgColor); ink.setLineWidth(width); ink.setLineCap(.round); ink.setLineJoin(.round); ink.strokePath()
        ink.restoreGState()
    }
    private func spot(_ r: CGRect, _ act: Act, _ shape: String = "arrow") { let r = r.intersection(clip); if !r.isEmpty { spots.append((r, act, shape)) } }
    private func inside(_ r: CGRect, round: CGFloat = 0, _ body: () -> Void) {
        ink.saveGState(); UIBezierPath(roundedRect: r, cornerRadius: round).addClip()
        let was = clip; clip = clip.intersection(r); body(); clip = was; ink.restoreGState()
    }
    private func fade(_ r: CGRect, _ from: UInt32, _ to: UInt32) {
        if let g = CGGradient(colorsSpace: nil, colors: [color(from).cgColor, color(to).cgColor] as CFArray, locations: [0, 1]) { ink.drawLinearGradient(g, start: r.origin, end: CGPoint(x: r.minX, y: r.maxY), options: []) }
    }

    private func draw(_ context: CGContext) {
        ink = context; spots = []; clip = CGRect(origin: .zero, size: Self.size)
        wallpaper()
        spot(clip, .desk)
        if spread { beside() } else { for w in windows { window(w, front: w.app == windows.last?.app) } }
        dock(); menus()
        if sought != nil { search() }
    }

    private func beside() {
        box(clip, 0, 0.28); spots = [(clip, .spread(windows.last?.app ?? .files), "arrow")]
        let across = windows.count > 2 ? (windows.count + 1) / 2 : max(1, windows.count), rows = windows.count > 2 ? 2 : 1, wide = 1360 / CGFloat(across), high = 730 / CGFloat(rows)
        for (i, w) in windows.enumerated() {
            let slot = CGRect(x: 40 + CGFloat(i % across) * wide, y: 60 + CGFloat(i / across) * high, width: wide, height: high).insetBy(dx: 24, dy: 20)
            let k = min(slot.width / w.rect.width, slot.height / w.rect.height, 0.9), at = CGPoint(x: slot.midX - w.rect.width * k / 2, y: slot.midY - w.rect.height * k / 2), had = spots, was = clip
            ink.saveGState(); ink.translateBy(x: at.x - w.rect.minX * k, y: at.y - w.rect.minY * k); ink.scaleBy(x: k, y: k); clip = .infinite; window(w, front: true); clip = was; ink.restoreGState()
            spots = had; spot(CGRect(origin: at, size: CGSize(width: w.rect.width * k, height: w.rect.height * k)), .spread(w.app), "hand")
        }
    }
    private func search() {
        let apps = foundApps, r = CGRect(x: 420, y: 210, width: 600, height: 64 + CGFloat(apps.count) * 50 + (apps.isEmpty ? 0 : 14))
        ink.saveGState(); ink.setShadow(offset: CGSize(width: 0, height: 18), blur: 50, color: color(0, 0.45).cgColor); box(r, 0xF7F7FA, round: 22); ink.restoreGState(); rim(r, 0, 0.12, round: 22)
        spot(r, .nothing); icon(.search, CGRect(x: r.minX + 20, y: r.minY + 18, width: 28, height: 28), 0x5A5A62, 1.8)
        let w = say(sought ?? "", r.minX + 62, r.minY + 18, 24)
        if sought?.isEmpty == true { say("Search", r.minX + 66, r.minY + 18, 24, .regular, 0xA9A9B0) }
        box(CGRect(x: r.minX + 63 + w, y: r.minY + 18, width: 2, height: 29), 0x3B82D6)
        for (i, app) in apps.enumerated() {
            let line = CGRect(x: r.minX + 10, y: r.minY + 66 + CGFloat(i) * 50, width: r.width - 20, height: 46), b = CGRect(x: line.minX + 10, y: line.minY + 6, width: 34, height: 34)
            if i == 0 { box(line, 0x3B82D6, 0.16, round: 12) }
            inside(b, round: 9) { fade(b, app.ground.0, app.ground.1) }; icon(app.icon, b.insetBy(dx: 7, dy: 7), 0xFFFFFF, 1.8)
            say(app.rawValue, line.minX + 58, line.minY + 13, 17, .medium); spot(line, .seek(app))
        }
    }

    private func wallpaper() {
        let night = sceneNight, all = CGRect(origin: .zero, size: Self.size)
        if let g = CGGradient(colorsSpace: nil, colors: (night ? [0x141A38, 0x3A3767, 0x8A5A83] : [0x5C7FB8, 0xC9B4C4, 0xF6C9A2]).map { color($0).cgColor } as CFArray, locations: [0, 0.55, 1]) { ink.drawLinearGradient(g, start: .zero, end: CGPoint(x: 0, y: 760), options: .drawsAfterEndLocation) }
        color(night ? 0xF3EEDC : 0xFFF0D2, 0.95).setFill(); ink.fillEllipse(in: CGRect(x: 1080, y: night ? 120 : 380, width: 110, height: 110))
        let hills: [(CGFloat, CGFloat, CGFloat, UInt32)] = night ? [(560, 70, 0, 0x4A4270), (640, 60, 2, 0x35345E), (720, 50, 4, 0x24284C), (800, 40, 1, 0x171B36)] : [(560, 70, 0, 0xB79DB4), (640, 60, 2, 0x8E86A8), (720, 50, 4, 0x676F98), (800, 40, 1, 0x485580)]
        for (top, high, shift, c) in hills {
            let p = UIBezierPath(); p.move(to: CGPoint(x: 0, y: 900))
            for x in stride(from: 0, through: all.width, by: 16) { p.addLine(to: CGPoint(x: x, y: top + sin(x / 210 + shift) * high + sin(x / 90 + shift * 2) * high * 0.18)) }
            p.addLine(to: CGPoint(x: all.width, y: 900)); color(c).setFill(); p.fill()
        }
    }

    private static let menuWords: [(String, [String])] = [("File", ["New note", "Close window"]), ("View", ["Full size", "Change the wallpaper"]), ("Window", App.allCases.map(\.rawValue))]
    private func menus() {
        box(CGRect(x: 0, y: 0, width: 1440, height: 30), 0xFFFFFF, sceneNight ? 0.2 : 0.42)
        let c: UInt32 = sceneNight ? 0xFFFFFF : 0x1D1D20
        spot(CGRect(x: 0, y: 0, width: 1440, height: 30), .nothing)
        box(CGRect(x: 20, y: 9, width: 12, height: 12), c, round: 3.5)
        var x: CGFloat = 50
        x += say(windows.last?.app.rawValue ?? "Files", x, 6, 14, .semibold, c) + 22
        for (n, menu) in Self.menuWords.enumerated() {
            let start = x, w = (menu.0 as NSString).size(withAttributes: attributes(14, .regular, c, mono: false)).width
            if openMenu == n { box(CGRect(x: start - 9, y: 4, width: w + 18, height: 22), c, 0.16, round: 6) }
            say(menu.0, x, 6, 14, .regular, c); spot(CGRect(x: start - 10, y: 0, width: w + 20, height: 30), .menu(n)); x += w + 22
            if openMenu == n { list(menu.1, at: CGPoint(x: start - 9, y: 32)) }
        }
        if let asked { list(["New note", "Files", "Full size", "Change the wallpaper"], at: CGPoint(x: min(asked.x, 1210), y: min(asked.y, 740))) }
        let time = Date().formatted(.dateTime.weekday(.abbreviated).hour().minute())
        let w = say(time, 0, 6, 14, .regular, c, end: 1420)
        let bx = 1420 - w - 44; rim(CGRect(x: bx, y: 9, width: 25, height: 12), c, 0.7, round: 4, width: 1.2); box(CGRect(x: bx + 2.5, y: 11.5, width: 16, height: 7), c, round: 2)
        icon(.search, CGRect(x: bx - 34, y: 5, width: 19, height: 19), c)
    }

    private func list(_ items: [String], at: CGPoint) {
        let r = CGRect(x: at.x, y: at.y, width: 220, height: CGFloat(items.count) * 30 + 12)
        ink.saveGState(); ink.setShadow(offset: CGSize(width: 0, height: 8), blur: 24, color: color(0, 0.35).cgColor); box(r, 0xF7F7FA, round: 10); ink.restoreGState(); rim(r, 0, 0.12, round: 10)
        for (i, item) in items.enumerated() { say(item, r.minX + 14, r.minY + 12 + CGFloat(i) * 30, 14); spot(CGRect(x: r.minX, y: r.minY + 6 + CGFloat(i) * 30, width: r.width, height: 30), .menuItem(item)) }
    }

    private func dock() {
        let side: CGFloat = 54, gap: CGFloat = 14, n = CGFloat(App.allCases.count), w = n * side + (n - 1) * gap + 28
        let r = CGRect(x: 720 - w / 2, y: 812, width: w, height: 78)
        box(r, 0xFFFFFF, sceneNight ? 0.2 : 0.4, round: 24); rim(r, 0xFFFFFF, 0.35, round: 24); spot(r, .nothing)
        for (i, app) in App.allCases.enumerated() {
            let b = CGRect(x: r.minX + 14 + CGFloat(i) * (side + gap), y: r.minY + 10, width: side, height: side)
            inside(b, round: 14) { fade(b, app.ground.0, app.ground.1) }
            icon(app.icon, b.insetBy(dx: 12, dy: 12), 0xFFFFFF, 1.7)
            if windows.contains(where: { $0.app == app }) { box(CGRect(x: b.midX - 2.5, y: b.maxY + 5, width: 5, height: 5), sceneNight ? 0xFFFFFF : 0x1D1D20, 0.8, round: 2.5) }
            spot(b.insetBy(dx: -gap / 2, dy: -10), .dock(app))
        }
    }

    private func window(_ w: Window, front: Bool) {
        let r = w.rect, dark = w.app == .terminal
        ink.saveGState(); ink.setShadow(offset: CGSize(width: 0, height: front ? 18 : 8), blur: front ? 46 : 22, color: color(0, front ? 0.42 : 0.24).cgColor)
        box(r, dark ? 0x1B1C21 : 0xFFFFFF, round: 14); ink.restoreGState()
        inside(r, round: 14) {
            spot(r, .front(w.app))
            let bar = CGRect(x: r.minX, y: r.minY, width: r.width, height: 46)
            box(bar, dark ? 0x26272D : 0xF3F3F6); box(CGRect(x: r.minX, y: bar.maxY - 1, width: r.width, height: 1), 0, dark ? 0.4 : 0.09)
            spot(bar, .title(w.app))
            let inner = CGRect(x: r.minX, y: bar.maxY, width: r.width, height: r.height - 46)
            switch w.app {
            case .browser: browser(bar, inner)
            case .files: say("Files", 0, r.minY + 13, 15, .semibold, middle: r.midX); filesView(inner)
            case .notes: notesView(bar, inner)
            case .pictures: say(Self.files[picture].name, 0, r.minY + 13, 15, .semibold, middle: r.midX); pictureView(inner)
            case .terminal: say("Terminal", 0, r.minY + 13, 15, .semibold, 0xE6E6EA, middle: r.midX); terminalView(inner)
            }
            for (i, light) in [(0xFF6057, Act.close(w.app)), (0xFDBC2E, Act.small(w.app)), (0x29C840, Act.large(w.app))].enumerated() {
                let d = CGRect(x: r.minX + 18 + CGFloat(i) * 22, y: r.minY + 16, width: 14, height: 14)
                box(d, front ? UInt32(light.0) : 0xCDCDD2, round: 7); spot(d.insetBy(dx: -4, dy: -10), light.1)
            }
            spot(CGRect(x: r.maxX - 24, y: r.maxY - 24, width: 24, height: 24), .corner(w.app))
        }
        rim(r, 0, dark ? 0.5 : 0.14, round: 14)
    }

    /// The part of a window that scrolls; `body` draws from the top it is given and says how high it was.
    private func scrolls(_ app: App, _ r: CGRect, _ body: (CGFloat) -> CGFloat) {
        inside(r) {
            let high = body(r.minY - (scrolled[app] ?? 0)); longest[app] = max(0, high - r.height)
            if high > r.height { let bar = r.height * r.height / high, at = (scrolled[app] ?? 0) / (high - r.height) * (r.height - bar - 8); box(CGRect(x: r.maxX - 9, y: r.minY + 4 + at, width: 5, height: bar), 0, 0.25, round: 2.5) }
        }
    }

    private func browser(_ bar: CGRect, _ r: CGRect) {
        icon(.chevronLeft, CGRect(x: bar.minX + 96, y: bar.minY + 12, width: 22, height: 22), page == .trains ? 0xB9B9C0 : 0x3C3C42)
        spot(CGRect(x: bar.minX + 88, y: bar.minY, width: 38, height: 46), .back)
        let field = CGRect(x: bar.minX + 140, y: bar.minY + 8, width: bar.width - 200, height: 30)
        box(field, 0xFFFFFF, round: 10); rim(field, focus == .address ? 0x3B82D6 : 0x000000, focus == .address ? 1 : 0.1, round: 10, width: focus == .address ? 2 : 1); spot(field, .address, "text")
        if focus == .address { let w = say(address, field.minX + 14, field.minY + 6, 14); box(CGRect(x: field.minX + 15 + w, y: field.minY + 6, width: 1.5, height: 18), 0x1D1D20) } else { say("coastrailway.example", 0, field.minY + 6, 14, .regular, 0x5A5A62, middle: field.midX) }
        scrolls(.browser, r) { y in
            let head = CGRect(x: r.minX, y: y, width: r.width, height: 96); inside(head) { fade(head, 0x1B7384, 0x14596C) }
            if case .found(let words) = page {
                say("Search", r.minX + 40, y + 28, 30, .bold, 0xFFFFFF)
                say("Results for “\(words)”", r.minX + 40, y + 126, 20, .semibold)
                for (i, hit) in [("Coast Railway: timetable and tickets", "coastrailway.example"), ("The coast in January", "seaside.example/winter"), ("Ten rooms with a view", "rooms.example/coast")].enumerated() {
                    let at = y + 176 + CGFloat(i) * 78
                    say(hit.0, r.minX + 40, at, 18, .semibold, 0x1B62B8); say(hit.1, r.minX + 40, at + 27, 14, .regular, 0x6B6B73); spot(CGRect(x: r.minX + 30, y: at - 6, width: 500, height: 56), .result, "hand")
                }
                return 430
            }
            say("Coast Railway", r.minX + 40, y + 30, 30, .bold, 0xFFFFFF)
            for (i, t) in ["Tickets", "Timetable", "Help"].enumerated() { say(t, r.maxX - 290 + CGFloat(i) * 96, y + 38, 16, .medium, 0xDDF0F2) }
            let left = r.minX + 40, wide = r.width - 80
            switch page {
            case .seats(let n):
                let t = Self.trains[n]
                say("Choose your seats", left, y + 124, 24, .bold); say("Friday, \(t.from) to \(t.to), coach 4", left, y + 158, 16, .regular, 0x6B6B73)
                let coach = CGRect(x: left, y: y + 200, width: min(wide, 780), height: 236); box(coach, 0xF1F4F6, round: 26); rim(coach, 0, 0.08, round: 26)
                let step = (coach.width - 48) / 12
                for s in 1...48 {
                    let col = CGFloat((s - 1) / 4), row = CGFloat((s - 1) % 4)
                    let b = CGRect(x: coach.minX + 24 + col * step, y: coach.minY + 20 + row * 46 + (row > 1 ? 14 : 0), width: step - 8, height: 38)
                    let off = Self.taken.contains(s), on = seats.contains(s)
                    box(b, off ? 0xD9DDE1 : on ? 0x1B7384 : 0xFFFFFF, round: 9); if !off, !on { rim(b, 0x1B7384, 0.5, round: 9) }
                    say("\(s)", 0, b.minY + 10, 14, .medium, off ? 0xA9AEB4 : on ? 0xFFFFFF : 0x1D1D20, middle: b.midX)
                    if !off { spot(b, .seat(s), "hand") }
                }
                say(seats.isEmpty ? "No seats chosen" : "Seats " + seats.sorted().map(String.init).joined(separator: " and "), left, y + 466, 18, .semibold)
                let b = CGRect(x: coach.maxX - 170, y: y + 456, width: 170, height: 46); box(b, seats.isEmpty ? 0xC9D2D6 : 0x1B7384, round: 23); say("Book for \(t.price)", 0, b.minY + 13, 16, .semibold, 0xFFFFFF, middle: b.midX); spot(b, .book, "hand")
                return 540
            case .booked(let n):
                let t = Self.trains[n], c = CGRect(x: left, y: y + 130, width: min(wide, 620), height: 250); box(c, 0xEAF5F1, round: 22); rim(c, 0x2F8F6B, 0.35, round: 22)
                box(CGRect(x: c.minX + 28, y: c.minY + 28, width: 44, height: 44), 0x2F8F6B, round: 22); icon(.check, CGRect(x: c.minX + 37, y: c.minY + 37, width: 26, height: 26), 0xFFFFFF, 2.2)
                say("You’re booked", c.minX + 90, c.minY + 34, 26, .bold)
                for (i, row) in [("Friday", "\(t.from) to \(t.to)"), ("Coach 4", "Seats " + seats.sorted().map(String.init).joined(separator: " and ")), ("Paid", t.price)].enumerated() { say(row.0, c.minX + 30, c.minY + 104 + CGFloat(i) * 42, 18, .regular, 0x55655F); say(row.1, c.minX + 170, c.minY + 104 + CGFloat(i) * 42, 18, .semibold) }
                return 440
            default:
                say("Trains to the coast", left, y + 124, 24, .bold); say("Friday 15 January, one way, 2 people", left, y + 158, 16, .regular, 0x6B6B73)
                for (i, t) in Self.trains.enumerated() {
                    let b = CGRect(x: left, y: y + 200 + CGFloat(i) * 92, width: wide, height: 78), over = b.contains(pointer) && bot == nil
                    box(b, over ? 0xE4F1F3 : 0xF6F7F9, round: 16); rim(b, 0, 0.06, round: 16)
                    say(t.from, b.minX + 26, b.minY + 25, 23, .bold); icon(.arrowRight, CGRect(x: b.minX + 100, y: b.minY + 29, width: 20, height: 20), 0x8A8A92); say(t.to, b.minX + 136, b.minY + 25, 23)
                    say(t.way, b.minX + 260, b.minY + 28, 17, .regular, 0x6B6B73)
                    say(t.price, 0, b.minY + 26, 20, .semibold, end: b.maxX - 142)
                    let go = CGRect(x: b.maxX - 118, y: b.minY + 20, width: 96, height: 38); box(go, 0x1B7384, round: 19); say("Choose", 0, go.minY + 9, 15, .semibold, 0xFFFFFF, middle: go.midX)
                    spot(b, .train(i), "hand")
                }
                return 200 + CGFloat(Self.trains.count) * 92 + 20
            }
        }
    }

    private func notesView(_ bar: CGRect, _ r: CGRect) {
        let list = CGRect(x: r.minX, y: bar.minY, width: 190, height: r.height + 46)
        box(CGRect(x: r.minX, y: r.minY, width: 190, height: r.height), 0xF7F3E8); box(CGRect(x: list.maxX, y: r.minY, width: 1, height: r.height), 0, 0.08)
        icon(.edit, CGRect(x: bar.maxX - 40, y: bar.minY + 12, width: 22, height: 22), 0x3C3C42); spot(CGRect(x: bar.maxX - 50, y: bar.minY, width: 50, height: 46), .newNote)
        inside(CGRect(x: r.minX, y: r.minY, width: 190, height: r.height)) {
            for (i, n) in notes.enumerated() {
                let b = CGRect(x: r.minX + 10, y: r.minY + 10 + CGFloat(i) * 62, width: 170, height: 56), parts = n.split(separator: "\n")
                if i == note { box(b, 0xF2C65A, 0.6, round: 10) }
                inside(b.insetBy(dx: 10, dy: 0)) { say(parts.first.map(String.init) ?? "New note", b.minX + 12, b.minY + 9, 14, .semibold); say(parts.dropFirst().first.map(String.init) ?? "Nothing more", b.minX + 12, b.minY + 30, 13, .regular, 0x7B7565) }
                spot(b, .note(i))
            }
        }
        let field = CGRect(x: list.maxX + 1, y: r.minY, width: r.width - 191, height: r.height); spot(field, .noteText, "text")
        inside(field) {
            let words = notes[note], cut = words.firstIndex(of: "\n") ?? words.endIndex, head = String(words[..<cut]), rest = String(words[cut...].dropFirst())
            say(head, field.minX + 24, field.minY + 22, 22, .bold)
            let room = CGRect(x: field.minX + 24, y: field.minY + 58, width: field.width - 48, height: field.height), typing = focus == .note && windows.last?.app == .notes
            let shown = rest + (typing && cut != words.endIndex ? "|" : "")
            _ = text(shown, in: room, 16)
            if typing, cut == words.endIndex { let w = (head as NSString).size(withAttributes: attributes(22, .bold, 0, mono: false)).width; box(CGRect(x: field.minX + 26 + w, y: field.minY + 23, width: 2, height: 26), 0x1D1D20) }
        }
    }

    private func filesView(_ r: CGRect) {
        scrolls(.files, r) { y in
            let across = max(2, Int(r.width / 170)), step = (r.width - 40) / CGFloat(across)
            for (i, f) in Self.files.enumerated() {
                let b = CGRect(x: r.minX + 20 + CGFloat(i % across) * step, y: y + 20 + CGFloat(i / across) * 160, width: step, height: 150)
                if picked == i { box(b.insetBy(dx: 6, dy: 0), 0x3B82D6, 0.16, round: 12) }
                let p = CGRect(x: b.midX - 56, y: b.minY + 14, width: 112, height: 84)
                if f.hue != nil, i < Self.drawn.count { inside(p, round: 10) { Self.drawn[i].draw(in: p) } } else {
                    let s = CGRect(x: b.midX - 32, y: p.minY, width: 64, height: 84); box(s, 0xF4F5F8, round: 8); rim(s, 0, 0.14, round: 8); icon(.file, CGRect(x: s.midX - 16, y: s.midY - 16, width: 32, height: 32), 0x5B7FA6)
                }
                say(f.name, 0, b.minY + 110, 14, .regular, middle: b.midX); spot(b, .file(i))
            }
            return 40 + CGFloat((Self.files.count + across - 1) / across) * 160
        }
    }

    private func pictureView(_ r: CGRect) {
        box(r, 0x16171A)
        let image = Self.drawn[min(picture, Self.drawn.count - 1)], fit = min((r.width - 120) / 320, (r.height - 40) / 240), size = CGSize(width: 320 * fit, height: 240 * fit)
        image.draw(in: CGRect(x: r.midX - size.width / 2, y: r.midY - size.height / 2, width: size.width, height: size.height))
        for (i, x) in [r.minX + 14, r.maxX - 46].enumerated() { icon(i == 0 ? .chevronLeft : .chevronRight, CGRect(x: x, y: r.midY - 16, width: 32, height: 32), 0xE6E6EA); spot(CGRect(x: x - 14, y: r.minY, width: 60, height: r.height), .nextPicture(i == 0 ? -1 : 1), "hand") }
    }

    private func terminalView(_ r: CGRect) {
        let all = (lines + ["studio % " + command + "▌"]).joined(separator: "\n"), room = CGRect(x: r.minX + 18, y: r.minY + 14, width: r.width - 36, height: r.height)
        let high = (all as NSString).boundingRect(with: CGSize(width: room.width, height: 9_999), options: .usesLineFragmentOrigin, attributes: attributes(15, .regular, 0, mono: true), context: nil).height
        inside(r) { _ = text(all, in: room.offsetBy(dx: 0, dy: min(0, r.height - 28 - high)), 15, 0xD6E2D9, mono: true) }
        spot(r, .front(.terminal), "text")
    }

    /// The bot's pointer: in its own colour, with its name.
    private func mark(_ context: CGContext, _ bot: Bot) {
        ink = context
        let tint = CardPalette.botAccent(name: bot.name, face: bot.face).map { UIColor(CardPalette.bubble($0)) } ?? .black
        context.saveGState(); context.translateBy(x: pointer.x, y: pointer.y); context.scaleBy(x: 2.1, y: 2.1)
        let arrow = FakePointer.arrow; tint.setFill(); UIColor.white.setStroke(); arrow.lineWidth = 1.6; arrow.lineJoinStyle = .round; arrow.fill(); arrow.stroke(); context.restoreGState()
        let words = attributes(20, .semibold, 0xFFFFFF, mono: false), w = (bot.name as NSString).size(withAttributes: words).width, r = CGRect(x: min(pointer.x + 26, 1430 - w - 28), y: min(pointer.y + 36, 860), width: w + 28, height: 36)
        tint.setFill(); UIBezierPath(roundedRect: r, cornerRadius: 18).fill(); (bot.name as NSString).draw(at: CGPoint(x: r.minX + 14, y: r.minY + 6), withAttributes: words)
    }
}

/// The pointer's three shapes.
@MainActor enum FakePointer {
    static var arrow: UIBezierPath {
        let p = UIBezierPath()
        for (i, at) in [(1.0, 1.0), (1, 17.2), (4.9, 13.6), (7.4, 19.4), (10, 18.3), (7.6, 12.6), (12.8, 12.4)].enumerated() { let c = CGPoint(x: at.0, y: at.1); if i == 0 { p.move(to: c) } else { p.addLine(to: c) } }
        p.close(); return p
    }
    private static func png(_ size: CGSize, _ body: (CGContext) -> Void) -> Data {
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).pngData { body($0.cgContext) }
    }
    static let events: [ScreenCursorEvent] = [
        .shape(id: "arrow", png: png(CGSize(width: 28, height: 42)) { c in c.scaleBy(x: 2, y: 2); UIColor.black.setFill(); UIColor.white.setStroke(); let a = arrow; a.lineWidth = 1.3; a.lineJoinStyle = .round; a.fill(); a.stroke() }, hotspot: CGPoint(x: 2, y: 2)),
        .shape(id: "text", png: png(CGSize(width: 18, height: 38)) { c in
            for (colour, width) in [(UIColor.white, 5.0), (UIColor.black, 2.2)] { colour.setStroke(); let p = UIBezierPath(); p.move(to: CGPoint(x: 4, y: 4)); p.addLine(to: CGPoint(x: 14, y: 4)); p.move(to: CGPoint(x: 9, y: 4)); p.addLine(to: CGPoint(x: 9, y: 34)); p.move(to: CGPoint(x: 4, y: 34)); p.addLine(to: CGPoint(x: 14, y: 34)); p.lineWidth = width; p.lineCapStyle = .round; p.stroke() }
        }, hotspot: CGPoint(x: 9, y: 19)),
        .shape(id: "hand", png: png(CGSize(width: 26, height: 31)) { c in c.scaleBy(x: 0.76, y: 0.76)
            let hand = UIBezierPath(roundedRect: CGRect(x: 11, y: 2, width: 7.5, height: 24), cornerRadius: 3.7); hand.append(UIBezierPath(roundedRect: CGRect(x: 8, y: 16, width: 22, height: 21), cornerRadius: 8)); hand.append(UIBezierPath(roundedRect: CGRect(x: 3, y: 19, width: 12, height: 8), cornerRadius: 4))
            UIColor.black.setStroke(); hand.lineWidth = 3; hand.stroke(); UIColor.white.setFill(); hand.fill()
        }, hotspot: CGPoint(x: 11, y: 2)),
    ]
}

/// Watching and driving that computer, as the engine's own watch would be: a new picture after each change, the next only once the last was shown.
final class FakeMacWatch: ScreenWatching, @unchecked Sendable {
    private let mac: FakeMac
    private var pieces: AsyncStream<TabPiece>.Iterator
    private let sends: AsyncStream<TabPiece>.Continuation
    private var cursors: AsyncStream<ScreenCursorEvent>.Iterator
    private let says: AsyncStream<ScreenCursorEvent>.Continuation
    @MainActor private var waits = false
    @MainActor private var stale = false
    @MainActor private var time: Int64 = 0
    let relayed = false, canControl = true

    @MainActor init(_ mac: FakeMac) {
        self.mac = mac
        let (a, b) = AsyncStream<TabPiece>.makeStream(); pieces = a.makeAsyncIterator(); sends = b
        let (c, d) = AsyncStream<ScreenCursorEvent>.makeStream(); cursors = c.makeAsyncIterator(); says = d
        b.yield(.config(codec: .jpeg, width: 2880, height: 1800, codecString: "jpeg"))
        mac.watched(by: self) { [weak self] in self?.changed() }
        changed(); FakePointer.events.forEach { d.yield($0) }; point()
    }
    @MainActor private func changed() {
        if waits { stale = true; return }
        waits = true; stale = false; time += 1_000
        sends.yield(.frame(key: true, timestamp: time, data: mac.frame(scale: 2)))
    }
    @MainActor private func point() { let (p, shape) = mac.cursor; says.yield(.cursor(x: p.x, y: p.y, shapeId: shape)) }
    func nextPiece() async -> TabPiece? { await pieces.next() }
    func nextCursorEvent() async -> ScreenCursorEvent? { await cursors.next() }
    func ack(timestamp: Int64) { Task { @MainActor in waits = false; if stale { changed() } } }
    func requestKeyframe() { Task { @MainActor in changed() } }
    func sendInput(_ input: ScreenInput) throws { Task { @MainActor in mac.take(input); point() } }
    func stop() { sends.finish(); says.finish(); Task { @MainActor in mac.left(by: self) } }
}
#endif
