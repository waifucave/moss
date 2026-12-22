import UIKit
import SwiftUI

// A throwaway: which public way draws a menu over the keyboard's keys while the keyboard stays up. One way per launch (`-way <name>`).
let way: String = {
    let a = ProcessInfo.processInfo.arguments
    guard let i = a.firstIndex(of: "-way"), i + 1 < a.count else { return "window" }
    return a[i + 1]
}()

@main final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ a: UIApplication, didFinishLaunchingWithOptions o: [UIApplication.LaunchOptionsKey: Any]?) -> Bool { true }
    func application(_ a: UIApplication, configurationForConnecting s: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: nil, sessionRole: s.role); c.delegateClass = SceneDelegate.self; return c
    }
}
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo s: UISceneSession, options: UIScene.ConnectionOptions) {
        let w = UIWindow(windowScene: scene as! UIWindowScene)
        w.rootViewController = Root(); w.makeKeyAndVisible(); window = w
    }
}

/// The card itself: four rows in the system's glass.
struct Card: View {
    let picked: (Int) -> Void
    var glass = true
    var body: some View {
        let rows = VStack(spacing: 0) {
            ForEach(1..<5) { i in
                Button { picked(i) } label: {
                    HStack { Circle().fill(.primary.opacity(0.1)).frame(width: 44, height: 44); Text("Row \(i)"); Spacer() }
                        .padding(.horizontal, 12).frame(height: 68).contentShape(.rect)
                }.buttonStyle(.plain).accessibilityIdentifier("row\(i)")
            }
        }.padding(12).frame(width: 280)
        if glass { rows.glassEffect(.regular, in: .rect(cornerRadius: 48, style: .continuous)) } else { rows }
    }
}

/// Older answers say the level's setter is capped and its getter is what counts.
final class HighWindow: UIWindow {
    override var windowLevel: UIWindow.Level { get { .init(20_000_000) } set { super.windowLevel = newValue } }
}
final class Loose: UIView {
    /// Children drawn outside this view still take touches.
    override func point(inside p: CGPoint, with e: UIEvent?) -> Bool { subviews.contains { $0.point(inside: convert(p, to: $0), with: e) } || super.point(inside: p, with: e) }
}
final class Full: UIViewController {
    var close: (() -> Void)?
    override func viewDidLoad() {
        let t = UITapGestureRecognizer(target: self, action: #selector(out)); t.cancelsTouchesInView = false
        let back = UIView(frame: view.bounds); back.autoresizingMask = [.flexibleWidth, .flexibleHeight]; back.addGestureRecognizer(t)
        view.insertSubview(back, at: 0)
    }
    @objc func out() { close?() }
}
final class Accessory: UIInputViewController {
    let loose = Loose()
    var tall: CGFloat = 0
    override func loadView() {
        let v = UIInputView(frame: CGRect(x: 0, y: 0, width: 390, height: tall), inputViewStyle: .default)
        v.allowsSelfSizing = true; v.backgroundColor = .clear; view = v
        let h = v.heightAnchor.constraint(equalToConstant: tall); h.priority = .init(999); h.isActive = true
    }
}
/// Its accessory controller comes from up the responder chain, as a plain container would give it.
final class Root: UIViewController, UIPopoverPresentationControllerDelegate, UIContextMenuInteractionDelegate, UIEditMenuInteractionDelegate {
    let field = UITextView(), plus = UIButton(type: .system), status = UILabel(), bar = UIView()
    let accessory = Accessory()
    var usesAccessory: Bool { way.hasPrefix("acc") }
    var extra: UIWindow?
    var full: Full?
    var picked = 0
    var edit: UIEditMenuInteraction?
    override var inputAccessoryViewController: UIInputViewController? { way == "accChain" ? accessory : nil }

    /// Research only: a window that became visible and isn't one of this scene's (the notification is public; the window is the system's).
    weak var other: UIWindow?
    var still: UIView?
    override func viewDidLoad() {
        NotificationCenter.default.addObserver(forName: UIWindow.didBecomeVisibleNotification, object: nil, queue: nil) { [weak self] n in
            guard let self, way == "research", let w = n.object as? UIWindow, w.windowScene !== self.view.window?.windowScene else { return }
            self.other = w
        }
        if ProcessInfo.processInfo.arguments.contains("-dark") { overrideUserInterfaceStyle = .dark }
        view.backgroundColor = .systemBackground
        status.accessibilityIdentifier = "status"; status.numberOfLines = 0; status.font = .systemFont(ofSize: 11)
        field.accessibilityIdentifier = "field"; field.font = .systemFont(ofSize: 17); field.text = "Hello world"; field.isScrollEnabled = false; field.backgroundColor = .clear
        plus.setTitle("+", for: .normal); plus.titleLabel?.font = .systemFont(ofSize: 28); plus.accessibilityIdentifier = "plus"
        bar.backgroundColor = .secondarySystemBackground; bar.layer.cornerRadius = 24
        for v in [status, bar] { v.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(v) }
        for v in [field, plus] as [UIView] { v.translatesAutoresizingMaskIntoConstraints = false; bar.addSubview(v) }
        NSLayoutConstraint.activate([
            status.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), status.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 12), status.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -12),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 12), bar.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -12),
            bar.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -8),
            plus.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 4), plus.bottomAnchor.constraint(equalTo: bar.bottomAnchor, constant: -4), plus.widthAnchor.constraint(equalToConstant: 44), plus.heightAnchor.constraint(equalToConstant: 44),
            field.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 12), field.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -12), field.topAnchor.constraint(equalTo: bar.topAnchor, constant: 8), field.bottomAnchor.constraint(equalTo: plus.topAnchor),
        ])
        if way == "accMenu" { accessory.tall = 44 }
        if usesAccessory && way != "accChain" { field.inputAccessoryView = accessory.view }
        if way == "accMenu" {
            let b = UIButton(type: .system); b.setTitle("+", for: .normal); b.accessibilityIdentifier = "accplus"; b.frame = CGRect(x: 8, y: 0, width: 44, height: 44)
            b.menu = UIMenu(children: (1..<5).map { i in UIAction(title: "Row \(i)") { [weak self] _ in self?.pick(i) } }); b.showsMenuAsPrimaryAction = true
            accessory.view.addSubview(b); plus.isHidden = true
        }
        if way.hasPrefix("menu") {
            plus.menu = UIMenu(options: way == "menuPalette" ? .displayInline : [], children: (1...(way == "menuLong" ? 12 : 4)).map { i in
                UIAction(title: "Row \(i)", image: UIImage(systemName: "camera")) { [weak self] _ in self?.pick(i) } })
            plus.showsMenuAsPrimaryAction = true
        } else if way == "context" {
            plus.addInteraction(UIContextMenuInteraction(delegate: self))
        } else {
            plus.addTarget(self, action: #selector(open), for: .touchUpInside)
        }
        if way == "edit" { let e = UIEditMenuInteraction(delegate: self); plus.addInteraction(e); edit = e }
        for n in [UIResponder.keyboardWillHideNotification, UIResponder.keyboardWillShowNotification, UIResponder.keyboardWillChangeFrameNotification, UITextView.textDidEndEditingNotification] {
            NotificationCenter.default.addObserver(forName: n, object: nil, queue: .main) { [weak self] n in
                guard let self, self.armed else { return }
                self.moved.append(n.name.rawValue.replacingOccurrences(of: "UIKeyboard", with: "").replacingOccurrences(of: "Notification", with: "")); self.say()
            }
        }
        say()
    }
    var armed = false, moved: [String] = []
    override func viewDidAppear(_ a: Bool) {
        super.viewDidAppear(a)
        field.becomeFirstResponder()
        field.selectedRange = NSRange(location: 5, length: 0)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.armed = true; self.say() }
    }
    func say() {
        status.text = "way=\(way) picked=\(picked) first=\(field.isFirstResponder) cursor=\(field.selectedRange.location) moved=[\(moved.joined(separator: ","))] accWin=\(usesAccessory ? place(accessory.isViewLoaded ? accessory.view : nil) : "-") cardWin=\(place(card?.view)) other=\(other.map { "\(type(of: $0))@\($0.windowLevel.rawValue) \($0.bounds)" } ?? "-")"
    }
    var card: UIViewController?
    func place(_ v: UIView?) -> String {
        guard let v, let w = v.window else { return "none" }
        return "\(type(of: w))@\(w.windowLevel.rawValue) \(v.convert(v.bounds, to: nil)) ownScene=\(w.windowScene === view.window?.windowScene)"
    }
    func pick(_ i: Int) { picked = i; shut(); if still != nil { still = nil; UIView.performWithoutAnimation { _ = field.becomeFirstResponder() } } }
    func shut() {
        extra?.isHidden = true; extra = nil
        if let c = card, c.presentingViewController != nil { c.dismiss(animated: false) } else { card?.view.removeFromSuperview() }
        full?.view.removeFromSuperview()
        if let f = full, f.presentingViewController != nil { f.dismiss(animated: false) }
        full = nil; card = nil; say()
    }
    func host(glass: Bool = true) -> UIHostingController<Card> {
        let h = UIHostingController(rootView: Card(picked: { [weak self] in self?.pick($0) }, glass: glass)); h.safeAreaRegions = []; h.view.backgroundColor = .clear
        card = h; return h
    }
    /// Where the card should stand, in the screen: from the plus, reaching over the keyboard's top rows.
    var want: CGRect {
        let p = plus.convert(plus.bounds, to: nil)
        return CGRect(x: 12, y: p.maxY + 96 - 296, width: 280, height: 296)
    }
    func fullCard() -> Full {
        let f = Full(); f.close = { [weak self] in self?.shut() }; f.view.backgroundColor = .clear
        let h = host(); f.addChild(h); f.view.addSubview(h.view); h.view.frame = want; h.didMove(toParent: f); full = f
        return f
    }
    @objc func open() {
        switch way {
        case "window", "windowMax", "windowAlert":
            let w = UIWindow(windowScene: view.window!.windowScene!)
            w.windowLevel = way == "window" ? .init(10_000_002) : way == "windowMax" ? .init(CGFloat(Int32.max)) : .alert + 1
            w.backgroundColor = .clear; w.rootViewController = fullCard(); w.isHidden = false; extra = w
        case "windowGetter", "windowKey":
            let w = way == "windowKey" ? UIWindow(windowScene: view.window!.windowScene!) : HighWindow(windowScene: view.window!.windowScene!)
            w.windowLevel = .init(20_000_000); w.backgroundColor = .clear; w.rootViewController = fullCard(); extra = w
            if way == "windowKey" { w.makeKeyAndVisible() } else { w.isHidden = false }
        case "alert":
            let a = UIAlertController(title: "Rows", message: nil, preferredStyle: .alert)
            for i in 1..<5 { a.addAction(UIAlertAction(title: "Row \(i)", style: .default) { [weak self] _ in self?.pick(i) }) }
            card = a; present(a, animated: false)
        case "research":
            guard let o = other else { moved.append("noOtherWindow"); return }
            let f = fullCard(); f.view.frame = o.bounds; o.addSubview(f.view)
        case "still":
            // A picture of the screen, keys and all, in our own window; the real keyboard goes away under it.
            let w = UIWindow(windowScene: view.window!.windowScene!); w.windowLevel = .init(10_000_000); w.backgroundColor = .clear
            let f = fullCard(), pic = view.window!.windowScene!.screen.snapshotView(afterScreenUpdates: false)
            f.view.insertSubview(pic, at: 0); pic.isUserInteractionEnabled = false
            w.rootViewController = f; w.isHidden = false; extra = w; still = pic
            UIView.performWithoutAnimation { field.resignFirstResponder() }
        case "popover", "accPopover", "popoverNoArrow":
            let h = host(glass: false); h.modalPresentationStyle = .popover; h.preferredContentSize = CGSize(width: 280, height: 296)
            let p = h.popoverPresentationController!; p.delegate = self; p.permittedArrowDirections = way == "popoverNoArrow" ? [] : .any
            if way == "accPopover" { p.sourceView = accessory.view; p.sourceRect = CGRect(x: 30, y: 0, width: 1, height: 1); accessory.present(h, animated: false) }
            else { p.sourceView = plus; p.sourceRect = plus.bounds; present(h, animated: false) }
        case "over":
            let f = fullCard(); f.modalPresentationStyle = .overFullScreen; present(f, animated: false)
        case "accPresent":
            let f = fullCard(); f.modalPresentationStyle = .overFullScreen; accessory.present(f, animated: false)
        case "accPresentContext":
            let f = fullCard(); accessory.definesPresentationContext = false; f.modalPresentationStyle = .custom; accessory.present(f, animated: false)
        case "accChild", "accChain":
            // A child of the accessory drawn below it, over the keys.
            let h = host(); accessory.addChild(h); accessory.loose.frame = CGRect(x: 0, y: 0, width: accessory.view.bounds.width, height: max(accessory.view.bounds.height, 1))
            accessory.view.addSubview(accessory.loose); accessory.loose.addSubview(h.view)
            let o = accessory.view.convert(CGPoint.zero, to: nil); h.view.frame = want.offsetBy(dx: -o.x, dy: -o.y); h.didMove(toParent: accessory)
        case "accWindow":
            let f = fullCard(); f.view.frame = accessory.view.window!.bounds; accessory.view.window!.addSubview(f.view)
        case "sheet":
            let h = host(glass: false); h.modalPresentationStyle = .pageSheet; h.sheetPresentationController?.detents = [.custom { _ in 296 }]; present(h, animated: false)
        case "action":
            let a = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
            for i in 1..<5 { a.addAction(UIAlertAction(title: "Row \(i)", style: .default) { [weak self] _ in self?.pick(i) }) }
            a.popoverPresentationController?.sourceView = plus; card = a; present(a, animated: false)
        case "edit":
            edit?.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: CGPoint(x: 22, y: 22)))
        default: break
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { self.say() }
    }
    func adaptivePresentationStyle(for c: UIPresentationController, traitCollection: UITraitCollection) -> UIModalPresentationStyle { .none }
    func contextMenuInteraction(_ i: UIContextMenuInteraction, configurationForMenuAtLocation l: CGPoint) -> UIContextMenuConfiguration? {
        UIContextMenuConfiguration(actionProvider: { _ in UIMenu(children: (1..<5).map { i in UIAction(title: "Row \(i)") { [weak self] _ in self?.pick(i) } }) })
    }
    func editMenuInteraction(_ i: UIEditMenuInteraction, menuFor c: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
        UIMenu(children: (1..<5).map { i in UIAction(title: "Row \(i)") { [weak self] _ in self?.pick(i) } })
    }
}
