import SwiftUI

extension CodeTab {
    static var icons: [(CodeTab, String, MossIcon)] { [
        (.home, phoneText("Home"), .home), (.canvas, phoneText("Canvas"), .canvas),
        (.environments, phoneText("Environments"), .monitor)
    ] }
}

/// Edits stay inside this screen. The shared design changes only after the
/// owning computer returns the accepted entry.
struct ShardCreator: View {
    let model: SettingsModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.scenePhase) private var phase
    @State private var draft = ShardDesign.standard
    @State private var initial: ShardDesign?
    @State private var recent: [ShardDesign] = []
    @State private var mood: ShardMood = .idle
    @State private var started = Date()
    @State private var saving = false
    @State private var failed = false
    @ScaledMetric private var minimumChoice: CGFloat = 88

    private var recipe: ShardLibrary.Cut.Recipe? {
        ShardLibrary.shared.personalCut(stillSize: nil, design: draft)?.recipe
    }
    private var dirty: Bool { initial != nil && initial != draft }
    private var changedElsewhere: Bool { dirty && initial != model.shardDesign }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                hero
                if !model.loadedSettings {
                    ProgressView("Loading")
                } else if !model.canSaveShard {
                    Text("Connect to an environment that allows shard changes.").foregroundStyle(Theme.subtle)
                } else if changedElsewhere {
                    Button("Load the newer shard") { reset(model.shardDesign) }.buttonStyle(.bordered)
                } else if failed {
                    Text(verbatim: model.shardRefusal ?? phoneText("Couldn’t save the shard. Try again.")).foregroundStyle(Theme.subtle)
                        .accessibilityIdentifier("shard-error")
                }
                shuffleRow
                shapeGrid
                piecePicker
                seamPicker
                Text("Preview in the app").font(.headline).id("shard-places")
                ForEach([ColorScheme.light, .dark], id: \.self) { scheme in
                    ShardPlacements(draft: draft, scheme: scheme)
                }
            }
            .disabled(saving || initial == nil)
            .padding(.horizontal, 20).padding(.bottom, 28)
        }
        .launchScroll()
        .navigationTitle("Shard")
        .navigationBarTitleDisplayMode(.inline)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .navigationBarBackButtonHidden(true)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Cancel") { dismiss() }.disabled(saving)
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(dirty ? phoneText("Save") : phoneText("Done"), action: save)
                    .disabled(saving || (dirty && (!model.canSaveShard || changedElsewhere)))
                    .accessibilityIdentifier("shard-save")
            }
        }
        .interactiveDismissDisabled(saving)
        .onChange(of: model.loadedSettings, initial: true) { _, loaded in
            if loaded && initial == nil { reset(model.shardDesign) }
        }
        .onChange(of: model.shardDesign) { _, saved in
            if !dirty && !saving { reset(saved) }
        }
        .onChange(of: mood) { _, _ in started = Date() }
    }

    private var hero: some View {
        let still = reduce || Motion.stillForTests, paused = still || phase != .active
        return VStack(spacing: 10) {
            Group {
                if mood == .idle || mood == .asleep { TimelineView(FewPictures(every: 0.25, paused: paused)) { hero(at: $0.date, still: still) } }
                else { TimelineView(.animation(minimumInterval: 1.0 / 30, paused: paused)) { hero(at: $0.date, still: still) } }
            }
            .frame(height: 146)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Your shard")
            .accessibilityValue(phoneText("{0}, {1} pieces, {2}", recipe?.shape ?? "", recipe?.pieces.count ?? 0, mood.rawValue))
            .accessibilityIdentifier("shard-preview")
            Picker("Mood", selection: $mood) {
                ForEach(ShardMood.allCases, id: \.self) { state in Text(phoneText(state.rawValue.capitalized)).tag(state) }
            }
            .pickerStyle(.menu)
            .accessibilityIdentifier("shard-mood")
        }.frame(maxWidth: .infinity)
    }

    private func hero(at now: Date, still: Bool) -> some View {
        ShardFrame(size: 116, time: still ? nil : max(0, now.timeIntervalSince(started)), previewMood: mood).environment(\.personalShard, draft)
    }

    private var shuffleRow: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button(phoneText("Shuffle"), moss: .shuffle) {
                choose(ShardDesign(seed: UUID().uuidString.lowercased()))
            }
            .buttonStyle(.bordered).controlSize(.large)
            .accessibilityIdentifier("shard-shuffle")
            if !recent.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(recent, id: \.seed) { previous in
                            Button { choose(previous) } label: {
                                ShardFrame(size: 30, time: nil).environment(\.personalShard, previous)
                                    .frame(width: 46, height: 46).background(Theme.softButton, in: .circle)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(phoneText("Restore design {0}", (recent.firstIndex(of: previous) ?? 0) + 1))
                        }
                    }
                }.scrollIndicators(.hidden)
            }
        }
    }

    private var shapeGrid: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Shape").font(.headline)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: minimumChoice), spacing: 8)], spacing: 8) {
                ForEach(ShardDesign.shapes, id: \.self) { shape in
                    let selected = shape == recipe?.shape
                    Button { draft.shape = shape } label: {
                        VStack(spacing: 7) {
                            ShardFrame(size: 32, time: nil).environment(\.personalShard, draft.withShape(shape))
                            Text(phoneText(shape.capitalized)).font(.footnote)
                        }
                        .frame(maxWidth: .infinity).padding(.vertical, 10)
                        .background(Theme.softButton, in: .rect(cornerRadius: 16))
                        .overlay { if selected { RoundedRectangle(cornerRadius: 16).strokeBorder(.primary, lineWidth: 1.5) } }
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("shard-shape-" + shape)
                }
            }
        }
    }

    private var piecePicker: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Pieces").font(.headline)
            Picker("Pieces", selection: Binding(get: { draft.pieces ?? recipe?.pieces.count ?? 3 }, set: { draft.pieces = $0 })) {
                ForEach(3...5, id: \.self) { count in Text(String(count)).tag(count) }
            }.pickerStyle(.segmented).accessibilityIdentifier("shard-pieces")
        }
    }

    private var seamPicker: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Seam colour").font(.headline)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 44), spacing: 6)], spacing: 6) {
                ForEach(ShardDesign.swatches.indices, id: \.self) { index in
                    let swatch = ShardDesign.swatches[index]
                    let selected = recipe?.seam.uppercased() == swatch.1
                    Button { draft.seam = swatch.1 } label: {
                        Circle().fill(Theme.color(hex: swatch.1)).frame(width: 32, height: 32)
                            .frame(width: 44, height: 44)
                            .overlay { if selected { Circle().strokeBorder(.primary, lineWidth: 2) } }
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(swatch.0)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("shard-seam-" + swatch.0.lowercased())
                }
            }
        }
    }

    private func reset(_ design: ShardDesign) {
        draft = design; initial = design; recent = []; failed = false
    }

    private func choose(_ next: ShardDesign) {
        recent = Array(([draft] + recent.filter { $0.seed != next.seed && $0.seed != draft.seed }).prefix(5))
        draft = next; started = Date(); failed = false
    }

    private func save() {
        guard dirty else { dismiss(); return }
        guard !saving, !changedElsewhere, model.canSaveShard else { return }
        saving = true
        Task {
            let accepted = await model.saveShard(draft)
            saving = false
            if accepted { dismiss() } else { failed = true }
        }
    }
}

private struct ShardPlacements: View {
    let draft: ShardDesign
    let scheme: ColorScheme

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(scheme == .dark ? phoneText("Dark") : phoneText("Light")).font(.headline)
            HStack {
                ShardFrame(size: 36, time: nil)
                VStack(alignment: .leading) {
                    Text("Conversation header").font(.subheadline.weight(.semibold))
                    Text("Built-in · Studio").font(.caption).foregroundStyle(Theme.subtle)
                }
            }
            HStack {
                VStack(alignment: .leading) {
                    Text("Session list").font(.subheadline.weight(.semibold))
                    Text("Field notes · Laptop").font(.caption).foregroundStyle(Theme.subtle)
                }
                Spacer()
                StateDot(state: "Running")
                Text("Working").font(.caption)
            }
            Divider()
            HStack {
                ShardFrame(size: 48, time: nil)
                VStack(alignment: .leading) {
                    Text("Home").font(.subheadline.weight(.semibold))
                    Text("What shall we work on?").font(.caption).foregroundStyle(Theme.subtle)
                }
            }
            HStack {
                Text("Tab row").font(.subheadline)
                Spacer()
                HStack(spacing: 20) {
                    Image(uiImage: codeAppIcon(side: 23, scale: 2))
                    ShardFrame(size: 23, time: nil)
                    MossGlyph(.grid, size: 20)
                    MossGlyph(.monitor, size: 20)
                }
                .padding(.horizontal, 16).frame(height: 44)
            }
            HStack {
                ShardFrame(size: 28, time: nil)
                Text("Canvas").font(.subheadline)
                Spacer()
                ShardFrame(waiting: true, size: 20, time: nil)
                Text("Waiting").font(.caption)
            }
        }
        .padding(16).foregroundStyle(.primary)
        .background(scheme == .dark ? Color.black : Color.white, in: .rect(cornerRadius: 20))
        .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(.primary.opacity(0.15)) }
        .environment(\.colorScheme, scheme)
        .environment(\.personalShard, draft)
    }
}
