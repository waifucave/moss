import SwiftUI
import UIKit
import PhotosUI
import QuickLook

/// What a launch asked the composer to start with (for pictures; real runs pass none).
public struct ComposerPreset: Equatable, Sendable {
    public var draft: String?
    public var focus = false
    public var picker = false
    /// Stage a sample file at the start.
    public var file = false
    /// And two sample pictures.
    public var pictures = false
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

/// The icons keep their slots and the hint fits the resting pill. A draft takes the person's full text size.
enum ComposerMetrics {
    /// Icons (the plus, the microphone, the send, stop and voice glyphs) stop growing here: the default size, where they already fill their slots.
    static let iconCap: DynamicTypeSize = .large
    static let iconCapCategory: UIContentSizeCategory = .large
    /// The hint and compact controls stop here so the longest word of the hint fits even on the narrowest phone.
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
    /// The pill that grew with spoken words: half its one-line height, so one line looks the same.
    static let spokenRadius: CGFloat = 23
    /// The glass's corners. A card with buttons keeps a card's corners at every text size: a pill's would cut through its words.
    static func radius(tall: Bool, card: Bool, spoken: Bool, grows: Bool) -> CGFloat {
        tall ? 28 : card || spoken || grows ? spokenRadius : restingRadius
    }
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
    /// The bot's colour; a coding session has none.
    var accent: String? = nil
    /// A permission card that waits: the box becomes it, and is the message box again once it is answered.
    var asking: Card? = nil
    var cards: CardsModel? = nil
    /// A finger came down on that card, or the last one lifted.
    var onCardTouch: (Bool) -> Void = { _ in }
    /// The microphone is on, from the tap that starts it to the last words: the box stays that long.
    var onSpeaking: (Bool) -> Void = { _ in }
    /// The keys were up when the card came: they come back with the field.
    @State private var backToKeys = false

    private enum Page { case rows, plugins }

    @State private var isPickerPresented = false
    @State private var page: Page = .rows
    @State private var showPhotos = false
    @State private var showCamera = false
    @State private var showFiles = false
    /// The attached picture or file that is shown whole.
    @State private var shown: URL?
    @Environment(\.fileZoom) private var zoom
    /// MOSS Code's controls: the effort slider over the screen, and the two sheets (and the confirmation mock, by picture only).
    @State private var sliderOpen = false
    /// The open card and its model and effort label, in window points: where the slider is drawn and what its title grows from.
    @State private var cardFrame: CGRect = .zero
    /// How high the box is, for the photos under it.
    @State private var cardHeight: CGFloat = 0
    /// How high everything stands that is over the photos: the message box and what it carries.
    @State private var overPhotos: CGFloat = 0
    /// The photos' search has the keys.
    @State private var looksForPhotos = false
    /// With the largest letters the search's keys, its field and the whole box don't fit one over the other: for as long as a word is looked for, the box is its words and its buttons.
    private var makesRoom: Bool { largest && photosUp && looksForPhotos }
    @State private var labelFrame: CGRect = .zero
    /// The field had the keyboard when a sheet opened: it takes it back when the sheet closes.
    @State private var refocusAfterSheet = false
    @State private var showModelSheet = false
    @State private var showPermissionSheet = false
    @State private var showConfirmMock = false
    @State private var photoItem: PhotosPickerItem?
    @State private var pastes = PicturePaste()
    /// The photos stand in the keyboard's place under this box.
    private var photosUp: Bool { PhotoKeys.shared.has(model) }
    @FocusState private var focused: Bool
    /// The attached keyboard's own field has the cursor.
    @State private var typing = false
    @State private var dictation: Dictation?
    /// The box holds spoken words: it grows with them, so they can be read with the keyboard down, until it is empty again.
    @State private var spoken = false
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.workBoard) private var board
    @Environment(\.sessionControls) private var session
    @Environment(\.composerPreset) private var preset
    @Environment(\.cardsCovered) private var covered
    @Environment(\.stepBot) private var stepBot
    @Environment(\.escapeCloses) private var escapeCloses
    /// Drives the widen choreography off the keyboard's own notifications too: focus alone proved unreliable inside the
    /// keyboard-tracking safe-area bar.
    @State private var keyboardUp = false
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.pageBounds) private var bounds

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.personalShard) private var design

    private var twoRow: Bool { model.kind == .codingSession }
    /// A restored draft or attachment is content, never a request to expand the field.
    private var hasOpenPanel: Bool {
        isPickerPresented || sliderOpen || showModelSheet || showPermissionSheet || showConfirmMock
    }
    private var wide: Bool { focused || typing || keyboardUp || photosUp || (twoRow && hasOpenPanel) }
    /// Only a coding session's composer grows taller when open (its second row). A bot keeps its row and width.
    private var tall: Bool { wide && twoRow }
    /// Past the size where the row's controls stop growing the model's name has a row of its own over them.
    private var largest: Bool { textSize > ComposerMetrics.fieldCap }
    private var largestLines: Int { bounds.height < 700 ? 1 : bounds.height < 850 ? 2 : bounds.height < 900 ? 3 : 5 }
    private var permission: PermissionLevel? { PermissionLevel.of(level: model.level) }
    /// The model's own name as the engine lists it (its speed is chosen in the sheet, not spelled in the label).
    private var modelName: String? {
        let group = ModelGroup.group(of: offers.model, in: ModelGroup.groups(offers.models))
        return group?.base.shortName ?? group?.title
    }
    /// On an iPhone the keys on the screen widen a bot's box a little.
    private var wider: Bool { (keyboardUp || photosUp) && !twoRow && UIDevice.current.userInterfaceIdiom == .phone }
    /// A bot's box grows with its lines, as on the desktop, up to a limit; then it scrolls.
    private var grows: Bool { !twoRow }
    private var lines: Int { UIDevice.current.userInterfaceIdiom == .phone ? 6 : 8 }
    /// A keyboard is attached: the box takes that one's own keys.
    private var attached: Bool { AttachedKeyboard.shared.here }
    /// A bot's message box with a keyboard attached has the cursor as long as nothing lies over it.
    private var ready: Bool { AttachedKeyboard.shared.here && !twoRow && !covered && scenePhase == .active }
    private var isStreaming: Bool { model.isRunning }
    private var listens: Bool { dictation?.isOn == true }
    private var offers: ComposerOffers { model.offers ?? ComposerOffers() }
    private var cameraAvailable: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }
    /// The rows this conversation offers, in the old picker's order (a coding session's model and effort are its own label).
    /// None for a message written anew: files are put into the chat it is sent to, which isn't there yet.
    private var hasRows: Bool { model.anew == nil && (offers.pictures || offers.files || !offers.commands.isEmpty || !offers.modes.isEmpty || canListCommands || canListPanels) }
    private var canListPanels: Bool { twoRow && board != nil && model.offersWork }
    private func listPanels() {
        if isPickerPresented { close() }
        letGoOfKeyboard()
        board?.showing = .panels
    }
    private func permissionsFromMenu() {
        if isPickerPresented { close() }
        letGoOfKeyboard()
        showPermissionSheet = true
    }
    private var canListCommands: Bool { twoRow && board != nil && model.offersWork && !model.commands.isEmpty }
    private func listCommands() {
        if isPickerPresented { close() }
        letGoOfKeyboard()
        board?.showing = .commands
    }
    private var text: String { model.draft }
    /// Something to send: text, a picture or a file (the send button shows only then).
    private var hasContent: Bool { !text.isEmpty || !model.staged.isEmpty || !model.stagedFiles.isEmpty || model.waitsForPhotos }
    /// The field's hint: in a coding session, where its work happens (a side chat only reads).
    private var hint: String { twoRow && !model.isSideChat && !model.isChat ? ComposerControls.workHint(computer: model.computerName) ?? placeholder : placeholder }
    /// What can be done just now takes that place once the environment says it (`BoxHint`).
    private var shownHint: String { DictationButton.hint(dictation, else: model.hint.map { phoneText($0.words) } ?? hint) }
    /// The agent works and what is typed can go to it.
    private var sendsWhileWorking: Bool { twoRow && isStreaming && model.box != nil && hasContent }
    /// Photos on their way don't hold a press back: the message goes once they are here.
    private var canSend: Bool { model.canSend || model.waitsForPhotos && !model.sendsWhenHere }

    var body: some View {
        VStack(spacing: 8) {
            if twoRow, model.runningPlugin || model.commandResult != nil {
                CodeCommandResponse(model: model)
            }
            if let reply = model.reply {
                QuoteStrip(text: reply.excerpt) { model.reply = nil }
                    .padding(.horizontal, 16)
                    .accessibilityIdentifier("reply-preview")
            }
            if model.anew != nil {
                QuoteStrip(text: phoneText("Edit message"), edits: true) { model.leaveAnew() }
                    .padding(.horizontal, 16)
                    .accessibilityIdentifier("edit-preview")
            }
            if let box = model.box, !box.waiting.isEmpty {
                WaitingMessages(messages: box.waiting, joins: box.joins, sendNow: { m in Task { await model.sendNow(m) } }, takeBack: { m in Task { await model.takeBack(m) } })
            }
            if asking != nil {
                KeptDraftLine(model: model).fixedSize(horizontal: false, vertical: textSize.isAccessibilitySize)
            } else if !model.handed.isEmpty { HandedLine(model: model) }
            if twoRow, hasAttachments, !makesRoom { stagedStrip }
            if let board, let row = session?.row, row.status == .idle, row.waiting == nil, !model.isRunning,
               scenePhase == .active, !model.reconnecting, model.draft.isEmpty, asking == nil, model.question == nil,
               !hasAttachments, !hasOpenPanel, !listens, model.handed.isEmpty, !board.features.isEmpty {
                NextMessageChoices(model: model, board: board, row: row) { words in model.draft = words; focused = true }
            }
            if case let rows = model.commandRows, !rows.isEmpty {
                CommandList(rows: rows) { c in
                    let line = "/\(c.name) "
                    model.draft = line
                    if focused { FieldCursor.move(to: line.utf16.count, in: line) }
                }
            }
            VStack(spacing: 0) {
                composerBody
                if photosUp { Color.clear.frame(height: 0).onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("composer")).minY } action: { overPhotos.grows(to: $0) } }
                if photosUp { photoPanel.transition(.move(edge: .bottom)) }
            }
        }
        // The photos go by the box's own height: squeezed it would say less, and they would take still more.
        .fixedSize(horizontal: false, vertical: photosUp)
        .coordinateSpace(.named("composer"))
        .modifier(LeavesPhotos(model: model, asking: asking?.id, focused: focused, takes: offers.pictures, close: closePhotos))
        .sheet(item: $model.commandPrompt) { form in
            CodeCommandEntry(model: model, form: form)
        }
        .onChange(of: model.opens) { _, opens in
            guard opens == .model || opens == .permissions else { return }
            model.opens = nil
            letGoOfKeyboard()
            if opens == .model { showModelSheet = true } else { showPermissionSheet = true }
        }
        .onChange(of: model.answering) { _, to in if to != nil { focused = true } }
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
            if preset.file { try? await Task.sleep(for: .milliseconds(700)); let d = Self.samplePage; await model.stageFile(name: "Quarterly report.pdf", size: Int64(d.count), data: d) }
            if preset.pictures {
                for hue in [0.58, 0.09] as [CGFloat] { if let d = Data(base64Encoded: SampleData.picture(hue)) { await model.stagePicture(d) } }
            }
            if ProcessInfo.processInfo.arguments.contains("-attachPhotos") { for n in 1...3 { if let d = SampleData.photo("o.photo.\(n)") { await model.stagePicture(d) } } }
            if preset.focus { try? await Task.sleep(for: .milliseconds(600)); focused = true }
            if preset.picker && !twoRow { try? await Task.sleep(for: .milliseconds(900)); withAnimation(.snappy(duration: 0.25)) { isPickerPresented = true } }
            if let c = preset.controls {
                try? await Task.sleep(for: .milliseconds(900))
                switch c {
                case "reply": model.reply = MessageQuote("Can you ship the docs fix tonight?")
                case "slider": sliderOpen = true
                case "photos": openPhotos()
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
            if case .success(let url) = result { Task { await model.pickFile(at: url) } }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { data in if let data { Task { await add(data) } } }.ignoresSafeArea()
        }
        .quickLookPreview($shown)
        .preference(key: ComposerCoveringKey.self, value: showPhotos || showFiles || showCamera || shown != nil || zoom?.shown != nil)
        .modifier(Dictates(dictation: $dictation, text: model.draft, covered: hasOpenPanel || showPhotos || showFiles || showCamera || shown != nil || zoom?.shown != nil))
        .onChange(of: listens) { _, on in onSpeaking(on) }
        .onDisappear { onSpeaking(false) }
        .onChange(of: model.draft.isEmpty && !listens) { _, empty in if empty { spoken = false } }
    }

    private var composerBody: some View {
        // The 3× pill is 138 px high with 72 px margins. Open, its 300 px
        // height comes from 18 + 22 + 14 + 44 + 2 pt, growing with the field.
        let resting: CGFloat = 46
        let largeCard = asking != nil && textSize.isAccessibilitySize
        return ZStack(alignment: .top) {
            if let asking, let cards {
                PermissionBox(card: asking, cards: cards, accent: accent, covered: showPhotos || showFiles || showCamera || shown != nil || zoom?.shown != nil, onTouch: onCardTouch)
                    .id(asking.id).transition(.opacity)
            } else { fieldBody.transition(.opacity) }
        }
        .padding(.vertical, (textSize.isAccessibilitySize || spoken) && !tall ? 6 : 0)
        // The resting pill is at least its height and grows with what its field needs (a hint that wraps, a larger text).
        .frame(minHeight: tall ? nil : resting,
               maxHeight: asking != nil || tall || grows || spoken || textSize.isAccessibilitySize ? nil : resting)
        // While the box folds back, the card that leaves is cut to it.
        .clipShape(.rect(cornerRadius: tall ? 28 : 23, style: .continuous))
        .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { cardFrame = $0; cardHeight.grows(to: $0.height) }
        // At accessibility sizes the scrolling card needs its corners even with the keys down.
        // Keep the ordinary resting pill and the open composer as they were.
        .background {
            if twoRow && (wide || largeCard) {
                RoundedRectangle(cornerRadius: tall ? 28 : 23, style: .continuous).fill(Self.openGround)
            }
        }
        // At rest the pill is as wide as the bubbles' column (the conversation's side margin), not a narrow floating pill.
        // It stands 8 points over the tabs, and 12 over the keyboard as in the owner's reference picture.
        .modifier(ComposerChrome(horizontal: tall ? 12 : wider ? ComposerMetrics.keysSide : ComposerMetrics.chatSide, widens: wider, bottom: tall || keyboardUp || photosUp ? ComposerMetrics.lift : ComposerMetrics.tabGap,
                                 radius: ComposerMetrics.radius(tall: tall, card: asking != nil, spoken: spoken, grows: grows)))
        // Only the coding session changes shape. Let the keyboard own the bot composer’s movement.
        .animation(!twoRow || reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.25), value: wide)
        .animation(reduceMotion || Motion.stillForTests ? nil : .smooth(duration: 0.35), value: asking?.id)
        .onChange(of: asking?.id) { old, new in
            if old == nil { backToKeys = keyboardUp } else if new == nil, backToKeys { backToKeys = false; focused = true }
        }
        // The effort slider: over the whole screen in a window of its own (the field keeps its focus; the keyboard stays up over it).
        .background {
            if twoRow {
                AboveKeyboard(isPresented: sliderOpen && offers.efforts.count > 1) {
                    EffortOverlay(modelName: modelName ?? phoneText("Model"), levels: offers.efforts, effort: offers.effort, note: model.changeNote, colour: ShardLibrary.shared.accent(for: design),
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
            if photosUp { closePhotos() }
            isPickerPresented = false
            sliderOpen = false
            refocusAfterSheet = false
            focused = false
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        })
        // A tap on the conversation closes the open composer, as the downward swipe does.
        .onReceive(NotificationCenter.default.publisher(for: ComposerView.closeRequest)) { _ in
            if photosUp { closePhotos() }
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
            PermissionSheet(current: permission, chat: model.isChat, plans: model.offers?.plans == true, notes: model.offers?.levelNotes ?? [:],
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

    /// A permission card in the message box: the box grows to what the card needs, up to a part of the page, past which its words
    /// scroll over its answers. A small card about an app, and any card in the largest letters, scrolls as one where it has to.
    private struct PermissionBox: View {
        let card: Card, cards: CardsModel, accent: String?, covered: Bool, onTouch: (Bool) -> Void
        @State private var height: CGFloat = 46
        @Environment(\.pageBounds) private var bounds
        @Environment(\.dynamicTypeSize) private var letters
        @Environment(\.accessibilityReduceMotion) private var still
        @Environment(\.cardsCovered) private var coveredAbove
        @ViewBuilder var body: some View {
            let page = bounds.isEmpty ? 700 : bounds.height
            // The password's field and its three answers have a little more, so "Not now" is in view on the smallest phone too.
            let more: CGFloat = cards.unlocks.about[card.id]?.field == true ? 48 : 0
            // Its words scroll over its answers by themselves (`CardView`) and it is no higher than its part of the page: nothing around it scrolls.
            if card.about == nil, !letters.isAccessibilitySize {
                drawn.fixedSize(horizontal: false, vertical: true)
                    .environment(\.cardsCovered, coveredAbove || covered)
                    .frame(height: min(height, page * 0.85), alignment: .top)
                    .background { CardTouches(onItsPlace: true, changed: onTouch).allowsHitTesting(false) }
                    .clipShape(.rect(cornerRadius: 23, style: .continuous))
            } else { scrolling(min(height, page * 0.62 + more)) }
        }
        private var drawn: some View {
            CardView(card: card, in: cards, accent: accent).inTheBox().padding(16)
                .onGeometryChange(for: CGSize.self, of: { $0.size }) { new in
                    // Before it has its width its words stand in a narrow, very high column: that is no height of the card.
                    guard new.width > 200 else { return }
                    withAnimation(still || Motion.stillForTests ? nil : .smooth(duration: 0.35)) { height = new.height }
                }
        }
        private func scrolling(_ limit: CGFloat) -> some View {
            ScrollView { drawn.background { CardTouches(changed: onTouch).allowsHitTesting(false) }.cardContent() }
            .cardViewport(cards, covered: covered)
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicatorsFlash(onAppear: true)
            // A tall header and the draft notice can leave less room than the page limit.
            // The scroll view itself must fit that space, or its last controls lie behind
            // the tabs even though the scroll view reports them as visible.
            .frame(minHeight: letters.isAccessibilitySize ? min(46, limit) : limit, idealHeight: limit, maxHeight: limit)
            .clipShape(.rect(cornerRadius: 23, style: .continuous))
        }
    }

    private var fieldBody: some View {
        VStack(alignment: .leading, spacing: tall ? 14 : 0) {
            if !twoRow, hasAttachments, !makesRoom { attachments }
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

            if tall, largest, !makesRoom, let name = modelName { modelLabel(name, own: true).padding(.horizontal, 14) }
            if tall {
                // A coding session's second row: the plus, the model and effort as one label; then the approval level, the
                // microphone and, once there is something to send, the send button (Stop while a turn runs).
                HStack(spacing: 0) {
                    if hasRows { attachmentMenu(slot: 44) }
                    if !largest, let name = modelName { modelLabel(name) }
                    Spacer(minLength: 4)
                    if let board, let fraction = model.box?.used, fraction.isFinite, (0...1).contains(fraction) {
                        Button { letGoOfKeyboard(); board.showing = .controls } label: {
                            ZStack {
                                Circle().stroke(Color.primary.opacity(0.15), lineWidth: 3)
                                Circle().trim(from: 0, to: CGFloat(fraction)).stroke(.primary, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                                    .rotationEffect(.degrees(-90))
                            }.frame(width: 19, height: 19).frame(width: 44, height: 44).contentShape(.rect)
                        }.buttonStyle(.plain).accessibilityLabel("Context used")
                            .accessibilityValue(Text(fraction, format: .percent.precision(.fractionLength(0))))
                    }
                    if !model.isSideChat { PermissionButton(level: permission, computerName: model.computerName, chat: model.isChat) { letGoOfKeyboard(); showPermissionSheet = true } }
                    codingTrailing
                }
                .padding(.leading, hasRows ? 2 : 10)
                .padding(.trailing, 2)
                .padding(.bottom, 2)
            }
        }
    }

    private func modelLabel(_ name: String, own: Bool = false) -> some View {
        ModelEffortLabel(model: name, effort: offers.effort, own: own) { openControls() }
            .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { labelFrame = $0 }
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

    @ViewBuilder private var composerHint: some View {
        if twoRow, attached, !listens, model.hint == .queue {
            HStack(spacing: 3) { Text("⌘"); ReturnSign(size: 20); Text(phoneText("to queue")) }
                .font(.body).foregroundStyle(Theme.subtle).fixedSize().padding(.leading, wide ? 4 : 0).allowsHitTesting(false).accessibilityHidden(true)
        } else if attached, !twoRow, typing, !listens {
            // With the cursor in it and keys attached, the hint says how a new line is made.
            HStack(spacing: 4) { Text("⌘"); ReturnSign(size: 20); Text(phoneText("for new line")) }
                .font(.body).foregroundStyle(Theme.subtle).fixedSize().padding(.leading, 4).allowsHitTesting(false).accessibilityHidden(true)
        } else { FieldHint(text: shownHint).padding(.leading, twoRow && attached && wide ? 4 : 0) }
    }

    private var composerField: some View {
        // The hint is drawn here, not as the field's own prompt: that one can only end in "…" (mid-word, "Messa…"). Here it is one
        // line faded out at its end, and at the accessibility sizes it wraps to two lines (the pill grows with it).
        // At rest the hint sits in the pill's middle; once the composer opens it moves to where the text will start.
        ZStack(alignment: wide ? .leading : .center) {
            if model.draft.isEmpty {
                composerHint.dynamicTypeSize(...ComposerMetrics.fieldCap)
            }
            if attached {
                AttachedKeysField(text: $model.draft, typing: $typing, wanted: ready, label: hint,
                                  send: { if canSend { send() } else if text.isEmpty { QuestionRun.open?.goOn() } }, step: { stepBot?($0) },
                                  // While a coding agent works Command with Return is for the next turn.
                                  queue: twoRow && isStreaming ? { if canSend { send(queue: true) } } : nil,
                                  // Escape closes what is open first; then it stops the bot.
                                  stop: escape, pictures: offers.pictures ? pastes : nil)
            } else {
                TextField("", text: $model.draft, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(.body)
                    // (At the largest sizes more lines of an open coding session's box would leave the keys no room.)
                    .lineLimit(1...(tall && largest ? largestLines : tall || spoken ? 5 : grows ? lines : 1))
                    // As tall as its lines at the width it has now: it is measured again when the box widens with the keys.
                    .fixedSize(horizontal: false, vertical: grows)
                    .focused($focused)
                    // The cursor wears the person's colour in a coding session.
                    .tint(twoRow ? PersonColour.line(for: design) : Theme.accent)
                    // The bots' keyboard names its key Send; a coding session's keeps the plain return key (a new line).
                    .submitLabel(twoRow ? .return : .send)
                    // The keys on the screen name that key Send for a bot: it sends, and adds no line to the words.
                    .onChange(of: model.draft) { old, new in
                        guard !twoRow, Self.returned(old, new) else { return }
                        model.draft = old
                        if canSend { send() }
                    }
                    .accessibilityLabel(hint)
                    .accessibilityHint(phoneText(model.hint?.words ?? ""))
                    .background { PicturePaste.Place(pastes: pastes).accessibilityHidden(true) }
                    // The system's field takes words alone. It is asked for once it has the keyboard, which is some frames later.
                    .task(id: focused && offers.pictures) {
                        guard focused, offers.pictures else { return }
                        for _ in 0..<30 {
                            if let field = FieldCursor.responder, pastes.isOwn(field) { return pastes.serve(field) }
                            do { try await Task.sleep(for: .milliseconds(30)) } catch { return }
                        }
                    }
            }
        }
        .onAppear { pastes.take = { data in Task { await add(data) } } }
    }

    /// Escape on an attached keyboard: the open thread first, then the bot's work.
    private var escape: (() -> Void)? {
        if model.openThread != nil { return { model.closeThread() } }
        guard isStreaming, !escapeCloses else { return nil }
        return { Task { await model.stop() } }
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
                                       camera: { close(); openCamera() }, photos: { close(); openPhotos() }, files: { close(); showFiles = true },
                                       command: { item in Task { await model.run(item) }; close() },
                                       choose: { mode in close(); Task { await model.setMode(mode) } },
                                       commands: canListCommands ? listCommands : nil,
                                       panels: canListPanels ? listPanels : nil, permissions: !model.isSideChat ? permissionsFromMenu : nil)
                }
            }
        } else if twoRow {
            CodeAttachmentMenu(offers: offers, cameraAvailable: cameraAvailable,
                               camera: { openCamera() }, photos: { openPhotos() }, files: { showFiles = true },
                               command: { item in Task { await model.run(item) } },
                               choose: { mode in Task { await model.setMode(mode) } }, opened: { dictation?.end() },
                               commands: canListCommands ? listCommands : nil,
                               panels: canListPanels ? listPanels : nil, permissions: !model.isSideChat ? permissionsFromMenu : nil)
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
        .accessibilityElement(children: .contain).accessibilityIdentifier("attachment-card")
    }

    @ViewBuilder
    private var pickerRows: some View {
        VStack(spacing: 0) {
            switch page {
            case .rows:
                if offers.pictures, cameraAvailable { action(phoneText("Camera"), .camera) { close(); openCamera() } }
                if offers.pictures { action(phoneText("Photos"), .image) { close(); openPhotos() } }
                if offers.files { action(phoneText("Files"), .paperclip, value: offers.fileKeptDays.map { phoneText("Kept {0} days", $0) }) { close(); showFiles = true } }
                if !offers.commands.isEmpty { action(phoneText("Plugins"), .plugin, chevron: true) { go(.plugins) } }
                ForEach(offers.modes, id: \.self) { mode in
                    action(mode.name, .controls, selected: mode.selected) {
                        close()
                        Task { await model.setMode(mode) }
                    }
                }
            case .plugins:
                back(phoneText("Plugins"))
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
        .accessibilityLabel(phoneText("Back from {0}", title))
    }

    private func action(_ title: String, _ symbol: MossIcon, value: String? = nil, selected: Bool = false, chevron: Bool = false, _ run: @escaping () -> Void) -> some View {
        CardRow(action: run) {
            HStack(spacing: 16) {
                Circle().fill(.primary.opacity(0.10)).frame(width: 44, height: 44)
                    .overlay(MossGlyph(symbol, size: 21).dynamicTypeSize(...ComposerMetrics.iconCap).foregroundStyle(Color.primary))
                Text(title).font(.body).fadesWhenLong().foregroundStyle(Color.primary)
                Spacer(minLength: 8)
                if selected { MossGlyph(.check, size: 18).foregroundStyle(Color.primary) }
                else if chevron { MossGlyph(.chevronRight, size: 15).foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: offers.modes.isEmpty ? 68 : 52, alignment: .leading)
            .contentShape(.rect)
        }
        .accessibilityValue(selected ? phoneText("Selected") : "")
    }

    // MARK: Trailing controls

    /// An open coding session keeps its actions in the lower row.
    private var codingTrailing: some View {
        HStack(spacing: 0) {
            if !isStreaming || listens || (attached && !hasContent) {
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

    /// Stop and Send share the same 44 pt target. A bot that is answering can be written to: with words in the box it is Send.
    @ViewBuilder
    private var primarySlot: some View {
        if sendsWhileWorking {
            stopButton(quiet: true)
            sendWhileWorking
        } else if isStreaming, twoRow, attached {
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
        } else if isStreaming, twoRow || !hasContent {
            stopButton(quiet: false)
        } else if hasContent {
            Button(action: { send() }) { sendGlyph }
                .buttonStyle(.plain)
                .hoverEffect(.lift)
                .disabled(!canSend).opacity(canSend ? 1 : 0.5)
                .accessibilityLabel("Send")
        } else {
            // Nothing while the field is empty: the picture-only voice orb is gone (the owner, 2026-12-19); the microphone stays.
            EmptyView()
        }
    }

    /// In the bot's colour, as the person's own bubbles beside it; a coding session's in the person's. With a keyboard attached Return
    /// sends, and the button wears its sign.
    @ViewBuilder private var sendGlyph: some View {
        if twoRow { CodeSendGlyph(keys: attached) } else {
            darkCircle(accent.map { CardPalette.bubble($0) }) {
                let ink = accent.map { CardPalette.bubbleInk($0) } ?? Color(uiColor: .systemBackground)
                if attached { ReturnSign(size: 22, color: ink) } else { MossGlyph(.arrowUp, size: ComposerMetrics.actionSize).foregroundStyle(ink) }
            }
                .dynamicTypeSize(...ComposerMetrics.iconCap)
                .frame(width: ComposerMetrics.primarySlot, height: ComposerMetrics.primarySlot).contentShape(.circle)
        }
    }

    /// Where the agent takes a message inside its turn a press sends it in at once, and holding lets it wait; elsewhere it waits by itself.
    @ViewBuilder private var sendWhileWorking: some View {
        let joins = model.box?.joins == true
        Group {
            if joins {
                Menu { Button(phoneText("Queue"), moss: .clock) { send(queue: true) } } label: { sendGlyph } primaryAction: { send() }
                    .accessibilityAction(named: phoneText("Queue")) { send(queue: true) }
            } else {
                Button(action: { send() }) { sendGlyph }
            }
        }
        .buttonStyle(.plain)
        .hoverEffect(.lift)
        .disabled(!canSend).opacity(canSend ? 1 : 0.5)
        .accessibilityLabel(joins ? phoneText("Send") : phoneText("Queue"))
        .accessibilityIdentifier("send-while-working")
    }

    private func stopButton(quiet: Bool) -> some View {
        Button { Task { await model.stop() } } label: {
            let ink = quiet ? Color.primary : Color(uiColor: .systemBackground), key = attached && !quiet
            HStack(spacing: 3) {
                if model.isInterrupting { ProgressView().tint(ink) }
                else { MossGlyph(.stop, size: ComposerMetrics.actionSize).foregroundStyle(ink) }
                // With a keyboard attached it names its key.
                if key { KeyCap(ink: ink, word: "esc") }
            }
            .padding(.horizontal, key ? 8 : 0)
            .frame(minWidth: 36).frame(height: 36).background(quiet ? Theme.softButton : Theme.inverse, in: Capsule())
            .dynamicTypeSize(...ComposerMetrics.iconCap)
            .padding(.horizontal, 4).frame(height: ComposerMetrics.primarySlot).contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .hoverEffect(.lift)
        .accessibilityLabel("Stop")
    }

    private func darkCircle<Content: View>(_ fill: Color? = nil, diameter: CGFloat = 36, @ViewBuilder content: () -> Content) -> some View {
        Circle().fill(fill ?? Theme.inverse).frame(width: diameter, height: diameter).overlay(content())
    }

    /// Sending leaves the keyboard and the field's focus as they are (the owner, 2026-12-22: "sending a message shouldnt close the
    /// keyboard"): up, the composer stays open and empty for the next message; down, nothing opens. The swipe down, a tap on the
    /// conversation, or a sheet closes it.
    private func send(queue: Bool = false) {
        guard canSend else { return }
        // What is in the box goes, as it stands: no late word lands in the emptied one.
        dictation?.letGo()
        dictation?.end()
        if photosUp { closePhotos() }
        Task { await model.sendWithPhotos(queue: queue) }
    }

    // MARK: Pictures

    private func openCamera() { if model.takesPicture() { showCamera = true } }
    /// On an iPhone the photos take the keyboard's place, as high as it: the message box stays where it is. Else the system's own sheet.
    private func openPhotos() {
        guard PhotoKeys.fits else { showPhotos = true; return }
        // Not within the press: the menu is a window of its own, and the page's tab row missed a change made in the middle of its update.
        Task { takeKeysPlace() }
    }
    private func takeKeysPlace() {
        guard asking == nil, model.anew == nil else { return }
        if keyboardUp {
            // No movement: the keys slide off the photos.
            PhotoKeys.shared.show(for: model)
            focused = false
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        } else { withAnimation(photoMotion) { PhotoKeys.shared.show(for: model) } }
    }
    private func closePhotos() { withAnimation(photoMotion) { PhotoKeys.shared.close() } }
    private var photoMotion: Animation? { reduceMotion || Motion.stillForTests ? nil : .smooth(duration: 0.3) }
    private var photoPanel: some View {
        PhotoPanel(picked: model.pickedPhotos, most: model.photosMost,
                   pick: { [model, attachmentMotion] now in withAnimation(attachmentMotion) { model.pick(now) }; return model.pickedPhotos },
                   photo: { [model] in model.photo($0, from: $1) },
                   tint: accent.flatMap { $0 == CardPalette.neutral ? nil : CardPalette.bubble($0) } ?? .blue, box: max(cardHeight, overPhotos - ComposerMetrics.lift), looks: $looksForPhotos,
                   camera: cameraAvailable ? { openCamera() } : nil) { closePhotos() }
    }

    #if DEBUG
    /// A page to look at, for pictures.
    private static var samplePage: Data {
        let page = CGRect(x: 0, y: 0, width: 595, height: 842)
        return UIGraphicsPDFRenderer(bounds: page).pdfData { c in
            c.beginPage()
            ("Quarterly report" as NSString).draw(at: CGPoint(x: 56, y: 64), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 28)])
            for (i, line) in ["Travel  $238.10", "Food  $131.50", "Office  $43.00"].enumerated() {
                (line as NSString).draw(at: CGPoint(x: 56, y: 130 + CGFloat(i) * 30), withAttributes: [.font: UIFont.systemFont(ofSize: 17)])
            }
        }
    }
    #endif
    private var hasAttachments: Bool { !model.staged.isEmpty || !model.stagedFiles.isEmpty || !model.coming.isEmpty || !model.uploading.isEmpty }

    @ViewBuilder private func stagedPicture(_ image: StagedImage, poster: UIImage) -> some View {
        if let source = model.copy(of: image.path), GIFInput.matches(image.path) || GIFInput.matches(source.lastPathComponent) {
            GIFFrames(id: image.path, pixels: 168, load: { .file(source) }) { frame in
                Image(uiImage: frame ?? poster).resizable().scaledToFill()
            }
        } else { Image(uiImage: poster).resizable().scaledToFill() }
    }

    /// What a message to a bot takes along, over its words inside the box, as on the desktop: one row that scrolls when there is more than fits.
    private var attachments: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(model.coming + model.uploading) { file in comingSquare(file) }
                ForEach(model.staged) { image in
                    attached("picture", image.path, remove: { model.unstage(image) }) {
                        if let ui = UIImage(data: image.thumbnail) { stagedPicture(image, poster: ui) }
                    }
                }
                ForEach(model.stagedFiles) { file in
                    attached(file.name, file.path, remove: { model.unstageFile(file) }) {
                        // Beside the cross, not under it.
                        MossGlyph(AttachmentSymbol.forName(file.name), size: 26).foregroundStyle(Theme.fileInk).padding(.trailing, 11).padding(.top, 9)
                            .frame(width: 56, height: 56).background(Theme.fileGround)
                    }
                }
            }
            .padding(.horizontal, 8)
        }
        .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .padding(.top, 8)
        // A row that is scrolled ends at the box's own round corners.
        .clipShape(.rect(topLeadingRadius: 23, topTrailingRadius: 23, style: .continuous))
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityIdentifier("attachments")
    }
    /// The attached pictures and films, as they stand in the box.
    private var attachedWhole: [ZoomedFile] {
        model.staged.map { image in ZoomedFile(id: image.path, name: GIFInput.matches(image.path) ? "picture.gif" : "picture", film: false, preview: { UIImage(data: image.thumbnail) }) { model.copy(of: image.path) } }
            + (twoRow ? [] : model.stagedFiles.filter { ZoomedFile.kind($0.name) == .film || ZoomedFile.kind($0.name) == .sound }.map { file in ZoomedFile(id: file.path, name: file.name, film: true, preview: { nil }, sound: ZoomedFile.kind(file.name) == .sound) { model.copy(of: file.path) } })
    }
    private static let attachmentRadius: CGFloat = 15
    private static let attachmentShape = RoundedRectangle(cornerRadius: attachmentRadius, style: .continuous)
    private var attachmentMotion: Animation? { reduceMotion || Motion.stillForTests ? nil : .smooth(duration: 0.22) }

    /// A square each, a picture or a file's sign, with the cross that takes it out. A press shows it, in the system's own preview.
    private func attached<Content: View>(_ name: String, _ path: String, remove: @escaping () -> Void, @ViewBuilder content: () -> Content) -> some View {
        Button {
            // A picture or a film grows out of its square, and a swipe goes on to the next; any other file opens in the system's preview.
            if let zoom, let file = attachedWhole.first(where: { $0.id == path }) { zoom.show(file, in: ZoomRow(files: { attachedWhole })) }
            else { shown = model.copy(of: path) }
        } label: {
            content()
                .frame(width: 56, height: 56).background(Theme.cardGround).clipShape(Self.attachmentShape).cardRim(Self.attachmentRadius)
                .contentShape(Self.attachmentShape)
                .zoomSource(path, radius: Self.attachmentRadius)
        }
            .buttonStyle(.plain).accessibilityLabel(phoneText("Show {0}", name))
            .overlay(alignment: .topTrailing) {
                Button { withAnimation(attachmentMotion) { remove() } } label: { Self.squareCross }
                    .buttonStyle(.plain).accessibilityLabel(phoneText("Remove {0}", name))
            }
    }

    /// A coding session's, over its box.
    private var stagedStrip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(model.coming + model.uploading) { file in comingChip(file) }
                ForEach(model.stagedFiles) { file in fileChip(file) }
                ForEach(model.staged) { image in
                    ZStack(alignment: .topTrailing) {
                        if let ui = UIImage(data: image.thumbnail) {
                            Button { if let file = attachedWhole.first(where: { $0.id == image.path }) { zoom?.show(file, in: ZoomRow(files: { attachedWhole })) } } label: {
                                stagedPicture(image, poster: ui).frame(width: 56, height: 56)
                                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous)).contentShape(.rect(cornerRadius: 12))
                                    .zoomSource(image.path, radius: 12)
                            }
                            .buttonStyle(.plain).accessibilityLabel("Show picture")
                        }
                        Button { model.unstage(image) } label: {
                            // The sign doesn't grow over the small picture it takes out.
                            MossGlyph(.close, size: 14).dynamicTypeSize(...ComposerMetrics.iconCap).padding(4).foregroundStyle(Color(uiColor: .systemBackground)).background(Theme.inverse, in: Circle())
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

    /// A file on its way into a bot's box, from another app or picked here: the square it will stand in, with the cross that stops it.
    private func comingSquare(_ file: IncomingFile) -> some View {
        ProgressView().frame(width: 56, height: 56).background(Theme.fileGround).clipShape(Self.attachmentShape).cardRim(Self.attachmentRadius)
            .accessibilityElement(children: .ignore).accessibilityLabel(phoneText("{0}, on its way", file.name))
            .overlay(alignment: .topTrailing) {
                Button { withAnimation(attachmentMotion) { model.stopComing(file) } } label: { Self.squareCross }
                    .buttonStyle(.plain).accessibilityLabel(phoneText("Stop {0}", file.name))
            }
    }
    private static var squareCross: some View {
        MossGlyph(.close, size: 14).foregroundStyle(.white).frame(width: 20, height: 20).background(Color.black.opacity(0.85), in: Circle())
            .padding(4).contentShape(.rect)
    }

    /// A file from another app that isn't here yet.
    private func comingChip(_ file: IncomingFile) -> some View {
        HStack(spacing: 8) {
            ProgressView().accessibilityHidden(true)
            Text(file.name).font(.subheadline.weight(.semibold)).fadesWhenLong(wrapLines: 1)
                .accessibilityLabel(phoneText("{0}, on its way", file.name))
            Button { model.stopComing(file) } label: {
                MossGlyph(.close, size: 14).padding(4).foregroundStyle(Color(uiColor: .systemBackground)).background(Theme.inverse, in: Circle())
                    .frame(minWidth: 44, minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityLabel(phoneText("Stop {0}", file.name))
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
            .buttonStyle(.plain).accessibilityLabel(phoneText("Remove {0}", file.name))
        }
        .padding(.leading, 12).padding(.vertical, 2)
        .glassEffect(.regular, in: .rect(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .contain)
    }

    private func addPhoto(_ item: PhotosPickerItem) async {
        defer { if photoItem == item { photoItem = nil } }
        await model.pickPicture {
            await withTaskExecutorPreference(OwnQueue.link, operation: { try? await item.loadTransferable(type: Data.self) })
        }
    }
    private func add(_ data: Data) async { await model.pickPicture { data } }
}

/// What closes the photos that stand under a message box: the keys that come back over them, and whatever takes the box's place or its message.
private struct LeavesPhotos: ViewModifier {
    let model: ConversationModel
    /// The permission card that is the box now.
    let asking: Card.ID?
    /// The cursor is in the box.
    let focused: Bool
    /// The conversation takes pictures.
    let takes: Bool
    let close: () -> Void
    private var up: Bool { PhotoKeys.shared.has(model) }

    func body(content: Content) -> some View {
        content
            // The keys are there again: they stand where the photos were.
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in if up, focused { PhotoKeys.shared.close() } }
            // From the photos' search into the box: the keys are up already.
            .onChange(of: focused) { _, on in if on, up, PhotoKeys.shared.keysUp { PhotoKeys.shared.close() } }
            .onChange(of: asking) { _, card in if card != nil, up { close() } }
            .onChange(of: model.anew?.token) { _, anew in if anew != nil, up, !PhotoKeys.shared.keysUp { close() } }
            .onChange(of: takes) { _, on in if !on, up { close() } }
            .onAppear { PhotoKeys.shared.close(unless: model) }
            .onDisappear { if up { PhotoKeys.shared.close() } }
    }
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
    /// The person's words as they are written: they stand again when they come back to this session.
    let onWords: (String) -> Void
    let onAnswer: (AskQuestion, [String: String]) async -> Bool
    @State private var words: String
    @State private var busy = false
    @State private var choosing = false
    @State private var planHeight: CGFloat?
    @State private var planTop: CGFloat = 0

    init(question: AskQuestion, plan: String, then: PermissionLevel?, words: String = "", onWords: @escaping (String) -> Void = { _ in },
         onThen: @escaping (PermissionLevel, _ confirmed: Bool) async -> Void, onAnswer: @escaping (AskQuestion, [String: String]) async -> Bool) {
        self.question = question; self.plan = plan; self.then = then; self.onWords = onWords; self.onThen = onThen; self.onAnswer = onAnswer
        _words = State(initialValue: words)
    }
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
                    MarkdownText(plan).inPlan().environment(\.replyStyle, .bubbles).environment(\.threadHead, planTop)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    // At the largest text sizes the answers come after the plan: pinned under it they took its room.
                    if typeSize.isAccessibilitySize { foot }
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { planHeight = $0 }
            }
            .frame(maxHeight: min(planHeight ?? 400, typeSize.isAccessibilitySize ? 640 : 400)).scrollBounceBehavior(.basedOnSize)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { planTop = $0 }
            .accessibilityIdentifier("plan-text")
            if !typeSize.isAccessibilitySize { foot }
        }
        .padding(16)
        // The question card's own ground.
        .background(Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? .secondarySystemBackground : .systemBackground }).opacity(0.92),
                    in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        .cardRim(28)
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
                .onChange(of: words) { onWords(words) }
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
