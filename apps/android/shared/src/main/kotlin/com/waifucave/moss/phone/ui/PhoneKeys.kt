package com.waifucave.moss.phone.ui

import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.KeyboardShortcutInfo
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember

/**
 * One shortcut on an attached keyboard, as the iPad's app has it: Command there is Ctrl here, and the keyboard's own Meta key works in its place.
 * One that does nothing now ([act] is null) stays in the system's list and lets the key through.
 */
internal class PhoneKey(val label: String, val key: Int, val with: Int = KeyEvent.META_CTRL_ON, val act: (() -> Unit)?) {
    fun takes(e: KeyEvent): Boolean {
        val command = e.isCtrlPressed || e.isMetaPressed
        return e.keyCode == key && command == (with and KeyEvent.META_CTRL_ON != 0) && e.isShiftPressed == (with and KeyEvent.META_SHIFT_ON != 0) && e.isAltPressed == (with and KeyEvent.META_ALT_ON != 0)
    }
}

/**
 * The shortcuts of what is on the screen: each part of it gives its own while it is shown, and the one on top answers first. The activity asks here
 * before a key goes to the views ([handle]), and for a key alone after them ([late]): in a field it is a letter. A sheet or a dialog has a window
 * of its own, so nothing under it is reached.
 */
object PhoneKeys {
    internal class Layer(val title: String, val covers: Boolean) { var keys: List<PhoneKey> = emptyList() }
    private val layers = mutableListOf<Layer>()
    internal fun show(layer: Layer) { layers += layer }
    internal fun leave(layer: Layer) { layers -= layer }

    /** From the top down. One that covers the rest answers alone, whatever came under it since. */
    private fun reached(): List<Layer> = layers.lastOrNull { it.covers }?.let(::listOf) ?: layers.asReversed()

    fun handle(e: KeyEvent): Boolean = run(e) { layer, key -> key.with != 0 || layer.covers }
    /** What no view took. */
    fun late(e: KeyEvent): Boolean = run(e) { layer, key -> key.with == 0 && !layer.covers }

    private fun run(e: KeyEvent, now: (Layer, PhoneKey) -> Boolean): Boolean {
        if (e.action != KeyEvent.ACTION_DOWN) return false
        val act = reached().firstNotNullOfOrNull { layer -> layer.keys.firstOrNull { it.act != null && it.takes(e) && now(layer, it) } }?.act ?: return false
        // Held down, it is still that one press.
        if (e.repeatCount == 0) act()
        return true
    }

    /** What the system lists when the person asks for a page's shortcuts (Meta with /). */
    fun provide(data: MutableList<KeyboardShortcutGroup>?) {
        for (layer in reached()) {
            // (Plain keys are shown where they do something: a question's letters stand beside its answers.)
            val keys = layer.keys.filter { it.with != 0 && it.act != null }
            if (keys.isNotEmpty()) data?.add(KeyboardShortcutGroup(layer.title, keys.map { KeyboardShortcutInfo(it.label, it.key, it.with) }))
        }
    }

    /** From a keyboard with letters that is attached, not from the one on the screen. */
    fun attached(e: KeyEvent): Boolean = e.flags and KeyEvent.FLAG_SOFT_KEYBOARD == 0 && e.deviceId != KeyCharacterMap.VIRTUAL_KEYBOARD &&
        e.device?.let { !it.isVirtual && it.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC } == true

    internal const val CTRL = KeyEvent.META_CTRL_ON
    internal const val CTRL_SHIFT = KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON
}

/** The shortcuts of a part of the screen, while it is shown. [covers]: nothing else answers; with no [keys], every key goes to what is shown. */
@Composable
internal fun Shortcuts(title: String, keys: List<PhoneKey>, covers: Boolean = false) {
    val layer = remember(title, covers) { PhoneKeys.Layer(title, covers) }
    SideEffect { layer.keys = keys }
    DisposableEffect(layer) { PhoneKeys.show(layer); onDispose { PhoneKeys.leave(layer) } }
}

/** What a key does in a message box, on an attached keyboard. */
internal enum class BoxKey {
    send, queue, line, stop;
    companion object {
        /** Null: the box's own. A word an input method still composes is the input method's. */
        fun of(e: KeyEvent, attached: Boolean, composing: Boolean, working: Boolean): BoxKey? = when (e.keyCode) {
            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> when {
                composing || e.isAltPressed -> null
                e.isCtrlPressed || e.isMetaPressed -> if (e.isShiftPressed) queue else send
                !attached -> null
                e.isShiftPressed -> line
                else -> send
            }
            KeyEvent.KEYCODE_ESCAPE -> stop.takeIf { attached && working && !composing && e.hasNoModifiers() }
            else -> null
        }
    }
}
