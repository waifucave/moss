import SwiftUI
import UIKit

/// A non-modal floating attachment menu. With the software keyboard up it stands over the keyboard's top rows, laid into the
/// keyboard's own window (`KeyboardOverlay`); when that window isn't known, or the card doesn't show in it, it opens in the app's own
/// view hierarchy, above the keyboard's layout guide. Either way the text field keeps its focus and the real keyboard is untouched.
/// With `crossFade` (MOSS Code's composer), Reduce Motion fades it in and out in place instead of showing it at once.
struct ComposerAttachmentPresentation<Content: View>: UIViewRepresentable {
    @Binding var isPresented: Bool
    let isExpanded: Bool
    var crossFade = false
    var width: CGFloat = 280
    var radius: CGFloat = 48
    @ViewBuilder let content: () -> Content
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> AnchorView {
        let view = AnchorView()
        view.isUserInteractionEnabled = false
        view.didLayout = { [weak coordinator = context.coordinator] in
            coordinator?.refresh()
        }
        return view
    }

    func updateUIView(_ view: AnchorView, context: Context) {
        let coordinator = context.coordinator
        coordinator.anchor = view
        coordinator.isPresented = isPresented
        coordinator.isExpanded = isExpanded
        coordinator.crossFade = crossFade
        // At the accessibility sizes the card takes the room there is, so a word stays whole.
        coordinator.width = dynamicTypeSize.isAccessibilitySize ? 380 : width
        coordinator.radius = radius
        coordinator.style = colorScheme == .dark ? .dark : .light
        coordinator.content = AnyView(content()
            .environment(\.colorScheme, colorScheme)
            .environment(\.dynamicTypeSize, dynamicTypeSize)
            .foregroundStyle(.primary)
            .tint(Theme.accent)
            .environment(\.cardPresses, coordinator.presses)
            .coordinateSpace(.named(CardPresses.space))
            .accessibilityAction(.escape) { isPresented = false })
        coordinator.onDismiss = {
            withAnimation(.snappy(duration: 0.2)) { isPresented = false }
        }
        coordinator.refresh(updateContent: true)
    }

    static func dismantleUIView(_ view: AnchorView, coordinator: Coordinator) {
        view.didLayout = nil
        tmpTrace("dismantle")
        coordinator.tearDown()
    }

    final class AnchorView: UIView {
        var didLayout: (() -> Void)?
        override func layoutSubviews() {
            super.layoutSubviews()
            didLayout?()
        }
        override func didMoveToWindow() {
            super.didMoveToWindow()
            didLayout?()
        }
    }

    final class OverlayController: UIViewController {
        var onResize: (() -> Void)?
        var onLayout: (() -> Void)?

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            onLayout?()
        }

        override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
            super.viewWillTransition(to: size, with: coordinator)
            // Close during a scene rotation/resize; reopening uses the new anchor geometry.
            onResize?()
        }
    }

    /// Everything beside the card, over the keys too: a tap closes the menu, and VoiceOver finds it as Close.
    final class Beside: UIView {
        var close: (() -> Void)?
        init(frame: CGRect, close: @escaping () -> Void) {
            super.init(frame: frame)
            self.close = close
            autoresizingMask = [.flexibleWidth, .flexibleHeight]
            isAccessibilityElement = true
            accessibilityLabel = "Close"
            accessibilityTraits = .button
        }
        required init?(coder: NSCoder) { nil }
        override func accessibilityActivate() -> Bool { close?(); return true }
        override func accessibilityPerformEscape() -> Bool { close?(); return true }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        weak var anchor: AnchorView?
        var isPresented = false
        var isExpanded = false
        var crossFade = false
        var style: UIUserInterfaceStyle = .unspecified
        var content = AnyView(EmptyView())
        var onDismiss: (() -> Void)?
        var width: CGFloat = 280
        var radius: CGFloat = 48
        let presses = CardPresses()
        private var overlayController: OverlayController?
        /// Over the keys: the keyboard's window, the menu's ground in it, and the catcher in the app's own window under it.
        private weak var keyboardWindow: UIWindow?
        private var ground: UIView?
        private var catcher: UIView?
        /// The keyboard's window lost the menu it had: until it closes, it is the one above the keyboard.
        private var avoidsKeys = false
        private var host: UIHostingController<AnyView>?
        private var sourceRect: CGRect = .zero
        private var openedExpanded = false
        private var isClosing = false
        private var isOpening = false

        func refresh(updateContent: Bool = false) {
            guard isPresented else {
                if host != nil { tmpTrace("not presented") }
                avoidsKeys = false
                dismiss()
                return
            }
            guard let anchor, let sourceWindow = anchor.window,
                  !anchor.bounds.isEmpty else { return }

            if ground != nil {
                if updateContent { host?.rootView = content }
                ground?.overrideUserInterfaceStyle = style
                if isClosing { isClosing = false; host?.view.layer.removeAllAnimations() }
                if !isOpening { placeCard(animateFromSource: false) }
            } else if overlayController == nil {
                if !avoidsKeys, openOverKeys(from: sourceWindow) { return }
                guard var presenter = sourceWindow.rootViewController else { return }
                while let presented = presenter.presentedViewController { presenter = presented }
                let controller = OverlayController()
                controller.onResize = { [weak self] in self?.onDismiss?() }
                controller.onLayout = { [weak self] in
                    guard let self, !self.isOpening, !self.isClosing else { return }
                    self.placeCard(animateFromSource: false)
                }
                controller.overrideUserInterfaceStyle = style
                controller.view.backgroundColor = .clear
                controller.view.frame = presenter.view.bounds
                controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
                controller.view.clipsToBounds = true
                controller.view.keyboardLayoutGuide.followsUndockedKeyboard = true
                openedExpanded = isExpanded
                controller.view.accessibilityViewIsModal = true
                let tap = UITapGestureRecognizer(target: self, action: #selector(outsideTapped))
                tap.delegate = self
                controller.view.addGestureRecognizer(tap)

                let host = UIHostingController(rootView: content)
                host.safeAreaRegions = []
                host.view.backgroundColor = .clear
                controller.addChild(host)
                controller.view.addSubview(host.view)
                host.didMove(toParent: controller)
                self.host = host
                self.overlayController = controller
                // Containment, not modal presentation or a new key window: never resign the
                // composer's first responder and never snapshot/replace the system keyboard.
                isOpening = true
                presenter.addChild(controller)
                presenter.view.addSubview(controller.view)
                controller.didMove(toParent: presenter)
                controller.view.layoutIfNeeded()
                placeCard(animateFromSource: !avoidsKeys)
            } else {
                if updateContent { host?.rootView = content }
                overlayController?.overrideUserInterfaceStyle = style
                if isClosing {
                    isClosing = false
                    host?.view.layer.removeAllAnimations()
                }
                if !isOpening { placeCard(animateFromSource: false) }
            }
        }

        /// Lays the menu into the keyboard's window. False, with nothing left there, whenever it can't or the card doesn't show:
        /// decided before anything is drawn, so the menu above the keyboard opens in the same moment instead.
        private func openOverKeys(from app: UIWindow) -> Bool {
            guard let window = KeyboardOverlay.shared.window(over: app), let root = app.rootViewController?.view else { return false }
            let ground = UIView(frame: window.bounds)
            ground.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            ground.overrideUserInterfaceStyle = style
            ground.accessibilityViewIsModal = true
            let beside = Beside(frame: ground.bounds) { [weak self] in self?.onDismiss?() }
            beside.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(outsideTapped)))
            ground.addSubview(beside)
            let host = UIHostingController(rootView: content)
            host.safeAreaRegions = []
            host.view.backgroundColor = .clear
            ground.addSubview(host.view)
            // Under it, in the app's own window: taps the keyboard's window leaves to the app, and nothing behind it for VoiceOver.
            let catcher = UIView(frame: root.bounds)
            catcher.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            catcher.accessibilityViewIsModal = true
            catcher.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(caught(_:))))
            self.host = host; self.ground = ground; self.catcher = catcher
            keyboardWindow = window
            openedExpanded = isExpanded
            isOpening = true
            window.addSubview(ground)
            ground.layoutIfNeeded()
            placeCard(animateFromSource: false)
            guard KeyboardOverlay.shared.shows(host.view, in: ground, of: window) else { tearDown(); return false }
            root.addSubview(catcher)
            if KeyboardOverlayDoor.current == .noTouches { ground.isUserInteractionEnabled = false }
            let center = NotificationCenter.default
            for name in [UIResponder.keyboardWillHideNotification, UIApplication.willResignActiveNotification, UIScene.didEnterBackgroundNotification] {
                center.addObserver(self, selector: #selector(leaveKeys), name: name, object: nil)
            }
            center.addObserver(self, selector: #selector(keysWindowHidden(_:)), name: UIWindow.didBecomeHiddenNotification, object: nil)
            isOpening = true
            placeCard(animateFromSource: true)
            // Once more when it has been drawn: gone or hidden by then, the menu above the keyboard takes over without a movement.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self, weak ground] in
                guard let self, let ground, self.ground === ground, !self.isClosing, let shown = self.host?.view else { return }
                if self.keyboardWindow.map({ ground.window === $0 && KeyboardOverlay.shows($0) }) != true || shown.layer.presentation() == nil {
                    self.tearDown()
                    self.avoidsKeys = true
                    self.refresh()
                }
            }
            UIAccessibility.post(notification: .screenChanged, argument: host.view)
            return true
        }

        /// The keyboard goes, a call comes in, the app leaves: nothing of the menu stays, at once.
        @objc private func leaveKeys() {
            guard ground != nil else { return }
            tmpTrace("leaveKeys " + Thread.callStackSymbols.prefix(8).joined(separator: " / "))
            tearDown()
            isPresented = false
            onDismiss?()
        }
        @objc private func keysWindowHidden(_ note: Notification) {
            if let window = note.object as? UIWindow, window === keyboardWindow { leaveKeys() }
        }
        /// A tap the keyboard's window left to the app: on the card it is its row's, beside it the menu closes.
        @objc private func caught(_ tap: UITapGestureRecognizer) {
            guard let host, !isClosing else { return }
            let point = tap.location(in: nil), card = host.view.frame
            tmpTrace("caught \(point) card \(card) rows \(presses.rows.values.map(\.frame))")
            if card.contains(point) { presses.press(at: CGPoint(x: point.x - card.minX, y: point.y - card.minY)) } else { onDismiss?() }
        }

        private func placeCard(animateFromSource: Bool) {
            guard let anchor, let container = ground ?? overlayController?.view, let host else { return }
            // Between the two windows nothing converts (they are of different scenes), and nothing has to: they cover the same screen.
            let overKeys = ground != nil
            let source = overKeys ? anchor.convert(anchor.bounds, to: nil) : anchor.convert(anchor.bounds, to: container)
            sourceRect = source
            let bounds = container.bounds
            let insets = overKeys ? anchor.window?.safeAreaInsets ?? .zero : container.safeAreaInsets
            let margin: CGFloat = 12
            let width = min(self.width, bounds.width - insets.left - insets.right - margin * 2)
            // The guide includes the keyboard's accessory/prediction region. When hidden it
            // collapses to the bottom safe area, so the resting layout remains unchanged.
            let keyboard = container.keyboardLayoutGuide.layoutFrame
            let keyboardVisible = keyboard.height > insets.bottom + 1 && keyboard.intersects(bounds)
            var bottom = min(bounds.maxY - insets.bottom - margin,
                             keyboardVisible ? keyboard.minY - 8 : bounds.maxY)
            if overKeys, let keys = KeyboardOverlay.shared.keyboard {
                // Over the suggestions and the first row of keys; a card too tall for that reaches further down before it scrolls.
                let room = bounds.maxY - insets.bottom - margin
                let tall = host.sizeThatFits(in: CGSize(width: width, height: room - insets.top - margin)).height
                bottom = min(room, max(keys.minY + Self.overlap, insets.top + margin + tall))
            }
            let availableHeight = max(1, bottom - insets.top - margin)
            let size = host.sizeThatFits(in: CGSize(width: width, height: availableHeight))
            let height = min(size.height, availableHeight)
            let left = min(max(source.minX - 8, insets.left + margin),
                           bounds.maxX - insets.right - margin - width)
            // Keep the existing anchoring, moving the focused card only as far upward as
            // needed to leave an 8 pt gap above the keyboard. At rest, open from the pill.
            let preferredTop = overKeys ? bottom - height : openedExpanded ? source.midY + 12 - height / 2 : source.maxY - height
            let top = min(max(preferredTop, insets.top + margin),
                          bottom - height)
            let center = CGPoint(x: left + width / 2, y: top + height / 2)
            host.view.bounds = CGRect(origin: .zero, size: CGSize(width: width, height: height))

            if animateFromSource && crossFade && UIAccessibility.isReduceMotionEnabled && !Motion.stillForTests {
                // Reduce Motion: a cross-fade in place, nothing grows or moves.
                host.view.center = center
                host.view.transform = .identity
                host.view.alpha = 0
                UIView.animate(withDuration: 0.2, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
                    host.view.alpha = 1
                } completion: { [weak self] _ in
                    guard let self else { return }
                    self.isOpening = false
                    if !self.isClosing { self.placeCard(animateFromSource: false) }
                }
            } else if animateFromSource && !(UIAccessibility.isReduceMotionEnabled || Motion.stillForTests) {
                host.view.center = CGPoint(x: source.midX, y: source.midY)
                host.view.transform = CGAffineTransform(scaleX: source.width / width,
                                                       y: source.height / height)
                host.view.alpha = 0
                UIView.animate(withDuration: 0.3, delay: 0, usingSpringWithDamping: 0.86,
                               initialSpringVelocity: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
                    host.view.center = center
                    host.view.transform = .identity
                    host.view.alpha = 1
                } completion: { [weak self] _ in
                    guard let self else { return }
                    self.isOpening = false
                    if !self.isClosing { self.placeCard(animateFromSource: false) }
                }
            } else {
                host.view.center = center
                host.view.transform = .identity
                host.view.alpha = 1
                isOpening = false
            }
        }

        private func dismiss() {
            guard let host, !isClosing else { return }
            isClosing = true
            let source = sourceRect
            let fadeOnly = crossFade && UIAccessibility.isReduceMotionEnabled
            UIView.animate(withDuration: Motion.stillForTests ? 0 : (fadeOnly ? 0.18 : (UIAccessibility.isReduceMotionEnabled ? 0 : 0.2)),
                           delay: 0, options: [.beginFromCurrentState]) {
                if !host.view.bounds.isEmpty && !fadeOnly {
                    host.view.center = CGPoint(x: source.midX, y: source.midY)
                    host.view.transform = CGAffineTransform(scaleX: source.width / host.view.bounds.width,
                                                           y: source.height / host.view.bounds.height)
                }
                host.view.alpha = 0
            } completion: { [weak self] _ in
                guard let self, self.isClosing else { return }
                self.tearDown()
            }
        }

        /// How far over the keyboard the menu reaches: its suggestions and most of the first row of keys.
        private static var overlap: CGFloat { 84 }

        func tearDown() {
            if ground != nil {
                NotificationCenter.default.removeObserver(self)
                ground?.removeFromSuperview()
                catcher?.removeFromSuperview()
                ground = nil; catcher = nil; keyboardWindow = nil
                presses.clear()
                UIAccessibility.post(notification: .screenChanged, argument: nil)
            }
            overlayController?.onLayout = nil
            overlayController?.onResize = nil
            overlayController?.willMove(toParent: nil)
            overlayController?.view.removeFromSuperview()
            overlayController?.removeFromParent()
            overlayController = nil
            host = nil
            isClosing = false
            isOpening = false
        }

        @objc private func outsideTapped() { tmpTrace("outside")
 if !isClosing { onDismiss?() } }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            // Outside app-content taps and the card's rounded corners dismiss without
            // activating the transcript/composer. The real keyboard remains independently usable.
            guard let host else { return true }
            let shape = UIBezierPath(roundedRect: host.view.bounds, cornerRadius: radius)
            return !shape.contains(touch.location(in: host.view))
        }
    }
}

/// The composer's card material: neutral interactive glass and the gutters. The question box wears the same, so the composer
/// and the question are two pieces of one material.
struct ComposerChrome: ViewModifier {
    @Environment(\.transcriptEdges) private var edges
    /// Gutters, parametrized for the focus choreography: at rest the compact pill floats with a
    /// narrower width and 6 pt bottom breath; with the keyboard up the composer widens to 8 pt
    /// sides and retains a small 8 pt lift above the keyboard. Non-composer wearers (the question
    /// box) keep the resting values.
    var horizontal: CGFloat = 16
    var bottom: CGFloat = 6
    var radius: CGFloat = 22

    func body(content: Content) -> some View {
        // Neutral interactive glass, no tint: it adapts only to what is behind it and to the appearance.
        Group {
            if let edges {
                content.background { TranscriptGlass(interaction: edges.bottom, radius: radius) }
            } else {
                content.glassEffect(.regular.interactive(), in: .rect(cornerRadius: radius, style: .continuous))
            }
        }
        .padding(.horizontal, horizontal)
        .padding(.bottom, bottom)
    }
}

/// A window of the composer's own over the app's windows: where MOSS Code's composer draws the effort slider and its blur. It is
/// never made key, so the field keeps its focus and the keyboard stays up (the system draws the keyboard over it).
enum KeyboardLevel {
    /// Above every window of the scene.
    static func level(in scene: UIWindowScene) -> UIWindow.Level {
        UIWindow.Level(rawValue: max(10_000_000, scene.windows.map(\.windowLevel.rawValue).max() ?? 0) + 1)
    }
    static func window(in scene: UIWindowScene) -> UIWindow {
        let w = UIWindow(windowScene: scene)
        w.windowLevel = level(in: scene)
        w.backgroundColor = .clear
        return w
    }
}

/// Shows SwiftUI content full screen in a `KeyboardLevel` window while `isPresented`: its coordinates are the app window's (no safe
/// area), so the content places itself by frames read in the global space. Taken down when no longer presented or when the view goes.
struct AboveKeyboard<Content: View>: UIViewRepresentable {
    let isPresented: Bool
    @ViewBuilder let content: () -> Content
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.isUserInteractionEnabled = false
        return v
    }
    func updateUIView(_ view: UIView, context: Context) {
        let c = context.coordinator
        guard isPresented else { c.hide(); return }
        let root = AnyView(content()
            .environment(\.colorScheme, colorScheme)
            .environment(\.dynamicTypeSize, dynamicTypeSize)
            .tint(Theme.accent))
        c.show(root, from: view, style: colorScheme == .dark ? .dark : .light)
    }
    static func dismantleUIView(_ view: UIView, coordinator: Coordinator) { coordinator.hide() }

    final class Coordinator {
        private var window: UIWindow?
        private var host: UIHostingController<AnyView>?
        func show(_ root: AnyView, from view: UIView, style: UIUserInterfaceStyle) {
            if let host {
                host.rootView = root
                window?.overrideUserInterfaceStyle = style
                return
            }
            guard let scene = view.window?.windowScene else { return }
            let w = KeyboardLevel.window(in: scene)
            let h = UIHostingController(rootView: root)
            h.safeAreaRegions = []
            h.view.backgroundColor = .clear
            w.overrideUserInterfaceStyle = style
            w.rootViewController = h
            w.isHidden = false
            window = w
            host = h
        }
        func hide() {
            window?.isHidden = true
            window?.rootViewController = nil
            window = nil
            host = nil
        }
    }
}
