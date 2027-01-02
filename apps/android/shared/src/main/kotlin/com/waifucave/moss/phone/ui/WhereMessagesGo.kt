package com.waifucave.moss.phone.ui

import android.content.Context
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.model.PhoneRelease

/**
 * Before anything can be sent: what a person writes goes to the AI company they chose on their environment. Once per app on a phone; it says yes for this
 * phone only, so it is kept with the app and not with the pairing. The demo and the sample build send nothing and don't ask.
 */
internal object WhereMessagesGo {
    private const val KEY = "messages-go-agreed"
    private fun kept(context: Context) = context.getSharedPreferences("moss.phone", Context.MODE_PRIVATE)
    fun agreed(context: Context) = kept(context).getBoolean(KEY, false)
    fun agree(context: Context) = kept(context).edit().putBoolean(KEY, true).apply()
}

@Composable
internal fun WhereMessagesGoPage(app: PhoneApp, agree: () -> Unit) {
    val links = LocalUriHandler.current
    DaybreakPage(app, Daybreak.Welcome, phoneText("Where your messages go"),
        phoneText("What you write, say or attach goes to your environment. From there it goes to the AI company you chose on it.")) {
        Button(onClick = agree, modifier = Modifier.fillMaxWidth().testTag("messages-go-agree")) { Text(phoneText("Agree and continue")) }
        TextButton(onClick = { links.openUri(PhoneRelease.privacyPolicy) }) { Text(phoneText("Privacy policy")) }
    }
}
