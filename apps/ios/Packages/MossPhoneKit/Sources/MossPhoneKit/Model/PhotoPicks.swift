import Foundation
import Observation
import UniformTypeIdentifiers

/// A photo that is picked, and where its picture comes from.
struct PickedPhoto: Hashable {
    let id: String
    let from: NSItemProvider
    static func == (a: Self, b: Self) -> Bool { a.id == b.id }
    func hash(into h: inout Hasher) { h.combine(id) }
}

/// One photo's way out of the library. One that is only in iCloud is fetched first, which can take long: it can be stopped.
final class PhotoFetch: @unchecked Sendable {
    private let lock = NSLock()
    private var way: Progress?
    private var stopped = false

    func data(_ from: NSItemProvider) async -> Data? {
        await withCheckedContinuation { done in
            let way = from.loadDataRepresentation(for: .image) { data, _ in done.resume(returning: data) }
            let late = lock.withLock { self.way = way; return stopped }
            if late { way.cancel() }
        }
    }
    func stop() {
        let way = lock.withLock { stopped = true; return self.way }
        way?.cancel()
    }
}

/// What is picked in the photos that stand in the keyboard's place (`PhotoKeys`), and what each became in the message box. The conversation has it, not its
/// box: a photo on its way goes on when the person looks elsewhere, and whoever comes back finds it picked and doesn't send it a second time.
@MainActor @Observable
final class PhotoPicks {
    fileprivate struct Pick {
        let photo: PickedPhoto, file: IncomingFile, fetch: PhotoFetch
        /// Where it stands in the box, once it is there.
        var path: String?
    }
    fileprivate var picks: [Pick] = []
    /// A press on Send while photos were on their way, with what the message was then. Once any of it is another the press counts no more.
    fileprivate struct Press: Equatable { let words: String, photos: [PickedPhoto], reply: MessageQuote?, queue: Bool }
    fileprivate var press: Press?
    /// Where each photo that was picked here comes from. Apple's picker names one that was picked as it came up without its picture, also when it is taken out
    /// and picked again.
    @ObservationIgnored fileprivate var known: [String: NSItemProvider] = [:]
    /// One is readied at a time: a large photo takes hundreds of megabytes while it is drawn again.
    @ObservationIgnored private var busy = false
    @ObservationIgnored private var line: [CheckedContinuation<Void, Never>] = []
    fileprivate func inTurn<T>(_ work: @MainActor () async -> T) async -> T {
        if busy { await withCheckedContinuation { line.append($0) } } else { busy = true }
        defer { if line.isEmpty { busy = false } else { line.removeFirst().resume() } }
        return await work()
    }

    func stop(_ file: IncomingFile) { picks.first { $0.file == file }?.fetch.stop() }
    func brings(_ file: IncomingFile) -> Bool { picks.contains { $0.file == file && $0.path == nil } }
}

extension ConversationModel {
    private func holds(_ pick: PhotoPicks.Pick) -> Bool {
        if let path = pick.path { staged.contains { $0.path == path } } else { uploading.contains(pick.file) }
    }
    /// Those that are picked now, in the order they were: in the box, or on their way into it. One that was sent or taken out by its cross is not.
    var pickedPhotos: [PickedPhoto] { photos.picks.filter(holds).map(\.photo) }
    /// How many the message can carry from the library, with what else is in it.
    var photosMost: Int { pickedPhotos.count + picturesLeft }

    /// The photo Apple's picker names.
    func photo(_ id: String, from: NSItemProvider) -> PickedPhoto {
        if let here = photos.picks.first(where: { $0.photo.id == id }) { return here.photo }
        if !from.registeredTypeIdentifiers.isEmpty { photos.known[id] = from }
        return PickedPhoto(id: id, from: photos.known[id] ?? from)
    }

    /// The photos that are picked now: a new one goes into the box, one that is gone is taken out. One more than the message can carry is refused in words.
    /// `fetch`: how a photo is read, for the tests.
    func pick(_ now: [PickedPhoto], fetch: @escaping @MainActor (PickedPhoto, PhotoFetch) async -> Data? = { await $1.data($0.from) }) {
        for pick in photos.picks where !now.contains(pick.photo) && holds(pick) {
            if let path = pick.path { if let image = staged.first(where: { $0.path == path }) { unstage(image) } } else { stopComing(pick.file) }
        }
        photos.picks.removeAll { !holds($0) }
        for photo in now where !photos.picks.contains(where: { $0.photo == photo }) {
            guard takesPicture() else { break }
            let way = PhotoFetch()
            let file = bringPhoto({ file in
                let data = await fetch(photo, way)
                return await self.photos.inTurn {
                    // Taken out again meanwhile.
                    self.uploading.contains(file) ? await self.stagePicture(ofLibrary: data) : nil
                }
            }, came: { self.came($0, $1) })
            photos.picks.append(.init(photo: photo, file: file, fetch: way))
        }
        photos.picks.sort { a, b in (now.firstIndex(of: a.photo) ?? 0) < (now.firstIndex(of: b.photo) ?? 0) }
        arrange(photos.picks.compactMap(\.path))
    }

    private func came(_ file: IncomingFile, _ path: String?) {
        // In the order they were picked, whichever came first.
        if let path, let i = photos.picks.firstIndex(where: { $0.file == file }) {
            photos.picks[i].path = path
            arrange(photos.picks.compactMap(\.path))
        } else { photos.picks.removeAll { $0.file == file } }
        guard uploading.isEmpty, let press = photos.press else { return }
        let stands = sendsWhenHere
        photos.press = nil
        if stands { Task { await send(queue: press.queue) } }
    }

    // MARK: Send, while one is on its way

    /// Send was pressed, and the message goes as soon as its photos are in the box.
    var sendsWhenHere: Bool { photos.press.map { $0 == pressed(queue: $0.queue) } ?? false }
    private func pressed(queue: Bool) -> PhotoPicks.Press { .init(words: draft, photos: pickedPhotos, reply: reply, queue: queue) }
    /// Sends now, or once the photos on their way are in the box. A photo that doesn't come, or anything changed meanwhile, and the message stays.
    func sendWithPhotos(queue: Bool = false) async {
        if canSend { await send(queue: queue) } else if waitsForPhotos { photos.press = pressed(queue: queue) }
    }
}
