import SwiftUI
import UIKit

/// A single UIKit layout transaction moves the page, its scroll viewport and its composer.
/// Cropping the parent for the keyboard a second time would produce a second displacement.
struct KeyboardSurface<Page: View>: UIViewControllerRepresentable {
    @ViewBuilder let page: () -> Page

    private func root(_ context: Context) -> AnyView {
        AnyView(page()
            .environment(\.self, context.environment)
            .ignoresSafeArea(.keyboard))
    }

    func makeUIViewController(context: Context) -> KeyboardPageController {
        KeyboardPageController(root(context))
    }

    func updateUIViewController(_ controller: KeyboardPageController, context: Context) {
        controller.host.rootView = root(context)
    }
}

final class KeyboardPageController: UIViewController {
    let host: UIHostingController<AnyView>
    init(_ page: AnyView) {
        host = UIHostingController(rootView: page)
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let guide = view.keyboardLayoutGuide
        guide.usesBottomSafeArea = false
        guide.keyboardDismissPadding = ComposerView.restingHeight + ComposerMetrics.lift
        addChild(host)
        host.safeAreaRegions = .container
        let page = host.view!
        page.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(page)
        NSLayoutConstraint.activate([
            page.topAnchor.constraint(equalTo: view.topAnchor),
            page.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            page.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            page.bottomAnchor.constraint(equalTo: guide.topAnchor)
        ])
        host.didMove(toParent: self)
        #if DEBUG
        if KeyboardTrace.shared.enabled { KeyboardTrace.shared.surface = view }
        #endif
    }
}

/// A short transcript can still dismiss the keyboard interactively, but its rubber band must
/// not drag the last bubble through the field. Leave actual scrolling and long histories alone.
struct TranscriptPan: UIViewRepresentable {
    func makeUIView(context: Context) -> Marker { Marker() }
    func updateUIView(_ uiView: Marker, context: Context) {}
    static func dismantleUIView(_ uiView: Marker, coordinator: ()) { uiView.detach() }

    final class Marker: UIView {
        private weak var transcript: UIScrollView?
        private var lock: CGFloat?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            detach()
            guard window != nil else { return }
            var parent = superview
            while let view = parent {
                if let scroll = view as? UIScrollView {
                    transcript = scroll
                    scroll.panGestureRecognizer.addTarget(self, action: #selector(pan(_:)))
                    return
                }
                parent = view.superview
            }
        }

        func detach() {
            transcript?.panGestureRecognizer.removeTarget(self, action: #selector(pan(_:)))
            transcript = nil
            lock = nil
        }

        @objc private func pan(_ gesture: UIPanGestureRecognizer) {
            guard let scroll = transcript else { return }
            if gesture.state == .began {
                let insets = scroll.adjustedContentInset
                let fits = scroll.contentSize.height + insets.top + insets.bottom <= scroll.bounds.height + 1
                let up = window.map { $0.keyboardLayoutGuide.layoutFrame.height > $0.safeAreaInsets.bottom + 1 } ?? false
                lock = fits && up && gesture.velocity(in: scroll).y > 0 ? -insets.top : nil
            }
            if let lock, scroll.contentOffset.y < lock { scroll.contentOffset.y = lock }
            if gesture.state != .began && gesture.state != .changed { lock = nil }
        }
    }
}

/// Only the transcript fades. Its bars and glass controls remain outside this mask.
struct TranscriptEdges: ViewModifier {
    @State private var insets = EdgeInsets()
    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: EdgeInsets.self) { $0.contentInsets } action: { _, value in insets = value }
            .mask {
                GeometryReader { geo in
                    let h = max(1, geo.size.height)
                    let top = min(1, max(0, insets.top / h))
                    let bottom = max(top, min(1, 1 - insets.bottom / h))
                    LinearGradient(stops: [
                        .init(color: .clear, location: max(0, top - 48 / h)),
                        .init(color: .black, location: top),
                        .init(color: .black, location: bottom),
                        .init(color: .clear, location: min(1, bottom + 32 / h))
                    ], startPoint: .top, endPoint: .bottom)
                }
            }
    }
}
