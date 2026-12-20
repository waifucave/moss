package com.waifucave.moss.phone.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.ui.Alignment
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.vm.PairingModel
import androidx.compose.ui.platform.LocalUriHandler

@Composable
internal fun FirstPair(model: PairingModel, appName: String, welcome: Boolean, sampleCode: String?, cancel: (() -> Unit)?, submit: (String) -> Unit) {
    var start by remember(model) { mutableStateOf(welcome) }
    var camera by remember { mutableStateOf(false) }
    var manual by remember { mutableStateOf(false) }
    val links = LocalUriHandler.current
    BackHandler(camera || manual) { camera = false; manual = false }
    if (start) {
        DaybreakPage(model.app, Daybreak.Welcome, "Welcome to $appName",
            if (model.app == PhoneApp.moss) "Pair with your environment to talk to your bots from this phone."
            else "Pair with your environment to follow your coding sessions from this phone.") {
            Button(onClick = { start = false }, modifier = Modifier.fillMaxWidth()) { Text("Get started") }
        }
        return
    }
    DaybreakPage(model.app, Daybreak.Welcome, if (manual) "Enter the pairing code" else "Pair this phone",
        "On your environment, open $appName and choose Settings → Devices → Pair a phone.") {
        when {
            camera -> {
                if (sampleCode == null) {
                    Box(Modifier.fillMaxWidth().aspectRatio(1f), contentAlignment = Alignment.Center) {
                        PairingCamera(active = true) { code -> submit(code.trim()) }
                    }
                } else Button(onClick = { submit(sampleCode) }) { Text("Use a sample code") }
                TextButton(onClick = { camera = false; manual = true }) { Text("Enter a code instead") }
            }
            manual -> {
                // In memory only. Neither screen restoration nor the keyboard learns a pairing code.
                var code by remember { mutableStateOf("") }
                OutlinedTextField(code, { code = it }, singleLine = true, label = { Text("Pairing code") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
                Button(onClick = {
                    val value = code.trim()
                    code = ""
                    submit(value)
                }, enabled = code.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text("Join") }
                TextButton(onClick = { manual = false }) { Text("Scan instead") }
            }
            else -> {
                Button(onClick = { camera = true }, modifier = Modifier.fillMaxWidth()) { Text("Scan a code") }
                OutlinedButton(onClick = { manual = true }) { Text("Enter a code") }
                TextButton(onClick = { links.openUri("https://github.com/waifucave/moss/releases") }) { Text("Get the desktop app") }
            }
        }
        if (cancel != null) TextButton(onClick = cancel) { Text("Cancel") }
    }
}
