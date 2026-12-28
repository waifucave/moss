import Foundation

// Swift's error-test observer, confined to this standalone simulator experiment.
private typealias Observer = @convention(c) (UnsafeRawPointer) -> Void
@_silgen_name("_swift_setWillThrowHandler")
private func observe(_ handler: Observer?)
private var original: Observer?
private var tracing = false
private var traces = 0

func startTrace() {
    guard let address = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_swift_willThrow") else {
        print("PROBE Swift throw observer unavailable")
        return
    }
    original = address.load(as: Observer?.self)
    observe { ptr in
        original?(ptr)
        guard Thread.isMainThread, !tracing else { return }
        tracing = true
        defer { tracing = false }
        let error = unsafeBitCast(ptr, to: Error.self)
        let kind = String(reflecting: type(of: error))
        if kind.contains("InvalidTransition") {
            print("PROBE thrown \(kind) \(error)")
            if traces < 5 { for frame in Thread.callStackSymbols.prefix(36) { print("PROBE frame \(frame)") } }
            traces += 1
        }
    }
    print("PROBE observing")
}
func stopTrace() {
    if dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_swift_willThrow") != nil { observe(original) }
    print("PROBE throws \(traces)")
}
