// swift-tools-version: 6.0
import PackageDescription

// The real engine client of the iPhone apps (lane IW), in pure Swift: `CoreEngineClient` implements MossPhoneKit's
// `EngineClient` over `CoreLink`, a small mirror of the phone core's binding. It builds and tests without the core (the
// core's XCFramework is built only in CI); `MossEngineCore` (its own package) conforms the core's binding to `CoreLink`
// and holds the Keychain store the core keeps its keys in.
// `NonisolatedNonsendingByDefault`: an async function of no actor stays where its caller is (the client's own queue) and never goes through Swift's
// shared threads, which the system can hold.
let package = Package(
    name: "MossEngineClient",
    platforms: [.iOS("27.0")],
    products: [.library(name: "MossEngineClient", targets: ["MossEngineClient"])],
    dependencies: [.package(path: "../MossPhoneKit")],
    targets: [
        .target(
            name: "MossEngineClient",
            dependencies: [.product(name: "MossPhoneKit", package: "MossPhoneKit")],
            swiftSettings: [.swiftLanguageMode(.v5), .enableUpcomingFeature("NonisolatedNonsendingByDefault")]
        ),
        .testTarget(
            name: "MossEngineClientTests",
            dependencies: ["MossEngineClient", .product(name: "MossPhoneKit", package: "MossPhoneKit")],
            swiftSettings: [.swiftLanguageMode(.v5), .enableUpcomingFeature("NonisolatedNonsendingByDefault")]
        ),
    ]
)
