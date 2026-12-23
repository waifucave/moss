plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    // Kotlin is built into AGP 9; declaring Kotlin's Compose compiler plugin here also sets the Kotlin Gradle plugin AGP
    // runs to its version (libs.versions.toml `kotlin`).
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.roborazzi) apply false
}

// What this build is, for both apps: the repo's VERSION, a version code that only grows (the minutes since 2026-01-01 UTC), the commit
// and the time; Settings shows them. The iPhone apps are stamped the same way (apps/ios/Scripts/stamp.py).
val builtAt = System.getenv("MOSS_BUILT_AT")?.toLongOrNull() ?: (System.currentTimeMillis() / 1000)
extra["mossVersion"] = rootDir.resolve("../../VERSION").readText().trim()
extra["mossBuild"] = ((builtAt - 1_767_225_600L) / 60).toInt()
extra["mossBuiltAt"] = builtAt.toString()
extra["mossCommit"] = providers.exec {
    workingDir = rootDir
    commandLine("git", "rev-parse", "--short=8", "HEAD")
    isIgnoreExitValue = true
}.standardOutput.asText.map { it.trim() }.getOrElse("")
