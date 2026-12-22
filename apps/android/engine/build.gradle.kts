import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// The real engine client: the screens' `EngineClient` over the shared phone core (native/phone-core) and its Kotlin
// binding. A module of its own so :shared builds, and its JVM tests and pictures run, without the native library.
//
// The binding and the core's .so files are built in CI, never here (`.github/workflows/android-engine.yml`):
//   phonecore/kotlin/   `uniffi-bindgen generate --language kotlin` over the built library
//   phonecore/jniLibs/  `cargo ndk -t arm64-v8a -t armeabi-v7a -t x86_64 -o phonecore/jniLibs build --release`
plugins {
    alias(libs.plugins.android.library)
}

android {
    namespace = "com.waifucave.moss.phone.engine"
    compileSdk = 37
    defaultConfig {
        minSdk = 26
        // :shared's real flavour: the engine client is the real build's alone.
        missingDimensionStrategy("engine", "real")
        consumerProguardFiles("consumer-rules.pro")
    }
    // With AGP 9's built-in Kotlin, Kotlin sources are added to the source set's `kotlin` directories.
    sourceSets.getByName("main").kotlin.directories += "phonecore/kotlin"
    sourceSets.getByName("main").jniLibs.directories += "phonecore/jniLibs"
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions {
        unitTests {
            isReturnDefaultValues = true
            // Each test's name and result in the job's log, so a run shows which rows passed.
            all { it.testLogging { events("passed", "failed", "skipped") } }
        }
    }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    implementation(libs.firebase.messaging)
    api(project(":shared"))
    // The binding calls the core through JNA (the aar carries JNA's own native part for each ABI).
    implementation(libs.jna) { artifact { type = "aar" } }
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    testImplementation(libs.junit)
    // The pairing screen's QR decoder is :shared's; its test makes a code with ZXing's writer.
    testImplementation(libs.zxing.core)
    testImplementation(libs.kotlinx.coroutines.test)
}
