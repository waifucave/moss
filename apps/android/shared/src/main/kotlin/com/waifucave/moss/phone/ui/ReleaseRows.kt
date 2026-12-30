package com.waifucave.moss.phone.ui

import android.content.Context
import android.os.Build
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.PhoneRelease
import com.waifucave.moss.phone.vm.SettingsModel

/** A copy from a website has no shop that brings it the next version. */
internal fun fromShop(context: Context): Boolean {
    val by = runCatching {
        if (Build.VERSION.SDK_INT >= 30) context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
        else @Suppress("DEPRECATION") context.packageManager.getInstallerPackageName(context.packageName)
    }.getOrNull()
    return by == "com.android.vending"
}

/**
 * The environment keeps itself up to date and says its version as the phone connects: a later one there means that there may be one of this app too. No server
 * is asked, so it only offers to look. Settings shows it first; a copy from Google Play shows nothing, since the shop brings the next version.
 */
@Composable
internal fun NewerVersionRow(model: SettingsModel) {
    val context = LocalContext.current
    val links = LocalUriHandler.current
    val c = MossTheme.colors
    val there by produceState<String?>(null, model, model.computer?.id) { value = runCatching { model.client.environmentVersion() }.getOrNull() }
    if (!PhoneRelease.isLater(there, model.version) || remember { fromShop(context) }) return
    SettingsGroup {
        Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { links.openUri(DOWNLOADS) }.testTag("settings-newer").heightIn(min = 60.dp)
            .padding(start = 18.dp, end = 16.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(phoneText("Look for a newer version"), style = MossType.body, color = c.text)
                Text(phoneText("Your environment has {0}, this app {1}.", there, model.version), style = MossType.footnote, color = c.secondary)
            }
            Icon(MossIcon.ChevronRight.vector, null, Modifier.size(20.dp), tint = c.secondary)
        }
    }
    Spacer(Modifier.height(16.dp))
}

private const val DOWNLOADS = "https://moss.waifucave.com/#phones"

/** The privacy policy's page, in Settings, About. */
@Composable
internal fun PrivacyPolicyRow() {
    val links = LocalUriHandler.current
    val c = MossTheme.colors
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { links.openUri(PhoneRelease.privacyPolicy) }.testTag("settings-privacy-policy")
        .heightIn(min = 54.dp).padding(start = 18.dp, end = 16.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(phoneText("Privacy policy"), Modifier.weight(1f), style = MossType.body, color = c.text)
        Icon(MossIcon.ChevronRight.vector, null, Modifier.size(20.dp), tint = c.secondary)
    }
}
