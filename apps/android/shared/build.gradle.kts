import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.roborazzi)
}

android {
    namespace = "com.waifucave.moss.phone"
    compileSdk = 37
    defaultConfig {
        // Android 8.0. See apps/android/README.md for why.
        minSdk = 26
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true }
    // The engine client the screens run on: `real` (the real build's: no fake client, no sample data, nothing read from an
    // Intent) or `fake` (FakeEngineClient, SampleData and FakeLaunch, for pictures, JVM tests and the fake build). The
    // apps' flavours of the same name pick the matching one.
    flavorDimensions += "engine"
    productFlavors {
        create("real") { dimension = "engine" }
        create("fake") { dimension = "engine" }
    }
    testOptions {
        // The tests' own target, unchanged by AGP 9 (which would default it to compileSdk): minSdk, as before. Robolectric
        // runs the SDK each test's @Config names (35).
        targetSdk = 26
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.systemProperty("robolectric.pixelCopyRenderMode", "hardware")
                it.maxHeapSize = "3g"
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
    implementation(libs.androidx.core.ktx)
    api(libs.androidx.activity.compose)
    api(platform(libs.compose.bom))
    api(libs.compose.ui)
    api(libs.compose.ui.graphics)
    api(libs.compose.foundation)
    api(libs.compose.material3)
    implementation(libs.compose.icons.extended)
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
