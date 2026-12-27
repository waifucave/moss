// Photograph just the runner's counter, including any overlay above it.
// Reading the counter window itself would deliberately leave out the arrow.
import AppKit

func require(_ yes: Bool, _ why: String) {
    if !yes { FileHandle.standardError.write(Data((why + "\n").utf8)); exit(1) }
}
let env = ProcessInfo.processInfo.environment
require(env["GITHUB_ACTIONS"] == "true" && env["RUNNER_ENVIRONMENT"] == "github-hosted", "Hosted runner only")
let pid = Int(CommandLine.arguments[1])!, role = CommandLine.arguments[2], file = CommandLine.arguments[3]
let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
func bounds(_ row: [String: Any]) -> CGRect {
    CGRect(dictionaryRepresentation: row[kCGWindowBounds as String] as! CFDictionary) ?? .zero
}
guard let row = windows.first(where: { $0[kCGWindowOwnerPID as String] as? Int == pid && bounds($0).width == 360 }) else {
    require(false, "Missing counting window")
    exit(1)
}
let box = bounds(row)
// The centre of Count me in counter.swift, in screen coordinates.
let tip = CGPoint(x: box.minX+96, y: box.maxY-92)
let arrows = windows.filter { one in
    let r = bounds(one)
    return r.size == CGSize(width: 104, height: 104) && abs(r.midX-tip.x) < 6 && abs(r.midY-tip.y) < 6
}
let shot = Process()
shot.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
shot.arguments = ["-x", "-t", "png", "-R", [box.minX,box.minY,box.width,box.height].map { String(Int($0)) }.joined(separator: ","), file]
try shot.run()
shot.waitUntilExit()
require(shot.terminationStatus == 0, "The counting window was not photographed")
let picture = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: file)))!
let scale = CGFloat(picture.pixelsWide) / box.width
var blue = 0, coral = 0
for y in 46..<118 {
    for x in 96..<126 {
        guard let c = picture.colorAt(x: Int(CGFloat(x)*scale), y: Int(CGFloat(y)*scale))?.usingColorSpace(.sRGB) else { continue }
        let r = c.redComponent, g = c.greenComponent, b = c.blueComponent
        if b > 0.45 && b-r > 0.28 && b-g > 0.11 { blue += 1 }
        if r > 0.50 && r-g > 0.23 && r-b > 0.28 { coral += 1 }
    }
}
let summary = "\(role) at the button: \(arrows.count) pointers, \(blue) blue pixels, \(coral) coral pixels"
print(summary)
require(arrows.count == (role == "off" ? 0 : 1), summary)
if role == "session" { require(blue >= 45 && blue > coral, summary) }
if role == "bot" { require(coral >= 45 && coral > blue, summary) }
if role == "off" { require(blue < 45 && coral < 45, summary) }
