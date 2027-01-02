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
    // A code half typed when a link was opened is still there when nothing came of the link.
    var manual by remember(model) { mutableStateOf(model.typedCode.isNotEmpty()) }
    val links = LocalUriHandler.current
    BackHandler(camera || manual) { camera = false; manual = false; model.typedCode = "" }
    if (start) {
        DaybreakPage(model.app, Daybreak.Welcome, phoneText("Welcome to {0}", appName),
            if (com.waifucave.moss.phone.demo.LocalDemoDoor.current != null) {
                if (model.app == PhoneApp.moss) phoneText("Talk to your bots on Mac, Windows or Linux. Try the demo without pairing.")
                else phoneText("Follow coding sessions on Mac, Windows or Linux. Try the demo without pairing.")
            } else if (model.app == PhoneApp.moss) phoneText("Pair with your environment to talk to your bots from this phone.")
            else phoneText("Pair with your environment to follow your coding sessions from this phone."), foot = { com.waifucave.moss.phone.demo.DemoLink() }) {
            Button(onClick = { start = false }, modifier = Modifier.fillMaxWidth()) { Text(phoneText("Get started")) }
        }
        return
    }
    DaybreakPage(model.app, Daybreak.Welcome, if (manual) phoneText("Enter the pairing code") else phoneText("Pair this phone"),
        if (manual) phoneText("Choose Copy pairing text beside the QR code in your environment. Paste the full text here.") else phoneText("Open {0} in your environment and choose Show a code.", appName)) {
        when {
            camera -> {
                if (sampleCode == null) {
                    Box(Modifier.fillMaxWidth().aspectRatio(1f), contentAlignment = Alignment.Center) {
                        PairingCamera(active = true) { code -> submit(code.trim()) }
                    }
                } else Button(onClick = { submit(sampleCode) }) { Text(phoneText("Use a sample code")) }
                TextButton(onClick = { camera = false; manual = true }) { Text(phoneText("Enter a code instead")) }
            }
            manual -> {
                // In memory only. Neither screen restoration nor the keyboard learns a pairing code.
                OutlinedTextField(model.typedCode, { model.typedCode = it }, singleLine = true, label = { Text(phoneText("Pairing code")) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
                Button(onClick = {
                    submit(model.typedCode.trim())
                }, enabled = model.typedCode.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text(phoneText("Join")) }
                TextButton(onClick = { manual = false; model.typedCode = "" }) { Text(phoneText("Scan instead")) }
            }
            else -> {
                Button(onClick = { camera = true }, modifier = Modifier.fillMaxWidth()) { Text(phoneText("Scan a code")) }
                OutlinedButton(onClick = { manual = true }) { Text(phoneText("Enter a code")) }
                TextButton(onClick = { links.openUri("https://github.com/waifucave/moss/releases") }) { Text(phoneText("Get the desktop app")) }
            }
        }
        if (cancel != null) TextButton(onClick = cancel) { Text(phoneText("Cancel")) }
    }
}
