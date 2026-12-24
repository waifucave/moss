// moss-read: macOS's own text recognition (Vision), on this Mac and offline, for the PDF panel's "Recognize text". One call, one process:
//   moss-read languages                 what this macOS reads, and the person's own language among it, as JSON
//   moss-read page [--language <code>]  (without one macOS finds the languages itself) a picture of a page on its input, its lines of words with their places on its output, as JSON
// A word is [text, left, top, right, bottom, how sure it is from 0 to 100], in the picture's own pixels from its top left corner.
// Nothing of the page leaves the Mac, and nothing is written down anywhere.
import CoreGraphics
import Foundation
import ImageIO
import Vision

/// Writes to who asked. Nobody reading any more (the person cancelled) is the end, not a mistake.
func answer(_ value: Any) {
    let data = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data("{}".utf8)
    (data + Data("\n".utf8)).withUnsafeBytes { raw in
        var at = 0
        while at < raw.count {
            let n = write(STDOUT_FILENO, raw.baseAddress! + at, raw.count - at)
            if n > 0 { at += n } else if errno != EINTR { exit(0) }
        }
    }
}

func option(_ name: String) -> String? {
    let a = CommandLine.arguments
    guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
    return a[i + 1]
}

func reader() -> VNRecognizeTextRequest {
    let r = VNRecognizeTextRequest()
    r.recognitionLevel = .accurate
    r.usesLanguageCorrection = true
    return r
}

/// The code macOS reads under for a language of the person's ("de-AT" is read as "de-DE"), if it reads it at all.
func match(_ wanted: String, in codes: [String]) -> String? {
    if codes.contains(wanted) { return wanted }
    let w = Locale.Language(identifier: wanted)
    let same = codes.filter { Locale.Language(identifier: $0).languageCode == w.languageCode }
    // Chinese is told apart by its script, not by the country.
    return same.first { Locale.Language(identifier: $0).maximalIdentifier.contains(w.script?.identifier ?? "-") } ?? same.first
}

/// Words side by side stand a space apart: macOS gives each half of the space beside it, so their boxes touch, and a PDF reader, which takes a
/// space from the gap it sees, would run the words together.
func parted(_ boxes: [CGRect]) -> [CGRect] {
    var out = boxes
    for i in out.indices.dropFirst() {
        // Which of the two is the left one depends on the script.
        let (l, r) = out[i - 1].midX <= out[i].midX ? (i - 1, i) : (i, i - 1)
        let missing = 0.3 * min(out[l].height, out[r].height) - (out[r].minX - out[l].maxX)
        guard missing > 0 else { continue }
        // Never more than a quarter of a word: a mark by itself stays a mark.
        out[l].size.width -= min(missing / 2, out[l].width / 4)
        let by = min(missing / 2, out[r].width / 4)
        out[r].origin.x += by
        out[r].size.width -= by
    }
    return out
}

let codes = (try? reader().supportedRecognitionLanguages()) ?? []

switch CommandLine.arguments.dropFirst().first {
case "languages":
    let own = Locale.preferredLanguages.compactMap { match($0, in: codes) }
    answer(["languages": codes, "preferred": own.first ?? codes.first ?? ""])
case "page":
    guard !codes.isEmpty else { answer(["error": "macOS offers no text recognition on this Mac"]); exit(0) }
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard let source = CGImageSourceCreateWithData(input as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        answer(["error": "the page's picture could not be read"]); exit(0)
    }
    let request = reader()
    // A chosen language, or macOS finds each line's own, the person's language first. English is always beside it: hardly a page is without.
    let asked = option("--language").flatMap { match($0, in: codes) }
    let chosen = asked ?? Locale.preferredLanguages.lazy.compactMap { match($0, in: codes) }.first ?? codes[0]
    request.automaticallyDetectsLanguage = asked == nil
    request.recognitionLanguages = [chosen] + (chosen.hasPrefix("en") || !codes.contains("en-US") ? [] : ["en-US"])
    do {
        try VNImageRequestHandler(cgImage: image).perform([request])
    } catch {
        answer(["error": "macOS couldn't read the page: \(error.localizedDescription)"]); exit(0)
    }
    let (w, h) = (Double(image.width), Double(image.height))
    var lines: [[[Any]]] = []
    for found in request.results ?? [] {
        guard let best = found.topCandidates(1).first else { continue }
        let text = best.string
        var (words, boxes): ([String], [CGRect]) = ([], [])
        // Words are what spaces part; a line of Japanese or Chinese has none and stays one.
        for part in text.split(whereSeparator: \.isWhitespace) {
            guard let box = (try? best.boundingBox(for: part.startIndex..<part.endIndex)) ?? nil else { continue }
            let (xs, ys) = ([box.topLeft.x, box.topRight.x, box.bottomLeft.x, box.bottomRight.x].map { Double($0) * w }, [box.topLeft.y, box.topRight.y, box.bottomLeft.y, box.bottomRight.y].map { (1 - Double($0)) * h })
            words.append(String(part))
            boxes.append(CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!))
        }
        if !words.isEmpty { lines.append(zip(words, parted(boxes)).map { [$0, $1.minX, $1.minY, $1.maxX, $1.maxY, Double(best.confidence) * 100] }) }
    }
    answer(["language": chosen, "lines": lines])
default:
    answer(["error": "say: moss-read languages | moss-read page"])
}
