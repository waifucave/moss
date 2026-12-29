import UIKit
import UniformTypeIdentifiers

/// A picture pasted into the message box goes along with the message, as one chosen with the plus does; words stand where the cursor is.
@MainActor final class PicturePaste: NSObject, UITextPasteDelegate {
    var take: (Data) -> Void = { _ in }

    func serve(_ field: any UITextPasteConfigurationSupporting) {
        guard field.pasteDelegate !== self else { return }
        field.pasteDelegate = self
        // The field says by this whether the system offers Paste at all.
        let kinds = UIPasteConfiguration(forAccepting: NSString.self)
        kinds.addTypeIdentifiers(forAccepting: UIImage.self)
        field.pasteConfiguration = kinds
    }

    /// A program that copies words and a picture of them means the words (as on a watched screen, `ScreenClipboard`).
    static func isPicture(_ given: NSItemProvider) -> Bool {
        given.hasItemConformingToTypeIdentifier(UTType.image.identifier) && !given.canLoadObject(ofClass: NSString.self)
    }

    func textPasteConfigurationSupporting(_ field: any UITextPasteConfigurationSupporting, transform item: any UITextPasteItem) {
        let given = item.itemProvider
        guard Self.isPicture(given) else { return item.setDefaultResult() }
        item.setNoResult()
        _ = given.loadDataRepresentation(for: .image) { [weak self] data, _ in
            guard let data else { return }
            Task { @MainActor in self?.take(data) }
        }
    }
}
