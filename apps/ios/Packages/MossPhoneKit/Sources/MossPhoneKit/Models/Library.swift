import Foundation

public struct LibraryScope: Hashable, Sendable {
    public var session, computer, kind, origin, sort: String?
    public init(session: String? = nil, computer: String? = nil, kind: String? = nil, origin: String? = nil, sort: String? = nil) {
        self.session = session; self.computer = computer; self.kind = kind; self.origin = origin; self.sort = sort
    }
}

/// One file of the library's list (`library.list`): what the person's sessions made and what was sent, over all their environments.
public struct LibraryItem: Identifiable, Hashable, Sendable {
    public var id: String
    public var name: String
    /// `page`, `document`, `sheet`, `slides`, `picture`, `video`, `sound` or `file`.
    public var kind: String
    public var at: Int64
    public var size: Int64?
    /// Where it lies; `off`: that environment can't be reached now, and the file is nowhere else.
    public var on: String
    public var off: Bool
    /// What it is of: a session's title or a bot's name.
    public var of: String?
    public var session: String?
    public var attached: Bool
    public var own: Bool
    /// Its ids among the files the library keeps: only such a one is deleted here.
    public var kept: [String]
    public init(id: String, name: String, kind: String = "file", at: Int64, size: Int64? = nil, on: String, off: Bool = false, of: String? = nil, attached: Bool = false, own: Bool = false, kept: [String] = [], session: String? = nil) {
        self.session = session
        self.id = id; self.name = name; self.kind = kind; self.at = at; self.size = size; self.on = on; self.off = off; self.of = of; self.attached = attached; self.own = own; self.kept = kept
    }
}
public struct LibraryPage: Hashable, Sendable {
    public var items: [LibraryItem]
    public var next: String?
    /// The list is brought up to date meanwhile: asked again in a moment, it may have more.
    public var asking: Bool
    public init(items: [LibraryItem], next: String?, asking: Bool = false) { self.items = items; self.next = next; self.asking = asking }
}
/// What the kept files take on `on`. `waiting`: so many lie only on another environment and are still being copied.
public struct LibrarySpace: Hashable, Sendable {
    public var on: String
    public var bytes: Int64
    public var waiting: Int
    public init(on: String, bytes: Int64, waiting: Int) { self.on = on; self.bytes = bytes; self.waiting = waiting }
}
