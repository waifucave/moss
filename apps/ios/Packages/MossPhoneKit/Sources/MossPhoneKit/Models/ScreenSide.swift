import CoreGraphics

/// Where the watched screen and its buttons go on a phone lying on its side. A computer has its menus and scroll bars at its edges, so the buttons get a strip
/// of their own beside the picture wherever that costs the picture nothing: on the side away from the phone's camera, whose own edge may be in the way. Where the
/// picture needs the whole width they lie over it, and the view lets them go while he works.
public struct ScreenSide: Equatable, Sendable {
    /// What a column of round buttons takes.
    public static let strip: CGFloat = 60
    public let beside: Bool
    public let onLeft: Bool
    /// What is kept free of the picture's room at each edge of the page.
    public let left: CGFloat
    public let right: CGFloat

    /// `page` is the whole page; `left` and `right` are the edges the phone's own shape needs.
    public init(page: CGSize, left: CGFloat, right: CGFloat, cameraLeft: Bool, display: CGSize) {
        onLeft = !cameraLeft
        let own = max(Self.strip, cameraLeft ? right : left), other = cameraLeft ? left : right
        let most = page.width - left - right
        // How wide the picture is with nothing beside it.
        let picture = display.height > 0 ? min(most, display.width * page.height / display.height) : most
        beside = page.width - other - own >= picture - 0.5
        self.left = beside && !cameraLeft ? own : left
        self.right = beside && cameraLeft ? own : right
    }
}
