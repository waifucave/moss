plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    // Kotlin is built into AGP 9; declaring Kotlin's Compose compiler plugin here also sets the Kotlin Gradle plugin AGP
    // runs to its version (libs.versions.toml `kotlin`).
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.roborazzi) apply false
}
