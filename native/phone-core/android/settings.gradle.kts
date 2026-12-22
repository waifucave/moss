// The Android proof (lane PC, proof B): a library module with the generated bindings and the core's .so, and an
// instrumented test run in an emulator on GitHub's Linux runner (.github/workflows/phone-core.yml).
// Google's mirror of Maven Central is asked before Central for everything Central serves: Central answers the shared CI
// runners with 429, the mirror serves the same bytes. Central stays the fallback (what the mirror lacks answers 404).
pluginManagement {
    repositories {
        google()
        maven("https://maven-central.storage-download.googleapis.com/maven2") { name = "MavenCentralMirror" }
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositories {
        google()
        maven("https://maven-central.storage-download.googleapis.com/maven2") { name = "MavenCentralMirror" }
        mavenCentral()
    }
}
rootProject.name = "moss-phone-core"
