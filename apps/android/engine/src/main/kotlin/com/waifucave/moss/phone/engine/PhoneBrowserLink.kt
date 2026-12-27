package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.browser.PhoneBrowser
import com.waifucave.moss.phonecore.Connection
import com.waifucave.moss.phonecore.PhoneBrowserItem
import kotlinx.coroutines.flow.flow

/** Only the active host's reader consumes browser.phone. The core orders the stream boundary before the next request. */
internal suspend fun PhoneBrowser.readFrom(link: Connection) {
    serve(flow {
        while (true) {
            when (val item = link.nextPhoneItem() ?: break) {
                is PhoneBrowserItem.Request -> emit(item.json)
                is PhoneBrowserItem.StreamEnded -> emit(null)
            }
        }
    }) { link.sendPhoneMessage(it) }
}
