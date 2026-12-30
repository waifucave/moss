package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.BuildConfig

/** What the owner decides for both systems' apps (phone-release.json, named in shared/build.gradle.kts). */
object PhoneRelease {
    /** Where a reported answer goes: `https://` takes it from inside the app, `mailto:` opens the mail app; empty: nothing can be reported. */
    val reportAddress: String get() = BuildConfig.REPORT_ADDRESS
    val privacyPolicy: String get() = BuildConfig.PRIVACY_POLICY
    /** The first screen offers "Try a demo". */
    val demo: Boolean get() = BuildConfig.DEMO

    /** `theirs` is a later version than `own`; anything that isn't three numbers is no answer. */
    fun isLater(theirs: String?, own: String): Boolean {
        fun numbers(text: String) = text.split('.').map { it.toIntOrNull() ?: return null }.takeIf { it.size == 3 }
        val a = numbers(theirs ?: return false) ?: return false
        val b = numbers(own) ?: return false
        for (i in 0..2) if (a[i] != b[i]) return a[i] > b[i]
        return false
    }
}
