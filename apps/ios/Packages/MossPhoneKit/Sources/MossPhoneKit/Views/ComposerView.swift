import SwiftUI
import UIKit
import PhotosUI

/// What a launch asked the composer to start with (for pictures; real runs pass none).
public struct ComposerPreset: Equatable, Sendable {
    public var draft: String?
    public var focus = false
    public var picker = false
    /// Stage a sample file at the start.
    public var file = false
    /// Opens one of the controls' states at the start (pictures only): `slider`, `model` (the model and effort sheet), `permission`,
    /// `confirm`, or `automatic` (the session set to fully automatic first, to draw its amber shield).
    public var controls: String?
    public init(draft: String? = nil, focus: Bool = false, picker: Bool = false, file: Bool = false, controls: String? = nil) {
        self.draft = draft; self.focus = focus; self.picker = picker; self.file = file; self.controls = controls
    }
}
private struct ComposerPresetKey: EnvironmentKey { static let defaultValue = ComposerPreset() }
extension EnvironmentValues {
    var composerPreset: ComposerPreset { get { self[ComposerPresetKey.self] } set { self[ComposerPresetKey.self] = newValue } }
}

/// How the composer's one row scales: the icons and the field's text stop growing at their caps, so at the largest text sizes
/// the row stays one control (the plus and the microphone inside their own slots, the hint inside the field's room)
/// and the pill grows only for what is typed.
enum ComposerMetrics {
    /// Icons (the plus, the microphone, the send, stop and voice glyphs) stop growing here: the default size, where they already fill their slots.
    static let iconCap: DynamicTypeSize = .large
    static let iconCapCategory: UIContentSizeCategory = .large
    /// The field's text (and its hint) stops growing here (accessibility 2): its hint's longest word still fits the field on the narrowest phone.
    static let fieldCap: DynamicTypeSize = .accessibility2
    static let fieldCapCategory: UIContentSizeCategory = .accessibilityLarge
    /// The slot an icon sits in, and the send and stop slot.
    static let iconSlot: CGFloat = 36
    static let microphoneSize: CGFloat = 24
    static let attachmentSize: CGFloat = 24
    static let actionSize: CGFloat = 21
    static let primarySlot: CGFloat = 44
    static let side: CGFloat = 22
    static let chatSide: CGFloat = 24
    /// A bot's box on an iPhone while the keys are up: a little wider than the bubbles.
    static let keysSide: CGFloat = 12
    static let tabGap: CGFloat = 8
    static let lift: CGFloat = 12
    static let restingRadius: CGFloat = 999
}

/// The composer of both apps, ported from the earlier phone app's: neutral Liquid Glass that rests as a compact pill, then
/// grows into a rounded rectangle while its field is focused or the keyboard is up. The plus opens its own picker; a row is
/// shown only when the conversation or session in front offers it (`ComposerOffers`), and the microphone is
/// visual only and hidden from VoiceOver until there is voice.
///
/// The send contract: the field clears only when the send was accepted (`ConversationModel.send`); a refused prompt stays in it.
/// Either way the keyboard stays as it was.
struct ComposerView: View {
    /// Posted by the conversation when the person taps it.
    static let closeRequest = Notification.Name("moss.composer.close")
    /// The resting pill's height.
    static let restingHeight: CGFloat = 48
    /// Under the open coding card's glass: near white in light, a dark grey in dark.
    static let openGround = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.11, alpha: 0.94) : UIColor(white: 1, alpha: 0.94) })

    @Bindable var model: ConversationModel
    let placeholder: String
    /// The bot's colour; a coding session has none.
    var accent: String? = nil

    private enum Page { case rows, plugins }

    @State private var isPickerPresented = false
    @State private var page: Page = .rows
    @State private var showPhotos = false
    @State private var showCamera = false
    @State private var showFiles = false
    /// MOSS Code's controls: the effort slider over the screen, and the two sheets (and the confirmation mock, by picture only).
    @State private var sliderOpen = false
    /// The open card and its model and effort label, in window points: where the slider is drawn and what its title grows from.
    @State private var cardFrame: CGRect = .zero
    @State private var labelFrame: CGRect = .zero
    /// The field had the keyboard when a sheet opened: it takes it back when the sheet closes.
    @State private var refocusAfterSheet = false
    @State private var showModelSheet = false
    @State private var showPermissionSheet = false
    @State private var showConfirmMock = false
    @State private var photoItem: PhotosPickerItem?
    @FocusState private var focused: Bool
    /// The attached keyboard's own field has the cursor.
    @State private var typing = false
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.composerPreset) private var preset
    @Environment(\.cardsCovered) private var covered
    @Environment(\.stepBot) private var stepBot
    @Environment(\.escapeCloses) private var escapeCloses
    /// Drives the widen choreography off the keyboard's own notifications too: focus alone proved unreliable inside the
    /// keyboard-tracking safe-area bar.
    @State private var keyboardUp = false
    @Environment(\.dynamicTypeSize) private var textSize

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var twoRow: Bool { model.kind == .codingSession }
    /// A restored draft or attachment is content, never a request to expand the field.
    private var hasOpenPanel: Bool {
        isPickerPresented || sliderOpen || showModelSheet || showPermissionSheet || showConfirmMock
    }
    private var wide: Bool { focused || typing || keyboardUp || (twoRow && hasOpenPanel) }
    /// Only a coding session's composer grows taller when open (its second row). A bot keeps its row and width.
    private var tall: Bool { wide && twoRow }
    private var permission: PermissionLevel? { PermissionLevel.of(level: model.level) }
    /// The model's own name as the engine lists it (its speed is chosen in the sheet, not spelled in the label).
    private var modelName: String? {
        let group = ModelGroup.group(of: offers.model, in: ModelGroup.groups(offers.models))
        return group?.base.shortName ?? group?.title
    }
    /// On an iPhone the keys on the screen widen a bot's box a little.
    private var wider: Bool { keyboardUp && !twoRow && UIDevice.current.userInterfaceIdiom == .phone }
    /// A bot's box grows with its lines, as on the desktop, up to a limit; then it scrolls.
    private var grows: Bool { !twoRow }
    private var lines: Int { UIDevice.current.userInterfaceIdiom == .phone ? 6 : 8 }
    /// A keyboard is attached: the box takes that one's own keys.
    private var attached: Bool { AttachedKeyboard.shared.here }
    /// A coding session's hint, and the last one it had while the agent worked: the other one comes the next time.
    @State private var codeHint = CodeHint.commands
    @State private var lastWorking: CodeHint?
    @State private var hintedAt: ContinuousClock.Instant?
    private func nextHint() {
        guard twoRow else { return }
        hintedAt = .now
        codeHint = CodeHint.next(running: isStreaming, keys: attached, after: isStreaming ? lastWorking : nil)
        if isStreaming { lastWorking = codeHint }
    }
    /// A bot's message box with a keyboard attached has the cursor as long as nothing lies over it.
    private var ready: Bool { AttachedKeyboard.shared.here && !twoRow && !covered && scenePhase == .active }
    private var isStreaming: Bool { model.isRunning }
    private var offers: ComposerOffers { model.offers ?? ComposerOffers() }
    private var cameraAvailable: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }
    /// The rows this conversation offers, in the old picker's order (a coding session's model and effort are its own label).
    private var hasRows: Bool { offers.pictures || offers.files || !offers.commands.isEmpty || !offers.modes.isEmpty }
    private var text: String { model.draft }
    /// Something to send: text, a picture or a file (the send button shows only then).
    private var hasContent: Bool { !text.isEmpty || !model.staged.isEmpty || !model.stagedFiles.isEmpty }
    /// The field's hint, in words.
    private var hint: String { twoRow ? codeHint.said : placeholder }
    private var canSend: Bool { model.canSend }

    var body: some View {
        VStack(spacing: 8) {
            if let reply = model.reply {
                QuoteStrip(text: reply.excerpt) { model.reply = nil }
                    .padding(.horizontal, 16)
                    .accessibilityIdentifier("reply-preview")
            }
            if !model.staged.isEmpty || !model.stagedFiles.isEmpty { stagedStrip }
            composerBody
        }
        .onChange(of: model.reply?.token, initial: true) { _, token in
            if token != nil { focused = true }
        }
        .task {
            // Pictures only (a Debug build on the fake): none of this exists in a Release build.
            #if DEBUG
            if let d = preset.draft { model.draft = d }
            if preset.file { try? await Task.sleep(for: .milliseconds(700)); await model.stageFile(name: "Quarterly report.pdf", size: 1_240_000, data: Data(count: 1_240_000)) }
            if preset.focus { try? await Task.sleep(for: .milliseconds(600)); focused = true }
            if preset.picker && !twoRow { try? await Task.sleep(for: .milliseconds(900)); withAnimation(.snappy(duration: 0.25)) { isPickerPresented = true } }
            if let c = preset.controls {
                try? await Task.sleep(for: .milliseconds(900))
                switch c {
                case "reply": model.reply = MessageQuote("Can you ship the docs fix tonight?")
                case "slider": sliderOpen = true
                case "model": letGoOfKeyboard(); showModelSheet = true
                case "permission": letGoOfKeyboard(); showPermissionSheet = true
                case "confirm": showConfirmMock = true
                case "automatic": await model.setPermission(.automatic, confirmed: true)
                default: break
                }
            }
            #endif
        }
        .photosPicker(isPresented: $showPhotos, selection: $photoItem, matching: .images)
        .onChange(of: photoItem) { _, item in
            guard let item else { return }
            Task { await addPhoto(item) }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item]) { result in
            if case .success(let url) = result { Task { await addFile(url) } }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { data in if let data { Task { await add(data) } } }.ignoresSafeArea()
        }
        .preference(key: ComposerCoveringKey.self, value: showPhotos || showFiles || showCamera)
    }

    private var composerBody: some View {
        // The 3× pill is 138 px high with 72 px margins. Open, its 300 px
        // height comes from 18 + 22 + 12 + 44 + 4 pt, growing with the field.
        let resting: CGFloat = 46
        return fieldBody
        .padding(.vertical, textSize.isAccessibilitySize && !tall ? 6 : 0)
        // The resting pill is at least its height and grows with what its field needs (a hint that wraps, a larger text).
        .frame(minHeight: tall ? nil : resting,
               maxHeight: tall || grows || textSize.isAccessibilitySize ? nil : resting)
        .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { cardFrame = $0 }
        // A coding session's open card reads as one solid card (the conversation does not show through its glass), as the
        // question box does; at rest it is the bots' pill.
        .background { if twoRow && wide { RoundedRectangle(cornerRadius: 28, style: .continuous).fill(Self.openGround) } }
        // At rest the pill is as wide as the bubbles' column (the conversation's side margin), not a narrow floating pill.
        // It stands 8 points over the tabs, and 12 over the keyboard as in the owner's reference picture.
        .modifier(ComposerChrome(horizontal: tall ? 12 : wider ? ComposerMetrics.keysSide : ComposerMetrics.chatSide, widens: wider, bottom: tall || keyboardUp ? ComposerMetrics.lift : ComposerMetrics.tabGap, radius: tall ? 28 : grows ? 23 : ComposerMetrics.restingRadius))
        // Only the coding session changes shape. Let the keyboard own the bot composer’s movement.
        .animation(!twoRow || reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.25), value: wide)
        // The effort slider: over the whole screen in a window of its own (the field keeps its focus; the keyboard stays up over it).
        .background {
            if twoRow {
                AboveKeyboard(isPresented: sliderOpen && offers.efforts.count > 1) {
                    EffortOverlay(modelName: modelName ?? "Model", levels: offers.efforts, effort: offers.effort, note: model.changeNote,
                                  composer: cardFrame, label: labelFrame,
                                  onCommit: { level in
                                      guard level != offers.effort else { return }
                                      Task { await model.setEffort(level) }
                                  },
                                  onOpenSheet: { sliderOpen = false; letGoOfKeyboard(); showModelSheet = true },
                                  onClose: { sliderOpen = false })
                }
            }
        }
        .simultaneousGesture(DragGesture(minimumDistance: 16).onEnded { drag in
            let delta = drag.translation
            guard wide, delta.height > 36, delta.height > abs(delta.width) * 1.5 else { return }
            isPickerPresented = false
            sliderOpen = false
            refocusAfterSheet = false
            focused = false
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        })
        // A tap on the conversation closes the open composer, as the downward swipe does.
        .onReceive(NotificationCenter.default.publisher(for: ComposerView.closeRequest)) { _ in
            guard !ready, wide || focused || keyboardUp else { return }
            if !twoRow {
                // The tap may be into a question's own field: the keys stay up for that one.
                isPickerPresented = false
                guard focused else { return }
                Task { try? await Task.sleep(for: .milliseconds(80)); if focused { focused = false } }
                return
            }
            isPickerPresented = false
            sliderOpen = false
            refocusAfterSheet = false
            focused = false
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        .onChange(of: offers.efforts) { _, levels in
            if sliderOpen && levels.count < 2 { sliderOpen = false }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { note in
            if focused, AttachedKeyboard.bringsKeys(note) { keyboardUp = true }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardUp = false
            if !hasOpenPanel, !ready { focused = false }
        }
        .onChange(of: scenePhase) { _, phase in if phase != .active { isPickerPresented = false; sliderOpen = false } }
        .onChange(of: isPickerPresented) { _, open in if !open { page = .rows } }
        .onChange(of: showModelSheet || showPermissionSheet) { _, open in
            if !open, refocusAfterSheet { refocusAfterSheet = false; focused = true }
        }
        .sheet(isPresented: $showModelSheet) { ModelEffortSheet(model: model) }
        .sheet(isPresented: $showPermissionSheet) {
            PermissionSheet(current: permission,
                            onPick: { level, confirmed in
                                Task {
                                    await model.setPermission(level, confirmed: confirmed)
                                    // Set with nothing to say: the sheet closes. A note (it applies when the turn ends, or why it
                                    // was not made) keeps it open, the one place that note shows.
                                    if model.permissionNote == nil { showPermissionSheet = false }
                                }
                            },
                            computerName: model.computerName, note: model.permissionNote, onDone: { showPermissionSheet = false })
        }
        .sheet(isPresented: $showConfirmMock) { AutomaticConfirmation(onConfirm: { showConfirmMock = false }, onCancel: { showConfirmMock = false }) }
    }

    private var fieldBody: some View {
        VStack(alignment: .leading, spacing: tall ? 12 : 0) {
            HStack(alignment: grows ? .bottom : .center, spacing: 8) {
                // While the box can grow its buttons stay on the last line, level with it.
                if !tall, hasRows { attachmentMenu(slot: twoRow ? 44 : ComposerMetrics.iconSlot).padding(.bottom, grows ? 5 : 0) }
                composerField.padding(.vertical, grows ? 12 : 0)
                if !tall {
                    if twoRow { codingTrailing } else { trailingControls.padding(.bottom, grows ? (text.isEmpty && !isStreaming ? 5 : 1) : 0) }
                }
            }
            .padding(.top, tall ? 18 : 0)
            .padding(.leading, tall ? 16 : (hasRows ? (twoRow ? 1 : 6) : 18))
            .padding(.trailing, tall ? 16 : (twoRow ? 1 : 2))

            if tall {
                // A coding session's second row: the plus, the model and effort as one label; then the approval level, the
                // microphone and, once there is something to send, the send button (Stop while a turn runs).
                HStack(spacing: 0) {
                    if hasRows { attachmentMenu(slot: 44) }
                    if let name = modelName {
                        ModelEffortLabel(model: name, effort: offers.effort) { openControls() }
                            .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { labelFrame = $0 }
                    }
                    Spacer(minLength: 4)
                    PermissionButton(level: permission, computerName: model.computerName) { letGoOfKeyboard(); showPermissionSheet = true }
                    codingTrailing
                }
                .padding(.leading, hasRows ? 4 : 10)
                .padding(.trailing, 4)
                .padding(.bottom, 4)
            }
        }
    }

    /// The effort slider over the screen (one stop per level the model has); a model with one level or none goes straight to the
    /// model and effort sheet.
    private func openControls() {
        if offers.efforts.count > 1 { sliderOpen = true } else { letGoOfKeyboard(); showModelSheet = true }
    }

    /// A sheet opens with the keyboard down, so none of its rows sit under the keys (the composer stays open while the sheet shows).
    private func letGoOfKeyboard() {
        refocusAfterSheet = focused || keyboardUp
        focused = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    // MARK: Controls

    private var composerField: some View {
        composerInput
            .onChange(of: isStreaming, initial: true) { nextHint() }
            .onChange(of: attached) { nextHint() }
            .onChange(of: text.isEmpty) { _, empty in
                // A message that begins a turn empties the box too: that is one moment, not two.
                guard empty, hintedAt.map({ ContinuousClock.now - $0 > .seconds(1) }) ?? true else { return }
                nextHint()
            }
    }

    private var composerInput: some View {
        // The hint is drawn here, not as the field's own prompt: that one can only end in "…" (mid-word, "Messa…"). Here it is one
        // line faded out at its end, and at the accessibility sizes it wraps to two lines (the pill grows with it).
        // At rest the hint sits in the pill's middle; once the composer opens it moves to where the text will start.
        ZStack(alignment: wide ? .leading : .center) {
            if model.draft.isEmpty {
                if twoRow { CodeHintWords(hint: codeHint).padding(.leading, attached && wide ? 4 : 0) }
                else if attached, typing {
                    // With the cursor in it and keys attached, the hint says how a new line is made.
                    HStack(spacing: 4) { Text("⌘"); ReturnSign(size: 20); Text("for new line") }
                        .font(.body).foregroundStyle(Theme.subtle).fixedSize().padding(.leading, 4).allowsHitTesting(false).accessibilityHidden(true)
                } else { FieldHint(text: hint) }
            }
            if attached {
                AttachedKeysField(text: $model.draft, typing: $typing, wanted: ready, label: hint,
                                  send: { if canSend { send() } }, step: { stepBot?($0) },
                                  // While a coding agent works Command with Return is for the next turn.
                                  queue: twoRow && isStreaming ? { if canSend { send() } } : nil,
                                  // Escape closes what is open first; then it stops the bot.
                                  stop: isStreaming && !escapeCloses ? { Task { await model.stop() } } : nil)
            } else {
                TextField("", text: $model.draft, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(.body)
                    .lineLimit(1...(tall ? 5 : grows ? lines : 1))
                    // As tall as its lines at the width it has now: it is measured again when the box widens with the keys.
                    .fixedSize(horizontal: false, vertical: grows)
                    .focused($focused)
                    // The bots' keyboard names its key Send; a coding session's keeps the plain return key (a new line).
                    .submitLabel(twoRow ? .return : .send)
                    // The keys on the screen name that key Send for a bot: it sends, and adds no line to the words.
                    .onChange(of: model.draft) { old, new in
                        guard !twoRow, Self.returned(old, new) else { return }
                        model.draft = old
                        if canSend { send() }
                    }
                    .accessibilityLabel(hint)
            }
        }
        .dynamicTypeSize(...ComposerMetrics.fieldCap)
    }

    /// The one thing that came in is a Return (a pasted text brings more than that).
    static func returned(_ old: String, _ new: String) -> Bool {
        guard new.count == old.count + 1, let at = zip(old, new).enumerated().first(where: { $0.element.0 != $0.element.1 })?.offset ?? Optional(old.count) else { return false }
        let mark = new.index(new.startIndex, offsetBy: at)
        guard new[mark] == "\n" else { return false }
        return new[..<mark] + new[new.index(after: mark)...] == old
    }

    private func attachmentIcon(slot: CGFloat) -> some View {
        MossGlyph(.plus, size: ComposerMetrics.attachmentSize, relativeTo: .callout).foregroundStyle(.primary)
            .dynamicTypeSize(...ComposerMetrics.iconCap)
            .frame(width: slot, height: slot).contentShape(.circle)
    }

    /// Decorative on both rows. The coding composer uses a wider slot.
    private func microphone(slot: CGFloat) -> some View {
        MossGlyph(.microphone, size: ComposerMetrics.microphoneSize, relativeTo: .callout)
            .foregroundStyle(.primary)
            .dynamicTypeSize(...ComposerMetrics.iconCap)
            .frame(width: slot, height: slot)
            .accessibilityHidden(true)
    }

    /// The plus. `slot` is its touch target: the bots' pill keeps its 36 pt slot, a coding session's second row a full 44.
    @ViewBuilder private func attachmentMenu(slot: CGFloat = ComposerMetrics.iconSlot) -> some View {
        if twoRow, isPickerPresented || KeyboardOverlay.shared.isReady {
            // The keyboard is up and can be drawn over: the menu's rows on a card of our own (the system's menu stops above the keys).
            Button {
                withAnimation(.snappy(duration: 0.25)) { isPickerPresented.toggle() }
            } label: {
                MossGlyph(.plus, size: 23)
                    .dynamicTypeSize(...ComposerMetrics.iconCap)
                    .frame(width: 44, height: 44).contentShape(.circle)
                    .opacity(isPickerPresented ? 0 : 1)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Add to message")
            .background {
                ComposerAttachmentPresentation(isPresented: $isPickerPresented, isExpanded: wide, crossFade: true,
                                               width: CodeAttachmentCard.width, radius: CodeAttachmentCard.radius) {
                    CodeAttachmentCard(offers: offers, cameraAvailable: cameraAvailable,
                                       showsPlugins: Binding(get: { page == .plugins }, set: { page = $0 ? .plugins : .rows }),
                                       camera: { close(); showCamera = true }, photos: { close(); showPhotos = true }, files: { close(); showFiles = true },
                                       command: { item in Task { await model.run(item) }; close() },
                                       choose: { mode in close(); Task { await model.setMode(mode) } })
                }
            }
        } else if twoRow {
            CodeAttachmentMenu(offers: offers, cameraAvailable: cameraAvailable,
                               camera: { showCamera = true }, photos: { showPhotos = true }, files: { showFiles = true },
                               command: { item in Task { await model.run(item) } },
                               choose: { mode in Task { await model.setMode(mode) } })
        } else {
            botAttachmentMenu(slot: slot)
        }
    }

    private func botAttachmentMenu(slot: CGFloat) -> some View {
        Button {
            withAnimation(.snappy(duration: 0.25)) { isPickerPresented.toggle() }
        } label: {
            attachmentIcon(slot: slot).opacity(isPickerPresented ? 0 : 1)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Add to message")
        .background {
            ComposerAttachmentPresentation(isPresented: $isPickerPresented, isExpanded: wide, crossFade: twoRow) { picker }
        }
    }

    // MARK: The picker

    private var picker: some View {
        ViewThatFits(in: .vertical) {
            pickerRows
            ScrollView(.vertical) { pickerRows }.scrollBounceBehavior(.basedOnSize)
        }
        .padding(12)
        .glassEffect(.regular, in: .rect(cornerRadius: 48, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private var pickerRows: some View {
        VStack(spacing: 0) {
            switch page {
            case .rows:
                if offers.pictures, cameraAvailable { action("Camera", .camera) { close(); showCamera = true } }
                if offers.pictures { action("Photos", .image) { close(); showPhotos = true } }
                if offers.files { action("Files", .paperclip, value: offers.fileKeptDays.map { "Kept \($0) days" }) { close(); showFiles = true } }
                if !offers.commands.isEmpty { action("Plugins", .plugin, chevron: true) { go(.plugins) } }
                ForEach(offers.modes, id: \.self) { mode in
                    action(mode.name, .controls, selected: mode.selected) {
                        close()
                        Task { await model.setMode(mode) }
                    }
                }
            case .plugins:
                back("Plugins")
                ForEach(offers.commands) { command in
                    action(command.title, .plugin) { Task { await model.run(command) }; close() }
                }
            }
        }
    }

    private func go(_ p: Page) { withAnimation(.snappy(duration: 0.2)) { page = p } }
    private func close() { withAnimation(.snappy(duration: 0.2)) { isPickerPresented = false } }

    private func back(_ title: String) -> some View {
        CardRow { go(.rows) } label: {
            HStack(spacing: 8) {
                MossGlyph(.chevronLeft, size: 17)
                Text(title).font(.body)
                Spacer()
            }
            .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
        }
        .accessibilityLabel("Back from \(title)")
    }

    private func action(_ title: String, _ symbol: MossIcon, value: String? = nil, selected: Bool = false, chevron: Bool = false, _ run: @escaping () -> Void) -> some View {
        CardRow(action: run) {
            HStack(spacing: 16) {
                Circle().fill(.primary.opacity(0.10)).frame(width: 44, height: 44)
                    .overlay(MossGlyph(symbol, size: 21).foregroundStyle(Color.primary))
                Text(title).font(.body).fadesWhenLong().foregroundStyle(Color.primary)
                Spacer(minLength: 8)
                if selected { MossGlyph(.check, size: 18).foregroundStyle(Color.primary) }
                else if chevron { MossGlyph(.chevronRight, size: 15).foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: offers.modes.isEmpty ? 68 : 52, alignment: .leading)
            .contentShape(.rect)
        }
        .accessibilityValue(selected ? "Selected" : "")
    }

    // MARK: Trailing controls

    /// An open coding session keeps its actions in the lower row.
    private var codingTrailing: some View {
        HStack(spacing: 0) {
            if !isStreaming || (attached && !hasContent) {
                microphone(slot: 44)
            }
            if isStreaming || hasContent { primarySlot }
        }
    }

    private var trailingControls: some View {
        HStack(spacing: 4) {
            if text.isEmpty && !isStreaming { microphone(slot: ComposerMetrics.iconSlot) }
            primarySlot
        }
    }

    /// Stop and Send share the same 44 pt target. A bot that is answering can be written to: with words in the box it is Send.
    @ViewBuilder
    private var primarySlot: some View {
        if isStreaming, twoRow, attached, !hasContent {
            // With a keyboard attached a coding session's Stop is the desktop's: the square alone.
            Button { Task { await model.stop() } } label: {
                Group {
                    if model.isInterrupting { ProgressView() } else { MossGlyph(.stop, size: ComposerMetrics.actionSize + 4).foregroundStyle(.primary) }
                }
                .dynamicTypeSize(...ComposerMetrics.iconCap)
                .frame(width: 44, height: 44).contentShape(.circle)
            }
            .buttonStyle(.plain)
            .hoverEffect(.highlight)
            .accessibilityLabel("Stop")
        } else if isStreaming, (twoRow && !attached) || text.isEmpty {
            Button { Task { await model.stop() } } label: {
                HStack(spacing: 3) {
                    if model.isInterrupting { ProgressView().tint(Color(uiColor: .systemBackground)) }
                    else { MossGlyph(.stop, size: ComposerMetrics.actionSize).foregroundStyle(Color(uiColor: .systemBackground)) }
                    // With a keyboard attached it names its key.
                    if attached { Text("esc").font(.footnote.weight(.semibold)).foregroundStyle(Color(uiColor: .systemBackground)) }
                }
                .padding(.leading, attached ? 8 : 0).padding(.trailing, attached ? 12 : 0)
                .frame(minWidth: 36).frame(height: 36).background(Theme.inverse, in: Capsule())
                .dynamicTypeSize(...ComposerMetrics.iconCap)
                .padding(.horizontal, 4).frame(height: ComposerMetrics.primarySlot).contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .hoverEffect(.lift)
            .accessibilityLabel("Stop")
        } else if !text.isEmpty || (twoRow && hasContent) {
            Button(action: send) {
                // In the bot's colour, as the person's own bubbles beside it; a coding session's stays plain.
                // With a keyboard attached Return sends, and the button wears its sign.
                darkCircle(accent.map { CardPalette.bubble($0) }) {
                    let ink = accent.map { CardPalette.bubbleInk($0) } ?? Color(uiColor: .systemBackground)
                    if attached { ReturnSign(size: 22, color: ink) } else { MossGlyph(.arrowUp, size: ComposerMetrics.actionSize).foregroundStyle(ink) }
                }
                    .dynamicTypeSize(...ComposerMetrics.iconCap)
                    .frame(width: ComposerMetrics.primarySlot, height: ComposerMetrics.primarySlot).contentShape(.circle)
            }
            .buttonStyle(.plain)
            .hoverEffect(.lift)
            .disabled(!canSend).opacity(canSend ? 1 : 0.5)
            .accessibilityLabel("Send")
        } else {
            // Nothing while the field is empty: the picture-only voice orb is gone (the owner, 2026-12-19); the microphone stays.
            EmptyView()
        }
    }

    private func darkCircle<Content: View>(_ fill: Color? = nil, diameter: CGFloat = 36, @ViewBuilder content: () -> Content) -> some View {
        Circle().fill(fill ?? Theme.inverse).frame(width: diameter, height: diameter).overlay(content())
    }

    /// Sending leaves the keyboard and the field's focus as they are (the owner, 2026-12-22: "sending a message shouldnt close the
    /// keyboard"): up, the composer stays open and empty for the next message; down, nothing opens. The swipe down, a tap on the
    /// conversation, or a sheet closes it.
    private func send() {
        guard canSend else { return }
        Task { await model.send() }
    }

    // MARK: Pictures

    private var stagedStrip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(model.stagedFiles) { file in fileChip(file) }
                ForEach(model.staged) { image in
                    ZStack(alignment: .topTrailing) {
                        if let ui = UIImage(data: image.thumbnail) {
                            Image(uiImage: ui).resizable().scaledToFill().frame(width: 56, height: 56)
                                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                        Button { model.unstage(image) } label: {
                            MossGlyph(.close, size: 14).padding(4).foregroundStyle(Color(uiColor: .systemBackground)).background(Theme.inverse, in: Circle())
                        }
                        .buttonStyle(.plain).offset(x: 6, y: -6)
                        .accessibilityLabel("Remove picture")
                    }
                    .padding(.top, 6).padding(.trailing, 6)
                }
            }
            .padding(.horizontal, 40)
        }
        .scrollIndicators(.hidden)
    }

    private func fileChip(_ file: StagedFile) -> some View {
        HStack(spacing: 8) {
            MossGlyph(AttachmentSymbol.forName(file.name)).foregroundStyle(Theme.subtle).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(file.name).font(.subheadline.weight(.semibold)).fadesWhenLong(wrapLines: 1)
                Text(ByteCountFormatter.string(fromByteCount: file.size, countStyle: .file)).font(.caption).foregroundStyle(.secondary)
            }
            Button { model.unstageFile(file) } label: {
                MossGlyph(.close, size: 14).padding(4).foregroundStyle(Color(uiColor: .systemBackground)).background(Theme.inverse, in: Circle())
                    .frame(minWidth: 44, minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityLabel("Remove \(file.name)")
        }
        .padding(.leading, 12).padding(.vertical, 2)
        .glassEffect(.regular, in: .rect(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    private func addFile(_ url: URL) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let limit = model.offers?.fileLimit ?? StagingLimits.maxFileBytes
        if let known = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize {
            // The size is known: over the limit is refused before a byte is read.
            await model.stageFile(name: url.lastPathComponent, size: Int64(known), data: Self.read(url, upTo: limit))
        } else {
            // The size isn't known: read with a running count and stop one byte past the limit, never the whole file.
            let data = Self.read(url, upTo: limit)
            await model.stageFile(name: url.lastPathComponent, size: data.map { Int64($0.count) } ?? 0, data: data)
        }
    }

    /// At most `limit + 1` bytes of the file, in chunks (one more than the limit says it is over it).
    static func read(_ url: URL, upTo limit: Int64) -> Data? {
        guard let h = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? h.close() }
        var out = Data()
        while Int64(out.count) <= limit {
            guard let chunk = try? h.read(upToCount: 512 * 1024), !chunk.isEmpty else { break }
            out.append(chunk)
        }
        return out
    }

    private func addPhoto(_ item: PhotosPickerItem) async {
        defer { photoItem = nil }
        if let data = try? await item.loadTransferable(type: Data.self) { await add(data) }
    }
    private func add(_ data: Data) async { await model.stagePicture(data) }
}

/// The camera where the phone has one, the photo library otherwise (a simulator, a phone whose camera is restricted):
/// the picture taken or chosen is readied and staged the same way (`ConversationModel.stagePicture`).
struct CameraPicker: UIViewControllerRepresentable {
    let done: (Data?) -> Void
    /// Where the picture comes from on this phone.
    static var source: UIImagePickerController.SourceType {
        UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photoLibrary
    }
    func makeCoordinator() -> Coordinator { Coordinator(done) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let p = UIImagePickerController(); p.sourceType = Self.source; p.delegate = context.coordinator; return p
    }
    func updateUIViewController(_ vc: UIImagePickerController, context: Context) {}
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (Data?) -> Void
        init(_ done: @escaping (Data?) -> Void) { self.done = done }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done((info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.85)); picker.dismiss(animated: true)
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil); picker.dismiss(animated: true) }
    }
}

/// The question box. A coding session waits for its answer, so there it stands in the composer's place, in the composer's own material. A bot
/// goes on meanwhile: its question is answered in the conversation, where it was asked (`asker`), and the message box stays.
struct QuestionComposerView: View {
    let question: AskQuestion
    /// The bot that asks, in its conversation; nil in the composer's place.
    var asker: String? = nil
    /// Answers the question this view drew (the model refuses if another one has taken its place meanwhile).
    let onSubmit: (AskQuestion, [String: String]) async -> Bool
    /// Skips it (a bot's question stays open across turns until answered or skipped; nil where skipping isn't offered).
    var onSkip: ((AskQuestion) async -> Bool)? = nil
    /// The person's choices for this call only (the view is keyed on the call, so a new one starts clean).
    @State private var draft: QuestionDraft
    @State private var questionHeight: CGFloat?
    @State private var submitting = false
    /// The question that shows, in the conversation.
    @State private var at = 0

    init(question: AskQuestion, asker: String? = nil, onSubmit: @escaping (AskQuestion, [String: String]) async -> Bool, onSkip: ((AskQuestion) async -> Bool)? = nil) {
        self.question = question; self.asker = asker; self.onSubmit = onSubmit; self.onSkip = onSkip
        _draft = State(initialValue: QuestionDraft(question))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if asker != nil {
                // In the conversation one question shows at a time. The others only keep their room, so the card is as tall as its tallest
                // question and the arrows stay under the finger.
                ZStack(alignment: .topLeading) {
                    ForEach(question.questions.indices.filter { $0 != at }, id: \.self) { p in part(p).hidden() }
                    part(at).id(at).transition(.opacity)
                }
                .overlay(alignment: .topTrailing) { if question.questions.count > 1 { turns.offset(x: 8, y: -10) } }
            } else {
                // Every question of the call, one after another; a call of several scrolls in its box, so Submit stays on screen.
                ScrollView { parts.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { questionHeight = $0 } }
                    .frame(maxHeight: min(questionHeight ?? 520, question.questions.count > 1 ? 420 : 520)).scrollBounceBehavior(.basedOnSize)
            }
            if asker == nil, question.questions.count > 1, draft.unanswered > 0 {
                Text(draft.unanswered == 1 ? "1 question still needs an answer." : "\(draft.unanswered) questions still need an answer.")
                    .font(.footnote).foregroundStyle(Theme.subtle)
            }
            HStack {
                if let onSkip {
                    Button("Skip") {
                        submitting = true
                        let drawn = question
                        Task { _ = await onSkip(drawn); submitting = false }
                    }
                    .frame(minHeight: 44).disabled(submitting)
                    .accessibilityHint("Tells the bot you skipped it, then lets you write a message")
                }
                Spacer()
                if let next {
                    let ready = draft.isAnswered(at)
                    Button { turn(to: next) } label: { black("Next", ready: ready) }
                        .buttonStyle(UndimmedButtonStyle()).disabled(!ready || submitting)
                } else {
                Button {
                    // The engine keys each answer by its question's own text (never its header); all go together.
                    guard let answers = draft.answers else { return }
                    submitting = true
                    let drawn = question
                    Task { _ = await onSubmit(drawn, answers); submitting = false }
                } label: {
                    // Not faded when it waits (a faded label fails the contrast audit): a quiet fill and the readable grey.
                    black("Submit", ready: draft.answers != nil)
                }
                // Still disabled (VoiceOver says dimmed), but drawn in its own colours: the plain style would fade the
                // waiting label to a grey the contrast audit fails.
                .buttonStyle(UndimmedButtonStyle()).disabled(draft.answers == nil || submitting)
                }
            }
        }
        .padding(16)
        .modifier(Ground(inChat: asker != nil))
        .accessibilityElement(children: .contain).accessibilityLabel(asker.map { "\($0) asks" } ?? "Question")
    }

    private func black(_ words: String, ready: Bool) -> some View {
        Text(words).font(.body.weight(.semibold))
            .foregroundStyle(ready ? Color(uiColor: .systemBackground) : Theme.subtle)
            .padding(.horizontal, 20).frame(height: 44)
            .background(ready ? Color.primary : Color.primary.opacity(0.08), in: Capsule())
    }

    /// The next question without an answer after the one that shows, round to the first; none once only this one is left.
    private var next: Int? {
        guard asker != nil, draft.unanswered > 0 else { return nil }
        let open = question.questions.indices.filter { $0 != at && !draft.isAnswered($0) }
        return open.first { $0 > at } ?? open.first
    }
    private func turn(to p: Int) { withAnimation(.easeOut(duration: 0.16)) { at = p } }

    /// Which question shows, between the arrows to the one before and after it.
    private var turns: some View {
        let last = question.questions.count - 1
        return HStack(spacing: 0) {
            arrow(.chevronLeft, "Previous question", on: at > 0) { turn(to: at - 1) }
            Text("\(at + 1)/\(last + 1)").font(.footnote.weight(.medium).monospacedDigit()).foregroundStyle(Theme.subtle)
                .accessibilityLabel("Question \(at + 1) of \(last + 1)")
            arrow(.chevronRight, "Next question", on: at < last) { turn(to: at + 1) }
        }
    }
    private func arrow(_ icon: MossIcon, _ name: String, on: Bool, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { MossGlyph(icon, size: 18).foregroundStyle(on ? Color.primary : Theme.subtle.opacity(0.5)).frame(width: 40, height: 40).contentShape(.circle) }
            .buttonStyle(.plain).contentShape(.hoverEffect, .circle).hoverEffect(.highlight).disabled(!on).accessibilityLabel(name)
    }

    private struct Ground: ViewModifier {
        let inChat: Bool
        func body(content: Content) -> some View {
            if inChat {
                content.background(Theme.botBubble, in: RoundedRectangle(cornerRadius: 22, style: .continuous)).cardRim(22).frame(maxWidth: 560, alignment: .leading)
            } else {
                // The computer's words read on a solid ground, whatever the conversation behind the glass shows.
                content.background(Color(uiColor: .systemBackground).opacity(0.92), in: RoundedRectangle(cornerRadius: 28, style: .continuous))
                    .modifier(ComposerChrome(horizontal: 12, bottom: 12, radius: 28))
            }
        }
    }

    private var parts: some View {
        VStack(alignment: .leading, spacing: 18) { ForEach(question.questions.indices, id: \.self) { p in part(p) } }
    }

    /// One question of the call: its header, its text in its own box (never read as markup), its options, and its own
    /// "Something else" box.
    @ViewBuilder private func part(_ p: Int) -> some View {
        let q = question.questions[p]
        VStack(alignment: .leading, spacing: 10) {
            if let h = q.header { Text(verbatim: h).font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle) }
            if asker != nil {
                Text(verbatim: Sealed.visible(q.text)).font(.body.weight(.semibold)).frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
            } else {
                // A tall question scrolls in its box, so it can never push its options away or pass itself off as one.
                ScrollView { Text(verbatim: Sealed.visible(q.text)).font(.body).frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true) }
                    .frame(maxHeight: 140).scrollBounceBehavior(.basedOnSize)
                    // The box is the element, its label the whole question: VoiceOver reads every line, and the element's
                    // frame is the box (a tall text's own frame ran on under the options, where the audit read it).
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(verbatim: Sealed.visible(q.text)))
                    .accessibilityAddTraits(.isStaticText)
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(q.options.indices, id: \.self) { i in
                    if i > 0 { Divider() }
                    let on = draft.isPicked(i, in: p)
                    Button { draft.toggle(i, in: p) } label: {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: q.options[i].label).font(.body).fixedSize(horizontal: false, vertical: true)
                                if let d = q.options[i].detail { Text(verbatim: d).font(.footnote).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true) }
                                if let pv = q.options[i].preview {
                                    ScrollView([.vertical, .horizontal]) { Text(verbatim: pv).font(.caption.monospaced()).fixedSize().padding(8) }
                                        .frame(maxHeight: 96).background(.background.secondary, in: RoundedRectangle(cornerRadius: 8))
                                        .accessibilityLabel("Preview: \(pv)")
                                }
                            }
                            Spacer(minLength: 8)
                            MossGlyph(.check, size: 18).foregroundStyle(Theme.accent)
                                .opacity(on ? 1 : 0).frame(width: 32).accessibilityHidden(true)
                        }
                        .padding(.vertical, 10).frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
                Divider()
                TextField("Something else", text: Binding(get: { draft.other[p] ?? "" }, set: { draft.other[p] = $0 }), prompt: Text("Something else").foregroundStyle(Theme.subtle))
                    .padding(.vertical, 12).accessibilityLabel(question.questions.count > 1 ? "Something else, question \(p + 1)" : "Something else")
            }
        }
        .accessibilityElement(children: .contain)
    }
}

/// The field's hint as one drawing, as wide as its words: the field says it, so it is no text of its own (as a text under the
/// empty field, beside a bot's name in the header, the system's check for clipped text never came to an end). One line, faded
/// where it doesn't fit; at the accessibility sizes it goes on in a second.
struct FieldHint: View {
    let text: String
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size)))
        let width = Self.width(text, font).rounded(.up) + 1
        Room(width: width, line: font.lineHeight, wraps: size.isAccessibilitySize) {
            Canvas { context, bounds in
                let two = bounds.height > font.lineHeight * 1.5
                let lines = two ? Self.broken(text, font: font, width: bounds.width) : [text]
                for (i, line) in lines.enumerated() {
                    let words = context.resolve(Text(line).font(.body).foregroundStyle(Theme.subtle))
                    context.draw(words, at: CGPoint(x: 0, y: bounds.height * (CGFloat(i) + 0.5) / (two ? 2 : 1)), anchor: .leading)
                }
                guard let last = lines.last, Self.width(last, font) > bounds.width + 0.5 else { return }
                let y = bounds.height * CGFloat(lines.count - 1) / (two ? 2 : 1)
                let fade = CGRect(x: bounds.width - FadingName.fadeWidth, y: y, width: FadingName.fadeWidth, height: bounds.height - y)
                context.blendMode = .destinationOut
                context.fill(Path(fade), with: .linearGradient(Gradient(colors: [.black.opacity(0), .black]),
                                                               startPoint: CGPoint(x: fade.minX, y: 0), endPoint: CGPoint(x: fade.maxX, y: 0)))
            }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
    }

    private static func width(_ text: String, _ font: UIFont) -> CGFloat { (text as NSString).size(withAttributes: [.font: font]).width }

    /// The first line takes the whole words that fit it, the second the rest.
    static func broken(_ text: String, font: UIFont, width: CGFloat) -> [String] {
        let words = text.split(separator: " ")
        let fit = words.indices.last { Self.width(words[...$0].joined(separator: " "), font) <= width }
        guard let fit, fit < words.count - 1 else { return [text] }
        return [words[...fit].joined(separator: " "), words[(fit + 1)...].joined(separator: " ")]
    }

    /// As wide as the words where there is room, and a second line high where there isn't and one may be taken.
    private struct Room: Layout {
        let width: CGFloat, line: CGFloat, wraps: Bool
        func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
            let given = min(width, max(0, proposal.width ?? width))
            return CGSize(width: given, height: (line * (wraps && given < width - 0.5 ? 2 : 1)).rounded(.up))
        }
        func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
            for view in subviews { view.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size)) }
        }
    }
}

/// The composer has the camera, the photo picker or the file picker over the screen.
struct ComposerCoveringKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}
