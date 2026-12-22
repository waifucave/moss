package com.waifucave.moss.phone

import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.SampleData
import com.waifucave.moss.phone.model.*
import com.waifucave.moss.phone.ui.MarkdownParser
import com.waifucave.moss.phone.ui.basicPart
import com.waifucave.moss.phone.vm.ConversationModel
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

internal val basicSamples = mapOf(
    "choices" to ("When could we meet tomorrow?" to """{"type":"choices","items":["Before lunch","After 3 pm","Friday instead"]}"""),
    "links" to ("Where can I read about the train and metro?" to """{"type":"links","items":[{"title":"National rail","caption":"Routes and tickets","url":"https://www.cp.pt/"},{"title":"Lisbon Metro","caption":"Lines and service updates","url":"https://www.metrolisboa.pt/"}]}"""),
    "session" to ("Open the session for the settings changes." to """{"type":"session","id":"c2","title":"Move the settings page"}"""),
    "photos" to ("Show me the two app icons." to """{"type":"photos","items":[{"file":1,"title":"MOSS","caption":"The gold ball on a light tile"},{"file":2,"title":"MOSS Code","caption":"The faceted gem on a dark tile"}]}"""),
    "map" to ("Show me a few stops for a walk in Lisbon." to """{"type":"map","items":[{"title":"Rossio","caption":"Start at the fountain","lat":38.7139,"lon":-9.1394},{"title":"Santa Catarina","caption":"Stop at the viewpoint","lat":38.7093,"lon":-9.1474},{"title":"Praça do Comércio","caption":"Finish by the river","lat":38.7075,"lon":-9.1365}]}"""),
)

internal fun basicMessages(key: String): List<ChatMessage> {
    val (question, program) = basicSamples.getValue(key)
    val files = if (key == "photos") listOf("moss", "desktop").mapIndexed { i, app ->
        val file = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .map { File(it, "apps/$app/build/icons/256x256.png") }.first { it.isFile }
        ChatReplyFile(i+1, app, true, "ok", preview = android.util.Base64.encodeToString(file.readBytes(), android.util.Base64.NO_WRAP))
    } else emptyList()
    return listOf(
        ChatMessage("s_alpha#1", MessageRole.user, question, SampleData.now - 90000),
        ChatMessage("s_alpha#2", MessageRole.bot, "```moss-bot\n$program\n```", SampleData.now - 60000, files = files)
    )
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class BasicReplyTest {
    @Test fun onlyTheSmallBotSetIsAccepted() {
        for ((key, input) in basicSamples) {
            assertEquals(key, basicPart(input.second)?.type)
            val block = MarkdownParser.segments(basicMessages(key).last().text).single() as MarkdownParser.Segment.Visual
            assertTrue(block.botPart)
        }
        assertNull(basicPart("""{"type":"chart","items":[1]}"""))
        assertNull(basicPart("""{"type":"photos","items":[{"file":0}]}"""))
    }

    @Test fun aLinkCanOnlyOpenAnExistingCodingSession() = runTest {
        val client = FakeEngineClient(FakeEngineClient.Scenario.quiet)
        val model = ConversationModel(ConversationModel.Source.OfBot(SampleData.bots.first()), client)
        assertEquals("c2", model.linkedConversation("c2")?.currentSession?.id)
        assertNull(model.linkedConversation("no-such-session"))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class BasicReplyActionsTest {
    @get:org.junit.Rule val compose = createAndroidComposeRule<androidx.activity.ComponentActivity>()

    @Test fun websiteRowsNeverSendAChatMessage() {
        val sent = mutableListOf<String>()
        val opened = mutableListOf<String>()
        val uri = object : androidx.compose.ui.platform.UriHandler {
            override fun openUri(uri: String) { opened.add(uri) }
        }
        val blocks = com.waifucave.moss.phone.ui.openui.ReplyBlocks()
        val message = basicMessages("links").last()
        val input = requireNotNull(basicPart(basicSamples.getValue("links").second))
        val reply = com.waifucave.moss.phone.ui.openui.ReplyInterface(blocks, message.id, false, true) { sent.add(it); true }
        compose.setContent {
            androidx.compose.runtime.CompositionLocalProvider(androidx.compose.ui.platform.LocalUriHandler provides uri) {
                com.waifucave.moss.phone.ui.MossTheme {
                    com.waifucave.moss.phone.ui.BasicReply(input, message, reply, null)
                }
            }
        }
        compose.onNodeWithText("National rail").performClick()
        compose.waitForIdle()
        assertEquals(listOf("https://www.cp.pt/"), opened)
        assertTrue(sent.isEmpty())
    }
}
