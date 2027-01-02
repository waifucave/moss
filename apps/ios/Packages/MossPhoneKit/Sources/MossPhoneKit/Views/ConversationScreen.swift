import QuickLook
import SwiftUI

/// A conversation: messages, the turn's one status line, the cards that wait in it, and the composer. It serves a bot's
/// conversation and a coding session alike.
public struct ConversationScreen: View {
    @Bindable var model: ConversationModel
    @Bindable var cards: CardsModel
    @FocusState private var composing: Bool
    @Environment(\.nowMs) private var nowOverride
    @Environment(\.conversationStartsAtTop) private var startsAtTop
    @Environment(\.conversationScrollTo) private var askedTarget
    private var scrollTarget: String? { model.pinnedTarget ?? askedTarget ?? model.startsAtMessage }
    @Environment(\.conversationScrollBy) private var scrollBy
    @Environment(\.botControls) private var botControls
    @Environment(\.drawerDocked) private var docked
    @Environment(\.sessionControls) private var sessionControls
    @Environment(\.linkedEnvironment) private var linkedEnvironment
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
    @State private var openFile: URL?
    @State private var linked: LinkedConversation?
    /// The picture or film that is open over the conversation.
    @State private var zoom = FileZoom()
    /// Whether the conversation was at its end before the area below it last changed size (see `.onScrollGeometryChange`).
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var atEnd = true
    /// The message under the eye stays there while earlier ones go in above it.
    @State private var keptPlace = KeptPlace()
    @State private var endVisible = false
    /// The bubble of the running turn is in sight.
    @State private var statusVisible = false
    private var movement: Animation? { reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.2) }
    /// How the end is followed: in a bot's conversation it is there at once, and the bubbles make room by themselves (`MessageMotion`).
    private var following: Animation? { topBot == nil ? movement : nil }
    @State private var room = ChatRoom()
    /// Where the bar over the conversation ends, on the screen.
    @State private var head: CGFloat = 0
    @State private var headerHeight: CGFloat = 0
    /// How high the bar over the conversation is by itself, wherever it stands.
    @State private var headNeeds: CGFloat = 0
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
    /// The place asked for (`scrollTarget`) was gone to: until then what passes by isn't read.
    @State private var atTarget = false
    /// The permission card under a finger stays in the message box.
    @State private var hold = CardHold()
    /// The bot's or the session's screen is open over the conversation.
    @State private var showsScreen = false
    private var followsEnd: Bool {
        atEnd && (leftInitialPosition || (!startsAtTop && scrollTarget == nil))
    }

    public init(model: ConversationModel, cards: CardsModel) { self.model = model; self.cards = cards }

    /// The bot, in a bot's conversation: it has its own top (its face and name), and the system bar is hidden there.
    @State private var figure: BotFigureModel?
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
        guard model.computer.uses else { return nil }
        return ScreenInBubble(name: speaker, face: topBot?.face, computer: model.computer) {
            if topBot != nil, docked, let show = botControls?.showScreen { show(model.computer.now) } else { showsScreen = true }
        }
    }
    /// The bubble stands on while there is a screen in it, or somebody has control: what is said meanwhile comes in over it, and it doesn't become that.
    private var screenStays: Bool { model.computer.uses && (model.computer.shape != nil || model.computer.held) }
    /// Where each bubble of a bot's conversation in sight stands, from the end up (`MakesRoom`): a row's own last bubble, and what
    /// stands over the row.
    private func bubblePlaces(_ blocks: [RowBlocks.Block], seen: String?) -> [String: (end: BubblePlace, top: BubblePlace)] {
        guard topBot != nil else { return [:] }
        // What is drawn, not all there is: an answer picked in a question's card has no bubble, and nothing makes room for it.
        let shown = blocks.flatMap(\.rows), quoted = Set(blocks.flatMap { $0.quotes.keys })
        let now = ProcessInfo.processInfo.systemUptime
        var place = BubblePlace(moves: room.awake && followsEnd && !reduceMotion && !Motion.stillForTests && now >= gliding && now - model.movedAt < 1.2)
        var below: CGFloat = 0, sight = CGFloat.infinity
        var out: [String: (end: BubblePlace, top: BubblePlace)] = [:]
        let next = ChatRhythm.extra(after: shown.last, before: nil, seen: seen)
        if writing || screenStays {
            // It rises from where it stood when the screen comes into it, and goes back down.
            let tall = (screenStays ? room.heights[ChatRoom.thinkingScreen] : nil) ?? room.heights[ChatRoom.thinking]
            out[ChatRoom.thinking] = (BubblePlace(below: tall, moves: place.moves), place)
            place.after = 1
            below = (tall ?? 0) + ChatRhythm.sameSpeaker + (waitsOverBubble ? 0 : next)
        }
        if let q = openAtEnd {
            let seat = questionSeat(q.callId, place, below: below)
            out[ChatRoom.question(q.callId)] = (seat, seat)
            place.after += 1
            below += (room.heights[ChatRoom.question(q.callId)] ?? 0) + ChatRhythm.sameSpeaker + next
        }
        for i in shown.indices.reversed() where below < sight {
            let m = shown[i]
            place.below = below
            let end = m.question.map { questionSeat($0.callId, place, below: below) } ?? place, bubbles = MessageRow.bubbles(of: m)
            for n in 0..<bubbles { below += (room.heights[m.question.map { ChatRoom.question($0.callId) } ?? ChatRoom.piece(m.rowID, n)] ?? 0) + ChatRhythm.sameSpeaker }
            place.after += bubbles
            place.below = below
            // What stood at the top of the screen before the newest message came still goes out of it.
            if i == shown.count - 1 { sight = room.sight + below + 80 }
            out[m.rowID] = (end, place)
            if quoted.contains(m.id) { below += (room.heights[ChatRoom.quote(m.rowID)] ?? 0) + ChatRhythm.sameSpeaker }
            if let day = room.heights["day/" + m.rowID] { below += day + ChatRhythm.sameSpeaker }
            else if i > 0 { below += ChatRhythm.extra(after: shown[i - 1], before: m, seen: seen) }
        }
        return out
    }
    /// A question's card goes by where its top stands: it may lose its button, and then it is its top that moves.
    private func questionSeat(_ call: String, _ at: BubblePlace, below: CGFloat) -> BubblePlace {
        BubblePlace(after: at.after, below: room.heights[ChatRoom.question(call)].map { below + $0 }, moves: at.moves)
    }
    /// A coding session counts what came instead (`newReplies`).
    private var jumpKind: JumpToEnd.Kind { writing ? .thinking : unseenAnswer && model.fresh == nil ? .answer : .arrow }
    /// The answers of a coding session the person hasn't read yet.
    private var newReplies: Int { model.fresh?.shown.count ?? 0 }
    /// What the marks of what is new go by (`SessionFresh`).
    private struct FreshLook: Equatable { var count: Int, first, last: String?, earlier, running, here, atEnd: Bool }
    private var freshLook: FreshLook {
        FreshLook(count: model.messages.count, first: model.messages.first?.id, last: model.messages.last?.id, earlier: model.hasEarlier, running: model.isRunning,
                  here: scene == .active && (scrollTarget == nil || atTarget || leftInitialPosition) && model.loaded && cards.loaded && !composerCovering && watching == nil && linked == nil && openFile == nil && zoom.shown == nil,
                  atEnd: followsEnd)
    }

    private var botMood: BotFaceView.Mood {
        (topBot?.state ?? .idle).mood(
            waiting: model.question != nil || !privateRequests.isEmpty || waitingCards.contains { cards.note(for: $0) == nil },
            working: model.turnLine != nil, activity: botControls?.activity)
    }

    /// A bot's open question, answered in the conversation: it doesn't hold the bot, nor the message box.
    private var chatQuestion: AskQuestion? { model.kind == .bot && !model.gone ? model.question : nil }
    /// An open question whose message isn't among the loaded ones.
    private var openAtEnd: AskQuestion? { chatQuestion.flatMap { q in model.messages.contains { $0.question?.callId == q.callId } ? nil : q } }
    /// Something the bot waits for stands at the end, over its bubble.
    private var waitsOverBubble: Bool { openAtEnd != nil || !privateRequests.isEmpty }
    private func answering(_ q: AskQuestion) -> some View {
        BotQuestionView(question: q, asker: speaker, kept: model.work(on: q), onKeep: { [model] in model.keep($0) }, onResize: { [model] in model.makesRoom() }, onSubmit: { drawn, answers in await model.answerQuestion(answers, to: drawn) },
                             onSkip: { drawn in await model.skipQuestion(drawn) })
            // A new question is a new view: nothing picked for one is ever shown, or sent, for another.
            .id(q.callId)
    }

    private var privateRequests: [PrivatePrompt] {
        guard let topBot else { return [] }
        return cards.privateEntries.prompts.filter { $0.bot == topBot.id }
    }

    /// What the session's agent left as its turn ended; a card that asks, a recording and an open thread come before it.
    private var closing: ClosingCard? {
        guard model.kind != .bot, asking == nil, !hold.speaking, model.openThread == nil, let row = sessionControls?.row, row.id == model.sessionID else { return nil }
        return row.closing
    }

    /// The permission card in the message box: one at a time, the oldest first. One that is over (answered on another device, or out of time)
    /// leaves by itself and the next one comes, but not under a finger.
    private var asking: Card? { hold.card ?? (hold.speaking ? nil : oldest) }
    private var oldest: Card? {
        waitingCards.filter { ![.expired, .answeredElsewhere].contains(cards.note(for: $0)) }.min { $0.issuedAt < $1.issuedAt }
    }

    private var waitingCards: [Card] {
        cards.cards.filter { c in
            switch model.source {
            case .bot(let b): return c.bot == b.id || c.session == b.mainSession
            case .session(let s): return c.session == s.id
            }
        }
    }

    /// The conversation's pictures and films, for who swipes on from one of them: past the first the earlier messages are read, and the page goes along.
    private func photos(from pressed: String, _ proxy: ScrollViewProxy) -> ZoomRow {
        ZoomRow(files: { model.zoomed(from: pressed) }, more: { before in
            guard before, model.openThread == nil else { return }
            let had = model.zoomed(from: pressed).count
            while model.hasEarlier, model.zoomed(from: pressed).count == had {
                let first = model.messages.first?.id
                await reads()
                // The photo goes on at once; the rows follow.
                Task { await comesIn() }
                if model.messages.first?.id == first { return }
            }
        }, bring: { file in
            guard model.openThread == nil, let row = ZoomedFile.row(of: file.id) else { return }
            let holder = PhotoRows.holder(of: row, in: rows.of(model.messages, whole: topBot == nil))
            sight.want(holder?.block)
            await FrameClock.presented()
            proxy.scrollTo(holder?.row ?? row, anchor: .center)
            await FrameClock.presented()
        }, moved: { end in
            // The person went there: nothing pulls them back to the newest message.
            leftInitialPosition = true
            atEnd = end
        })
    }

    /// The rows come and go by themselves (`BlockSight`). VoiceOver goes through every row there is.
    private var oneByOne: Bool { BlockSight.isOn && !voiceOver }
    /// Right before something goes in above what is read: until it is drawn (`stands`) the view keeps its place, and the rows in sight stay.
    private func goesInAbove() {
        sight.keeps(true)
        keptPlace.keep(in: edges.top.scrollView)
    }
    private func stands() async {
        await FrameClock.presented()
        keptPlace.settle()
        sight.keeps(false)
    }
    /// The page before what is shown is read; `here` once it is.
    private func reads(here: () -> Void = {}) async {
        await model.loadEarlier(arriving: { here(); goesInAbove() }) {
            PageTimes.shared.mark("held")
            if oneByOne { sight.comes(rows.of(model.messages, whole: topBot == nil)) }
            PageTimes.shared.mark("cut")
        }
        PageTimes.shared.mark("loaded")
        await stands()
    }
    /// What was read comes in, a block of rows at a time, and up to four of them where the phone was done with the last ones at once.
    private func comesIn() async {
        var many = 1
        while sight.someWait {
            // With the finger on it the view can't be moved by what goes in.
            while edges.top.scrollView?.isTracking == true { await FrameClock.presented() }
            guard sight.someWait else { break }
            goesInAbove()
            let began = ContinuousClock.now
            for _ in 0..<many { sight.brings() }
            await stands()
            // (Two pictures of the display go by in any case.)
            many = ContinuousClock.now - began < .milliseconds(50) ? min(4, many + 1) : 1
        }
    }
    /// The page before what is shown: it comes in above it, and what is read stays where it is.
    private func showEarlier() async {
        #if DEBUG
        PageTimes.shared.asks()
        await reads { PageTimes.shared.arrives(sight) }
        await comesIn()
        PageTimes.shared.stands(of: model.messages.count, sight)
        #else
        await reads()
        await comesIn()
        #endif
    }

    public var body: some View {
        let messages = model.messages
        let lastAnswer = model.kind == .codingSession ? messages.last { $0.role == .agent || $0.role == .bot }?.id : nil
        let seenID = model.seenMessageID
        let blocks = rows.of(messages, whole: topBot == nil), places = bubblePlaces(blocks, seen: seenID), day = Calendar.current.ordinality(of: .day, in: .era, for: Date()) ?? 0
        // The blocks that hold the mark and the last answer: both are near the end.
        let seenIn = seenID.flatMap { id in Set(blocks.reversed().first { $0.rows.contains { $0.id == id } }.map { b in [b.id] + blocks.drop { $0.id != b.id }.dropFirst().prefix(1).map(\.id) } ?? []) } ?? []
        let answerIn = lastAnswer.flatMap { id in blocks.last { $0.rows.contains { $0.id == id } }?.id }
        // How far under the last thing drawn the bot's next stands: its bubble, its question, what it asks for.
        let last = blocks.last?.rows.last, next = topBot == nil ? ChatRhythm.extra(after: messages.last?.role, before: .bot) : ChatRhythm.extra(after: last, before: nil, seen: seenID)
        let portrait = topBot.map { Portrait(look: BotFaceView.look(name: $0.name, face: $0.face), dark: scheme == .dark) }
        #if DEBUG
        let _ = PageTimes.shared.draws()
        let _ = CalmWatch.drew("conversation")
        #endif
        ScrollViewReader { proxy in
          // Drawn once the first page and the waiting cards are both in, so it opens at its real bottom: a card that
          // arrived after the scroll view took its first position would sit below the fold, heading first.
          Group {
            if model.initialLoadFailed && privateRequests.isEmpty {
                DaybreakConnecting(failed: true, retry: { await model.load(); await cards.load() })
            } else if !(model.loaded && cards.loaded) {
                DaybreakConnecting(loading: phoneText("Opening the conversation"), retry: { await model.load(); await cards.load() })
            } else {
            ScrollView {
                // Not lazy, on purpose: a lazy stack re-places itself as it measures rows, and a card's heading counted as
                // seen in a place the person never saw it (the tall-card UI test). A plain stack lays out every loaded
                // row when the conversation opens: the first page is 60 messages and each "Show earlier messages" adds 60
                // more. From then on a bot's rows far from the screen stand as empty space of their own height (`BlockSight`).
                VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
                    if model.hasEarlier {
                        Button {
                            Task { await showEarlier() }
                        } label: {
                            // One small line, and 44 points for the finger: only its own free space above and below takes the press too.
                            Text("Show earlier messages").contentShape(.rect.inset(by: -15))
                        }
                            .font(.footnote).frame(maxWidth: .infinity)
                    }
                    if messages.isEmpty, !model.hasEarlier, model.errorText == nil {
                        Text(emptyText).font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity).padding(.top, 40)
                    }
                    ForEach(blocks) { block in
                        let seen = seenIn.contains(block.id) ? seenID : nil
                        BlockPlace(id: block.id, look: .init(version: block.version, seen: seen, last: block.id == answerIn ? lastAnswer : nil, day: day),
                                   sight: topBot == nil || !oneByOne ? nil : sight, line: oneByOne ? sight : nil, rows:
                        ConversationRows(block: block, model: model, speaker: speaker, room: topBot == nil ? nil : room,
                                         places: topBot == nil ? [:] : inSight(block, places),
                                         seenID: seen,
                                         lastAnswer: lastAnswer, now: nowOverride, day: day,
                                         open: chatQuestion.flatMap { q in block.rows.contains { $0.question?.callId == q.callId } ? q : nil }, answering: { AnyView(answering($0)) }) { f, m in
                            // A picture or a film grows out of its place in the message.
                            if let file = model.zooms(f, in: m) { return zoom.show(file, in: photos(from: file.id, proxy)) }
                            // Beside the conversation where there is a strip for it.
                            if docked, let show = botControls?.showFile { show(f, m); return }
                            Task { if let url = await model.fetchReplyFile(f, in: m) { openFile = url } }
                        }).equatable()
                    }
                    if let topBot {
                        ForEach(privateRequests) { prompt in
                            PrivateEntryCard(prompt: prompt, entries: cards.privateEntries, accent: CardPalette.botAccent(name: topBot.name, face: topBot.face))
                                .padding(.top, prompt.id == privateRequests.first?.id ? next : 0)
                                .transition(.opacity)
                        }
                    }

                    // A question whose message isn't among the loaded ones stands at the end.
                    if let q = openAtEnd {
                        HStack { answering(q); Spacer(minLength: 0) }
                            .modifier(QuestionSeat(call: q.callId, place: places[ChatRoom.question(q.callId)]?.end ?? BubblePlace(), room: room))
                            .padding(.top, privateRequests.isEmpty ? next : 0)
                    }
                    if cards.loaded, let place = AnswerThere.place(of: sessionControls?.row, linked: linkedEnvironment, cards: cards.cards) { AnswerThere(environment: place) }
                    // The last thing in the chat. While the computer is used it stays and closes round the screen: what is said meanwhile comes in over it.
                    if writing || screenStays {
                        let screen = screenInBubble, stays = screenStays
                        HStack {
                            if topBot != nil {
                                ThinkingBubble(step: model.stepLine ?? (stays ? nil : phoneText("Thinking")), room: room, screen: screen)
                                    .modifier(Arrives(room.awake && !reduceMotion && !Motion.stillForTests))
                                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room.measured(stays ? ChatRoom.thinkingScreen : ChatRoom.thinking, $0) }
                                    .modifier(MakesRoom(place: places[ChatRoom.thinking]?.end ?? BubblePlace(), room: room))
                                    // With a screen in it, it doesn't become the next message.
                                    .onChange(of: stays, initial: true) { room.thinks = !stays }.onDisappear { room.thinks = false }
                                    // The words are the one element there is: they are read with the bot's name.
                                    .modifier(ReadsAsTurn(line: screen == nil ? "\(speaker): \(model.stepLine ?? phoneText("Thinking"))" : model.stepLine ?? phoneText("Using the computer"), screen: screen, id: "bot-turn-dots", words: true))
                            } else {
                                let retry = waitingCards.isEmpty && !model.reconnecting ? model.retry : nil
                                TurnBubble(tool: waitingCards.isEmpty && !model.reconnecting && retry == nil ? model.activeTool : nil, retry: retry, since: model.turnBegan, screen: screen)
                                    .modifier(ReadsAsTurn(line: retry?.line ?? model.turnLine ?? phoneText("{0} is {1}", speaker, botMood.rawValue), screen: screen, id: "session-turn-dots"))
                            }
                            Spacer(minLength: 0)
                        }
                        .transition(.identity)
                        .padding(.top, waitsOverBubble ? 0 : next)
                        // (Nearly as high as the page it may be: its foot is out of sight while its head is read.)
                        .onScrollVisibilityChange(threshold: 0.01) { statusVisible = $0 }.onDisappear { statusVisible = false }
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
                .modifier(CodeSend(last: topBot == nil ? messages.last { $0.role == .user }?.id : nil,
                                   enabled: topBot == nil && followsEnd && !userScrolling && !reduceMotion && !Motion.stillForTests && waitingCards.isEmpty,
                                   room: room))
                .environment(\.replyInterface, replyInterface)
                .environment(\.keptFiles, model.keptFiles)
                .environment(\.gifFetch, { file, message in await model.fetchReplyFile(file, in: message) })
                .environment(\.connectorPages, model.pages)
                .environment(\.askForPage) { from in Task { await model.sendPress(from.isEmpty ? "Show me that page again." : "Show me the page from \(from) again.") } }
                .environment(\.threadHead, head - (topBot == nil || model.reconnecting ? 0 : BotTopBar.foot))
                .onChange(of: replyTurnNow, initial: true) { _, now in replyTurn.now = now }
                // MOSS Code answers run the reading width with no bubble (as on the desktop); MOSS's bots keep their bubbles.
                .environment(\.replyStyle, ReplyStyle.of(model.kind))
                .background { TranscriptPan(edge: edges).allowsHitTesting(false) }
                .cardContent()
            }
            .accessibilityIdentifier("conversation-transcript")
            .overlay {
                if let page = model.pages.expanded {
                    ExpandedPage(model: page)
                        .onChange(of: waitingCards.map(\.id)) { if !waitingCards.isEmpty { page.expand(false) } }
                }
            }
            .safeAreaBar(edge: .top, spacing: 0) {
                // iOS hosts the safe-area bar separately. Removing its controls also removes their accessibility
                // elements. Keep their exact space so the chat stays put for the return animation.
                if model.openThread != nil {
                    Color.clear.frame(height: headerHeight).accessibilityHidden(true).allowsHitTesting(false)
                } else {
                    VStack(spacing: 0) {
                        ChatHeader(bar: BotTopBar(bot: topBot,
                            portrait: headerPose?.0 == portrait ? headerPose?.1 : nil, session: sessionControls,
                            waiting: model.question != nil || !privateRequests.isEmpty || waitingCards.contains { cards.note(for: $0) == nil },
                            working: model.turnLine != nil, edge: edges, mood: botMood, figure: figure, messageBox: { [room] in room.field.minY },
                            onBrowser: model.browserTab != nil ? { watching = model.watchModel() } : nil,
                            siteIcon: model.browserTab?.icon,
                            branchOff: model.branches == nil ? nil : { model.branching = .init(seq: nil) }, asksBeside: model.asksBeside), reconnecting: model.reconnecting)
                        if let controls = sessionControls, let project = controls.row.codingProject {
                            ProjectMembers(project: project, controls: controls, cards: cards)
                        }
                    }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headNeeds.grows(to: $0) }
                    .modifier(UnderTheClock())
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { head = $0.maxY; headerHeight = $0.height }
                    .background {
                        if sessionControls?.row.codingProject != nil {
                            Color(uiColor: .systemBackground).ignoresSafeArea(edges: .top)
                        } else if sessionControls != nil {
                            SessionTitleGround()
                        }
                    }
                }
            }
            .scrollEdgeEffectStyle(.soft, for: .top)
            }
          }
            .modifier(ScrollByHook(by: scrollBy, sight: sight, figure: figure, showEarlier: showEarlier))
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
            .onScrollPhaseChange { before, phase, context in
                let settled = phase == .idle && (before == .tracking || before == .interacting || before == .decelerating)
                userScrolling = phase == .tracking || phase == .interacting || phase == .decelerating
                if phase == .interacting { leftInitialPosition = true }
                // Settled, or under the finger: read where the conversation really is. Not while a scroll of our own runs. (Settled a little before its
                // end it is at its end, though the last row said it was out of sight: the way there stayed on the page.)
                if userScrolling || settled {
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
                sight.want(rows.of(model.messages, whole: topBot == nil).first { $0.rows.contains { $0.rowID == row } }?.id)
                await FrameClock.presented()
                proxy.scrollTo(row, anchor: .top)
                await FrameClock.presented()
                if !Task.isCancelled {
                    proxy.scrollTo(row, anchor: .top)
                    if let q = sessionControls?.row.inputQuestion, let session = sessionControls?.row.id, target == "\(session)#\(q.seq)" {
                        await FrameClock.presented()
                        if !Task.isCancelled { proxy.scrollTo(q, anchor: .center) }
                    }
                }
                // The rows that were in view before it say that they went.
                for _ in 0..<3 { await FrameClock.presented() }
                atTarget = true
                if model.pinnedTarget == target { model.pinnedTarget = nil }
            }
            // Count a queued message now, never again when it enters the transcript.
            // Code jumps straight back from an earlier row. Only the new row moves.
            .onChange(of: model.sentRevision) { _, _ in
                if topBot == nil {
                    guard !followsEnd else { return }
                    var jump = Transaction(animation: nil)
                    jump.disablesAnimations = true
                    withTransaction(jump) {
                        leftInitialPosition = true
                        atEnd = true
                        unseenAnswer = false
                        proxy.scrollTo("end", anchor: .bottom)
                    }
                    return
                }
                if followsEnd { withAnimation(following) { proxy.scrollTo("end", anchor: .bottom) }; return }
                gliding = ProcessInfo.processInfo.systemUptime + 0.6
                leftInitialPosition = true
                atEnd = true
                unseenAnswer = false
                withAnimation(movement) { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: oldest, initial: true) { _, card in hold.asking = card }
            .onDisappear { hold.drop() }
            .onChange(of: model.messages.last?.id) { old, _ in
                guard let last = model.messages.last, old != nil || model.loaded && !startsAtTop && scrollTarget == nil else { return }
                if followsEnd {
                    // On its way there already for the message just sent.
                    if last.role == .user, ProcessInfo.processInfo.systemUptime < gliding { return }
                    withAnimation(last.role == .user ? nil : following) { proxy.scrollTo("end", anchor: .bottom) }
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
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in
                // The room for the tabs comes back under the message box once the scroll view has settled: whoever was at the end is still there.
                Task {
                    for _ in 0..<2 {
                        await FrameClock.presented()
                        if followsEnd, !userScrolling { proxy.scrollTo("end", anchor: .bottom) }
                    }
                }
            }
            // The iPad turned, or its window made wider or narrower: whoever was at the end is still there. The system's own anchor misses the turn from
            // a height that held the whole conversation to one that doesn't.
            .onScrollGeometryChange(for: CGFloat.self) { $0.containerSize.width } action: { old, new in
                guard old > 0, new > 0, followsEnd, !userScrolling else { return }
                Task {
                    for _ in 0..<2 {
                        await FrameClock.presented()
                        if followsEnd, !userScrolling { proxy.scrollTo("end", anchor: .bottom) }
                    }
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: PhotoKeys.resized)) { _ in
                guard followsEnd, !userScrolling else { return }
                withAnimation(movement) { proxy.scrollTo("end", anchor: .bottom) }
                Task { try? await Task.sleep(for: .milliseconds(360)); if followsEnd, !userScrolling { withAnimation(movement) { proxy.scrollTo("end", anchor: .bottom) } } }
            }
            .onChange(of: privateRequests) { old, new in
                if followsEnd, new.count > old.count { proxy.scrollTo("end", anchor: .bottom) }
            }
            // A bot's question that comes in at the end stands over the message box.
            .onChange(of: chatQuestion?.callId) { _, asked in
                if asked != nil, followsEnd { withAnimation(following) { proxy.scrollTo("end", anchor: .bottom) } }
            }
            .modifier(FollowsComputer(computer: model.computer) {
                if followsEnd { withAnimation(following) { proxy.scrollTo("end", anchor: .bottom) } }
            })
            .modifier(LooksAtComputer(computer: model.computer, seen: endVisible || statusVisible))
            .onChange(of: busy) { _, _ in
                if followsEnd {
                    withAnimation(following) { proxy.scrollTo("end", anchor: .bottom) }
                }
            }
            // Under an open thread the chat can't be touched, so it isn't read out either. (Not `accessibilityHidden(false)` without one: that
            // would show VoiceOver what a part of the page hides by itself, the ground behind a session's title.)
            .allowsHitTesting(model.openThread == nil)
            .accessibilityHidden(true, isEnabled: model.openThread != nil)
            .overlay {
                if model.openThread != nil {
                    let thread = model.thread
                    ThreadOver(messages: thread.messages, given: thread.given, speaker: speaker, context: replyInterface, now: nowOverride, model: model,
                               step: writing && thread.messages.last?.role == .user ? model.stepLine ?? phoneText("Thinking") : nil)
                        .id(model.openThread).transition(.identity)
                }
            }
            // Inset the resting position while keeping the full scroll surface behind the glass.
            .safeAreaBar(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    if !atEnd, !endVisible, model.loaded, cards.loaded, model.openThread == nil {
                        JumpToEnd(kind: jumpKind, session: topBot == nil, replies: newReplies) {
                            leftInitialPosition = true
                            if newReplies > 0, let shown = model.fresh?.shown, let next = shown.next {
                                // To the first new thing, with the line over it when it stands there: from there on they read down.
                                withAnimation(movement) { proxy.scrollTo(shown.line == next ? NewLine.id : next, anchor: .top) }
                                return
                            }
                            atEnd = true; unseenAnswer = false
                            withAnimation(movement) { proxy.scrollTo("end", anchor: .bottom) }
                        }
                        .padding(.bottom, 8)
                        .transition(.opacity.combined(with: .scale(scale: 0.9)))
                    }
                    PhoneBar {
                        VStack(spacing: 6) {
                            if let e = model.errorText {
                                let stack = typeSize.isAccessibilitySize
                                let layout = stack ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
                                layout {
                                    HStack(spacing: 8) {
                                        MossGlyph(.alert, size: 19).accessibilityHidden(true).foregroundStyle(Theme.subtle)
                                        Text(phoneText(e)).font(.footnote).foregroundStyle(Theme.subtle)
                                            .fixedSize(horizontal: false, vertical: true)
                                        Spacer(minLength: 0)
                                    }
                                    if model.failedSend != nil {
                                        // The button's own ink, not the line's grey: it is the thing to press.
                                        Button("Retry") { Task { await model.retry() } }
                                            .font(.footnote.weight(.semibold)).buttonStyle(.bordered).controlSize(.small).tint(Theme.accent).foregroundStyle(.primary)
                                            .fixedSize(horizontal: false, vertical: true).frame(minHeight: 44)
                                    }
                                }
                                .padding(.horizontal, 20)
                            }
                            if model.gone {
                                // Deleted on the computer: nothing to send to.
                                EmptyView()
                            } else if model.kind != .bot, asking == nil, !hold.speaking, let q = model.question {
                                KeptDraftLine(model: model)
                                // An agent's question can be skipped where its environment takes a skip.
                                Group {
                                    if let plan = q.questions.first?.plan {
                                        PlanComposerView(question: q, plan: plan, then: PermissionLevel.then(level: model.level),
                                                         words: model.work(on: q)?.draft.other[0] ?? "", onWords: { [model] in model.keep(words: $0, on: q) },
                                                         onThen: { await model.setPlanThen($0, confirmed: $1) },
                                                         onAnswer: { drawn, answers in await model.answerQuestion(answers, to: drawn) })
                                    } else {
                                        CodeQuestionView(question: q, kept: model.work(on: q), onKeep: { [model] in model.keep($0) }, onSubmit: { drawn, answers in await model.answerQuestion(answers, to: drawn) },
                                                         onSkip: model.canSkipQuestion ? { drawn in await model.skipQuestion(drawn) } : nil)
                                    }
                                }
                                    // A new question is a new view: nothing picked for one is ever shown, or sent, for another.
                                    .id(q.callId)
                            } else {
                                if let card = closing {
                                    // The next card is a new view: it stands again after one that was put away.
                                    ClosingCardView(card: card, model: model).id(card.id)
                                }
                                ComposerView(model: model, placeholder: model.openThread != nil ? phoneText("Reply") : topBot.map { phoneText("Message {0}", $0.name) } ?? phoneText(model.placeholder),
                                             accent: topBot.flatMap { CardPalette.botAccent(name: $0.name, face: $0.face) }, asking: asking, cards: cards, onCardTouch: { [hold] in hold.touched($0) }, onSpeaking: { [hold] in hold.speaking = $0 })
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
                .environment(\.transcriptEdges, edges).environment(\.chatHead, headNeeds)
            }
            .scrollEdgeEffectStyle(.soft, for: .bottom)
          // ChatHeader and PhoneBar measure the window insets. Keep keyboard avoidance active.
          // The photos stand in the keyboard's place: what of it is still there, or coming, lies over them. In one go: on its own, each
          // kind left the other's room at the foot while the keys came.
          .ignoresSafeArea(PhotoKeys.shared.has(model) ? .all : .container, edges: .vertical)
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
        .modifier(BringsCharacter(bot: topBot, model: model, figure: $figure))
        // The panels a command opens that are the session's, not the composer's.
        .onChange(of: model.opens) { _, opens in
            guard let opens, opens != .model, opens != .permissions else { return }
            model.opens = nil
            sessionControls?.opens(opens)
        }
        .toolbar(.hidden, for: .navigationBar)
        .modifier(BranchesOff(model: model))
        .modifier(ShowsWork(model: model))
        .modifier(KeepsSessions(model: model))
        .modifier(TakesHandedFiles(model: model))
        .modifier(ShowsComputer(shown: $showsScreen, source: topBot.map { .bot($0) } ?? model.source, computer: model.computer, client: model.client))
        .sheet(item: $watching) { w in NavigationStack { TabWatchScreen(model: w) } }
        .modifier(ShowsLinked(linked: $linked, cards: cards, open: cardSession))
        .modifier(MadeFilePreview(file: $openFile, enabled: model.kind == .codingSession))
        .modifier(AsksBeforeLarge(kept: model.keptFiles, here: zoom.shown == nil))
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
        // On the whole screen: the conversation itself takes the loading picture's place, which leaves then.
        .onChange(of: freshLook, initial: true) { _, now in
            model.fresh?.look(model.messages, hasEarlier: now.earlier, running: now.running, here: now.here, atEnd: now.atEnd)
        }
        .onChange(of: model.rowMarksNow, initial: true) { _, now in PageTimes.shared.mark("marks"); model.marks(now); PageTimes.shared.mark("marked") }
        // The list was read again after a gap: what another device saw meanwhile.
        .onChange(of: sessionControls?.row.seen) { _, upTo in model.fresh?.saw(upTo) }
        .onDisappear { model.fresh?.leaves() }
    }

    /// The places of a block's own rows: none for a block out of sight, which then stays as it is.
    private func inSight(_ block: RowBlocks.Block, _ places: [String: (end: BubblePlace, top: BubblePlace)]) -> [String: (end: BubblePlace, top: BubblePlace)] {
        guard let last = block.rows.last, places[last.rowID] != nil else { return [:] }
        return block.rows.reduce(into: [:]) { out, m in out[m.rowID] = places[m.rowID] }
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
        return ReplyInterfaceContext(turn: replyTurn, send: { await model.sendPress($0) }, openSession: { await openLinked($0) }, accent: accent)
    }
    /// A card in a bot's conversation leads to its agent's session; one in that session is there already.
    private var cardSession: (@MainActor (String) async -> Bool)? {
        guard topBot != nil else { return nil }
        return { id in await openLinked(id) }
    }
    private func openLinked(_ id: String) async -> Bool {
        guard let session = await model.linkedConversation(id) else { return false }
        linked = LinkedConversation(id: id, model: session)
        return true
    }
    private var replyTurnNow: ReplyTurn.Now {
        .init(newestReplyID: model.messages.last { $0.role == .bot || $0.role == .agent }?.id, running: model.isRunning, canPress: model.canPress)
    }

    private var emptyText: String {
        if case .bot(let b) = model.source { return phoneText("This is the start of your conversation with {0}.", b.name) }
        return phoneText("Nothing has been said in this session yet.")
    }
}

/// A coding session shown over what points to it.
struct LinkedConversation: Identifiable {
    let id: String
    let model: ConversationModel
}

struct ShowsLinked: ViewModifier {
    @Binding var linked: LinkedConversation?
    let cards: CardsModel
    /// What a coding agent's card under it opens its session with.
    let open: (@MainActor (String) async -> Bool)?
    func body(content: Content) -> some View {
        content.environment(\.openCardSession, open).sheet(item: $linked) { target in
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
    /// The request is tried again: the dots say so, with the turn's time.
    var retry: TurnRetry?
    var since: Int64?
    /// While the computer is used: the screen this bubble closes round.
    var screen: ScreenInBubble?
    var body: some View {
        Group {
            if let held = screen?.held {
                BotScreenLine(words: held, whole: true).font(.body).foregroundStyle(Theme.subtle).padding(.vertical, ChatRhythm.vertical)
            } else {
                HStack(spacing: 7) {
                    if let tool { LiveToolGlyph(icon: tool) }
                    ThinkingDots()
                    if let retry { RetryWords(retry: retry, since: since).padding(.leading, 5) }
                }
                .padding(.vertical, 16)
            }
        }
        .padding(.horizontal, ChatRhythm.horizontal)
        .modifier(AroundScreen(screen: screen))
    }
}

/// Three dots that rise one after the other: a turn runs. Still under Reduce Motion.
struct ThinkingDots: View {
    var size: CGFloat = 8
    var rise: CGFloat = 0.45
    /// The person's own, over a coding session's end (the desktop's values); without one, ink.
    var colour: Color?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var still: Bool { reduceMotion || Motion.stillForTests }
    var body: some View {
        MovesWhileSeen { seen in
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: still || !seen)) { timeline in
                let t = timeline.date.timeIntervalSinceReferenceDate
                #if DEBUG
                let _ = CalmWatch.drew("dots")
                #endif
                HStack(spacing: size * 0.6) {
                    ForEach(0..<3, id: \.self) { i in
                        let up = still ? 0 : max(0, sin((t * 1.3 - Double(i) * 0.16) * 2 * .pi))
                        Circle().fill(colour.map { $0.opacity(still ? 1 : 0.4 + 0.6 * up) } ?? Color.primary.opacity(0.4 + 0.45 * up))
                            .frame(width: size, height: size)
                            .offset(y: -size * rise * up)
                    }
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
    @Environment(\.personalShard) private var design
    let kind: Kind
    /// A coding session's: while its agent works, the dots wear the person's colour and the rim a faint tone of it.
    var session = false
    /// A coding session's new answers below: the control says how many.
    var replies = 0
    let action: () -> Void
    private var colour: Color? { session && kind == .thinking ? PersonColour.line(for: design) : nil }
    private var words: String { replies == 1 ? phoneText("1 new reply") : phoneText("{0} new replies", replies) }
    var body: some View {
        Button(action: action) {
            Group {
                if replies > 0 {
                    HStack(spacing: 9) {
                        if kind == .thinking { ThinkingDots(size: 5.5, rise: 0.25, colour: colour) } else { MossGlyph(.arrowDown, size: 21) }
                        Text(words).contentTransition(.numericText())
                    }
                    .font(.subheadline.weight(.medium)).padding(.horizontal, 16).frame(minHeight: 44)
                } else { switch kind {
                case .arrow:
                    MossGlyph(.arrowDown, size: 21).frame(width: 44, height: 44)
                case .thinking:
                    // Small, and they hardly rise.
                    ThinkingDots(size: 5.5, rise: 0.25, colour: colour).padding(.horizontal, 18).frame(height: 44)
                case .answer:
                    HStack(spacing: 6) { Text("Answer"); MossGlyph(.arrowDown, size: 21) }
                        .font(.subheadline.weight(.semibold)).padding(.horizontal, 18).frame(height: 44)
                } }
            }
            .foregroundStyle(.primary)
            .glassEffect(.regular.interactive(), in: .capsule)
            .overlay { if let colour { Capsule().strokeBorder(colour.opacity(0.26), lineWidth: 1).allowsHitTesting(false) } }
        }
        .buttonStyle(.plain)
        .animation(reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.2), value: kind)
        .animation(reduceMotion || Motion.stillForTests ? nil : .snappy(duration: 0.26), value: replies)
        .accessibilityLabel(replies > 0 ? words : kind == .answer ? phoneText("Answer ready, go to the end") : kind == .thinking ? phoneText("Thinking, go to the end") : phoneText("Go to the end"))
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
    /// The same in a bot's chat, between two things that are drawn. `m`: none is the bot's next, whatever it is (its bubble, a question, what it asks for).
    /// A question answered in its card had the person's last word: the bubble and the bot's message after it stand as under a message of theirs.
    static func extra(after previous: ChatMessage?, before m: ChatMessage?, seen: String?) -> CGFloat {
        let next = m?.stands ?? .bot
        return extra(after: next == .bot ? previous?.left : previous?.stands, before: next, followsSeen: seen != nil && previous?.id == seen)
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
    @Environment(\.workBoard) private var questionBoard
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
        visual == nil || message.markdownOnly ? nil : Markdown.segments(Markdown.cachedBlocks(replyText))
    }

    /// A conversation's `openui-lang` fence inside a quote or a list, drawn in place (nil outside a conversation).
    private var nestedFence: ((MarkdownBlock) -> AnyView?)? {
        guard !message.markdownOnly, let visual else { return nil }
        let id = message.id
        return { b in AnyView(visualSlot(code: String(b.text.characters), block: b, messageID: id, context: visual)) }
    }

    /// An answer that is a table, or code, and nothing else.
    private var standsAlone: [ReplyPiece]? {
        guard style.hasBubble, visual != nil, message.role == .bot, !message.markdownOnly else { return nil }
        let pieces = Markdown.pieces(Markdown.cachedBlocks(replyText))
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

    private var replyText: String {
        if message.coming { return Markdown.writingTable(message.text) }
        if style.hasBubble && message.role == .bot && !message.markdownOnly { return message.withWholeTable.text }
        return message.text
    }

    /// A reply as one bubble (no top-level interface in it).
    private var botReply: some View {
        // The bars of a table that is only begun are no words.
        let text = replyText
        return VStack(alignment: .leading, spacing: 4) {
            if !text.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    // An agent's report names the agent and how it ended ("Codex finished") above its words.
                    if let title = message.title { Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Theme.subtle).accessibilityHidden(true) }
                    if let board = questionBoard, let q = board.question, message.id == "\(board.id)#\(q.seq)",
                       let passage = QuestionPassage(q, in: text) {
                        if !passage.before.isEmpty { MarkdownText(passage.before, renderFence: nestedFence) }
                        MarkdownText(passage.question, renderFence: nestedFence)
                            .padding(.vertical, 4).background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
                            .id(q).accessibilityIdentifier("pending-question-line")
                        if !passage.after.isEmpty { MarkdownText(passage.after, renderFence: nestedFence) }
                    } else {
                        MarkdownText(blocks: style.hasBubble ? Markdown.cachedBlocks(text).map(Markdown.keepingLines) : Markdown.cachedBlocks(text),
                                     speaker: message.title ?? botName, readAsOne: true, renderFence: nestedFence).hugging(style.hasBubble).tint(Theme.link)
                    }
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
        guard visual != nil, message.role == .bot, !message.markdownOnly else { return nil }
        let pieces = Markdown.pieces(Markdown.cachedBlocks(replyText))
        return pieces.count > 1 || message.coming || message.cameAt != nil || pieces.contains { if case .words = $0 { return false }; return true } ? pieces : nil
    }

    /// The words in their bubbles and each component between them, on the conversation's own ground from the bubbles' left edge.
    /// One message still: one speaker's small gap between the pieces, and VoiceOver reads them in order.
    private func piecedReply(_ pieces: [ReplyPiece], _ context: ReplyInterfaceContext) -> some View {
        let firstWords = pieces.firstIndex { if case .words = $0 { return true }; return false }
        // A `photos` block of its words holds all its pictures.
        let inBlock = pieces.contains { if case .part(.photos) = $0 { true } else { false } }
        var rest = message
        rest.files.removeAll { $0.picture && (inBlock || $0.preview != nil && galleryFiles.contains($0.n)) }
        let filesStand = message.file != nil || !rest.files.isEmpty
        return VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
            // (A block that only names the pictures sent with it draws nothing: they stand under it.)
            ForEach(pieces.indices.filter { i in if message.photosBelow, case .part(.photos) = pieces[i] { false } else { true } }, id: \.self) { i in
                ComingPiece(comes: comes && i >= message.stood, became: i == message.stood ? message.became : nil, isBubble: Self.isBubble(pieces[i]),
                            place: stands(i, of: pieces.count + (filesStand ? 1 : 0)), key: ChatRoom.piece(message.rowID, i), room: room) {
                    Group {
                    switch pieces[i] {
                    case .words(let blocks): words(Markdown.segments(blocks), context, first: i == firstWords)
                    case .part(let part): BasicReplyView(part: part, context: context, message: message, openFile: onOpenReplyFile).holds()
                    }
                    }
                    .environment(\.heldPiece, HeldPiece(message, String(i), words: pieces[i].said, inReply: pieces.count > 1 || pieces[i].inReply != pieces[i].said ? pieces[i].inReply : nil))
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

    /// A mark that comes under the bubble lifts it out of its place: the bubble goes there as the ones over it do (`place` has the row's own way,
    /// which ends under the mark).
    private var markPlace: BubblePlace {
        BubblePlace(after: place.after, below: mark == nil ? 0 : room?.heights[markKey].map { $0 + ChatRhythm.sameSpeaker } ?? 0, moves: place.moves)
    }
    private var markKey: String { "mark/" + message.rowID }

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
    /// A row is drawn anew only when something of it changed, however long the conversation is.
    nonisolated static func == (a: MessageRow, b: MessageRow) -> Bool {
        a.room === b.room && a.place == b.place && a.message == b.message && a.botName == b.botName && a.mark == b.mark && a.answered == b.answered && a.replied == b.replied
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
            if style.hasBubble { TableBubble(words: table) } else { CodeTable(words: table) }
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

    /// The page a bot sent with the message, under its words.
    @ViewBuilder private func withPage(_ reply: some View) -> some View {
        if let page = message.page { VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) { reply; ConnectorPageView(page: page) } } else { reply }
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
                            .environment(\.gifMessage, message)
                            .environment(\.openCodeFile, onOpenReplyFile)
                    }
                }
            }
        }
        .replyBubble(style: style, wide: true, horizontal: 0)
    }

    var body: some View {
        #if DEBUG
        let _ = CalmWatch.drew("row")
        let _ = PageTimes.shared.drawsRow()
        #endif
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
            let own = message.wordsAlone, parts = style.hasBubble ? MessageQuote.split(own) : (quote: nil, body: own)
            VStack(alignment: .trailing, spacing: ChatRhythm.sameSpeaker) {
            VStack(alignment: .trailing, spacing: ChatRhythm.sameSpeaker) {
                // Several questions stand in the bubble, each over its answer: only one is named above it.
                if let id = message.answersQuestion, (message.answers?.count ?? 1) == 1 {
                    // The person's answer to (or skip of) a question asked above: the question small above it.
                    Text(answered[id] ?? message.answersQuestionText ?? phoneText("Answer to a question"))
                        .font(.caption2).foregroundStyle(.secondary).fadesWhenLong(alwaysFade: true)
                }
                if let quote = parts.quote { ReplyLine(words: quote) {}.disabled(true).modifier(MakesRoom(place: markPlace, room: room)) }
                if !parts.body.isEmpty { userWords(parts.body)
                    .padding(.horizontal, style.hasBubble ? ChatRhythm.horizontal : 15)
                    .padding(.vertical, style.hasBubble ? ChatRhythm.vertical : 11)
                    // In a bot's conversation the person's bubble wears the bot's face colour, with white words (the neutral one's flip);
                    // a coding session has no face colour and keeps the neutral bubble.
                    .foregroundStyle(visual?.accent.map { CardPalette.bubbleInk($0) } ?? Theme.userBubbleText)
                    .background(visual?.accent.map { CardPalette.bubble($0) } ?? Theme.userBubble, in: RoundedRectangle(cornerRadius: style.hasBubble ? ChatRhythm.radius : 20, style: .continuous))
                    .holds().environment(\.heldPiece, HeldPiece(message, "0", words: parts.body, outgoing: true, theirs: message.reaction))
                    .modifier(MakesRoom(place: markPlace, room: room))
                }
                if let mark {
                    DeliveryMarkView(mark: mark)
                        .padding(.trailing, mark == .taken ? ChatRhythm.horizontal : 0)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room?.measured(markKey, $0) }
                        .modifier(Arrives(place.moves, anchor: .topTrailing))
                }
            }

            .accessibilityElement(children: .combine)
            .accessibilityLabel((parts.quote.map { phoneText("Replying to {0}. ", $0) } ?? "") + (message.answersQuestion == nil ? phoneText("You: {0}", parts.body) : phoneText("Your answer: {0}", parts.body)) + (mark.map { ". \($0.label)" } ?? ""))
            if !message.files.isEmpty {
                ReplyFilesRow(message: message, onOpen: onOpenReplyFile).padding(.leading, 44)
                if parts.body.isEmpty, let theirs = message.reaction { ReactionMark(emoji: theirs, yours: false) }
            }
            }
        case .bot, .agent:
            if let visual, let pieces = pieces ?? standsAlone {
                withPage(piecedReply(pieces, visual))
            } else if let visual, let segments = visualSegments, segments.contains(where: { if case .visual = $0 { return true }; return false }) {
                withPage(drawnReply(segments, visual)).environment(\.heldPiece, HeldPiece(message, "0", words: message.text))
            } else {
                withPage(botReply).environment(\.heldPiece, HeldPiece(message, "0", words: message.text))
            }
        case .note:
            if let approval = message.approval, let said = approval.sentence(who: botName) {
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
                let words = message.text == "This agent doesn't offer an effort setting for this model. MOSS cleared your choice." ? phoneText(message.text) : PhoneWords.current.told(message.told, message.text, message.lineWarning?.code)
                Text(verbatim: words).font(.footnote).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .center)
            }
        case .question:
            if let q = message.question {
                if let given = q.given { AnsweredQuestionRow(question: q, given: given, asker: botName) } else { AskedQuestionRow(question: q, asker: botName) }
            }
        case .thinking:
            if let t = message.thinking { ThinkingRow(block: t, turnRunning: visual?.running ?? false) }
        }
    }
}

/// Links in a message are coloured, not underlined. Only the web and mail open (`Markdown.isOpenable`).
enum Linked {
    /// Made once: making it costs more than a message's words do.
    private static let finder = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
    private final class Words { let linked: AttributedString; init(_ a: AttributedString) { linked = a } }
    private static let kept: NSCache<NSString, Words> = { let c = NSCache<NSString, Words>(); c.countLimit = 256; c.totalCostLimit = 1_000_000; return c }()

    /// Plain words, looked through once however often they are drawn.
    static func attributed(_ text: String) -> AttributedString {
        if let hit = kept.object(forKey: text as NSString) { return hit.linked }
        let linked = linkified(AttributedString(text))
        kept.setObject(Words(linked), forKey: text as NSString, cost: text.utf8.count)
        return linked
    }

    /// Web addresses and the like in the words are linked, except where a link is already or the words are code.
    static func linkified(_ text: AttributedString) -> AttributedString {
        var a = text
        let plain = String(a.characters)
        guard let finder else { return a }
        for m in finder.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)) {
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
        return AttachmentSymbol.forName(name) == .image ? phoneText("Image") : end.isEmpty ? phoneText("File") : end.uppercased()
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

/// A file in the conversation, as the desktop draws it: its kind's sign on a tinted square, its name, and under it its type and how it stands
/// (where it is, how large, how far it has come), or why it can't be had now.
struct FileBlock: View {
    let name: String
    /// How it stands (`KeptFiles.line`).
    var line: String?
    /// It can't be had now: `line` says why in the type's place, and the name is whole.
    var shut = false
    var coming: Fetches.Coming?
    /// It isn't on this phone yet: a press gets it.
    var away = false
    private var said: String { shut ? name : FileSign.short(name) }
    /// (While it waits the line says for what: there is no room for the kind too.)
    private var under: String { shut || coming?.waits == true ? line ?? FileSign.kind(name) : [FileSign.kind(name), line].compactMap { $0 }.joined(separator: " · ") }
    var body: some View {
        HStack(spacing: 12) {
            FileSign(name: name, quiet: shut)
            VStack(alignment: .leading, spacing: 1) {
                Text(said).font(.body.weight(.semibold)).foregroundStyle(shut ? Theme.subtle : .primary).fadesWhenLong(wrapLines: 1)
                // One line in every state: nothing jumps while a file comes.
                Text(under).font(.footnote).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 2)
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            if let coming { FetchRing(coming: coming) } else if away { MossGlyph(.downCircle, size: 23).foregroundStyle(Theme.subtle) }
        }
        .padding(.leading, 13).padding(.trailing, coming != nil || away ? 13 : ChatRhythm.horizontal + 2).padding(.vertical, 12)
        .frame(minWidth: 220, alignment: .leading)
        .background(Theme.cardGround, in: BubbleRim.shape)
        .bubbleRim()
        .contentShape(BubbleRim.shape)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(phoneText("File: {0}, {1}", name, under))
    }
}

/// A file a message carries.
struct FileCard: View {
    let file: ChatFile
    var body: some View { FileStack(trailing: false, spacing: 0) { FileBlock(name: file.name).layoutValue(key: FileStack.IsCard.self, value: true) } }
}

/// The files of one message under each other, their cards all as wide as the widest of them.
struct FileStack: Layout {
    struct IsCard: LayoutValueKey { static let defaultValue = false }
    let trailing: Bool
    let spacing: CGFloat
    private func sizes(_ room: CGFloat?, _ all: Subviews) -> [CGSize] {
        let cards = all.filter { $0[IsCard.self] }.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
        let wide = min(cards, room ?? .infinity)
        return all.map { $0.sizeThatFits(.init(width: $0[IsCard.self] ? wide : room, height: nil)) }
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let sizes = sizes(proposal.width, subviews)
        return CGSize(width: sizes.map(\.width).max() ?? 0, height: sizes.map(\.height).reduce(0, +) + spacing * CGFloat(max(0, sizes.count - 1)))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for (view, size) in zip(subviews, sizes(bounds.width, subviews)) {
            view.place(at: CGPoint(x: trailing ? bounds.maxX - size.width : bounds.minX, y: y), proposal: .init(size))
            y += size.height + spacing
        }
    }
}

/// The files of a message, under its words: a picture from its preview inline, any other as a card with its name and, under it, where it is and how
/// large. A press gets it (`onOpen`) and opens it; one that can't be had now says why, and a press does nothing. Two pictures or more of a bot's are one row
/// to swipe through, the other files under it.
struct ReplyFilesRow: View {
    let message: ChatMessage
    var onOpen: ((ChatReplyFile) -> Void)? = nil
    @Environment(\.keptFiles) private var library
    private var kept: KeptFiles { library ?? KeptFiles(client: NoEngineClient()) }
    private func image(_ f: ChatReplyFile) -> UIImage? {
        if let id = f.file, let small = library?.small[id] { return small }
        return ZoomedFile.kind(f) == nil ? nil : f.still
    }
    var body: some View {
        let row = PhotoRows.row(message)
        if row.isEmpty { files(message.files, caption: message.replyCaption) } else {
            VStack(alignment: .leading, spacing: ChatRhythm.sameSpeaker) {
                if let caption = message.replyCaption { Text(caption).font(.footnote).foregroundStyle(.secondary) }
                PhotoRow(message: message, files: row, onOpen: onOpen)
                let others = message.files.filter { !$0.picture }
                if !others.isEmpty { files(others) }
            }
        }
    }

    /// The line under a card's name: what the bot said of it, and how it stands.
    private static func under(_ f: ChatReplyFile, _ line: String?) -> String? {
        guard let caption = f.caption else { return line }
        return line.map { caption + " · " + $0 } ?? caption
    }

    private func files(_ files: [ChatReplyFile], caption: String? = nil) -> some View {
        let kept = self.kept
        return FileStack(trailing: message.role == .user, spacing: ChatRhythm.sameSpeaker) {
            if let caption { Text(caption).font(.footnote).foregroundStyle(.secondary) }
            ForEach(files, id: \.n) { f in
                let shut = kept.shut(f), key = KeptFiles.key(f, message), coming = kept.coming[key], line = kept.line(f, in: message), said = ([f.name] + (line.map { [$0] } ?? [])).joined(separator: " · ")
                let img = image(f)
                if img != nil || (library != nil && kept.pictured(f)) || (f.picture && GIFInput.matches(f.name) && !shut) {
                    Button { if coming != nil { kept.stop(key) } else { onOpen?(f) } } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            ReplyGIF(file: f, message: message, needsPoster: img == nil) { frame in
                                if frame == nil && img == nil && f.shown == nil {
                                    FileBlock(name: f.name, line: line, shut: shut, coming: coming, away: false)
                                } else {
                                    MessagePicture(image: frame ?? img, shown: f.shown)
                                }
                            }.clipShape(BubbleRim.shape).bubbleRim()
                                .zoomSource(ZoomedFile.place(f.n, in: message.rowID), radius: ChatRhythm.radius)
                                .overlay { if coming == nil, img != nil, ZoomedFile.kind(f) == .film { PlaySign() } }
                                .overlay(alignment: .topTrailing) { if !shut, coming == nil, !kept.here.contains(key), onOpen != nil { DownloadSign() } }
                                .overlay { if let coming { FetchRing(coming: coming).padding(12).background(.regularMaterial, in: Circle()) } }
                            if let title = f.title { Text(verbatim: title).font(.body) }
                            if let caption = f.caption { Text(verbatim: caption).font(.footnote).foregroundStyle(Theme.subtle) }
                            if let word = kept.word(f) ?? kept.refused[key].map({ phoneText($0) }) { Text(word).font(.footnote).foregroundStyle(Theme.subtle) }
                        }
                    }
                    .disabled(shut)
                    .accessibilityLabel((coming != nil ? phoneText("Stop getting ") : ZoomedFile.kind(f) == .film ? phoneText("Film: ") : phoneText("Picture: ")) + said)
                } else {
                    Button { if coming != nil { kept.stop(key) } else if !shut { onOpen?(f) } } label: {
                        FileBlock(name: f.title ?? f.name, line: Self.under(f, line), shut: shut, coming: coming, away: !shut && f.file.map(kept.here.contains) != true)
                            .zoomSource(ZoomedFile.place(f.n, in: message.rowID), radius: ChatRhythm.radius)
                    }
                    // Its greys are its own: the system would pale it once more.
                    .buttonStyle(UndimmedButtonStyle())
                    // Why it can't be opened stays readable: a press does nothing, and nothing is dimmed.
                    .disabled(f.state == "too_large" && shut).allowsHitTesting(!shut || coming != nil)
                    .accessibilityLabel((coming == nil ? phoneText("File: ") : phoneText("Stop getting ")) + said).accessibilityRemoveTraits(shut && f.state != "too_large" ? .isButton : [])
                    .holds().environment(\.heldPiece, HeldPiece(message, "f\(f.n)", words: f.name, inReply: f.name))
                    .layoutValue(key: FileStack.IsCard.self, value: true)
                }
            }
        }
        .task(id: files.compactMap(\.file)) { await library?.follow(files.compactMap(\.file)) }
        // (Again when the environment it lies on is back.)
        .task(id: files.map { $0.file.flatMap { kept.states[$0] }?.state == .away }) {
            for f in files { await library?.look(f) }
        }
    }
}

/// A picture of a message. One the person sent has its place, in its own shape, before its small picture is here, so nothing below it moves.
struct MessagePicture: View {
    let image: UIImage?
    let shown: CGSize?
    static let most = CGSize(width: 280, height: 320)
    /// As large as fits, in its own shape.
    static func fits(_ shown: CGSize) -> CGSize {
        let by = min(most.width / shown.width, most.height / shown.height)
        return CGSize(width: max(1, shown.width * by), height: max(1, shown.height * by))
    }
    var body: some View {
        if let shown, shown.width > 0, shown.height > 0 {
            let size = Self.fits(shown)
            Color.primary.opacity(0.06)
                .overlay { if let image { Image(uiImage: image).resizable().scaledToFill() } }
                .clipped()
                .aspectRatio(size, contentMode: .fit).frame(maxWidth: size.width)
        } else if let image {
            Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: Self.most.width)
        }
    }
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
    let figure: BotFigureModel?
    let showEarlier: @MainActor () async -> Void
    @State private var position = ScrollPosition()
    @State private var offsetY: CGFloat = 0
    func body(content: Content) -> some View {
        #if DEBUG
        moved(content).modifier(ReadsBack(sight: sight, figure: figure)).modifier(EarlierByItself(show: showEarlier))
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
                        if let d = s.detail { Text(verbatim: d).font(.caption2).fadesWhenLong(alwaysFade: true) }
                    }
                } else { Label(phoneText("Waiting for your answer below"), moss: .question).font(.footnote) }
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
        .accessibilityLabel(phoneText("{0} asked: {1}. {2}", asker, question.parts.map(\.text).joined(separator: " "), question.state.status.map { s in s.detail.map { "\(s.title): \($0)" } ?? s.title } ?? phoneText("Waiting for your answer")))
    }
}


/// A coding session's question that is over, where it was asked: a thin frame, the question in grey, and what the person gave in a filled
/// row of its own under it, with a tick in its middle. Several choices and own words are one text; without an answer the row says why in grey.
struct AnsweredQuestionRow: View {
    let question: AskedQuestion
    let given: [QuestionAnswer]
    let asker: String
    /// A long answer is kept short in the conversation; a press shows the rest of it.
    @State private var whole = false

    private var parts: [AskedQuestion.Part] { question.parts.isEmpty ? given.map { .init(text: $0.question, options: []) } : question.parts }
    private var ended: String { question.state.status.map { phoneText($0.title) } ?? phoneText("Closed") }
    private func answer(_ part: AskedQuestion.Part) -> String? {
        given.first { $0.question == part.text && !$0.answer.isEmpty }.map { part.given($0.answer) }
    }
    /// Why there is none: at each question left out of an answer, or once under the last.
    private func none(_ i: Int) -> String? {
        if answer(parts[i]) != nil { return nil }
        if parts[i].plan != nil { return phoneText("Not started") }
        if parts.contains(where: { answer($0) != nil }) { return phoneText("Skipped") }
        return i == parts.count - 1 ? ended : nil
    }
    private var spoken: String {
        parts.isEmpty ? ended : parts.indices.map { i in ([parts[i].text] + [answer(parts[i]), none(i)].compactMap { $0 }).joined(separator: " ") }.joined(separator: " ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if parts.isEmpty { row(ended, given: false) }
            ForEach(parts.indices, id: \.self) { i in
                VStack(alignment: .leading, spacing: 4) {
                    Group {
                        // A finished plan opens in place with the same formatting as the waiting plan.
                        if let plan = parts[i].plan { MarkdownText(plan).inPlan().environment(\.replyStyle, .bubbles).frame(maxHeight: whole ? nil : 140, alignment: .top).clipped() } else {
                            Text(verbatim: parts[i].text).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.horizontal, 10).padding(.bottom, 3)
                    if let said = answer(parts[i]) { row(said, given: true) }
                    if let why = none(i) { row(why, given: false) }
                }
            }
        }
        .font(.subheadline)
        .padding(EdgeInsets(top: 12, leading: 6, bottom: 6, trailing: 6))
        .frame(maxWidth: 480, alignment: .leading)
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Color.primary.opacity(0.1), lineWidth: 1))
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect).onTapGesture { whole.toggle() }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(phoneText("{0} asked: {1}", asker, spoken))
        .accessibilityIdentifier("answered-question")
    }

    private func row(_ text: String, given: Bool) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: text).foregroundStyle(given ? Color.primary : Theme.subtle).modifier(Folded(open: whole, lines: 8))
                .frame(maxWidth: .infinity, alignment: .leading)
            if given { MossGlyph(.check, size: 17).foregroundStyle(Theme.subtle).accessibilityHidden(true) }
        }
        // One line is 44 high, two are 52.
        .padding(EdgeInsets(top: 6, leading: 10, bottom: 6, trailing: 14)).frame(minHeight: 44)
        .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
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
