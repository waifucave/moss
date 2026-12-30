package com.waifucave.moss.phone.ui

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.model.PairingLink
import com.waifucave.moss.phone.vm.PairingModel
import kotlinx.coroutines.launch

/**
 * Where a pairing link the system opened (an Android App Link, from the phone's own Camera) waits for the app. The activity
 * offers what its Intent carries ([PairingLink.fromIntent]); [PairingLinkEffect] takes it once the app knows whether it is
 * paired. Held in memory, the newest link only, and logged nowhere.
 */
class PairingLinkInbox {
    var pending by mutableStateOf<String?>(null)
        internal set

    fun offer(link: String?) { if (link != null) pending = link }
}

/**
 * Takes the link out of an Intent the activity was started or re-entered with, and clears it there: the link is a secret like
 * the QR's text, so it is not left in the Intent the task keeps (recents, a restart of the activity). Only a VIEW intent's
 * address is offered ([PairingLink.fromIntent]); nothing else any app starts the activity with is read.
 */
fun takePairingLink(intent: android.content.Intent?, links: PairingLinkInbox) {
    if (intent == null) return
    links.offer(PairingLink.fromIntent(intent.action, intent.dataString))
    intent.data = null
    intent.action = null
}

/**
 * Hands a waiting pairing link to the pairing flow, which goes on with it as with a scan, where the in-app scanner would be on
 * screen: once the check "is this phone paired" has answered (at the start, and each time the app comes to the front), and only
 * while it is not. A phone that is already paired is told to unpair first, so a link can never
 * replace the paired computer; a link reaches no screen other than the pairing one.
 */
@Composable
fun PairingLinkEffect(links: PairingLinkInbox, paired: Boolean?, pairing: PairingModel, appName: String) {
    var alreadyPaired by remember { mutableStateOf(false) }
    val link = links.pending
    // Its own scope: taking the link out of the inbox starts the effect anew, which would end a pairing that ran inside it.
    val scope = rememberCoroutineScope()
    LaunchedEffect(link, paired, pairing.restoring) {
        if (link == null || paired == null || pairing.restoring) return@LaunchedEffect
        links.pending = null
        if (paired) alreadyPaired = true else scope.launch { if (!pairing.opened(link)) alreadyPaired = true }
    }
    if (alreadyPaired) {
        AlertDialog(
            onDismissRequest = { alreadyPaired = false },
            title = { Text(phoneText("Already paired")) },
            text = { Text(phoneText("{0} is already paired. To add another environment, open Settings and choose Add an environment.", appName)) },
            confirmButton = { TextButton(onClick = { alreadyPaired = false }) { Text("OK") } },
        )
    }
}
