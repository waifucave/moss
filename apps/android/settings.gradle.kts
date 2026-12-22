pluginManagement {
    repositories {
        // Google's Maven for its own groups only, as new Android Studio projects have it. Unfiltered, every other plugin
        // artifact (Roborazzi's and its dependencies) was asked of Google first, and Gradle stops at a non-404 error
        // there instead of trying the next repository: the plugin was then "not found" on a cold cache.
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        // Everything Maven Central serves is asked of Google's mirror of it first, then of Central itself: Central answers
        // the shared CI runners with 429 (a plugin marker, kotlin-stdlib, the Kotlin Gradle plugin), the mirror serves the
        // same bytes, so verification-metadata.xml holds for both. What the mirror lacks answers 404 and falls through.
        maven("https://maven-central.storage-download.googleapis.com/maven2") { name = "MavenCentralMirror" }
        mavenCentral()
        // Kotlin's plugins never come from the Gradle Plugin Portal: it serves its own plugin marker poms, whose bytes
        // differ from Central's (org.jetbrains.kotlin.android and .plugin.compose 2.1.20), so a run that fell through to it
        // failed dependency verification. With Kotlin built into AGP 9, what is still resolved is the Compose compiler
        // plugin's marker and the Kotlin Gradle plugin AGP runs, both group org.jetbrains.kotlin*. The Portal stays last for
        // the plugins only it serves.
        // The KSP plugin's marker is Central's too (its group is the same trap), so the Portal never serves it either.
        gradlePluginPortal {
            content {
                excludeGroupByRegex("org\\.jetbrains\\.kotlin(\\..*)?")
                excludeGroup("com.google.devtools.ksp")
            }
        }
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        // Google's mirror of Maven Central first for everything Central serves (Central answers CI's runners with 429;
        // the mirror serves the same bytes), Central itself as the fallback.
        maven("https://maven-central.storage-download.googleapis.com/maven2") { name = "MavenCentralMirror" }
        mavenCentral()
    }
}

rootProject.name = "moss-android"
// The shared library (models, the engine client and its fake, every screen) and the two apps built from it.
include(":shared", ":moss", ":code")
// The real engine client over the shared core (native/phone-core), apart so :shared builds and tests without the native library.
include(":engine")
