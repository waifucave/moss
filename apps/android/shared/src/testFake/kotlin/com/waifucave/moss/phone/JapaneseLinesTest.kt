package com.waifucave.moss.phone

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import com.waifucave.moss.phone.client.FakeEngineClient
import com.waifucave.moss.phone.client.FakeEngineClient.Scenario
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.MossTheme
import com.waifucave.moss.phone.ui.NewLibraryItem
import com.waifucave.moss.phone.ui.PairingScreen
import com.waifucave.moss.phone.vm.LibraryModel
import com.waifucave.moss.phone.vm.PairingModel
import org.json.JSONObject
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** On a Japanese phone the app's own words stand in Japanese, also those a model or a list holds in English. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "ja-rJP-w412dp-h915dp-xxhdpi")
class JapaneseLinesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun japanese(english: String) =
        JSONObject(compose.activity.assets.open("locales/ja.json").bufferedReader().use { it.readText() }).getString(english)

    @Test fun whyPairingFailedIsSaid() {
        val model = PairingModel(FakeEngineClient(Scenario.unpaired), PhoneApp.moss)
        model.opened("https://example.com/nothing")
        compose.setContent { MossTheme { PairingScreen(model, "MOSS") {} } }
        compose.onNodeWithText(japanese("That isn't a MOSS pairing code. Scan the code your environment shows.")).assertExists()
    }

    @Test fun theKindsOfANewFileAreNamed() {
        val client = FakeEngineClient()
        compose.setContent { MossTheme { NewLibraryItem(client, LibraryModel(client)) {} } }
        compose.onNodeWithText(japanese("Data page")).assertExists()
        compose.onNodeWithText(japanese("Vector drawing")).assertExists()
    }
}
