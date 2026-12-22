// swift-tools-version:5.9
import PackageDescription

// The measured core of the macOS remote-control host: capture, encode, decode, input,
// and a glass-to-glass harness that runs on a CI runner.
let package = Package(
    name: "ScreenHost",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "ScreenCore", targets: ["ScreenCore"]),
        .executable(name: "screen-harness", targets: ["ScreenHarness"]),
        .executable(name: "moss-screen", targets: ["MossScreen"]),
        .executable(name: "moss-guide", targets: ["MossGuide"]),
    ],
    targets: [
        .target(name: "ScreenCore"),
        .target(name: "ScreenGuide", dependencies: ["ScreenCore"]),
        .executableTarget(name: "ScreenHarness", dependencies: ["ScreenCore", "ScreenGuide"]),
        .executableTarget(name: "MossScreen", dependencies: ["ScreenCore", "ScreenGuide"]),
        .executableTarget(name: "MossGuide", dependencies: ["ScreenGuide"]),
        .testTarget(name: "ScreenCoreTests", dependencies: ["ScreenCore"]),
    ],
    swiftLanguageVersions: [.v5]
)
