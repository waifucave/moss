package com.waifucave.moss.phone

import com.waifucave.moss.phone.ui.PhoneWords
import com.waifucave.moss.phone.ui.failure
import com.waifucave.moss.phone.ui.phoneText
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PhoneWordsTest {
    @Test fun regionalJapaneseAndEnglishFallback() {
        assertEquals("ja", PhoneWords.resolve("system", "ja-JP"))
        assertEquals("en", PhoneWords.resolve("system", "fr-FR"))
        assertEquals("en", PhoneWords.resolve("en", "ja-JP"))
        assertEquals("ja", PhoneWords.resolve("ja", "en-GB"))
    }

    @Test fun bundledWordsAndOnePassSubstitution() {
        val app = RuntimeEnvironment.getApplication()
        PhoneWords.bind(app, "ja-JP")
        try {
            assertEquals("設定", phoneText("Settings"))
            assertEquals("Walksからのページ", phoneText("Page from {0}", "Walks"))
            assertEquals("このタブを操作中です。操作を返すまでエージェントは待機します。",
                phoneText(com.waifucave.moss.phone.vm.TabWatchModel.holdingWords))
            assertEquals("操作を返す", phoneText("Give back"))
            assertEquals("Unknown UI word", phoneText("Unknown UI word"))
            assertEquals("100%のFolder {1}", phoneText("{0} on {1}", "Folder {1}", "100%"))
            assertEquals("Settingsにメッセージ", phoneText("Message {0}", "Settings"))
            val body = "Your account with North has no credit left or has reached its spending limit. Add credit there, or choose another model. North said: Contact {0}."
            assertEquals(true, PhoneWords.failure("billing", body).endsWith("Northからのメッセージ：Contact {0}."))
            assertEquals("Northからの応答が途絶えました。もう一度お試しください。", PhoneWords.failure("network", "North stopped answering. Try again."))
            assertEquals(true, PhoneWords.failure("history_still_invalid", "This chat is still too long. Send just the details you need in a new chat.").startsWith("このチャットはまだ長すぎます。"))
            assertEquals(body, PhoneWords.failure("future", body))
            assertEquals(body, PhoneWords.failure(null, body))
            PhoneWords.choose("en")
            assertEquals(body, PhoneWords.failure("billing", body))
            assertEquals("en", app.getSharedPreferences("moss.phone", 0).getString("language", null))
            assertEquals("Folder {1} on 100%", phoneText("{0} on {1}", "Folder {1}", "100%"))
            assertEquals("Settings", phoneText("Settings"))
        } finally {
            PhoneWords.choose("system")
            PhoneWords.bind(app, "en")
        }
    }
}
