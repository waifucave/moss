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

// What each app's release is made of (`phoneParts`): the licences in Settings, About are made from it (scripts/release/phone-notices.ts, the workflow
// "phone licences"), and every build of the real app compares it with the list they were made from, so a new part without a licence is a red build.
subprojects {
    if (name != "moss" && name != "code") return@subprojects
    val app = name
    val kept = rootDir.resolve("../licences/android-$app.txt")
    val made = layout.buildDirectory.file("phone-parts.txt")
    afterEvaluate {
        val classpath = configurations.getByName("realReleaseRuntimeClasspath").incoming.resolutionResult.rootComponent
        val parts = classpath.map { root ->
            val seen = sortedSetOf<String>()
            val met = hashSetOf<Any>()
            val open = ArrayDeque(listOf(root))
            while (open.isNotEmpty()) {
                val one = open.removeFirst()
                if (!met.add(one.id)) continue
                (one.id as? org.gradle.api.artifacts.component.ModuleComponentIdentifier)?.let { seen.add("${it.group}:${it.module}:${it.version}") }
                for (d in one.dependencies) if (d is org.gradle.api.artifacts.result.ResolvedDependencyResult) open.add(d.selected)
            }
            seen.toList()
        }
        tasks.register("phoneParts") {
            inputs.property("parts", parts)
            outputs.file(made)
            doLast { made.get().asFile.writeText(parts.get().joinToString("\n", postfix = "\n")) }
        }
        val check = tasks.register("checkLicences") {
            inputs.property("parts", parts)
            inputs.files(kept)
            doLast {
                val now = parts.get()
                val then = if (kept.exists()) kept.readLines().filter { it.isNotBlank() } else emptyList()
                val new = now - then.toSet()
                val gone = then - now.toSet()
                if (new.isNotEmpty() || gone.isNotEmpty()) throw GradleException("The licences of $app are not the ones of what it is built from. New: ${new.ifEmpty { listOf("none") }.joinToString()}. Gone: ${gone.ifEmpty { listOf("none") }.joinToString()}. " +
                    "Run the workflow \"phone licences\" on this branch and commit the lists it prints (apps/licences).")
            }
        }
        for (build in listOf("preRealReleaseBuild", "preRealDebugBuild")) tasks.named(build) { dependsOn(check) }
    }
}
