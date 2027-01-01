import SwiftUI

/// The picture of the page the person points in: a tap chooses the part under it, a drag marks an area, a trackpad's pointer names what it is over, and
/// an attached keyboard's arrows go from part to part. The page itself gets no press.
struct PagePointer: View {
    let model: TabWatchModel
    let page: PageReading
    @State private var image: UIImage?
    @State private var from: CGPoint?
    @State private var marking: CGRect?
    @State private var over: Int?
    @FocusState private var focused: Bool

    var body: some View {
        GeometryReader { place in
            let k = page.size.width > 0 ? place.size.width / page.size.width : 1
            ZStack(alignment: .topLeading) {
                if let image { Image(uiImage: image).resizable().accessibilityHidden(true) }
                if let at = marking ?? over.map({ page.parts[$0].at }) ?? model.chosen.flatMap(page.place) {
                    // Dark within light: it stands out on any page.
                    RoundedRectangle(cornerRadius: 4).strokeBorder(Color(uiColor: .systemBackground), lineWidth: 4)
                        .overlay { RoundedRectangle(cornerRadius: 4).inset(by: 1).strokeBorder(Color.primary, lineWidth: 2) }
                        .frame(width: max(8, at.width * k), height: max(8, at.height * k)).offset(x: at.minX * k, y: at.minY * k)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .frame(width: place.size.width, height: place.size.height, alignment: .topLeading)
            .overlay {
                TabTouchSurface(active: true, fromStart: true) { gesture, size in
                    let k = size.width > 0 ? page.size.width / size.width : 1
                    func point(_ p: CGPoint) -> CGPoint { CGPoint(x: p.x * k, y: p.y * k) }
                    over = nil
                    switch gesture {
                    case .tap(let p): if let part = page.part(at: point(p)) { model.choose(.part(part)) }
                    case .dragBegan(let p): from = point(p)
                    case .dragMoved(let p): if let from { marking = page.area(from, point(p)) }
                    case .dragEnded(let p):
                        if let from {
                            let at = page.area(from, point(p))
                            if at.width >= PageReading.least, at.height >= PageReading.least { model.choose(.area(at)) }
                        }
                        from = nil; marking = nil
                    case .scroll: break
                    }
                }
            }
            .onContinuousHover { phase in
                if case .active(let p) = phase, from == nil { over = page.part(at: CGPoint(x: p.x / k, y: p.y / k)) } else { over = nil }
            }
            .accessibilityElement()
            .accessibilityLabel(phoneText("Choose a part of the page, or drag over an area. It goes into your message."))
            .accessibilityChildren {
                ZStack(alignment: .topLeading) {
                    ForEach(page.parts.indices, id: \.self) { i in
                        let at = page.parts[i].at
                        // Exactly the part, at every text size: its name is said, not drawn.
                        Button { model.choose(.part(i)) } label: { Color.clear.frame(width: at.width * k, height: at.height * k) }
                            .accessibilityLabel(PagePart.name(of: page.parts[i])).offset(x: at.minX * k, y: at.minY * k)
                    }
                }
            }
        }
        .focusable().focused($focused).focusEffectDisabled()
        .onKeyPress(keys: [.downArrow, .rightArrow, .upArrow, .leftArrow], phases: [.down, .repeat]) { press in
            over = nil
            model.step(press.key == .downArrow || press.key == .rightArrow ? 1 : -1)
            return .handled
        }
        .task(id: page.picture) {
            let data = page.picture
            image = await Task.detached(priority: .userInitiated) { UIImage(data: data) }.value
            focused = true
        }
    }
}

/// Under the picture the person points in: what they chose, and that it goes into their message.
struct PointControls: View {
    let model: TabWatchModel
    let page: PageReading
    let added: () -> Void
    var body: some View {
        VStack(spacing: 8) {
            if let chosen = model.chosen {
                Text(PagePart.name(of: page.part(of: chosen))).fadesWhenLong(wrapLines: 2).font(.footnote).accessibilityIdentifier("page-chosen-name")
            } else {
                Text("Choose a part of the page, or drag over an area. It goes into your message.").font(.footnote).foregroundStyle(Theme.subtle)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            }
            if let note = model.pointNote { Text(phoneText(note)).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center) }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { buttons }
                VStack(spacing: 8) { buttons }
            }
        }
    }
    @ViewBuilder private var buttons: some View {
        Button("Cancel") { model.stopPointing() }.buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary)
            .keyboardShortcut(.cancelAction).frame(minHeight: 44).accessibilityIdentifier("point-stop")
        Button { Task { if await model.addPointed() { added() } } } label: { Text("Add to message").multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).foregroundStyle(Color(uiColor: .systemBackground)) }
            .buttonStyle(.borderedProminent).tint(Theme.accent).disabled(model.chosen == nil || model.pointBusy)
            .keyboardShortcut(.defaultAction).frame(minHeight: 44).accessibilityIdentifier("point-add")
    }
}

/// The page as its environment has it, or as a phone's or a tablet's: turned, or at a size of the person's choosing.
struct PageSizeMenu: View {
    @Bindable var model: TabWatchModel
    var body: some View {
        Menu {
            Picker("Device", selection: Binding(get: { model.device?.kind }, set: { kind in Task { await model.show(kind.map(PageDevice.usual)) } })) {
                Label(phoneText("Fit"), moss: .monitor).tag(PageDevice.Kind?.none)
                Label(phoneText("Phone"), moss: .phone).tag(PageDevice.Kind?.some(.phone))
                Label(phoneText("Tablet"), moss: .tablet).tag(PageDevice.Kind?.some(.tablet))
            }
            if let device = model.device {
                Section(phoneText("{0} × {1}", device.width, device.height)) {
                    Button(phoneText("Rotate"), moss: .rotateDevice) { Task { await model.show(device.turned) } }
                    Button(phoneText("Size"), moss: .expand) { model.asksSize = true }
                }
            }
        } label: {
            MossGlyph(model.device?.kind == .tablet ? .tablet : model.device?.kind == .phone ? .phone : .monitor, size: 20)
        }
        .buttonStyle(.bordered).tint(Theme.accent).foregroundStyle(.primary).frame(minHeight: 44)
        .accessibilityLabel(phoneText("Device")).accessibilityIdentifier("page-device")
        .accessibilityValue(model.device.map { phoneText("{0} × {1}", $0.width, $0.height) } ?? phoneText("Fit"))
        .sheet(isPresented: $model.asksSize) { PageSizeSheet(model: model) }
        .onDisappear { model.asksSize = false }
    }
}

/// A size of the person's own. A sheet, not the system's question with fields: over a sheet on an iPad that one puts the keyboard away at the first press after
/// typing, slides from under the finger, and the press is lost.
struct PageSizeSheet: View {
    let model: TabWatchModel
    @State private var width: String
    @State private var height: String
    /// The first field, or the other.
    @FocusState private var typed: Bool?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var letters
    init(model: TabWatchModel) {
        self.model = model
        _width = State(initialValue: model.device.map { "\($0.width)" } ?? ""); _height = State(initialValue: model.device.map { "\($0.height)" } ?? "")
    }
    private var size: PageDevice? { model.device?.sized(width, height) }
    /// Its name and its number, under each other at the largest letters.
    private func side(_ name: LocalizedStringKey, _ number: Binding<String>, first: Bool) -> some View {
        (letters.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())) {
            Text(name).accessibilityHidden(true)
            TextField(name, text: number).focused($typed, equals: first).keyboardType(.numberPad).multilineTextAlignment(letters.isAccessibilitySize ? .leading : .trailing).accessibilityLabel(name)
        }
    }
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    side("Width", $width, first: true)
                    side("Height", $height, first: false)
                } footer: { Text(phoneText("Each side is between {0} and {1}.", PageDevice.side.lowerBound, PageDevice.side.upperBound)).foregroundStyle(Theme.subtle) }
            }
            // The keys for numbers have no Return: a pull on the page puts them away.
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle("Size").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { BarButton(words: phoneText("Cancel"), sign: .close, large: letters.isAccessibilitySize) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    BarButton(words: phoneText("Apply"), sign: .check, large: letters.isAccessibilitySize) {
                        guard let size else { return }
                        Task { await model.show(size) }
                        dismiss()
                    }.disabled(size == nil)
                }
            }
            .onAppear { typed = true }
        }
        // Of full height, with the keys and without: half as high it is glass, and a white page shines through its words.
        .tint(.primary)
    }
}
