import SwiftUI

struct StateDot: View {
    let state: String?
    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 8, height: 8)
            .accessibilityHidden(true)
    }
    private var color: Color {
        switch state {
        case "Running", "online": .green
        case "Needs you", "Waiting", "Failed": Theme.waiting
        default: Theme.subtle
        }
    }
}

struct SessionMap: View {
    let sessions: SessionsListModel
    let client: any EngineClient
    let open: (SessionRow) -> Void
    @State private var links = CanvasLinks()
    @State private var fit = 0

    private var rows: [SessionRow] {
        let visible = sessions.rows.filter { $0.archived != true && ($0.kind == "coding" || $0.kind == "agent") }
            .sorted { ($0.startedAt, $0.id) > ($1.startedAt, $1.id) }
        return CodingProject.groups(visible).flatMap(\.rows) + visible.filter { $0.codingProject == nil }
    }


    var body: some View {
        let blocks = rows
        let columns = max(1, Int(ceil(sqrt(Double(blocks.count) * 0.45))))
        let size = CGSize(width: CGFloat(columns) * 238, height: CGFloat((blocks.count + columns - 1) / columns) * 132)
        let points = Dictionary(blocks.enumerated().map { index, row in
            (row.id, CGPoint(x: CGFloat(index % columns) * 238 + 119, y: CGFloat(index / columns) * 132 + 66))
        }, uniquingKeysWith: { a, _ in a })
        ZoomSurface(size: size, fit: fit) {
            ZStack(alignment: .topLeading) {
                Canvas { context, _ in
                    func connect(_ from: String?, _ to: String?, dashed: Bool) {
                        guard let from, let to, from != to, let a = points[from], let b = points[to] else { return }
                        var path = Path()
                        path.move(to: a)
                        path.addLine(to: b)
                        context.stroke(path, with: .color(Theme.subtle), style: StrokeStyle(lineWidth: 2, dash: dashed ? [5, 4] : []))
                    }
                    for row in blocks { connect(row.codingProject?.id ?? row.standsUnder, row.id, dashed: false) }
                    for link in links.pairs { connect(link.from.session, link.to.session, dashed: true) }
                }
                ForEach(blocks) { row in
                    Button { open(row) } label: {
                        VStack(alignment: .leading, spacing: 7) {
                            HStack {
                                ShardFrame(size: 22, time: nil)
                                Text(row.title ?? phoneText(row.untitled)).font(.headline).fadesWhenLong(wrapLines: 1)
                                Spacer(minLength: 0)
                                StateDot(state: row.badge.rawValue)
                            }
                            Text([AgentLook.of(row.backend).name, row.model].compactMap { $0 }.joined(separator: " · ")).font(.subheadline).fadesWhenLong(wrapLines: 1)
                            Text([row.isProjectLead ? phoneText("Project lead") : row.codingProject?.name, row.computer].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(Theme.subtle).fadesWhenLong(wrapLines: 1)
                        }
                        .padding(12).frame(width: 206, height: 100)
                        .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 18))
                        .overlay { RoundedRectangle(cornerRadius: 18).stroke(Color.primary.opacity(0.18)) }
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("block-" + row.id)
                    .accessibilityValue(phoneText(row.badge == .none ? row.status.rawValue : row.badge.rawValue))
                    .position(points[row.id] ?? .zero)
                }
            }
            .frame(width: size.width, height: size.height)
        }
        .background(Color(uiColor: .systemBackground))
        .overlay {
            if sessions.loaded && blocks.isEmpty { ContentUnavailableView { Label(phoneText(sessions.errorText ?? "No sessions"), moss: .grid, size: 48) } }
        }
        .navigationTitle("Canvas").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(phoneText("Fit all"), moss: .expand) { fit += 1 }
            }
        }
        .task {
            // Subscribe first so a transient link crossing during the snapshot is replayed over it.
            let stream = await client.events()
            await refreshLinks()
            await withTaskExecutorPreference(OwnQueue.link) {
                for await event in stream {
                    guard !Task.isCancelled else { break }
                    switch event {
                    case .sessionLink(let pair): links.received(pair)
                    case .sessionRemoved(let id): links.remove(id)
                    case .eventsMissed, .connection(.connected): await refreshLinks()
                    default: break
                    }
                }
            }
        }
    }

    private func refreshLinks() async {
        guard let snapshot = try? await client.sessionConnections(), !Task.isCancelled else { return }
        links.replace(snapshot)
    }
}

/// UIScrollView owns the pinch centre, deceleration, zoom bounce and two-axis pan.
private struct ZoomSurface<Content: View>: UIViewControllerRepresentable {
    let size: CGSize
    let fit: Int
    @ViewBuilder let content: () -> Content

    func makeUIViewController(context: Context) -> Host { Host(content()) }
    func updateUIViewController(_ host: Host, context: Context) {
        host.canvas.rootView = content()
        host.size = size
        host.fit = fit
        host.view.setNeedsLayout()
    }

    final class Host: UIViewController, UIScrollViewDelegate {
        let scroll = UIScrollView()
        let canvas: UIHostingController<Content>
        var size = CGSize.zero
        var fit = 0
        private var applied = -1
        init(_ content: Content) {
            canvas = UIHostingController(rootView: content)
            super.init(nibName: nil, bundle: nil)
        }
        required init?(coder: NSCoder) { return nil }
        override func viewDidLoad() {
            super.viewDidLoad()
            scroll.delegate = self
            scroll.maximumZoomScale = 3
            scroll.alwaysBounceVertical = true
            scroll.alwaysBounceHorizontal = true
            view.addSubview(scroll)
            addChild(canvas)
            canvas.view.backgroundColor = .clear
            scroll.addSubview(canvas.view)
            canvas.didMove(toParent: self)
            scroll.bottomEdgeEffect.style = .soft
            scroll.topEdgeEffect.style = .soft
        }
        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            scroll.frame = view.bounds
            guard size.width > 0, size.height > 0, view.bounds.width > 0 else { return }
            if canvas.view.bounds.size != size {
                canvas.view.bounds = CGRect(origin: .zero, size: size)
                canvas.view.center = CGPoint(x: size.width * scroll.zoomScale / 2, y: size.height * scroll.zoomScale / 2)
                scroll.contentSize = canvas.view.frame.size
            }
            let area = scroll.bounds.inset(by: scroll.adjustedContentInset)
            guard area.width > 0, area.height > 0 else { return }
            let scale = min(1, area.width / size.width, area.height / size.height)
            scroll.minimumZoomScale = max(0.001, min(scale, 0.4))
            if applied != fit {
                applied = fit
                scroll.setZoomScale(scale, animated: false)
                scroll.setContentOffset(CGPoint(x: -scroll.adjustedContentInset.left, y: -scroll.adjustedContentInset.top), animated: false)
            }
        }
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { canvas.view }
    }
}
