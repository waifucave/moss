import Foundation

/// A short process of MOSS Screen that macOS judges by MOSS Screen's own permissions, and not by those of the program that started it: the start disclaims
/// the starter's responsibility, as the engine's own start of the helper does (`packages/core/src/screen/process.ts`).
enum OwnProcess {
    struct Answer { var status: Int32; var output: Data }

    static func run(_ exe: URL, _ args: [String], seconds: Double) -> Answer {
        let none = Answer(status: -1, output: Data())
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") else { return none }
        let disclaim = unsafeBitCast(symbol, to: (@convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32).self)
        var fds: [Int32] = [-1, -1]
        guard pipe(&fds) == 0 else { return none }
        defer { close(fds[0]) }
        var attr: posix_spawnattr_t?, files: posix_spawn_file_actions_t?
        posix_spawnattr_init(&attr); posix_spawn_file_actions_init(&files)
        defer { posix_spawnattr_destroy(&attr); posix_spawn_file_actions_destroy(&files) }
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT))
        guard disclaim(&attr, 1) == 0 else { close(fds[1]); return none }
        posix_spawn_file_actions_addopen(&files, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_adddup2(&files, fds[1], 1)
        posix_spawn_file_actions_addopen(&files, 2, "/dev/null", O_WRONLY, 0)
        var argv: [UnsafeMutablePointer<CChar>?] = ([exe.path] + args).map { strdup($0) } + [nil]
        defer { argv.forEach { free($0) } }
        var env: [UnsafeMutablePointer<CChar>?] = [nil]
        var pid: pid_t = 0
        let started = posix_spawn(&pid, exe.path, &files, &attr, &argv, &env)
        close(fds[1])
        guard started == 0 else { return none }
        let child = pid, over = DispatchWorkItem { kill(child, SIGKILL) }
        DispatchQueue.global().asyncAfter(deadline: .now() + seconds, execute: over)
        let output = FileHandle(fileDescriptor: fds[0], closeOnDealloc: false).readDataToEndOfFile()
        var status: Int32 = 0
        while waitpid(child, &status, 0) < 0 && errno == EINTR {}
        over.cancel()
        return Answer(status: status, output: output)
    }

    /// One of macOS's own tools: its exit code (-1 when it didn't start) and what it said.
    static func tool(_ path: String, _ args: [String], seconds: Double) -> Answer {
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: path); p.arguments = args
        p.standardInput = FileHandle.nullDevice; p.standardOutput = out; p.standardError = out
        do { try p.run() } catch { return Answer(status: -1, output: Data()) }
        DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { if p.isRunning { p.terminate() } }
        let said = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return Answer(status: p.terminationStatus, output: said)
    }
}
