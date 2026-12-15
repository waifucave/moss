package com.waifucave.moss.phone.ui

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.waifucave.moss.phone.model.PairingLink
import com.waifucave.moss.phone.vm.PairingModel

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
 * Hands a waiting pairing link to the pairing flow (which only asks the person, and dials after their yes), where the in-app scanner would be on screen: once the check "is this phone
 * paired" has answered, and only while it is not. A phone that is already paired is told to unpair first, so a link can never
 * replace the paired computer; a link reaches no screen other than the pairing one.
 */
@Composable
fun PairingLinkEffect(links: PairingLinkInbox, paired: Boolean?, pairing: PairingModel, appName: String) {
    var alreadyPaired by remember { mutableStateOf(false) }
    val link = links.pending
    LaunchedEffect(link, paired) {
        if (link == null || paired == null) return@LaunchedEffect
        links.pending = null
        if (paired) alreadyPaired = true else pairing.opened(link)
    }
    if (alreadyPaired) {
        AlertDialog(
            onDismissRequest = { alreadyPaired = false },
            title = { Text("Already paired") },
            text = { Text("$appName is already paired with a computer. To pair with another one, unpair in Settings first, then scan its code.") },
            confirmButton = { TextButton(onClick = { alreadyPaired = false }) { Text("OK") } },
        )
    }
}
