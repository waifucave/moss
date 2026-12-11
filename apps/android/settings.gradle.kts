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
        // Kotlin's plugins come from Maven Central only (its Google mirror first, against Central's 429s on CI, then Central
        // itself), never the Gradle Plugin Portal: the Portal serves its own plugin marker poms, whose bytes differ from
        // Central's (org.jetbrains.kotlin.android and .plugin.compose 2.1.20), so a run that fell through to it failed
        // dependency verification. One repository per plugin: what verification-metadata.xml recorded. With Kotlin built
        // into AGP 9 the kotlin-android plugin is gone; what is still resolved here is the Compose compiler plugin's marker
        // and the Kotlin Gradle plugin AGP runs, both group org.jetbrains.kotlin*, so the same rule covers them.
        // Roborazzi's plugin is taken from the mirror too: Central answered its marker pom with 429 on CI, on every cold run
        // of a day. The mirror serves the same bytes; Central stays its fallback.
        maven("https://maven-central.storage-download.googleapis.com/maven2") {
            name = "MavenCentralMirror"
            content {
                includeGroupByRegex("org\\.jetbrains\\.kotlin(\\..*)?")
                includeGroup("io.github.takahirom.roborazzi")
            }
        }
        mavenCentral()
        gradlePluginPortal {
            content { excludeGroupByRegex("org\\.jetbrains\\.kotlin(\\..*)?") }
        }
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        // Google's mirror of Maven Central, for Robolectric's and Roborazzi's artifacts only (the ones Central throttled on
        // CI with 429): every other group comes from Google's and Central's own repositories. Central stays their fallback.
        maven("https://maven-central.storage-download.googleapis.com/maven2") {
            name = "MavenCentralMirror"
            content {
                includeGroup("org.robolectric")
                includeGroup("io.github.takahirom.roborazzi")
            }
        }
        mavenCentral()
    }
}

rootProject.name = "moss-android"
// The shared library (models, the engine client and its fake, every screen) and the two apps built from it.
include(":shared", ":moss", ":code")
// The real engine client over the shared core (native/phone-core), apart so :shared builds and tests without the native library.
include(":engine")
