import ObjectiveC
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// A picture pasted into the message box goes along with the message, as one chosen with the plus does; words stand where the cursor is.
/// The clipboard's kinds are asked without reading it; it is read only for the person's own Paste, so iOS asks nothing.
@MainActor final class PicturePaste {
    var take: (Data) -> Void = { _ in }

    /// Whether what lies on the clipboard is a picture. A program that copies words and a picture of them means the words (`ScreenClipboard` too).
    static func isPicture(_ kinds: [String]) -> Bool {
        let kinds = kinds.compactMap { UTType($0) }
        return kinds.contains { $0.conforms(to: .image) } && !kinds.contains { $0.conforms(to: .plainText) }
    }
    static func waits(on board: UIPasteboard = .general) -> Bool { (board.types(forItemSet: nil) ?? []).contains(where: isPicture) }

    /// Every picture there is, each for itself.
    func paste(from board: UIPasteboard = .general) {
        for given in board.itemProviders where Self.isPicture(given.registeredTypeIdentifiers) {
            _ = given.loadDataRepresentation(for: .image) { [weak self] data, _ in
                guard let data else { return }
                Task { @MainActor in self?.take(data) }
            }
        }
    }

    // MARK: The system's own field

    /// SwiftUI's field offers Paste for words alone, and leaves no place to say otherwise: this one field gets a class of its own that answers for a picture,
    /// and is what it was in everything else.
    func serve(_ field: UIResponder) {
        objc_setAssociatedObject(field, &Self.taker, self, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        guard let was = object_getClass(field), !NSStringFromClass(was).hasPrefix(Self.mark) else { return }
        object_setClass(field, Self.taught(was))
    }

    /// Where the message box's own field stands.
    weak var place: UIView?
    /// Whether `field` is that one: just after a tap out of another field (a search) the keyboard still belongs to that other one.
    func isOwn(_ field: UIResponder) -> Bool {
        guard let place, let field = field as? UIView, let window = place.window, field.window === window else { return false }
        let at = field.convert(field.bounds, to: window)
        return place.convert(place.bounds, to: window).insetBy(dx: -1, dy: -1).contains(CGPoint(x: at.midX, y: at.midY))
    }
    /// Lies behind the field, at its size.
    struct Place: UIViewRepresentable {
        let pastes: PicturePaste
        func makeUIView(context: Context) -> UIView { let view = UIView(); view.isUserInteractionEnabled = false; return view }
        func updateUIView(_ view: UIView, context: Context) { pastes.place = view }
    }

    private static let mark = "MossPastes_"
    private static var taker: UInt8 = 0
    private static func taker(of field: UIResponder) -> PicturePaste? { objc_getAssociatedObject(field, &taker) as? PicturePaste }

    private static func taught(_ was: AnyClass) -> AnyClass {
        let name = mark + NSStringFromClass(was)
        if let known = objc_lookUpClass(name) { return known }
        guard let new = objc_allocateClassPair(was, name, 0) else { return was }
        let can = #selector(UIResponder.canPerformAction(_:withSender:)), paste = #selector(UIResponderStandardEditActions.paste(_:))
        typealias Can = @convention(c) (UIResponder, Selector, Selector, Any?) -> Bool
        typealias Paste = @convention(c) (UIResponder, Selector, Any?) -> Void
        guard let canBefore = class_getInstanceMethod(was, can), let pasteBefore = class_getInstanceMethod(was, paste) else { return was }
        let asks = unsafeBitCast(method_getImplementation(canBefore), to: Can.self), pastes = unsafeBitCast(method_getImplementation(pasteBefore), to: Paste.self)
        let answers: @convention(block) (UIResponder, Selector, Any?) -> Bool = { field, action, sender in
            MainActor.assumeIsolated { action == paste && taker(of: field) != nil && waits() } || asks(field, can, action, sender)
        }
        let does: @convention(block) (UIResponder, Any?) -> Void = { field, sender in
            if let mine = MainActor.assumeIsolated({ waits() ? taker(of: field) : nil }) { MainActor.assumeIsolated { mine.paste() } } else { pastes(field, paste, sender) }
        }
        class_addMethod(new, can, imp_implementationWithBlock(answers), method_getTypeEncoding(canBefore))
        class_addMethod(new, paste, imp_implementationWithBlock(does), method_getTypeEncoding(pasteBefore))
        objc_registerClassPair(new)
        return new
    }
}
