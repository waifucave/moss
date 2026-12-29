// swift-tools-version: 6.0
import PackageDescription

// The code both iPhone apps share: the models, the engine-client protocol and its in-memory fake, the pairing
// flow, the card views and the theme. No networking: lane PC's shared core will implement `EngineClient`.
//
// A bot's reply may hold an `openui-lang` block (OpenUI Lang, https://github.com/thesysdev/openui, MIT): it is drawn
// natively with OpenUI's own SwiftUI renderer (`OpenUI`) and judged drawable with its parser (`OpenUILang`), over the
// same catalogue the desktop draws (plugins/moss/plugins/conversation/openui-spec.json). The exact version is pinned,
// and Package.resolved pins swift-syntax, which builds OpenUI's macros (nothing of it ships in the app).
//
// A formula in a reply is drawn by SwiftMath (https://github.com/mgriebling/SwiftMath, MIT) with CoreText, no web page. The
// maths fonts it carries are under the GUST font licence and the SIL Open Font License; their texts are in its bundle.
let package = Package(
    name: "MossPhoneKit",
    defaultLocalization: "en",
    platforms: [.iOS("27.0")],
    products: [.library(name: "MossPhoneKit", targets: ["MossPhoneKit"])],
    dependencies: [
        .package(url: "https://github.com/thesysdev/openui", exact: "1.3.0"),
        .package(url: "https://github.com/mgriebling/SwiftMath", exact: "1.8.1"),
    ],
    targets: [
        .target(
            name: "MossPhoneKit",
            dependencies: [
                .product(name: "OpenUI", package: "openui"),
                .product(name: "OpenUILang", package: "openui"),
                .product(name: "SwiftMath", package: "SwiftMath"),
            ],
            resources: [.process("Resources/Words"), .process("Resources/AgentMarks.xcassets"), .copy("Resources/living-bots.js"), .copy("Resources/shard-bots.js"), .copy("Resources/session-icons.json"), .copy("Resources/licences.json"), .copy("Resources/phone-release.json"), .copy("Resources/Demo/demo.json"), .copy("Resources/tab-page-script.js")],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(
            name: "MossPhoneKitTests",
            dependencies: [
                "MossPhoneKit",
                .product(name: "OpenUI", package: "openui"),
                .product(name: "OpenUILang", package: "openui"),
            ],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)
