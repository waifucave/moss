import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "com.waifucave.moss.android"
    compileSdk = 37
    defaultConfig {
        applicationId = "com.waifucave.moss.android"
        minSdk = 26
        targetSdk = 35
        versionCode = rootProject.extra["mossBuild"] as Int
        versionName = rootProject.extra["mossVersion"] as String
        manifestPlaceholders["mossBuiltAt"] = rootProject.extra["mossBuiltAt"] as String
        manifestPlaceholders["mossCommit"] = rootProject.extra["mossCommit"] as String
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    // Which engine client the app runs on: `real`, the shared core over the link to the person's computer (anything a
    // person runs), or `fake`, the in-memory sample (pictures of a running app, no native library needed).
    flavorDimensions += "engine"
    productFlavors {
        create("real") {
            dimension = "engine"
            manifestPlaceholders["mapsAndroidKey"] = providers.environmentVariable("MOSS_ANDROID_MAPS_KEY").orElse("").get()
        }
        create("fake") { dimension = "engine" }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true }
    // Watching and driving the runner's screen over the real connection: the same row in both apps.
    sourceSets.getByName("androidTestReal").kotlin.directories += "../screenTest"
    // What the system does to a running app: the same row in both apps.
    sourceSets.getByName("androidTestFake").kotlin.directories += "../changesTest"
    // The browser suite runs in a second emulator with a current WebView, beside the API 34 suite.
    if (providers.gradleProperty("phoneBrowserSuite").isPresent) {
        sourceSets.getByName("androidTest").kotlin.directories += "../browserTest"
    }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    implementation(project(":shared"))
    "realImplementation"(project(":engine"))
    // The real build's instrumented proof in an emulator (.github/workflows/android-engine.yml).
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.kotlinx.coroutines.test)
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    debugImplementation(libs.compose.ui.test.manifest)
}
