import Foundation

/// A part built into this app: another program's code, linked in under an entry of its own, `moss_part_<name>` (scripts/bundled-binaries.ts). It runs as a
/// process of its own, so nothing of the screen helper runs in it, and macOS sees MOSS Screen: one program, one pair of permissions.
enum Part {
    private typealias Entry = @convention(c) (Int32, UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>) -> Int32

    /// Ends with the part, or with 64 when this build has none of that name.
    static func run(_ name: String?) -> Never {
        guard let name, let entry = entry(of: name) else {
            FileHandle.standardError.write(Data("moss-screen: this build has no such part\n".utf8))
            exit(64)
        }
        exit(entry(CommandLine.argc, CommandLine.unsafeArgv))
    }

    private static func entry(of name: String) -> Entry? {
        guard !name.isEmpty, name.count <= 32, name.allSatisfy({ ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "_" }),
              let found = dlsym(UnsafeMutableRawPointer(bitPattern: -5), "moss_part_" + name) else { return nil } // RTLD_MAIN_ONLY: this program itself, never a library
        return unsafeBitCast(found, to: Entry.self)
    }
}
