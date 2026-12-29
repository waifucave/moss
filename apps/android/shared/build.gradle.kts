import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.roborazzi)
    alias(libs.plugins.ksp)
}

// What the owner decides for both systems' apps, in one file (its $comment says what each is).
@Suppress("UNCHECKED_CAST")
val phoneRelease = groovy.json.JsonSlurper().parse(rootDir.resolve("../ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Resources/phone-release.json")) as Map<String, Any>
fun quoted(text: String) = "\"" + text.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

android {
    namespace = "com.waifucave.moss.phone"
    compileSdk = 37
    defaultConfig {
        // Android 8.0. See apps/android/README.md for why.
        minSdk = 26
        buildConfigField("String", "PRIVACY_POLICY", quoted(phoneRelease.getValue("privacyPolicy") as String))
        buildConfigField("boolean", "DEMO", (phoneRelease.getValue("demo") as Boolean).toString())
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true; buildConfig = true }
    // The demo's made-up content is one file for both systems.
    sourceSets.getByName("main").assets.directories += "../../ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Resources/Demo"
    // The engine client the screens run on: `real` (the real build's: no fake client, no sample data, nothing read from an
    // Intent) or `fake` (FakeEngineClient, SampleData and FakeLaunch, for pictures, JVM tests and the fake build). The
    // apps' flavours of the same name pick the matching one.
    flavorDimensions += "engine"
    productFlavors {
        val address = phoneRelease.getValue("reportAddress") as String
        create("real") {
            dimension = "engine"
            buildConfigField("String", "REPORT_ADDRESS", quoted(address))
        }
        // The pictures and the tests show the report before anybody has decided where it goes.
        create("fake") {
            dimension = "engine"
            buildConfigField("String", "REPORT_ADDRESS", quoted(address.ifEmpty { "https://reports.example/" }))
        }
    }
    testOptions {
        // The tests' own target, unchanged by AGP 9 (which would default it to compileSdk): minSdk, as before. Robolectric
        // runs the SDK each test's @Config names (35).
        targetSdk = 26
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.systemProperty("robolectric.pixelCopyRenderMode", "hardware")
                it.systemProperty("moss.notificationCycles", providers.gradleProperty("notificationCycles").getOrElse("1"))
                it.maxHeapSize = "3g"
                // The job's log is the evidence: each test's line, and what it prints.
                it.testLogging {
                    events("passed", "failed", "skipped")
                    showStandardStreams = true
                    exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
                }
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
        optIn.addAll(
            "androidx.compose.material3.ExperimentalMaterial3Api",
            "androidx.compose.foundation.ExperimentalFoundationApi",
            "androidx.compose.foundation.layout.ExperimentalLayoutApi",
        )
    }
}

roborazzi {
    outputDir.set(layout.buildDirectory.dir("outputs/roborazzi"))
}

dependencies {
    // Per-owner profiles and an isolated script world for the built-in browser.
    implementation("androidx.webkit:webkit:1.16.0")
    implementation(libs.androidx.core.ktx)
    api(libs.androidx.activity.compose)
    api(platform(libs.compose.bom))
    api(libs.compose.ui)
    api(libs.compose.ui.graphics)
    api(libs.compose.foundation)
    api(libs.compose.material3)
    implementation("com.google.maps.android:maps-compose:8.4.0")
    // A bot's interactive reply (OpenUI Lang) drawn natively: the renderer, and the processor that turns the annotated
    // components into the handles the library lists (the Kotlin compiler's own jar runs with it, at the build's Kotlin).
    implementation(libs.openui.compose)
    // Formulas in a reply, drawn in Compose with KaTeX's fonts.
    implementation(libs.latex.renderer)
    implementation(libs.latex.fonts.katex)
    ksp(libs.openui.ksp)
    ksp(libs.kotlin.compiler.embeddable)
    api(libs.kotlinx.coroutines.android)
    // The pairing screen's camera and QR reader (PairingScanner.kt).
    implementation(libs.androidx.camera.core)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)
    implementation(libs.zxing.core)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.ext.junit)
    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.compose.ui.test.junit4)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    debugImplementation(libs.compose.ui.test.manifest)
}
