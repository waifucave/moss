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
    /// A scripted ear in place of the system's (`ScriptedEar(named:)`).
    public var dictation: String?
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
    static let tabGap: CGFloat = 8
    static let lift: CGFloat = 12
    static let restingRadius: CGFloat = 999
    /// The pill that grew with spoken words: half its one-line height, so one line looks the same.
    static let spokenRadius: CGFloat = 23
}

/// The composer of both apps, ported from the earlier phone app's: neutral Liquid Glass that rests as a compact pill, then
/// grows into a rounded rectangle while its field is focused or the keyboard is up. The plus opens its own picker; a row is
/// shown only when the conversation or session in front offers it (`ComposerOffers`). The microphone writes what the person
/// says into the field (`Dictation`), to be read and changed; it never sends.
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
    @State private var dictation: Dictation?
    /// The box holds spoken words: it grows with them, so they can be read with the keyboard down, until it is empty again.
    @State private var spoken = false
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.composerPreset) private var preset
    /// Drives the widen choreography off the keyboard's own notifications too: focus alone proved unreliable inside the
    /// keyboard-tracking safe-area bar.
    @State private var keyboardUp = false
    @Environment(\.dynamicTypeSize) private var textSize

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.personalShard) private var design

    private var twoRow: Bool { model.kind == .codingSession }
    /// A restored draft or attachment is content, never a request to expand the field.
    private var hasOpenPanel: Bool {
        isPickerPresented || sliderOpen || showModelSheet || showPermissionSheet || showConfirmMock
    }
    private var wide: Bool { focused || keyboardUp || (twoRow && hasOpenPanel) }
    /// Only a coding session's composer grows taller when open (its second row). A bot keeps its row and width.
    private var tall: Bool { wide && twoRow }
    private var permission: PermissionLevel? { PermissionLevel.of(level: model.level) }
    /// The model's own name as the engine lists it (its speed is chosen in the sheet, not spelled in the label).
    private var modelName: String? {
        let group = ModelGroup.group(of: offers.model, in: ModelGroup.groups(offers.models))
        return group?.base.shortName ?? group?.title
    }
    private var isStreaming: Bool { model.isRunning }
    private var listens: Bool { dictation?.isOn == true }
    private var offers: ComposerOffers { model.offers ?? ComposerOffers() }
    private var cameraAvailable: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }
    /// The rows this conversation offers, in the old picker's order (a coding session's model and effort are its own label).
    /// None for a message written anew: files are put into the chat it is sent to, which isn't there yet.
    private var hasRows: Bool { model.anew == nil && (offers.pictures || offers.files || !offers.commands.isEmpty || !offers.modes.isEmpty) }
    private var text: String { model.draft }
    /// Something to send: text, a picture or a file (the send button shows only then).
    private var hasContent: Bool { !text.isEmpty || !model.staged.isEmpty || !model.stagedFiles.isEmpty }
    /// The field's hint: in a coding session, where its work happens (a side chat only reads).
    private var hint: String { twoRow && !model.isSideChat && !model.isChat ? ComposerControls.workHint(computer: model.computerName) ?? placeholder : placeholder }
    /// What can be done just now takes that place once the environment says it (`BoxHint`).
    private var shownHint: String { DictationButton.hint(dictation, else: model.hint?.words ?? hint) }
    /// The agent works and what is typed can go to it.
    private var sendsWhileWorking: Bool { twoRow && isStreaming && model.box != nil && hasContent }
    private var canSend: Bool { model.canSend }

    var body: some View {
        VStack(spacing: 8) {
            if let reply = model.reply {
                QuoteStrip(text: reply.excerpt) { model.reply = nil }
                    .padding(.horizontal, 16)
                    .accessibilityIdentifier("reply-preview")
            }
            if model.anew != nil {
                QuoteStrip(text: "Edit message", edits: true) { model.leaveAnew() }
                    .padding(.horizontal, 16)
                    .accessibilityIdentifier("edit-preview")
            }
            if let box = model.box, !box.waiting.isEmpty {
                WaitingMessages(messages: box.waiting, joins: box.joins, sendNow: { m in Task { await model.sendNow(m) } }, takeBack: { m in Task { await model.takeBack(m) } })
            }
            if !model.handed.isEmpty { HandedLine(model: model) }
            if !model.staged.isEmpty || !model.stagedFiles.isEmpty || !model.coming.isEmpty { stagedStrip }
            if case let rows = model.commandRows, !rows.isEmpty {
                CommandList(rows: rows) { c in
                    let line = "/\(c.name) "
                    model.draft = line
                    if focused { FieldCursor.move(to: line.utf16.count, in: line) }
                }
            }
            composerBody
        }
        .onChange(of: model.opens) { _, opens in
            guard opens == .model || opens == .permissions else { return }
            model.opens = nil
            letGoOfKeyboard()
            if opens == .model { showModelSheet = true } else { showPermissionSheet = true }
        }
        .onChange(of: model.reply?.token, initial: true) { _, token in
            if token != nil { focused = true }
        }
        .onChange(of: model.anew?.token) { _, token in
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
        // Asked for from outside ("New message"): the keyboard comes up in this box.
        .task(id: PhoneDoors.shared.writeIn) {
            guard PhoneDoors.shared.writeIn == model.subject else { return }
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            focused = true
            PhoneDoors.shared.writeIn = nil
        }
        .photosPicker(isPresented: $showPhotos, selection: $photoItem, matching: .images)
        .onChange(of: photoItem) { _, item in
            guard let item else { return }
            Task { await addPhoto(item) }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item]) { result in
            if case .success(let url) = result { Task { await model.stageFile(at: url) } }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { data in if let data { Task { await add(data) } } }.ignoresSafeArea()
        }
        .preference(key: ComposerCoveringKey.self, value: showPhotos || showFiles || showCamera)
        .modifier(Dictates(dictation: $dictation, text: model.draft, covered: hasOpenPanel || showPhotos || showFiles || showCamera))
        .onChange(of: model.draft.isEmpty && !listens) { _, empty in if empty { spoken = false } }
    }

    private var composerBody: some View {
        // The 3× pill is 138 px high with 72 px margins. Open, its 300 px
        // height comes from 18 + 22 + 14 + 44 + 2 pt, growing with the field.
        let resting: CGFloat = 46
        return fieldBody
        .padding(.vertical, (textSize.isAccessibilitySize || spoken) && !tall ? 6 : 0)
        // The resting pill is at least its height and grows with what its field needs (a hint that wraps, a larger text).
        .frame(minHeight: tall ? nil : resting,
               maxHeight: tall || spoken || textSize.isAccessibilitySize ? nil : resting)
        .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { cardFrame = $0 }
        // A coding session's open card reads as one solid card (the conversation does not show through its glass), as the
        // question box does; at rest it is the bots' pill.
        .background { if twoRow && wide { RoundedRectangle(cornerRadius: 28, style: .continuous).fill(Self.openGround) } }
        // At rest the pill is as wide as the bubbles' column (the conversation's side margin), not a narrow floating pill.
        // It stands 8 points over the tabs, and 12 over the keyboard as in the owner's reference picture.
        .modifier(ComposerChrome(horizontal: tall ? 12 : ComposerMetrics.chatSide, bottom: tall || keyboardUp ? ComposerMetrics.lift : ComposerMetrics.tabGap, radius: tall ? 28 : spoken ? ComposerMetrics.spokenRadius : ComposerMetrics.restingRadius))
        // Only the coding session changes shape. Let the keyboard own the bot composer’s movement.
        .animation(!twoRow || reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.25), value: wide)
        // The effort slider: over the whole screen in a window of its own (the field keeps its focus; the keyboard stays up over it).
        .background {
            if twoRow {
                AboveKeyboard(isPresented: sliderOpen && offers.efforts.count > 1) {
                    EffortOverlay(modelName: modelName ?? "Model", levels: offers.efforts, effort: offers.effort, note: model.changeNote, colour: ShardLibrary.shared.accent(for: design),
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
            guard wide || focused || keyboardUp else { return }
            isPickerPresented = false
            sliderOpen = false
            refocusAfterSheet = false
            focused = false
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        .onChange(of: offers.efforts) { _, levels in
            if sliderOpen && levels.count < 2 { sliderOpen = false }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            if focused { keyboardUp = true }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardUp = false
            if !hasOpenPanel { focused = false }
        }
        .onChange(of: scenePhase) { _, phase in if phase != .active { isPickerPresented = false; sliderOpen = false } }
        .onChange(of: isPickerPresented) { _, open in if !open { page = .rows } }
        .onChange(of: showModelSheet || showPermissionSheet) { _, open in
            if !open, refocusAfterSheet { refocusAfterSheet = false; focused = true }
        }
        .sheet(isPresented: $showModelSheet) { ModelEffortSheet(model: model) }
        .sheet(isPresented: $showPermissionSheet) {
            PermissionSheet(current: permission, chat: model.isChat, plans: model.offers?.plans == true,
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
        VStack(alignment: .leading, spacing: tall ? 14 : 0) {
            HStack(spacing: 8) {
                if !tall, hasRows { attachmentMenu(slot: twoRow ? 44 : ComposerMetrics.iconSlot) }
                composerField
                if !tall {
                    if twoRow { codingTrailing } else { trailingControls }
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
                    if !model.isSideChat { PermissionButton(level: permission, computerName: model.computerName, chat: model.isChat) { letGoOfKeyboard(); showPermissionSheet = true } }
                    codingTrailing
                }
                .padding(.leading, hasRows ? 2 : 10)
                .padding(.trailing, 2)
                .padding(.bottom, 2)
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
        // The hint is drawn here, not as the field's own prompt: that one can only end in "…" (mid-word, "Messa…"). Here it is one
        // line faded out at its end, and at the accessibility sizes it wraps to two lines (the pill grows with it).
        // At rest the hint sits in the pill's middle; once the composer opens it moves to where the text will start.
        ZStack(alignment: wide ? .leading : .center) {
            if model.draft.isEmpty {
                FieldHint(text: shownHint)
            }
            TextField("", text: $model.draft, axis: .vertical)
                .textFieldStyle(.plain)
                .font(.body)
                .lineLimit(1...(tall || spoken ? 5 : 1))
                .focused($focused)
                // The cursor wears the person's colour in a coding session.
                .tint(twoRow ? PersonColour.line(for: design) : Theme.accent)
                // The bots' keyboard names its key Send; a coding session's keeps the plain return key (a new line).
                .submitLabel(twoRow ? .return : .send)
                .accessibilityLabel(hint)
                .accessibilityHint(model.hint?.words ?? "")
        }
        .dynamicTypeSize(...ComposerMetrics.fieldCap)
    }

    private func attachmentIcon(slot: CGFloat) -> some View {
        MossGlyph(.plus, size: ComposerMetrics.attachmentSize, relativeTo: .callout).foregroundStyle(.primary)
            .dynamicTypeSize(...ComposerMetrics.iconCap)
            .frame(width: slot, height: slot).contentShape(.circle)
    }

    /// The coding composer uses a wider slot.
    private func microphone(slot: CGFloat) -> some View {
        DictationButton(dictation: dictation, slot: slot) {
            spoken = true
            dictation?.start(text: model.draft, cursor: focused ? FieldCursor.range : nil) { text, cursor in
                model.draft = text
                if focused { FieldCursor.move(to: cursor, in: text) }
            }
        }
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
                               choose: { mode in Task { await model.setMode(mode) } }, opened: { dictation?.end() })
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
            if !isStreaming || listens {
                microphone(slot: 44)
            }
            if isStreaming || hasContent { primarySlot }
        }
    }

    private var trailingControls: some View {
        HStack(spacing: 4) {
            // Beside Send while the person is at the box, so they can speak on where the cursor is.
            if listens || (!isStreaming && (text.isEmpty || focused || spoken)) { microphone(slot: ComposerMetrics.iconSlot) }
            primarySlot
        }
    }

    /// Stop and Send share the same 44 pt target.
    @ViewBuilder
    private var primarySlot: some View {
        if sendsWhileWorking {
            stopButton(quiet: true)
            sendWhileWorking
        } else if isStreaming {
            stopButton(quiet: false)
        } else if !text.isEmpty || (twoRow && hasContent) {
            Button(action: { send() }) { sendGlyph }
                .buttonStyle(.plain)
                .disabled(!canSend).opacity(canSend ? 1 : 0.5)
                .accessibilityLabel("Send")
        } else {
            // Nothing while the field is empty: the picture-only voice orb is gone (the owner, 2026-12-19); the microphone stays.
            EmptyView()
        }
    }

    @ViewBuilder private var sendGlyph: some View {
        if twoRow { CodeSendGlyph() } else {
            darkCircle { MossGlyph(.arrowUp, size: ComposerMetrics.actionSize).foregroundStyle(Color(uiColor: .systemBackground)) }
                .dynamicTypeSize(...ComposerMetrics.iconCap)
                .frame(width: ComposerMetrics.primarySlot, height: ComposerMetrics.primarySlot).contentShape(.circle)
        }
    }

    /// Where the agent takes a message inside its turn a press sends it in at once, and holding lets it wait; elsewhere it waits by itself.
    @ViewBuilder private var sendWhileWorking: some View {
        let joins = model.box?.joins == true
        Group {
            if joins {
                Menu { Button("Queue", moss: .clock) { send(queue: true) } } label: { sendGlyph } primaryAction: { send() }
                    .accessibilityAction(named: "Queue") { send(queue: true) }
            } else {
                Button(action: { send() }) { sendGlyph }
            }
        }
        .buttonStyle(.plain)
        .disabled(!canSend).opacity(canSend ? 1 : 0.5)
        .accessibilityLabel(joins ? "Send" : "Queue")
        .accessibilityIdentifier("send-while-working")
    }

    private func stopButton(quiet: Bool) -> some View {
        Button { Task { await model.stop() } } label: {
            let ink = quiet ? Color.primary : Color(uiColor: .systemBackground)
            Circle().fill(quiet ? Theme.softButton : Theme.inverse).frame(width: 36, height: 36)
                .overlay {
                    if model.isInterrupting { ProgressView().tint(ink) }
                    else { MossGlyph(.stop, size: ComposerMetrics.actionSize).foregroundStyle(ink) }
                }
                .dynamicTypeSize(...ComposerMetrics.iconCap)
                .frame(width: ComposerMetrics.primarySlot, height: ComposerMetrics.primarySlot).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Stop")
    }

    private func darkCircle<Content: View>(diameter: CGFloat = 36, @ViewBuilder content: () -> Content) -> some View {
        Circle().fill(Theme.inverse).frame(width: diameter, height: diameter).overlay(content())
    }

    /// Sending leaves the keyboard and the field's focus as they are (the owner, 2026-12-22: "sending a message shouldnt close the
    /// keyboard"): up, the composer stays open and empty for the next message; down, nothing opens. The swipe down, a tap on the
    /// conversation, or a sheet closes it.
    private func send(queue: Bool = false) {
        guard canSend else { return }
        // What is in the box goes, as it stands: no late word lands in the emptied one.
        dictation?.letGo()
        dictation?.end()
        Task { await model.send(queue: queue) }
    }

    // MARK: Pictures

    private var stagedStrip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(model.coming) { file in comingChip(file) }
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

    /// A file from another app that isn't here yet.
    private func comingChip(_ file: IncomingFile) -> some View {
        HStack(spacing: 8) {
            ProgressView().accessibilityHidden(true)
            Text(file.name).font(.subheadline.weight(.semibold)).fadesWhenLong(wrapLines: 1)
                .accessibilityLabel("\(file.name), on its way")
            Button { model.stopComing(file) } label: {
                MossGlyph(.close, size: 14).padding(4).foregroundStyle(Color(uiColor: .systemBackground)).background(Theme.inverse, in: Circle())
                    .frame(minWidth: 44, minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityLabel("Stop \(file.name)")
        }
        .padding(.leading, 12).padding(.vertical, 2)
        .glassEffect(.regular, in: .rect(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .contain)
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

/// A coding session's finished plan, in the composer's place: the plan scrolls inside the box, and at its foot stay a line for the person's
/// words, the level it goes on with, and the two answers. Words go along with Keep planning; while some stand there Start waits, so none are lost.
struct PlanComposerView: View {
    let question: AskQuestion
    let plan: String
    /// The level it goes on with; `nil` when the environment doesn't say: no row.
    let then: PermissionLevel?
    let onThen: (PermissionLevel, _ confirmed: Bool) async -> Void
    let onAnswer: (AskQuestion, [String: String]) async -> Bool
    @State private var words = ""
    @State private var busy = false
    @State private var choosing = false
    @State private var planHeight: CGFloat?
    @Environment(\.dynamicTypeSize) private var typeSize

    private var own: Bool { !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private func answer(_ said: String) {
        busy = true
        let drawn = question
        Task { _ = await onAnswer(drawn, [drawn.text: said]); busy = false }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Plan").font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle).accessibilityAddTraits(.isHeader)
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    MarkdownText(plan).frame(maxWidth: .infinity, alignment: .leading)
                    // At the largest text sizes the answers come after the plan: pinned under it they took its room.
                    if typeSize.isAccessibilitySize { foot }
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { planHeight = $0 }
            }
            .frame(maxHeight: min(planHeight ?? 400, typeSize.isAccessibilitySize ? 640 : 400)).scrollBounceBehavior(.basedOnSize)
            .accessibilityIdentifier("plan-text")
            if !typeSize.isAccessibilitySize { foot }
        }
        .padding(16)
        .background(Color(uiColor: .systemBackground).opacity(0.92), in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        .modifier(ComposerChrome(horizontal: 12, bottom: 12, radius: 28))
        .sheet(isPresented: $choosing) {
            PermissionSheet(current: then, onPick: { level, confirmed in Task { await onThen(level, confirmed) }; choosing = false }, onDone: { choosing = false })
        }
    }

    private var foot: some View {
        VStack(alignment: .leading, spacing: 6) {
            Divider()
            TextField("What should change?", text: $words, prompt: Text("What should change?").foregroundStyle(Theme.subtle), axis: .vertical)
                .lineLimit(1...5).padding(.vertical, 8).accessibilityIdentifier("plan-words")
            if let then {
                Button { choosing = true } label: {
                    HStack(spacing: 8) {
                        Text("Goes on with").foregroundStyle(Theme.subtle)
                        Spacer(minLength: 8)
                        Text(then.title).multilineTextAlignment(.trailing)
                        MossGlyph(.chevronRight, size: 14).foregroundStyle(Theme.subtle)
                    }
                    .font(.footnote).frame(minHeight: 44).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityIdentifier("plan-then")
            }
            HStack {
                Button(AskQuestion.keepPlanning) { answer(own ? words.trimmingCharacters(in: .whitespacesAndNewlines) : AskQuestion.keepPlanning) }
                    .buttonStyle(.plain).frame(minHeight: 44).disabled(busy).accessibilityIdentifier("plan-keep")
                Spacer()
                Button { answer(AskQuestion.start) } label: {
                    Text(AskQuestion.start).font(.body.weight(.semibold))
                        .foregroundStyle(own ? Theme.subtle : Color(uiColor: .systemBackground))
                        .padding(.horizontal, 20).padding(.vertical, 8).frame(minHeight: 44)
                        .background(own ? Color.primary.opacity(0.08) : Color.primary, in: Capsule())
                }
                .buttonStyle(UndimmedButtonStyle()).disabled(own || busy).accessibilityIdentifier("plan-start")
            }
        }
    }
}

/// The question box: while a question waits, the composer's place becomes this box, in the composer's own material.
struct QuestionComposerView: View {
    let question: AskQuestion
    /// Answers the question this view drew (the model refuses if another one has taken its place meanwhile).
    let onSubmit: (AskQuestion, [String: String]) async -> Bool
    /// Skips it (a bot's question stays open across turns until answered or skipped; nil where skipping isn't offered).
    var onSkip: ((AskQuestion) async -> Bool)? = nil
    /// The person's choices for this call only (the view is keyed on the call, so a new one starts clean).
    @State private var draft: QuestionDraft
    @State private var questionHeight: CGFloat?
    @State private var submitting = false
    @Environment(\.dynamicTypeSize) private var typeSize

    init(question: AskQuestion, onSubmit: @escaping (AskQuestion, [String: String]) async -> Bool, onSkip: ((AskQuestion) async -> Bool)? = nil) {
        self.question = question; self.onSubmit = onSubmit; self.onSkip = onSkip
        _draft = State(initialValue: QuestionDraft(question))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Every question of the call, one after another; a call of several scrolls in its box, so Submit stays on screen.
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    ForEach(question.questions.indices, id: \.self) { p in part(p) }
                    // At the largest text sizes Submit comes after the options: pinned under them it took the room they go on in.
                    if typeSize.isAccessibilitySize { foot }
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { questionHeight = $0 }
            }
            .frame(maxHeight: min(questionHeight ?? 520, typeSize.isAccessibilitySize ? 640 : question.questions.count > 1 ? 420 : 520)).scrollBounceBehavior(.basedOnSize)
            if !typeSize.isAccessibilitySize { foot }
        }
        .padding(16)
        // The computer's words read on a solid ground, whatever the conversation behind the glass shows.
        .background(Color(uiColor: .systemBackground).opacity(0.92), in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        .modifier(ComposerChrome(horizontal: 12, bottom: 12, radius: 28))
    }

    /// What is still to answer, Skip and Submit.
    private var foot: some View {
        VStack(alignment: .leading, spacing: 12) {
            if question.questions.count > 1, draft.unanswered > 0 {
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
                Button {
                    // The engine keys each answer by its question's own text (never its header); all go together.
                    guard let answers = draft.answers else { return }
                    submitting = true
                    let drawn = question
                    Task { _ = await onSubmit(drawn, answers); submitting = false }
                } label: {
                    // Not faded when it waits (a faded label fails the contrast audit): a quiet fill and the readable grey.
                    let ready = draft.answers != nil
                    Text("Submit").font(.body.weight(.semibold))
                        .foregroundStyle(ready ? Color(uiColor: .systemBackground) : Theme.subtle)
                        .padding(.horizontal, 20).padding(.vertical, 8).frame(minHeight: 44)
                        .background(ready ? Color.primary : Color.primary.opacity(0.08), in: Capsule())
                }
                // Still disabled (VoiceOver says dimmed), but drawn in its own colours: the plain style would fade the
                // waiting label to a grey the contrast audit fails.
                .buttonStyle(UndimmedButtonStyle()).disabled(draft.answers == nil || submitting)
            }
        }
    }

    /// One question of the call: its header, its text in its own box (never read as markup), its options, and its own
    /// "Something else" box.
    @ViewBuilder private func part(_ p: Int) -> some View {
        let q = question.questions[p]
        VStack(alignment: .leading, spacing: 10) {
            if let h = q.header { Text(verbatim: h).font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle) }
            // A tall question scrolls in its box, so it can never push its options away or pass itself off as one.
            ScrollView { Text(verbatim: Sealed.visible(q.text)).font(.body).frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true) }
                // Six lines at the usual size; at the largest ones room for four, where the same height held two.
                .frame(maxHeight: typeSize.isAccessibilitySize ? 260 : 140).scrollBounceBehavior(.basedOnSize)
                // The box is the element, its label the whole question: VoiceOver reads every line, and the element's
                // frame is the box (a tall text's own frame ran on under the options, where the audit read it).
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: Sealed.visible(q.text)))
                .accessibilityAddTraits(.isStaticText)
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
