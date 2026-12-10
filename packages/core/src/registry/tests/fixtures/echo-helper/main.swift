// A plugin helper for the engine's end-to-end row (`../../plugin-helper-live.proof.ts`), built and ad-hoc signed by CI
// only. It keeps the helper's start contract (spec §5.2): it listens on `--socket`, writes its log in `--data`, writes
// its pid to `helper.pid` in its socket's folder once it listens, answers each line it reads with `{"ok":true,"echo":<the line>}`, and exits
// on SIGTERM.
import Foundation

func argument(_ name: String) -> String? {
  let args = CommandLine.arguments
  guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
  return args[i + 1]
}

guard let socketPath = argument("--socket"), let dataPath = argument("--data") else {
  FileHandle.standardError.write("echo-helper: --socket and --data are required\n".data(using: .utf8)!)
  exit(64)
}
let pidPath = ((socketPath as NSString).deletingLastPathComponent as NSString).appendingPathComponent("helper.pid")

let logPath = (dataPath as NSString).appendingPathComponent("helper.log")
FileManager.default.createFile(atPath: logPath, contents: nil)
let logHandle = FileHandle(forWritingAtPath: logPath)
func log(_ line: String) {
  logHandle?.seekToEndOfFile()
  logHandle?.write("\(line)\n".data(using: .utf8)!)
}

// SIGTERM ends it, its socket removed.
signal(SIGTERM, SIG_IGN)
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
term.setEventHandler {
  log("SIGTERM")
  unlink(socketPath)
  exit(0)
}
term.resume()

let listener = socket(AF_UNIX, SOCK_STREAM, 0)
guard listener >= 0 else { log("socket failed"); exit(70) }
var address = sockaddr_un()
address.sun_family = sa_family_t(AF_UNIX)
let capacity = MemoryLayout.size(ofValue: address.sun_path)
guard socketPath.utf8.count < capacity else { log("socket path too long"); exit(70) }
withUnsafeMutableBytes(of: &address.sun_path) { raw in
  let bytes = Array(socketPath.utf8)
  for (i, b) in bytes.enumerated() { raw[i] = b }
  raw[bytes.count] = 0
}
unlink(socketPath)
let bound = withUnsafePointer(to: &address) {
  $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
}
guard bound == 0, listen(listener, 8) == 0 else { log("bind or listen failed: \(errno)"); exit(70) }

try? "\(getpid())\n".write(toFile: pidPath, atomically: true, encoding: .utf8)
log("listening pid=\(getpid())")

func serve(_ client: Int32) {
  var pending = Data()
  var buffer = [UInt8](repeating: 0, count: 4096)
  while true {
    let n = read(client, &buffer, buffer.count)
    if n <= 0 { break }
    pending.append(contentsOf: buffer[0..<n])
    while let newline = pending.firstIndex(of: 0x0A) {
      let line = String(decoding: pending[pending.startIndex..<newline], as: UTF8.self)
      pending.removeSubrange(pending.startIndex...newline)
      let echo = (try? JSONEncoder().encode(line)).flatMap { String(data: $0, encoding: .utf8) } ?? "\"\""
      let reply = Array("{\"ok\":true,\"echo\":\(echo)}\n".utf8)
      _ = reply.withUnsafeBufferPointer { write(client, $0.baseAddress, $0.count) }
      log("echoed \(line.utf8.count) bytes")
    }
  }
  close(client)
}

Thread.detachNewThread {
  while true {
    let client = accept(listener, nil, nil)
    if client < 0 { continue }
    Thread.detachNewThread { serve(client) }
  }
}

dispatchMain()
