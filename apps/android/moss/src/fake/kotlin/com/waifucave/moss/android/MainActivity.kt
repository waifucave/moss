package com.waifucave.moss.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.waifucave.moss.phone.client.FakeLaunch
import com.waifucave.moss.phone.demo.OffersDemo
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.BackgroundKeeper
import com.waifucave.moss.phone.ui.Foreground
import com.waifucave.moss.phone.ui.MossApp

/**
 * The fake build's activity: the in-memory sample, and the iPhone's launch arguments as extras for a picture of one state
 * on a device (`adb shell am start -n com.waifucave.moss.android/.MainActivity --es screen conversation`). Never the build a person runs.
 */
class MainActivity : ComponentActivity() {
    private val foreground = Foreground()
    private val keeper by lazy { BackgroundKeeper(this, foreground, PhoneApp.moss) }

    override fun onStart() { super.onStart(); keeper.onStart() }
    override fun onStop() { keeper.onStop(isChangingConfigurations); super.onStop() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val start = FakeLaunch.fromExtras(intent?.extras)
        val client = start.client()
        setContent { OffersDemo(PhoneApp.moss) { MossApp(client, start.launch, foreground = foreground) } }
    }
}
