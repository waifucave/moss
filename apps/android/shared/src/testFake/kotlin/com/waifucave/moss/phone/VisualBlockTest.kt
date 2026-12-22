package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.openui.ReplyBlocks
import com.waifucave.moss.phone.ui.openui.VisualBlock
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A reply's block drawn and pressed: one message per press, a form's lines, the calculator, the fallback to code. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class VisualBlockTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val sent = ArrayList<String>()
    private var live by mutableStateOf(false)
    private var canSend by mutableStateOf(true)
    private var went = true

    private fun draw(code: String, coding: Boolean = false) {
        val blocks = ReplyBlocks()
        compose.setContent {
            MossTheme(false) {
                Column {
                    VisualBlock(
                        code = code, coding = coding, key = "m#0", live = live, canSend = canSend,
                        send = { text -> sent.add(text); went }, blocks = blocks,
                        fallback = { Text("SHOWN AS CODE") },
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    @Test fun codeFieldsSubmitThroughTheExistingMessageGate() {
        draw("""root = Card([Form("Plan",[FormControl("Day",DatePicker("day","2027-01-08")),FormControl("Mode",Segments("mode",[Option("one","One"),Option("two","Two")],"one")),FormControl("Notify",Toggle("notify",true))],Buttons([Button("Continue")]))])""", true)
        compose.onNodeWithText("Two").performClick()
        compose.onNodeWithText("Continue").performClick()
        compose.waitForIdle()
        assertEquals(listOf("Day: 2027-01-08\nMode: Two\nNotify: Yes"), sent)
    }

    @Test fun quizAndDeckAreLocal() {
        draw("""root = Card([Quiz([Question("Capital?",["Porto","Lisbon"],"Lisbon")]),Deck([Flashcard("Olá","Hello")])])""", true)
        compose.onNodeWithText("Lisbon").performClick()
        compose.onNodeWithText("Check answer").performClick()
        compose.onNodeWithText("Correct").assertExists()
        compose.onNodeWithText("Show answer").performClick()
        compose.onNodeWithText("Got it").performClick()
        compose.onNodeWithText("Review complete").assertExists()
        assertEquals(emptyList<String>(), sent)
    }

    @Test fun aCodeDraftNeedsAnExplicitPress() {
        draw("""root = Card([Draft("code","Task","pass")])""", true)
        compose.onNodeWithText("pass").performTextReplacement("print(7)")
        assertEquals(emptyList<String>(), sent)
        compose.onNodeWithText("Ask to run").performClick()
        compose.waitForIdle()
        assertEquals(listOf("Run this code:\nprint(7)"), sent)
    }

    private val pick = "root = Card([Buttons([Button(\"Monday\"), Button(\"Tuesday\")])])"

    @Test fun aPressSendsExactlyOneMessage() {
        draw(pick)
        compose.onNodeWithText("Tuesday").performClick()
        compose.waitForIdle()
        assertEquals(listOf("Tuesday"), sent)
        // Everything waits once the choice is on its way: a second tap sends nothing.
        compose.onNodeWithText("Monday").assertIsNotEnabled()
        compose.onNodeWithText("Monday").performClick()
        compose.waitForIdle()
        assertEquals(listOf("Tuesday"), sent)
    }

    @Test fun aRefusedSendLeavesTheButtonsToPressAgain() {
        went = false
        draw(pick)
        compose.onNodeWithText("Tuesday").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Tuesday").assertIsEnabled()
        went = true
        compose.onNodeWithText("Tuesday").performClick()
        compose.waitForIdle()
        assertEquals(listOf("Tuesday", "Tuesday"), sent)
    }

    @Test fun buttonsWaitWhileTheTurnRunsAndWhenAPressCannotSend() {
        live = true
        draw(pick)
        compose.onNodeWithText("Tuesday").assertIsNotEnabled()
        live = false; canSend = false
        compose.waitForIdle()
        compose.onNodeWithText("Tuesday").assertIsNotEnabled()
        canSend = true
        compose.waitForIdle()
        compose.onNodeWithText("Tuesday").assertIsEnabled()
        assertEquals(emptyList<String>(), sent)
    }

    @Test fun aButtonWithAToAssistantActionSendsItsLabelNotTheBotsMessage() {
        draw("root = Card([Buttons([Button(\"Book\", @ToAssistant(\"internal words\"))])])")
        compose.onNodeWithText("Book").performClick()
        compose.waitForIdle()
        assertEquals(listOf("Book"), sent)
    }

    @Test fun aFormSendsOneLinePerFieldWithAValue() {
        draw(
            "root = Card([form])\n" +
                "form = Form(\"booking\", [name, room], Buttons([Button(\"Book\", null, \"primary\")]))\n" +
                "name = FormControl(\"Name\", Input(\"name\", \"Your name\"))\n" +
                "room = FormControl(\"Room\", Input(\"room\", \"Room\"))",
        )
        compose.onNodeWithContentDescription("Name").performTextInput("Ada")
        compose.waitForIdle()
        compose.onNodeWithText("Book").performClick()
        compose.waitForIdle()
        // The empty Room is left out; one button, so the label does not lead.
        assertEquals(listOf("Name: Ada"), sent)
    }

    @Test fun aFormWithTwoButtonsLeadsWithThePressedLabel() {
        draw(
            "root = Card([form])\n" +
                "form = Form(\"f\", [name], Buttons([Button(\"Save\", null, \"primary\"), Button(\"Send\")]))\n" +
                "name = FormControl(\"Name\", Input(\"name\", \"Your name\"))",
        )
        compose.onNodeWithContentDescription("Name").performTextInput("Ada")
        compose.waitForIdle()
        compose.onNodeWithText("Send").performClick()
        compose.waitForIdle()
        assertEquals(listOf("Send\nName: Ada"), sent)
    }

    @Test fun theCalculatorAddsUpAsYouGo() {
        draw(
            "\$bill = 84\n\$tip = 15\n" +
                "root = Card([bill, tip, total])\n" +
                "bill = FormControl(\"Bill\", Input(\"bill\", \"0\", \"number\", \$bill))\n" +
                "tip = FormControl(\"Tip %\", Slider(\"tip\", 0, 30, 1, \$tip))\n" +
                "total = Stat(\"Each of two pays\", @Round(\$bill * (1 + \$tip / 100) / 2, 2))",
        )
        compose.onNodeWithText("48.3").assertExists()
        compose.onNodeWithContentDescription("Bill").performTextReplacement("100")
        compose.waitForIdle()
        compose.onNodeWithText("57.5").assertExists()
        compose.onNodeWithContentDescription("Tip %").performSemanticsAction(SemanticsActions.SetProgress) { it(20f) }
        compose.waitForIdle()
        compose.onNodeWithText("60").assertExists()
        assertEquals(emptyList<String>(), sent)
    }

    @Test fun aProgramItCannotDrawShowsAsCode() {
        draw("root = Card([map])\nmap = CoastMap(\"Brittany\", 12)")
        compose.onNodeWithText("SHOWN AS CODE").assertExists()
    }

    @Test fun wordsThatAreNoProgramShowAsCode() {
        draw("just some words")
        compose.onNodeWithText("SHOWN AS CODE").assertExists()
    }
}
