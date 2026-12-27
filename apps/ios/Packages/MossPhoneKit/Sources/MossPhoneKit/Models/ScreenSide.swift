import CoreGraphics

/// Where the watched screen and its buttons go on a phone lying on its side. A computer has its menus and scroll bars at its edges, so the buttons get a strip
/// of their own at the picture's right, whichever way the phone lies, wherever that costs the picture nothing. Where the picture needs the whole width they lie
/// over it, and the view lets them go while he works.
public struct ScreenSide: Equatable, Sendable {
    /// What a column of round buttons takes.
    public static let strip: CGFloat = 60
    public let beside: Bool
    /// What is kept free of the picture's room at each edge of the page.
    public let left: CGFloat
    public let right: CGFloat

    /// `page` is the whole page; `left` and `right` are the edges the phone's own shape needs.
    public init(page: CGSize, left: CGFloat, right: CGFloat, display: CGSize) {
        let own = max(Self.strip, right), most = page.width - left - right
        // How wide the picture is with nothing beside it.
        let picture = display.height > 0 ? min(most, display.width * page.height / display.height) : most
        beside = page.width - left - own >= picture - 0.5
        self.left = left
        self.right = beside ? own : right
    }
}
