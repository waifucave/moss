import SwiftUI

/// A conversation: messages, the turn's one status line, the cards that wait in it, and the composer. It serves a bot's
/// conversation and a coding session alike.
public struct ConversationScreen: View {
    @Bindable var model: ConversationModel
    @Bindable var cards: CardsModel
    @FocusState private var composing: Bool
    @Environment(\.nowMs) private var nowOverride
    @Environment(\.conversationStartsAtTop) private var startsAtTop
    @Environment(\.conversationScrollTo) private var scrollTarget
    @Environment(\.conversationScrollBy) private var scrollBy
    @Environment(\.botControls) private var botControls
    @Environment(\.drawerDocked) private var docked
    @Environment(\.sessionControls) private var sessionControls
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var edges = TranscriptEdges()
    @Environment(\.colorScheme) private var scheme
    private struct Portrait: Equatable {
        let look: String
        let dark: Bool
    }
    @State private var headerPose: (Portrait, FaceAnimator.Frame)?
    /// The composer's camera, photo or file picker is over the conversation: its cards are not being looked at.
    @State private var composerCovering = false
    /// The Browser screen over the conversation: the tab the bot or session has open on the computer, watched live.
    @State private var watching: TabWatchModel?
    /// A fetched reply file, shown in the share sheet (Save / Share).
    @State private var shareFile: ShareFile?
    /// The picture or film that is open over the conversation.
    @State private var zoom = FileZoom()
    private struct Linked: Identifiable {
        let id: String
        let model: ConversationModel
    }
    @State private var linked: Linked?
    /// The bot's or the session's screen is open over the conversation.
    @State private var showsScreen = false
    /// Whether the conversation was at its end before the area below it last changed size (see `.onScrollGeometryChange`).
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var atEnd = true
    @State private var endVisible = false
    private var movement: Animation? { reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.2) }
    /// How the end is followed: in a bot's conversation it is there at once, and the bubbles make room by themselves (`MessageMotion`).
    private var following: Animation? { topBot == nil ? movement : nil }
    @State private var room = ChatRoom()
    /// Until when nothing makes room: the conversation is on its way to its end from further up.
    @State private var gliding = 0.0
    @State private var rows = RowBlocks()
    @State private var sight = BlockSight()
    /// VoiceOver goes through every row there is: then all of them are.
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.scenePhase) private var scene
    @State private var replyTurn = ReplyTurn()
    /// An answer that finished while the person was reading further up.
    @State private var unseenAnswer = false
    /// The person's finger is moving the conversation (or it is coasting from it).
    @State private var userScrolling = false
    @State private var leftInitialPosition = false
    private var followsEnd: Bool {
        atEnd && (leftInitialPosition || (!startsAtTop && scrollTarget == nil))
    }

    public init(model: ConversationModel, cards: CardsModel) { self.model = model; self.cards = cards }

    private func showWhole(_ id: String, _ proxy: ScrollViewProxy, _ animation: Animation?) {
        // At the largest text it may be taller than the screen: it is read from its question down.
        guard !typeSize.isAccessibilitySize else { return }
        Task { @MainActor in
            await FrameClock.presented()
            guard !userScrolling else { return }
            withAnimation(animation) { proxy.scrollTo(id, anchor: .bottom) }
        }
    }

    /// The bot, in a bot's conversation: it has its own top (its face and name), and the system bar is hidden there.
    private var topBot: Bot? {
        if case .bot(let b) = model.source { return botControls?.bot ?? b }
        return nil
    }
    /// A turn is running: the bot thinks or works (a coding session: its status line is up).
    private var busy: Bool { model.turnLine != nil || (topBot != nil && (botMood == .thinking || botMood == .working)) }
    /// The turn's own bubble is drawn: a bot's answer or a card stands instead of its line. A question holds no bot up.
    private var writing: Bool {
        guard busy, topBot != nil else { return busy }
        return model.stepLine != nil && privateRequests.isEmpty && !waitingCards.contains { cards.note(for: $0) == nil }
    }
    /// The computer it uses now, for the thinking bubble to close round; a press opens it beside the chat or over the whole page.
    private var screenInBubble: ScreenInBubble? {
        guard busy, model.computer.on else { return nil }
        return ScreenInBubble(name: speaker, computer: model.computer) { if docked, let show = botControls?.showScreen { show() } else { showsScreen = true } }
    }
    /// Where each bubble of a bot's conversation in sight stands, from the end up (`MakesRoom`): a row's own last bubble, and what
    /// stands over the row.
    private func bubblePlaces(_ blocks: [RowBlocks.Block]) -> [String: (end: BubblePlace, top: BubblePlace)] {
        guard topBot != nil else { return [:] }
        let now = ProcessInfo.processInfo.systemUptime
        var place = BubblePlace(moves: room.awake && followsEnd && !reduceMotion && !Motion.stillForTests && now >= gliding && now - model.movedAt < 1.2)
        var below: CGFloat = 0, sight = CGFloat.infinity
        var out: [String: (end: BubblePlace, top: BubblePlace)] = [:]
        if writing || screenInBubble != nil {
            // It rises from where it stood when the screen comes into it, and goes back down.
            let tall = (screenInBubble == nil ? nil : room.heights[ChatRoom.thinkingScreen]) ?? room.heights[ChatRoom.thinking]
            out[ChatRoom.thinking] = (BubblePlace(below: tall, moves: place.moves), place)
            place.after = 1
            below = (tall ?? 0) + ChatRhythm.sameSpeaker + ChatRhythm.extra(after: lastStands, before: .bot)
        }
        if let q = openAtEnd {
            let seat = questionSeat(q.callId, place, below: below)
            out[ChatRoom.question(q.callId)] = (seat, seat)
            place.after += 1
            below += (room.heights[ChatRoom.question(q.callId)] ?? 0) + ChatRhythm.sameSpeaker + ChatRhythm.extra(after: lastStands, before: .bot)
        }
        // What is drawn, not all there is: an answer picked in a question's card has no bubble, and nothing makes room for it.
        let shown = blocks.flatMap(\.rows), quoted = Set(blocks.flatMap { $0.quotes.keys })
        for i in shown.indices.reversed() where below < sight {
            let m = shown[i]
            if let given = givenSecret, given.after == m.rowID { below += (room.heights["secret"] ?? 0) + ChatRhythm.sameSpeaker + ChatRhythm.extra(after: m.stands, before: .bot) }
            place.below = below
            let end = m.question.map { questionSeat($0.callId, place, below: below) } ?? place, bubbles = MessageRow.bubbles(of: m)
            for n in 0..<bubbles { below += (room.heights[m.question.map { ChatRoom.question($0.callId) } ?? ChatRoom.piece(m.rowID, n)] ?? 0) + ChatRhythm.sameSpeaker }
            if quoted.contains(m.id) { below += (room.heights[ChatRoom.quote(m.rowID)] ?? 0) + ChatRhythm.sameSpeaker }
            place.after += bubbles
            place.below = below
            // What stood at the top of the screen before the newest message came still goes out of it.
            if i == shown.count - 1 { sight = room.sight + below + 80 }
            out[m.rowID] = (end, place)
            if let day = room.heights["day/" + m.rowID] { below += day + ChatRhythm.sameSpeaker }
            else if i > 0 { below += ChatRhythm.extra(after: m.stands == .bot ? shown[i - 1].left : shown[i - 1].stands, before: m.stands) }
        }
        return out
    }
    /// A question's card goes by where its top stands: it may lose its button, and then it is its top that moves.
    private func questionSeat(_ call: String, _ at: BubblePlace, below: CGFloat) -> BubblePlace {
        BubblePlace(after: at.after, below: room.heights[ChatRoom.question(call)].map { below + $0 }, moves: at.moves)
    }
    private var jumpKind: JumpToEnd.Kind { writing ? .thinking : unseenAnswer ? .answer : .arrow }

    private var botMood: BotFaceView.Mood {
        (topBot?.state ?? .idle).mood(
            waiting: model.question != nil || !privateRequests.isEmpty || waitingCards.contains { cards.note(for: $0) == nil },
            working: model.turnLine != nil, activity: botControls?.activity)
    }

    /// A bot's open question, answered in the conversation: it doesn't hold the bot, nor the message box.
    private var chatQuestion: AskQuestion? { model.kind == .bot && !model.gone ? model.question : nil }
    /// An open question whose message isn't among the loaded ones.
    private var openAtEnd: AskQuestion? { chatQuestion.flatMap { q in model.messages.contains { $0.question?.callId == q.callId } ? nil : q } }
    /// Who the last thing drawn is from, for the bot's next.
    private var lastStands: MessageRole? { rows.of(model.messages, whole: topBot == nil, replies: model.replies, parted: givenSecret?.after).last?.rows.last?.left }
    private func answering(_ q: AskQuestion) -> some View {
        BotQuestionView(question: q, asker: speaker, onResize: { model.makesRoom() }, onSubmit: { drawn, answers in await model.answerQuestion(answers, to: drawn) },
                             onSkip: { drawn in await model.skipQuestion(drawn) })
            // A new question is a new view: nothing picked for one is ever shown, or sent, for another.
            .id(q.callId)
    }

    private var givenSecret: PrivateEntries.Saved? { topBot.flatMap { cards.privateEntries.saved[$0.id] } }
    private func savedCard(_ given: PrivateEntries.Saved) -> some View {
        SavedSecretBlock(name: given.prompt.name)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room.measured("secret", $0) }
            .padding(.top, ChatRhythm.extra(after: model.messages.first { $0.rowID == given.after }?.stands, before: .bot))
            .transition(.opacity)
    }

    private var privateRequests: [PrivatePrompt] {
        guard let topBot else { return [] }
        return cards.privateEntries.prompts.filter { $0.bot == topBot.id }
    }

    /// The permission card in the message box: one at a time, the oldest first.
    private var asking: Card? { waitingCards.min { $0.issuedAt < $1.issuedAt } }

    private var waitingCards: [Card] {
        cards.cards.filter { c in
            switch model.source {
            case .bot(let b): return c.bot == b.id || c.session == b.mainSession
            case .session(let s): return c.session == s.id
            }
        }
    }

    public var body: some View {
        let lastAnswer = model.kind == .codingSession ? model.messages.last { $0.role == .agent || $0.role == .bot }?.id : nil
        let seenID = model.seenMessageID
        let messages = model.messages, blocks = rows.of(messages, whole: topBot == nil, replies: model.replies, parted: givenSecret?.after), day = Calendar.current.ordinality(of: .day, in: .era, for: Date()) ?? 0
        let places = bubblePlaces(blocks)
        // The blocks that hold the mark and the last answer: both are near the end.
        let seenIn = seenID.flatMap { id in Set(blocks.reversed().first { $0.rows.contains { $0.id == id } }.map { b in [b.id] + blocks.drop { $0.id != b.id }.dropFirst().prefix(1).map(\.id) } ?? []) } ?? []
        let answerIn = lastAnswer.flatMap { id in blocks.last { $0.rows.contains { $0.id == id } }?.id }
        let portrait = topBot.map { Portrait(look: BotFaceView.look(name: $0.name, face: $0.face), dark: scheme == .dark) }
        ScrollViewReader { proxy in
          // Drawn once the first page and the waiting cards are both in, so it opens at its real bottom: a card that
          // arrived after the scroll view took its first position would sit below the fold, heading first.
          Group {
            if model.initialLoadFailed && privateRequests.isEmpty {
                DaybreakConnecting(failed: true, retry: { await model.load(); await cards.load() })
            } else if !(model.loaded && cards.loaded) {
                DaybreakConnecting(loading: "Opening the conversation", retry: { await model.load(); await cards.load() })
            } else {
            ScrollView {
                // Not lazy, on purpose: a lazy stack re-places itself as it measures rows, and a card's heading counted as
                // seen in a place the person never saw it (the tall-card UI test). A plain stack lays out every loaded
                // row when the conversation opens: the first page is 60 messages and each "Show earlier messages" adds 60
                // more. From then on a bot's rows far from the screen stand as empty space of their own height (`BlockSight`).
                VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
                    if model.hasEarlier {
                        Button("Show earlier messages") { Task { await model.loadEarlier() } }
                            .font(.footnote).frame(maxWidth: .infinity)
                    }
                    if model.messages.isEmpty, model.errorText == nil {
                        Text(emptyText).font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity).padding(.top, 40)
                    }
                    ForEach(blocks) { block in
                        let seen = seenIn.contains(block.id) ? seenID : nil
                        BlockPlace(id: block.id, look: .init(version: block.version, seen: seen, last: block.id == answerIn ? lastAnswer : nil, day: day),
                                   sight: topBot == nil || !BlockSight.isOn || voiceOver ? nil : sight, rows:
                        ConversationRows(block: block, model: model, speaker: speaker, room: topBot == nil ? nil : room,
                                         places: topBot == nil ? [:] : inSight(block, places),
                                         seenID: seen,
                                         lastAnswer: lastAnswer, now: nowOverride, day: day,
                                         open: chatQuestion.flatMap { q in block.rows.contains { $0.question?.callId == q.callId } ? q : nil }, answering: { AnyView(answering($0)) }) { f, m in
                            // A picture or a film grows out of its place in the message.
                            if let kind = ZoomedFile.kind(f) {
                                zoom.shown = ZoomedFile(id: ZoomedFile.place(f.n, in: m.rowID), name: f.name, film: kind == .film, preview: f.still) { await model.fetchReplyFile(f, in: m) }
                                return
                            }
                            // Beside the conversation where there is a strip for it.
                            if docked, let show = botControls?.showFile { show(f, m); return }
                            Task { if let url = await model.fetchReplyFile(f, in: m) { shareFile = ShareFile(url: url) } }
                        }).equatable()
                        if let given = givenSecret, given.after.map({ after in block.rows.contains { $0.rowID == after } }) == true { savedCard(given) }
                    }
                    if let given = givenSecret, !model.messages.contains(where: { $0.rowID == given.after }) { savedCard(given) }
                    if let topBot {
                        ForEach(privateRequests) { prompt in
                            PrivateEntryCard(prompt: prompt, entries: cards.privateEntries, accent: CardPalette.botAccent(name: topBot.name, face: topBot.face), after: model.messages.last?.rowID)
                                .padding(.top, ChatRhythm.extra(after: lastStands, before: .bot))
                                .transition(.opacity)
                        }
                    }
                    // A question whose message isn't among the loaded ones stands at the end.
                    if let q = openAtEnd {
                        HStack { answering(q); Spacer(minLength: 0) }
                            .modifier(QuestionSeat(call: q.callId, place: places[ChatRoom.question(q.callId)]?.end ?? BubblePlace(), room: room))
                            .padding(.top, ChatRhythm.extra(after: lastStands, before: .bot))
                    }
                    // The last thing in the chat. While the computer is used it stays and closes round the screen: what is said meanwhile comes in over it.
                    if writing || screenInBubble != nil {
                        let screen = screenInBubble
                        HStack {
                            if topBot != nil {
                                ThinkingBubble(step: model.stepLine ?? (screen == nil ? "Thinking" : nil), room: room, screen: screen)
                                    .modifier(Arrives(room.awake && !reduceMotion && !Motion.stillForTests))
                                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room.measured(screen == nil ? ChatRoom.thinking : ChatRoom.thinkingScreen, $0) }
                                    .modifier(MakesRoom(place: places[ChatRoom.thinking]?.end ?? BubblePlace(), room: room))
                                    // With a screen in it, it doesn't become the next message.
                                    .onChange(of: screen == nil, initial: true) { _, alone in room.thinks = alone }.onDisappear { room.thinks = false }
                                    .readsAsTurn("\(speaker): \(model.stepLine ?? "Thinking")", screen: screen, id: "bot-turn-dots")
                            } else {
                                TurnBubble(tool: waitingCards.isEmpty && !model.reconnecting ? model.activeTool : nil, screen: screen)
                                    .readsAsTurn(model.turnLine ?? "\(speaker) is \(botMood.rawValue)", screen: screen, id: "session-turn-dots")
                            }
                            Spacer(minLength: 0)
                        }
                        .transition(.identity)
                        .padding(.top, ChatRhythm.extra(after: lastStands, before: .bot))
                        .id("status")
                    }
                    // The newest row ends just above the composer (the system's edge effect softens only what passes under it).
                    Color.clear.frame(height: ChatRhythm.endGap - ChatRhythm.sameSpeaker).id("end")
                        .onScrollVisibilityChange(threshold: 0.5) { visible in
                            endVisible = visible
                            if visible {
                                atEnd = true
                                unseenAnswer = false
                            } else if userScrolling {
                                atEnd = false
                            }
                        }
                }
                .padding(.horizontal, ReplyStyle.of(model.kind).sideMargin).padding(.top, 8)
                .inReadingColumn()
                .environment(\.replyInterface, replyInterface)
                .onChange(of: replyTurnNow, initial: true) { _, now in replyTurn.now = now }
                // MOSS Code answers run the reading width with no bubble (as on the desktop); MOSS's bots keep their bubbles.
                .environment(\.replyStyle, ReplyStyle.of(model.kind))
                .background { TranscriptPan(edge: edges).allowsHitTesting(false) }
                .cardContent()
            }
            .accessibilityIdentifier("conversation-transcript")
            .safeAreaBar(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    ChatHeader(bar: BotTopBar(bot: topBot,
                        portrait: headerPose?.0 == portrait ? headerPose?.1 : nil, session: sessionControls,
                        waiting: model.question != nil || !privateRequests.isEmpty || waitingCards.contains { cards.note(for: $0) == nil },
                        working: model.turnLine != nil, edge: edges, mood: botMood,
                        onBrowser: model.browserTab != nil ? { watching = model.watchModel() } : nil,
                        siteIcon: model.browserTab?.icon), reconnecting: model.reconnecting)
                    if let controls = sessionControls, let project = controls.row.codingProject {
                        ProjectMembers(project: project, controls: controls, cards: cards)
                    }
                }
                .background {
                    if sessionControls?.row.codingProject != nil {
                        Color(uiColor: .systemBackground).ignoresSafeArea(edges: .top)
                    } else if sessionControls != nil {
                        SessionTitleGround()
                    }
                }
            }
            .scrollEdgeEffectStyle(.soft, for: .top)
            }
          }
            .modifier(ScrollByHook(by: scrollBy, sight: sight))
            // A tap anywhere on the conversation closes the open composer.
            .simultaneousGesture(TapGesture().onEnded { NotificationCenter.default.post(name: ComposerView.closeRequest, object: nil) })
            .scrollDismissesKeyboard(.interactively)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room.sight = $0 }
            .onScrollGeometryChange(for: BlockSight.Shown.self) {
                .init(above: $0.contentSize.height - $0.contentOffset.y - $0.containerSize.height, height: $0.containerSize.height, width: $0.containerSize.width)
            } action: { _, now in sight.shows(now) }
            .onChange(of: blocks.map(\.id), initial: true) { sight.holds(blocks) }
            .onChange(of: typeSize) { sight.forget() }
            // Bubbles come one after the other while they are looked at; whoever reads further up or leaves finds them all.
            .onChange(of: topBot != nil && atEnd && scene == .active, initial: true) { _, now in model.watched = now }
            .onDisappear { model.watched = false }
            // Keep the reading position through safe-area changes. Only scrolling can leave the end.
            .onScrollGeometryChange(for: Bool.self) { $0.chatAtEnd } action: { _, end in
                guard end || userScrolling else { return }
                atEnd = end
                if end { unseenAnswer = false }
            }
            .onScrollPhaseChange { _, phase, context in
                userScrolling = phase == .tracking || phase == .interacting || phase == .decelerating
                if phase == .interacting { leftInitialPosition = true }
                // Settled, or under the finger: read where the conversation really is. Not while a scroll of our own runs.
                if userScrolling {
                    let end = context.geometry.chatAtEnd
                    atEnd = end
                    if end { unseenAnswer = false }
                }
            }
            // Let the scroll view resize in the keyboard transaction. Expanding cards keep their top.
            .defaultScrollAnchor(startsAtTop ? .top : .bottom, for: .initialOffset)
            .defaultScrollAnchor(followsEnd ? .bottom : .top, for: .sizeChanges)
            .defaultScrollAnchor(startsAtTop ? .top : .bottom, for: .alignment)
            .task(id: model.loaded && cards.loaded ? scrollTarget : nil) {
                guard model.loaded, cards.loaded, let target = scrollTarget else { return }
                while !Task.isCancelled, model.hasEarlier, !model.messages.contains(where: { $0.id == target }) {
                    let before = model.messages.first?.id
                    await model.loadEarlier()
                    if before == model.messages.first?.id { break }
                }
                await FrameClock.presented()
                guard !Task.isCancelled else { return }
                leftInitialPosition = false
                atEnd = false
                let row = model.messages.first { $0.id == target }?.rowID ?? target
                sight.want(rows.of(model.messages, whole: topBot == nil, replies: model.replies, parted: givenSecret?.after).first { $0.rows.contains { $0.rowID == row } }?.id)
                await FrameClock.presented()
                proxy.scrollTo(row, anchor: .top)
                await FrameClock.presented()
                if !Task.isCancelled { proxy.scrollTo(row, anchor: .top) }
            }
            // Never scrolled by itself while a card's buttons are on screen: nothing moves under the person's finger.
            // The person's own message always brings the end into view; anything else (an answer, a status line) only when
            // they were at the end already, so reading further up is never pulled away.
            .onChange(of: model.messages.last?.id) { old, _ in
                guard let last = model.messages.last, old != nil || model.loaded && !startsAtTop && scrollTarget == nil else { return }
                if last.role == .user {
                    if topBot != nil, followsEnd { withAnimation(following) { proxy.scrollTo("end", anchor: .bottom) }; return }
                    gliding = ProcessInfo.processInfo.systemUptime + 0.6
                    leftInitialPosition = true
                    atEnd = true
                    unseenAnswer = false
                    withAnimation(movement) { proxy.scrollTo("end", anchor: .bottom) }
                } else if followsEnd {
                    withAnimation(following) { proxy.scrollTo("end", anchor: .bottom) }
                } else if !atEnd, last.role == .bot || last.role == .agent {
                    unseenAnswer = true
                }
            }
            // The next bubble of an answer being written: the end is followed as for a new message.
            .onChange(of: model.messages.last?.cameAt) { old, _ in
                if old != nil, followsEnd { withAnimation(following) { proxy.scrollTo("end", anchor: .bottom) } }
            }
            // Opened and drawn: from now on what comes moves in.
            .task(id: model.loaded && cards.loaded) {
                guard model.loaded, cards.loaded, !room.awake else { return }
                try? await Task.sleep(for: .milliseconds(400))
                room.awake = true
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                // The keyboard can finish resizing after the scroll view applies its size-change anchor.
                if followsEnd && !userScrolling { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onReceive(NotificationCenter.default.publisher(for: PhotoKeys.resized)) { _ in
                guard followsEnd else { return }
                withAnimation(movement) { proxy.scrollTo("end", anchor: .bottom) }
                Task { try? await Task.sleep(for: .milliseconds(360)); withAnimation(movement) { proxy.scrollTo("end", anchor: .bottom) } }
            }
            .onChange(of: privateRequests) { old, new in
                if followsEnd, new.count > old.count { proxy.scrollTo("end", anchor: .bottom) }
            }
            // A bot's question that comes in at the end stands over the message box.
            .onChange(of: chatQuestion?.callId) { _, asked in
                if asked != nil, followsEnd { withAnimation(movement) { proxy.scrollTo("end", anchor: .bottom) } }
            }
            // Its pictures while it works.
            .task(id: busy) { model.computer.changes = { [weak model] in model?.makesRoom() }; if busy { await model.computer.follow { await model.screenNow() } } else { model.computer.ends() } }
            .onChange(of: model.computer.on) { if followsEnd { withAnimation(following) { proxy.scrollTo("end", anchor: .bottom) } } }
            .onChange(of: busy) { _, _ in
                if followsEnd {
                    withAnimation(following) { proxy.scrollTo("end", anchor: .bottom) }
                }
            }
            .overlay {
                if model.openThread != nil {
                    let thread = model.thread
                    ThreadOver(messages: thread.messages, given: thread.given, speaker: speaker, context: replyInterface, now: nowOverride, model: model,
                               step: writing && thread.messages.last?.role == .user ? model.stepLine ?? "Thinking" : nil)
                        .id(model.openThread).transition(.identity)
                }
            }
            // Inset the resting position while keeping the full scroll surface behind the glass.
            .safeAreaBar(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    if !atEnd, !endVisible, model.loaded, cards.loaded, model.openThread == nil {
                        JumpToEnd(kind: jumpKind) {
                            leftInitialPosition = true
                            atEnd = true; unseenAnswer = false
                            withAnimation(movement) { proxy.scrollTo("end", anchor: .bottom) }
                        }
                        .padding(.bottom, 8)
                        .transition(.opacity.combined(with: .scale(scale: 0.9)))
                    }
                    PhoneBar {
                        VStack(spacing: 6) {
                            if let e = model.errorText {
                                HStack(spacing: 8) {
                                    MossGlyph(.alert, size: 19).accessibilityHidden(true).foregroundStyle(Theme.subtle)
                                    Text(e).font(.footnote).foregroundStyle(Theme.subtle)
                                    Spacer(minLength: 0)
                                    if model.failedSend != nil {
                                        // The button's own ink, not the line's grey: it is the thing to press.
                                        Button("Retry") { Task { await model.retry() } }
                                            .font(.footnote.weight(.semibold)).buttonStyle(.bordered).controlSize(.small).tint(Theme.accent).foregroundStyle(.primary)
                                            .frame(minHeight: 44)
                                    }
                                }
                                .padding(.horizontal, 20)
                            }
                            if model.gone {
                                // Deleted on the computer: nothing to send to.
                                EmptyView()
                            } else if model.kind != .bot, asking == nil, let q = model.question {
                                CodeQuestionView(question: q, onSubmit: { drawn, answers in await model.answerQuestion(answers, to: drawn) },
                                                 onSkip: { drawn in await model.skipQuestion(drawn) })
                                    // A new question is a new view: nothing picked for one is ever shown, or sent, for another.
                                    .id(q.callId)
                            } else {
                                ComposerView(model: model, placeholder: model.openThread != nil ? "Reply" : topBot.map { "Message " + $0.name } ?? model.placeholder,
                                             accent: topBot.flatMap { CardPalette.botAccent(name: $0.name, face: $0.face) }, asking: asking, cards: cards)
                                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { room.field = $0 }
                            }
                        }
                        .inReadingColumn()
                        .accessibilityElement(children: .contain)
                        // Keep VoiceOver on the actual bar after the multiline editor folds.
                        .contentShape(.accessibility, Rectangle())
                        .accessibilityIdentifier("chrome-composer")
                        #if DEBUG
                        .background { if KeyboardTrace.shared.enabled { KeyboardMarker(composer: true) } }
                        #endif
                    }
                }
                .environment(\.transcriptEdges, edges)
            }
            .scrollEdgeEffectStyle(.soft, for: .bottom)
          // ChatHeader and PhoneBar measure the window insets. Keep keyboard avoidance active.
          // The photos stand in the keyboard's place: what of it is still there, or coming, lies over them. In one go: on its own, each
          // kind left the other's room at the foot while the keys came.
          .ignoresSafeArea(PhotoKeys.shared.open ? .all : .container, edges: .vertical)
          .animation(movement, value: atEnd)
        }
        // The scroll edge may recreate its content as the keyboard or reading position changes.
        // Keep a first pose on the conversation so the replacement face can paint immediately.
        .task(id: portrait) {
            guard let portrait, let bot = topBot, headerPose?.0 != portrait else { return }
            if let pose = await FaceAnimator.shared.portrait(name: bot.name, face: bot.face, look: portrait.look,
                    mood: botMood.rawValue, dark: portrait.dark, size: BotTopBar.faceSize), !Task.isCancelled {
                headerPose = (portrait, pose)
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .modifier(KeepsSessions(model: model))
        .fullScreenCover(isPresented: $showsScreen) {
            NavigationStack {
                BotScreenPage(bot: screenOwner, client: model.client, session: topBot == nil)
                    .navigationTitle("\(speaker)’s screen").navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .topBarTrailing) { Button { showsScreen = false } label: { MossGlyph(.close, size: 22) }.accessibilityLabel("Done").accessibilityIdentifier("bot-screen-done") } }
            }
        }
        .sheet(item: $watching) { w in NavigationStack { TabWatchScreen(model: w) } }
        .sheet(item: $linked) { target in
            NavigationStack {
                AnyView(ConversationScreen(model: target.model, cards: cards))
                    .environment(\.botControls, nil)
                    .environment(\.sessionControls, nil)
                    .safeAreaInset(edge: .top) {
                        HStack {
                            Text(target.model.title).font(.headline).fadesWhenLong(wrapLines: 1)
                            Spacer()
                            Button("Done") { linked = nil }
                        }.padding(.horizontal).padding(.vertical, 8)
                    }
            }
        }
        .sheet(item: $shareFile) { f in ShareSheet(url: f.url) }
        .zoomsFiles(zoom)
        #if DEBUG
        .overlay(alignment: .topTrailing) { if KeyboardTrace.shared.enabled { KeyboardReport() } }
        .overlay(alignment: .top) { if FrameTimes.shared.enabled { FrameTimesReport() } }
        .onChange(of: model.movedAt) { _, at in FrameTimes.shared.arrived(at: at) }
        .overlay {
            if ProcessInfo.processInfo.arguments.contains("-measurePageEdges") {
                WindowEdgeProbe().frame(width: 2, height: 2).allowsHitTesting(false)
            }
        }
        #endif
        .task { if topBot == nil { model.start() } }
        .onPreferenceChange(ComposerCoveringKey.self) { composerCovering = $0 }
        .onDisappear { if topBot == nil { model.stopListening() } }
    }

    /// The places of a block's own rows: none for a block out of sight, which then stays as it is.
    private func inSight(_ block: RowBlocks.Block, _ places: [String: (end: BubblePlace, top: BubblePlace)]) -> [String: (end: BubblePlace, top: BubblePlace)] {
        guard let last = block.rows.last, places[last.rowID] != nil else { return [:] }
        return block.rows.reduce(into: [:]) { out, m in out[m.rowID] = places[m.rowID] }
    }

    /// Whose screen it is: the bot's, or the coding session's under its agent's name.
    private var screenOwner: Bot {
        if let topBot { return topBot }
        if case .session(let s) = model.source { return Bot(id: s.id, name: speaker, mainSession: s.id) }
        return Bot(id: "", name: speaker, mainSession: "")
    }
    private var speaker: String {
        if let bot = topBot { return bot.name }
        if case .session(let s) = model.source { return AgentLook.of(s.backend).name }
        return ""
    }
    /// What the replies' interfaces read: the newest reply (its controls wait while the turn runs), whether a press may
    /// send now, and the press's send.
    private var replyInterface: ReplyInterfaceContext {
        let model = self.model
        // A card in a bot's reply wears the bot's face colour (the faces kit's own, one of the ten names); an agent's reply has none.
        var accent: String? = nil
        if let b = topBot { accent = CardPalette.botAccent(name: b.name, face: b.face) }
        return ReplyInterfaceContext(turn: replyTurn, send: { await model.sendPress($0) }, openSession: { id in
            guard let session = await model.linkedConversation(id) else { return false }
            linked = Linked(id: id, model: session)
            return true
        }, accent: accent)
    }
    private var replyTurnNow: ReplyTurn.Now {
        .init(newestReplyID: model.messages.last { $0.role == .bot || $0.role == .agent }?.id, running: model.isRunning, canPress: model.canPress)
    }

    private var emptyText: String {
        if case .bot(let b) = model.source { return "This is the start of your conversation with \(b.name)." }
        return "Nothing has been said in this session yet."
    }
}

private extension ScrollGeometry {
    var chatAtEnd: Bool {
        contentOffset.y + containerSize.height - contentInsets.bottom >= contentSize.height - 24
    }
}

/// The bubble of a coding session's turn that runs: three dots, and its live tool beside them. A bot's is `StepBubble`.
struct TurnBubble: View {
    let tool: MossIcon?
    var screen: ScreenInBubble?
    var body: some View {
        HStack(spacing: 7) {
            if let tool { LiveToolGlyph(icon: tool) }
            ThinkingDots()
        }
        .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, 16)
        .modifier(AroundScreen(screen: screen))
    }
}

/// Three dots that rise one after the other: a turn runs. Still under Reduce Motion.
struct ThinkingDots: View {
    var size: CGFloat = 8
    var rise: CGFloat = 0.45
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var still: Bool { reduceMotion || Motion.stillForTests }
    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: still)) { timeline in
            let t = timeline.date.timeIntervalSinceReferenceDate
            HStack(spacing: size * 0.6) {
                ForEach(0..<3, id: \.self) { i in
                    let up = still ? 0 : max(0, sin((t * 1.3 - Double(i) * 0.16) * 2 * .pi))
                    Circle().fill(Color.primary.opacity(0.4 + 0.45 * up))
                        .frame(width: size, height: size)
                        .offset(y: -size * rise * up)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// The control over the conversation's end while the person reads further up.
struct JumpToEnd: View {
    enum Kind { case arrow, thinking, answer }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let kind: Kind
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Group {
                switch kind {
                case .arrow:
                    MossGlyph(.arrowDown, size: 21).frame(width: 44, height: 44)
                case .thinking:
                    // Small, and they hardly rise.
                    ThinkingDots(size: 5.5, rise: 0.25).padding(.horizontal, 18).frame(height: 44)
                case .answer:
                    HStack(spacing: 6) { Text("Answer"); MossGlyph(.arrowDown, size: 21) }
                        .font(.subheadline.weight(.semibold)).padding(.horizontal, 18).frame(height: 44)
                }
            }
            .foregroundStyle(.primary)
            .glassEffect(.regular.interactive(), in: .capsule)
        }
        .buttonStyle(.plain)
        .animation(reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.2), value: kind)
        .accessibilityLabel(kind == .answer ? "Answer ready, go to the end" : kind == .thinking ? "Thinking, go to the end" : "Go to the end")
        .accessibilityIdentifier("jump-to-end")
    }
}

/// How an agent's or bot's answer is drawn: in a grey bubble (MOSS), or across the whole
/// reading width with no bubble (MOSS Code, as the desktop draws it). The person's own message keeps its bubble in both.
/// Interactive blocks (a card, table, chart, form) sit in the same column as the words, never narrower than it.
enum ReplyStyle: Equatable {
    case bubbles, fullWidth
    var hasBubble: Bool { self == .bubbles }
    /// The room between the conversation and the screen's edges: the 72 px inset at 3× aligns answers with the resting pill.
    var sideMargin: CGFloat { ComposerMetrics.chatSide }
    /// MOSS Code's sessions run full width; a bot's conversation keeps its bubbles.
    static func of(_ kind: ConversationKind) -> ReplyStyle { kind == .codingSession ? .fullWidth : .bubbles }
}
extension EnvironmentValues {
    @Entry var replyStyle: ReplyStyle = .bubbles
}
enum ChatRhythm {
    static let sameSpeaker: CGFloat = 4
    static let endGap: CGFloat = 16
    static let radius: CGFloat = 24
    static let horizontal: CGFloat = 16
    static let vertical: CGFloat = 13

    /// The stack supplies four points. A note separates groups without taking a turn.
    static func extra(after previous: MessageRole?, before next: MessageRole, followsSeen: Bool = false) -> CGFloat {
        guard let previous else { return 0 }
        // The receipt already occupies 19 points of the 24-point gap.
        if followsSeen && next == .bot { return 1 }
        if previous == .note || next == .note { return 4 }
        return (previous == .user) == (next == .user) ? 0 : 12
    }

    static func wide(_ blocks: [MarkdownBlock]) -> Bool {
        blocks.contains { block in
            if block.listDepth > 0 { return true }
            switch block.style {
            case .code, .tableRow, .rule: return true
            default: return false
            }
        }
    }
}

extension View {
    func replyBubble(style: ReplyStyle, wide: Bool, horizontal: CGFloat = ChatRhythm.horizontal, vertical: CGFloat = ChatRhythm.vertical, rim: Bool = false) -> some View {
        ReplyBubble(content: self, style: style, wide: wide, horizontal: horizontal, vertical: vertical, rim: rim)
    }
}

struct ReplyBubble<Content: View>: View {
    let content: Content
    let style: ReplyStyle
    let wide: Bool
    var horizontal = ChatRhythm.horizontal
    var vertical = ChatRhythm.vertical
    /// A table and code wear the rim (`BubbleRim`); words don't.
    var rim = false
    @Environment(\.pageBounds) private var bounds
    @Environment(\.becoming) private var becoming
    var body: some View {
        if style.hasBubble, let becoming {
            content.padding(.horizontal, horizontal).padding(.vertical, vertical)
                .modifier(Became(from: becoming, radius: ChatRhythm.radius, rim: rim))
                .holds()
                .frame(maxWidth: wide || bounds.isEmpty ? nil : bounds.width * 0.70, alignment: .leading)
        } else if style.hasBubble {
            content.padding(.horizontal, horizontal).padding(.vertical, vertical)
                .background(Theme.botBubble, in: RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous))
                .bubbleRim(rim)
                .holds()
                .frame(maxWidth: wide || bounds.isEmpty ? nil : bounds.width * 0.70, alignment: .leading)
        } else {
            content.padding(.vertical, 4)
        }
    }
}

struct BubbleColumn: ViewModifier {
    let outgoing: Bool
    @Environment(\.pageBounds) private var bounds
    @Environment(\.replyStyle) private var style
    func body(content: Content) -> some View {
        if outgoing {
            let gutter = style.hasBubble && !bounds.isEmpty ? max(0, bounds.width * 0.30 - 2 * style.sideMargin) : 64
            HStack(spacing: 0) { Spacer(minLength: gutter); content }
        } else {
            content
        }
    }
}

struct MessageRow: View, Equatable {
    @State private var galleryFiles: Set<Int> = []
    let message: ChatMessage
    let botName: String
    /// Where the row's last bubble stands, and what the conversation knows of its bubbles; none in a coding session.
    var place = BubblePlace()
    var room: ChatRoom?
    let mark: Delivery?
    /// The question a message answers, by call id: its text, for the answer bubble's caption.
    var answered: [String: String] = [:]
    /// What the person said next: the option of a choice they took.
    var replied: String?
    /// A reply file was tapped: fetch it whole and show the share sheet.
    var onOpenReplyFile: ((ChatReplyFile) -> Void)? = nil
    @Environment(\.replyInterface) private var visual
    @Environment(\.replyStyle) private var style
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// The reply cut at its top-level `openui-lang` blocks (nil outside a conversation that draws them).
    private var visualSegments: [MarkdownSegment]? {
        visual == nil || message.markdownOnly ? nil : Markdown.segments(Markdown.cachedBlocks(message.text))
    }

    /// A conversation's `openui-lang` fence inside a quote or a list, drawn in place (nil outside a conversation).
    private var nestedFence: ((MarkdownBlock) -> AnyView?)? {
        guard !message.markdownOnly, let visual else { return nil }
        let id = message.id
        return { b in AnyView(visualSlot(code: String(b.text.characters), block: b, messageID: id, context: visual)) }
    }

    /// An answer that is a table, or code, and nothing else.
    private var standsAlone: [ReplyPiece]? {
        guard visual != nil, message.role == .bot, !message.markdownOnly else { return nil }
        let pieces = Markdown.pieces(Markdown.cachedBlocks(message.withWholeTable.text))
        guard pieces.count == 1, case .words(let blocks) = pieces[0], blocks.first?.row != nil || Markdown.codeAlone(blocks) != nil else { return nil }
        return pieces
    }

    /// The person's own words; their answers to several questions stand one after the other, each under its question.
    @ViewBuilder
    private func userWords(_ words: String) -> some View {
        if let answers = message.answers, answers.count > 1 {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(answers.indices, id: \.self) { i in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: answers[i].question).font(.footnote).opacity(0.72)
                        Text(verbatim: answers[i].answer)
                    }
                }
            }
        } else if style.hasBubble {
            // The web addresses in them open, in the words' own colour.
            KnownSite.text(Linked.attributed(words), own: true).tint(visual?.accent.map { CardPalette.bubbleInk($0) } ?? Theme.userBubbleText)
        } else { Text(words) }
    }

    /// A reply as one bubble (no top-level interface in it).
    private var botReply: some View {
        // The bars of a table that is only begun are no words.
        let text = style.hasBubble && message.role == .bot && !message.markdownOnly ? message.withWholeTable.text : message.text
        return VStack(alignment: .leading, spacing: 4) {
            if !text.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    // An agent's report names the agent and how it ended ("Codex finished") above its words.
                    if let title = message.title { Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle).accessibilityHidden(true) }
                    MarkdownText(text, speaker: message.title ?? botName, renderFence: nestedFence).hugging(style.hasBubble).tint(Theme.link)
                }
                .replyBubble(style: style, wide: ChatRhythm.wide(Markdown.cachedBlocks(text)))
            }
            if let f = message.file { FileCard(file: f) }
            if !message.files.isEmpty { ReplyFilesRow(message: message, onOpen: onOpenReplyFile) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// A bot's reply of several bubbles, or with components, cut into its pieces (`Markdown.pieces`); nil for any other message.
    private var pieces: [ReplyPiece]? {
        guard visual != nil, message.role == .bot, !message.markdownOnly, case let message = message.withWholeTable else { return nil }
        let pieces = Markdown.pieces(Markdown.cachedBlocks(message.text))
        return pieces.count > 1 || message.coming || message.cameAt != nil || pieces.contains { if case .words = $0 { return false }; return true } ? pieces : nil
    }

    /// The words in their bubbles and each component between them, on the conversation's own ground from the bubbles' left edge.
    /// One message still: one speaker's small gap between the pieces, and VoiceOver reads them in order.
    private func piecedReply(_ pieces: [ReplyPiece], _ context: ReplyInterfaceContext) -> some View {
        let firstWords = pieces.firstIndex { if case .words = $0 { return true }; return false }
        let claimed = Set(pieces.flatMap { piece -> [Int] in if case .part(.photos(let items)) = piece { return items.compactMap(\.file) }; return [] })
        var rest = message
        rest.files.removeAll { $0.picture && $0.preview != nil && (claimed.contains($0.n) || galleryFiles.contains($0.n)) }
        let filesStand = message.file != nil || !rest.files.isEmpty
        return VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
            ForEach(pieces.indices, id: \.self) { i in
                ComingPiece(comes: comes && i >= message.stood, became: i == message.stood ? message.became : nil, isBubble: Self.isBubble(pieces[i]),
                            place: stands(i, of: pieces.count + (filesStand ? 1 : 0)), key: ChatRoom.piece(message.rowID, i), room: room) {
                    Group {
                    switch pieces[i] {
                    case .words(let blocks): words(Markdown.segments(blocks), context, first: i == firstWords)
                    case .part(let part): BasicReplyView(part: part, context: context, message: message.rowID, files: message.files, openFile: onOpenReplyFile).holds()
                    }
                    }
                    .environment(\.heldPiece, HeldPiece(key: ChatRoom.piece(message.rowID, i), words: pieces[i].said))
                }
            }
            if filesStand {
                VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
                    if let f = message.file { FileCard(file: f) }
                    if !rest.files.isEmpty { ReplyFilesRow(message: rest, onOpen: onOpenReplyFile) }
                }
                .modifier(Arrives(comes))
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room?.measured(ChatRoom.piece(message.rowID, pieces.count), $0) }
                .modifier(MakesRoom(place: place, room: room))
            }
        }
        .onPreferenceChange(CodeGalleryFiles.self) { galleryFiles = $0 }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Words stand in a bubble, and so do the options of a choice.
    private static func isBubble(_ piece: ReplyPiece) -> Bool {
        switch piece { case .words, .part(.choices): true; default: false }
    }

    /// It came while the person is here: what is new of it moves in.
    private var comes: Bool { room?.awake == true && !reduceMotion && MessageMotion.comes(message.cameAt) }
    /// Where this row's bubble `i` of `count` stands.
    private func stands(_ i: Int, of count: Int) -> BubblePlace {
        guard var below = place.below else { return place }
        var p = place
        for n in (i + 1)..<max(i + 1, count) { below += (room?.heights[ChatRoom.piece(message.rowID, n)] ?? 0) + ChatRhythm.sameSpeaker }
        p.after += count - 1 - i
        p.below = below
        return p
    }
    /// A row of a bot's conversation is drawn anew only when something of it changed, however long the conversation is.
    nonisolated static func == (a: MessageRow, b: MessageRow) -> Bool {
        a.room != nil && a.room === b.room && a.place == b.place && a.message == b.message && a.botName == b.botName && a.mark == b.mark && a.answered == b.answered && a.replied == b.replied
    }

    /// How many bubbles and components a message stands as.
    static func bubbles(of m: ChatMessage) -> Int {
        guard m.role == .bot, !m.markdownOnly, !m.text.isEmpty else { return 1 }
        return max(1, Markdown.pieces(Markdown.cachedBlocks(m.withWholeTable.text)).count) + (m.file != nil || !m.files.isEmpty ? 1 : 0)
    }

    /// One bubble of a pieced reply: its words, or words around an interactive block.
    @ViewBuilder
    private func words(_ segments: [MarkdownSegment], _ context: ReplyInterfaceContext, first: Bool) -> some View {
        if segments.count == 1, case .prose(let blocks) = segments[0], let table = BotTableWords(blocks) {
            TableBubble(words: table)
        } else if segments.count == 1, case .prose(let blocks) = segments[0], let code = Markdown.codeAlone(blocks) {
            CodeBubble(code: String(code.text.characters), language: code.language)
        } else if segments.count == 1, case .prose(let blocks) = segments[0] {
            VStack(alignment: .leading, spacing: 4) {
                if first, let title = message.title { Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle).accessibilityHidden(true) }
                MarkdownText(blocks: blocks, speaker: first ? (message.title ?? botName) : nil, readAsOne: true, renderFence: nestedFence)
                    .hugging(style.hasBubble).tint(Theme.link)
            }
            .replyBubble(style: style, wide: ChatRhythm.wide(blocks))
        } else {
            surface(segments, context, first: first)
        }
    }

    /// One message surface for prose and controls. Attachments stay outside it.
    /// VoiceOver still reaches each control separately in reading order.
    private func drawnReply(_ segments: [MarkdownSegment], _ context: ReplyInterfaceContext) -> some View {
        var remaining = message
        remaining.files.removeAll { $0.picture && $0.preview != nil && galleryFiles.contains($0.n) }
        return VStack(alignment: .leading, spacing: 8) {
            surface(segments, context, first: true)
                .onPreferenceChange(CodeGalleryFiles.self) { galleryFiles = $0 }
            if let f = message.file { FileCard(file: f) }
            if !remaining.files.isEmpty { ReplyFilesRow(message: remaining, onOpen: onOpenReplyFile) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func surface(_ segments: [MarkdownSegment], _ context: ReplyInterfaceContext, first: Bool) -> some View {
        let firstProse = segments.firstIndex { if case .prose = $0 { return true }; return false }
        let nested = nestedFence
        // Keep the full-width interactive region, with the same inner text
        // inset as its neighbouring paragraphs.
        let inset = style.hasBubble ? ChatRhythm.horizontal : 0
        return VStack(alignment: .leading, spacing: 12) {
            if first, firstProse == nil, let title = message.title {
                Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle).accessibilityHidden(true).padding(.horizontal, inset)
            }
            ForEach(segments.indices, id: \.self) { i in
                switch segments[i] {
                case .prose(let blocks):
                    VStack(alignment: .leading, spacing: 4) {
                        if first, i == firstProse, let title = message.title {
                            Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle).accessibilityHidden(true)
                        }
                        MarkdownText(blocks: blocks, speaker: first && i == firstProse ? (message.title ?? botName) : nil, readAsOne: true,
                                     renderFence: nested).hugging(style.hasBubble).tint(Theme.link)
                    }
                    .padding(.horizontal, inset)
                case .visual(let code, let block):
                    if block.style == .code(language: "moss-bot") {
                        // A component stands on its own (`piecedReply`): here it is one that can't be drawn, as its words.
                        MarkdownBlockView(block: block).padding(.horizontal, inset)
                    } else {
                        visualSlot(code: code, block: block, messageID: message.id, context: context, inset: inset)
                            .environment(\.codeReplyFiles, message.files)
                            .environment(\.openCodeFile, onOpenReplyFile)
                    }
                }
            }
        }
        .replyBubble(style: style, wide: true, horizontal: 0)
    }

    var body: some View {
        if let room, !(message.role == .bot && visual != nil && pieces != nil) {
            // One bubble, or a row that is none: it moves as a whole.
            row.modifier(Leaves(comes && message.sent, room: room))
                .modifier(Arrives(comes && !message.sent, anchor: message.role == .user ? .bottomTrailing : .bottomLeading))
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room.measured(ChatRoom.piece(message.rowID, 0), $0) }
                .modifier(MakesRoom(place: place, room: room))
        } else { row }
    }

    @ViewBuilder
    private var row: some View {
        switch message.role {
        case .user:
            let parts = style.hasBubble ? MessageQuote.split(message.text) : (quote: nil, body: message.text)
            VStack(alignment: .trailing, spacing: ChatRhythm.sameSpeaker) {
                // Several questions stand in the bubble, each over its answer: only one is named above it.
                if let id = message.answersQuestion, (message.answers?.count ?? 1) == 1 {
                    // The person's answer to (or skip of) a question asked above: the question small above it.
                    Text(answered[id] ?? message.answersQuestionText ?? "Answer to a question")
                        .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
                if let quote = parts.quote { ReplyLine(words: quote) {}.disabled(true) }
                userWords(parts.body)
                    .padding(.horizontal, style.hasBubble ? ChatRhythm.horizontal : 15)
                    .padding(.vertical, style.hasBubble ? ChatRhythm.vertical : 11)
                    // In a bot's conversation the person's bubble wears the bot's face colour, with white words (the neutral one's flip);
                    // a coding session has no face colour and keeps the neutral bubble.
                    .foregroundStyle(visual?.accent.map { CardPalette.bubbleInk($0) } ?? Theme.userBubbleText)
                    .background(visual?.accent.map { CardPalette.bubble($0) } ?? Theme.userBubble, in: RoundedRectangle(cornerRadius: style.hasBubble ? ChatRhythm.radius : 20, style: .continuous))
                    .holds().environment(\.heldPiece, HeldPiece(key: message.rowID, words: parts.body, outgoing: true, theirs: message.reaction))
                if let mark {
                    DeliveryMarkView(mark: mark)
                        .padding(.trailing, mark == .taken ? ChatRhythm.horizontal : 0)
                }
            }

            .accessibilityElement(children: .combine)
            .accessibilityLabel((parts.quote.map { "Replying to \($0). " } ?? "") + (message.answersQuestion == nil ? "You: \(parts.body)" : "Your answer: \(parts.body)") + (mark.map { ". \($0.label)" } ?? ""))
        case .bot, .agent:
            if let visual, let pieces = pieces ?? standsAlone {
                piecedReply(pieces, visual)
            } else if let visual, let segments = visualSegments, segments.contains(where: { if case .visual = $0 { return true }; return false }) {
                drawnReply(segments, visual).environment(\.heldPiece, HeldPiece(key: message.rowID, words: message.text))
            } else {
                botReply.environment(\.heldPiece, HeldPiece(key: message.rowID, words: message.text))
            }
        case .note:
            if message.error { ErrorCard(words: message.text) } else if let warning = message.warning { ErrorCard(words: message.text, orange: !warning.isRed) } else if let approval = message.approval, let said = approval.sentence(who: botName) {
                // A command that waited for the person: their own words for how it stands, and the command below in code.
                VStack(spacing: 2) {
                    Text(said).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    if let line = approval.commandLine {
                        Text(verbatim: line).font(.system(.caption, design: .monospaced)).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 2)
                    }
                }
                .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
                .frame(maxWidth: .infinity, alignment: .center)
                .background(Theme.botBubble, in: RoundedRectangle(cornerRadius: ChatRhythm.radius, style: .continuous))
                .accessibilityElement(children: .combine)
            } else {
                Text(message.text).font(.footnote).foregroundStyle(Theme.subtle)
                    .frame(maxWidth: .infinity, alignment: .center)
            }
        case .question:
            if let q = message.question { AskedQuestionRow(question: q, asker: botName) }
        case .thinking:
            if let t = message.thinking { ThinkingRow(block: t, turnRunning: visual?.running ?? false) }
        }
    }
}

/// Links in a message are coloured, not underlined. Only the web and mail open (`Markdown.isOpenable`).
enum Linked {
    static func attributed(_ text: String) -> AttributedString { linkified(AttributedString(text)) }

    /// Web addresses and the like in the words are linked, except where a link is already or the words are code.
    static func linkified(_ text: AttributedString) -> AttributedString {
        var a = text
        let plain = String(a.characters)
        guard let d = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return a }
        for m in d.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)) {
            guard let url = m.url, let r = Range(m.range, in: plain), let lo = AttributedString.Index(r.lowerBound, within: a), let hi = AttributedString.Index(r.upperBound, within: a) else { continue }
            let taken = a[lo..<hi].runs.contains { $0.link != nil || ($0.inlinePresentationIntent?.contains(.code) ?? false) }
            // Only the web and mail open: anything else the detector finds (a `file:`, an app's own scheme) stays words.
            if taken || !Markdown.isOpenable(url) { continue }
            a[lo..<hi].link = url
            a[lo..<hi].underlineStyle = .single
        }
        return a
    }
}

/// A file's kind on its tinted square.
struct FileSign: View {
    let name: String
    var quiet = false
    var side: CGFloat = 40
    var sign: CGFloat = 22
    var radius: CGFloat = 13
    static func kind(_ name: String) -> String {
        let end = (name as NSString).pathExtension
        return AttachmentSymbol.forName(name) == .image ? "Image" : end.isEmpty ? "File" : end.uppercased()
    }
    /// The name without its type, for where the type stands under it.
    static func short(_ name: String) -> String { let s = (name as NSString).deletingPathExtension; return s.isEmpty ? name : s }
    var body: some View {
        MossGlyph(AttachmentSymbol.forName(name), size: sign).foregroundStyle(quiet ? Theme.subtle : Theme.fileInk)
            .frame(width: side, height: side)
            .background(quiet ? Theme.softButton : Theme.fileGround, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// The colours of a failed turn's card and of a warning's, in the chat and behind the bell.
struct CardTint {
    let ink: Color, rim: Color, ground: Color
    init(red: Bool) { (ink, rim, ground) = red ? (Theme.errorInk, Theme.errorRim, Theme.errorGround) : (Theme.warningInk, Theme.warningRim, Theme.warningGround) }
    init(_ warning: ChatMessage.Warning) { self.init(red: warning.isRed) }
}

/// A turn that failed: the bubble's shape in a thin red with a red rim, its words at the size of a message. As wide as the conversation on an
/// iPhone; on an iPad as wide as a session's card. In orange a warning: nothing is lost, it waits or goes on another way.
struct ErrorCard: View {
    let words: String
    var orange = false
    private var wide: CGFloat { UIDevice.current.userInterfaceIdiom == .phone ? .infinity : 340 }
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            MossGlyph(.alert, size: 20).alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 6 }.accessibilityHidden(true)
            Text(verbatim: words).font(.body).frame(maxWidth: .infinity, alignment: .leading)
        }
        .foregroundStyle(CardTint(red: !orange).ink)
        .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
        .frame(maxWidth: wide)
        .background(CardTint(red: !orange).ground, in: BubbleRim.shape)
        .overlay { BubbleRim.shape.strokeBorder(CardTint(red: !orange).rim, lineWidth: BubbleRim.width).allowsHitTesting(false).accessibilityHidden(true) }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(orange ? "Warning" : "Error"): \(words)")
        .accessibilityIdentifier("turn-error")
    }
}

/// A file in the conversation, as the desktop draws it: its kind's sign on a tinted square, its name, and under it its type, or why it can't
/// be had here.
struct FileBlock: View {
    let name: String
    /// It is bigger than what is sent to a phone: it stands grey, and a press does nothing.
    var tooLarge = false
    private var line: String {
        if tooLarge { return "Too large for this device" }
        return FileSign.kind(name)
    }
    private var said: String { tooLarge ? name : FileSign.short(name) }
    var body: some View {
        HStack(spacing: 12) {
            FileSign(name: name, quiet: tooLarge)
            VStack(alignment: .leading, spacing: 1) {
                Text(said).font(.body.weight(.semibold)).foregroundStyle(tooLarge ? Theme.subtle : .primary).fadesWhenLong(wrapLines: 1)
                Text(line).font(.footnote).foregroundStyle(Theme.subtle)
            }
        }
        .padding(.leading, 13).padding(.trailing, ChatRhythm.horizontal + 2).padding(.vertical, 12)
        .frame(minWidth: 220, alignment: .leading)
        .background(Theme.cardGround, in: BubbleRim.shape)
        .bubbleRim()
        .contentShape(BubbleRim.shape)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("File: \(said), \(line)")
    }
}

/// A file a message carries.
struct FileCard: View {
    let file: ChatFile
    var body: some View { FileBlock(name: file.name) }
}

/// The files a reply showed, under its words: a picture from its preview inline, any other file as a card. A tap fetches the full file
/// (`onOpen`); a `too_large` entry can't be fetched to a phone, so its card says so and does nothing.
struct ReplyFilesRow: View {
    let message: ChatMessage
    var onOpen: ((ChatReplyFile) -> Void)? = nil
    private func image(_ f: ChatReplyFile) -> UIImage? {
        ZoomedFile.kind(f) == nil ? nil : f.still
    }
    var body: some View {
        VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
            if let caption = message.replyCaption {
                Text(caption).font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(message.files, id: \.n) { f in
                let tooLarge = f.state == "too_large"
                if let img = image(f) {
                    Button { onOpen?(f) } label: {
                        Image(uiImage: img).resizable().scaledToFit().frame(maxWidth: 280).clipShape(BubbleRim.shape).bubbleRim()
                            .overlay { if ZoomedFile.kind(f) == .film { PlaySign() } }
                            .zoomSource(ZoomedFile.place(f.n, in: message.rowID), radius: ChatRhythm.radius)
                    }
                    .disabled(tooLarge)
                    .accessibilityLabel("\(ZoomedFile.kind(f) == .film ? "Film" : "Picture"): \(f.name)\(tooLarge ? ", too large for this device" : "")")
                } else {
                    // Its greys are its own: the system would pale it once more.
                    Button { onOpen?(f) } label: { FileBlock(name: f.name, tooLarge: tooLarge).zoomSource(ZoomedFile.place(f.n, in: message.rowID), radius: ChatRhythm.radius) }
                        .buttonStyle(UndimmedButtonStyle()).disabled(tooLarge)
                        .holds().environment(\.heldPiece, HeldPiece(key: "\(message.rowID)/file\(f.n)", words: f.name))
                }
            }
        }
    }
}

/// A fetched reply file for the share sheet (Save / Share).
struct ShareFile: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}

/// The system's share sheet over a fetched file.
struct ShareSheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

private struct ScrollToKey: EnvironmentKey { static let defaultValue: String? = nil }
extension EnvironmentValues {
    /// For pictures: open a conversation with this message at the top edge, so later bubbles sit under the composer.
    var conversationScrollTo: String? { get { self[ScrollToKey.self] } set { self[ScrollToKey.self] = newValue } }
}

private struct ScrollByKey: EnvironmentKey { static let defaultValue: CGFloat? = nil }
extension EnvironmentValues {
    /// For pictures and tests: after the opening scroll, move the content up by this many points (negative: down).
    var conversationScrollBy: CGFloat? { get { self[ScrollByKey.self] } set { self[ScrollByKey.self] = newValue } }
}

/// For pictures and tests (`-scrollBy`, a Debug launch argument; nil in every real run, which then adds nothing to the scroll view): after the
/// opening scroll, the content moves up by `by` points (negative: down).
private struct ScrollByHook: ViewModifier {
    let by: CGFloat?
    let sight: BlockSight
    @State private var position = ScrollPosition()
    @State private var offsetY: CGFloat = 0
    func body(content: Content) -> some View {
        #if DEBUG
        moved(content).modifier(ReadsBack(sight: sight))
        #else
        moved(content)
        #endif
    }
    @ViewBuilder private func moved(_ content: Content) -> some View {
        if let by, by != 0 {
            content
                .scrollPosition($position)
                .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.y } action: { _, y in offsetY = y }
                .task { try? await Task.sleep(for: .seconds(2.5)); position.scrollTo(y: offsetY + by) }
        } else {
            content
        }
    }
}

/// The soft fade above a conversation's composer, in points.
enum ComposerFade { static let height: CGFloat = 28 }

private struct StartsAtTopKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// For pictures: open a conversation at its first message rather than its last.
    var conversationStartsAtTop: Bool { get { self[StartsAtTopKey.self] } set { self[StartsAtTopKey.self] = newValue } }
}


/// A question where it was asked: the question and its options as asked, and how it ended. The person answers an open one
/// in a coding session in the composer's place, below; a bot's in `BotQuestionView` in this row's own place. This row never takes an answer.
struct AskedQuestionRow: View {
    let question: AskedQuestion
    let asker: String
    /// A long one is kept short in the conversation; a press shows the rest of it.
    @State private var whole = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // The bot's words, in their own box: nothing in them can pass for the status below.
            VStack(alignment: .leading, spacing: 10) {
                // Every question of the call, as asked.
                ForEach(question.parts.indices, id: \.self) { i in
                    let part = question.parts[i]
                    VStack(alignment: .leading, spacing: 4) {
                        if let h = part.header { Text(verbatim: h).font(.caption.weight(.semibold)).foregroundStyle(Theme.subtle) }
                        Text(verbatim: part.text).font(.subheadline).modifier(Folded(open: whole, lines: 6))
                        if !part.options.isEmpty {
                            Text(verbatim: part.options.joined(separator: " · ")).font(.footnote).foregroundStyle(Theme.subtle).modifier(Folded(open: whole, lines: 3))
                        }
                    }
                }
            }
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.botBubble.opacity(0.6))
            // The phone's own footer, apart from the bot's box: how the question ended.
            Divider()
            Group {
                if let s = question.state.status {
                    VStack(alignment: .leading, spacing: 2) {
                        Label(s.title, moss: s.symbol).font(.footnote.weight(.semibold))
                        // The plugin's id, small and as plain text.
                        if let d = s.detail { Text(verbatim: d).font(.caption2).lineLimit(1).truncationMode(.middle) }
                    }
                } else { Label("Waiting for your answer below", moss: .question).font(.footnote) }
            }
            .foregroundStyle(Theme.subtle)
            .padding(.horizontal, ChatRhythm.horizontal).padding(.vertical, ChatRhythm.vertical)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(uiColor: .secondarySystemGroupedBackground))
            .accessibilityIdentifier("questionStatus")
        }
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
        .contentShape(.rect).onTapGesture { whole.toggle() }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(asker) asked: \(question.parts.map(\.text).joined(separator: " ")). \(question.state.status.map { s in s.detail.map { "\(s.title): \($0)" } ?? s.title } ?? "Waiting for your answer")")
    }
}


/// The bubble’s accessibility label reads the same status, once. Only a fault uses the danger colour.
struct DeliveryMarkView: View {
    @Environment(\.colorScheme) private var scheme
    let mark: Delivery
    var body: some View {
        Group {
            // Only a fault is in danger tone; "Queued" and "Not run" (the person's own Stop) are muted throughout.
            if mark.danger, let word = mark.word {
                // Text concatenation keeps one line that wraps as one; the danger tone is on the words only.
                Text(word).foregroundColor(Color(uiColor: .systemRed)) + Text(mark.detail.map { ": \($0)" } ?? "").foregroundColor(Theme.subtle)
            } else {
                Text(mark.label).foregroundStyle(mark == .taken && scheme == .dark ? Color(uiColor: .systemGray) : Theme.subtle)
            }
        }
        .font(mark == .taken ? .caption.weight(.medium) : .caption2)
        .multilineTextAlignment(.trailing)
        .accessibilityHidden(true)
    }
}
