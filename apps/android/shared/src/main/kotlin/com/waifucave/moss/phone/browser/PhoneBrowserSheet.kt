package com.waifucave.moss.phone.browser

import android.net.Uri
import android.view.ViewGroup
import android.webkit.WebView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.waifucave.moss.phone.ui.FadingText
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.MossType
import com.waifucave.moss.phone.ui.phoneText
import com.waifucave.moss.phone.vm.TabWatchModel

/** The actual page, including its own keyboard, scroll and selection. Back and Done release the hold. */
@Composable
fun PhoneBrowserSheet(host: PhoneBrowser) {
    val tab = host.presented.firstOrNull() ?: return
    key(tab) {
        val leave = { host.leave(tab) }
        Dialog(onDismissRequest = leave, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
            MossTheme {
                BrowserSurface(tab.web, tab.title, Uri.parse(tab.url).host, tab.loading, tab.notice,
                    tab.held, tab.adopted, { tab.hold(false) }, leave)
            }
        }
    }
}

@Composable
fun BrowserSurface(
    web: WebView, title: String, host: String?, loading: Boolean, notice: String?,
    held: Boolean, adopted: Boolean, giveBack: () -> Unit, done: () -> Unit,
) {
    val c = MossTheme.colors
    Box(Modifier.fillMaxSize().background(c.background).safeDrawingPadding().imePadding(), contentAlignment = Alignment.Center) {
        Column(Modifier.widthIn(max = 960.dp).fillMaxSize().padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    FadingText(title.ifBlank { phoneText("Browser") }, MossType.name, c.text)
                    if (host != null) FadingText(host, MossType.footnote, c.secondary)
                }
                TextButton(onClick = done) { Text(phoneText("Done")) }
            }
            Box(Modifier.fillMaxWidth().weight(1f).clip(RoundedCornerShape(12.dp))) {
                AndroidView(
                    modifier = Modifier.fillMaxSize().testTag("phone-tab"),
                    onReset = null,
                    factory = { context ->
                        (web.parent as? ViewGroup)?.removeView(web)
                        (web.context as? android.content.MutableContextWrapper)?.baseContext = context
                        web
                    },
                    onRelease = { view ->
                        (view.context as? android.content.MutableContextWrapper)?.baseContext = view.context.applicationContext
                    },
                )
                if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
            }
            if (notice != null) Text(phoneText(notice), style = MossType.footnote, color = c.secondary)
            if (adopted) {
                Text(phoneText("The link ended. This tab will close when you leave."), style = MossType.footnote, color = c.secondary)
            } else if (held) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(phoneText(TabWatchModel.holdingWords), Modifier.weight(1f), style = MossType.footnote, color = c.secondary)
                    OutlinedButton(onClick = giveBack, modifier = Modifier.testTag("phone-tab-give-back")) { Text(phoneText("Give back")) }
                }
            }
        }
    }
}
