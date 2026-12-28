package com.waifucave.moss.phone

import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.Licences
import com.waifucave.moss.phone.ui.LicencesScreen
import com.waifucave.moss.phone.ui.MossTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The licences in Settings, About. That they are the build's own is Gradle's `checkLicences` and the workflow "phone licences". */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
class LicencesTest {
    @get:Rule val compose = createAndroidComposeRule<androidx.activity.ComponentActivity>()

    @Test fun everyPartHasItsLicence() {
        val json = compose.activity.assets.open("licences.json").bufferedReader().use { it.readText() }
        for (app in PhoneApp.entries) {
            val all = Licences.read(json, app)
            assertTrue("${all.parts.size}", all.parts.size > 50)
            for (part in all.parts) assertTrue(part.name, all.paragraphs(part).isNotEmpty())
        }
    }

    @Test fun aPartOfOneAppIsOnlyThere() {
        val json = """{"parts":[{"name":"a","version":"1","licence":"MIT","texts":[0]},{"name":"b","version":"2","licence":"MIT","texts":[0],"apps":["code"]}],"texts":["One\\n\\nTwo"]}"""
        assertEquals(listOf("a"), Licences.read(json, PhoneApp.moss).parts.map { it.name })
        assertEquals(listOf("a", "b"), Licences.read(json, PhoneApp.code).parts.map { it.name })
        assertEquals(listOf("One", "Two"), Licences.read(json, PhoneApp.code).let { it.paragraphs(it.parts[0]) })
    }

    @Test fun aTapShowsTheLicenceAndBackTheList() {
        var left = 0
        compose.setContent { MossTheme { LicencesScreen(PhoneApp.moss, "MOSS") { left++ } } }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("licence-row").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag("licence-row").onFirst().performClick()
        compose.onNodeWithTag("licence-text").assertExists()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithText("Licences").assertExists()
        assertEquals(0, left)
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.runOnIdle { assertEquals(1, left) }
    }
}
