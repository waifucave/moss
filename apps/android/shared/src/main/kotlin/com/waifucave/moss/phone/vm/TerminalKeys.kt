package com.waifucave.moss.phone.vm

import android.view.KeyEvent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** A key of the terminal's that is no letter. */
enum class TerminalKey { Enter, Backspace, Tab, Escape, Up, Down, Right, Left, Home, End, PageUp, PageDown, Delete, Insert }

/**
 * The keys pressed in a terminal, as the bytes a terminal sends, each at once and in the order they were pressed. What is pressed while a call is on
 * its way goes with the next one. [write] is `terminal.write`: its second argument says that it is a paste.
 */
class TerminalKeys(private val scope: CoroutineScope, private val write: suspend (String, Boolean) -> Unit) {
    /** Ctrl or Alt was pressed on the row of keys: it goes with the next key. */
    var control by mutableStateOf(false)
    var alt by mutableStateOf(false)
    /** The program wants the arrows its own way (a mode it switched on). */
    var applicationKeys = false
    /** A key didn't reach the terminal. */
    var failed by mutableStateOf(false)
        private set

    private class Piece(val text: StringBuilder, val paste: Boolean)
    private val waiting = ArrayDeque<Piece>()
    private var sending = false

    fun type(text: String) {
        for (code in text.codePoints().toArray()) {
            val c = String(Character.toChars(code))
            send(if (c == "\n") "\r" else held(controlled(c) ?: c))
        }
    }

    fun press(key: TerminalKey, shift: Boolean = false, ctrl: Boolean = false, alt: Boolean = false) {
        val withCtrl = ctrl || control; val withAlt = alt || this.alt
        control = false; this.alt = false
        send(bytes(key, shift, withCtrl, withAlt, applicationKeys))
    }

    /** What the clipboard held, whole, so that the program can tell it from typing. */
    fun paste(text: String) { if (text.isNotEmpty()) add(text, true) }

    /** A key of a keyboard; false for one that is the system's or the app's. */
    fun hardware(code: Int, char: Int, shift: Boolean, ctrl: Boolean, alt: Boolean, meta: Boolean): Boolean {
        if (meta) return false
        val key = KEYS[code]
        if (key != null) { press(key, shift, ctrl, alt); return true }
        // Ctrl with a letter or one of the signs that has a code; without it, the letter as the keyboard writes it.
        if (ctrl || control) {
            val sign = SIGNS[code] ?: if (code in KeyEvent.KEYCODE_A..KeyEvent.KEYCODE_Z) 'a' + (code - KeyEvent.KEYCODE_A) else return false
            control = false
            val bytes = controlled(sign.toString(), true) ?: return false
            send(if (alt || this.alt) "\u001b$bytes" else bytes)
            this.alt = false
            return true
        }
        if (char == 0 || char and android.view.KeyCharacterMap.COMBINING_ACCENT != 0) return false
        send(held(String(Character.toChars(char)), alt))
        return true
    }

    private fun held(text: String, alt: Boolean = false): String { val with = alt || this.alt; this.alt = false; return if (with) "\u001b$text" else text }
    private fun controlled(c: String, now: Boolean = control): String? {
        if (!now) return null
        control = false
        val sign = c.singleOrNull()?.lowercaseChar() ?: return null
        return when (sign) {
            in 'a'..'z' -> (sign - 'a' + 1).toChar().toString()
            ' ', '@', '2' -> "\u0000"
            '[', '3' -> "\u001b"
            '\\', '4' -> "\u001c"
            ']', '5' -> "\u001d"
            '^', '6' -> "\u001e"
            '_', '-', '/', '7' -> "\u001f"
            '?', '8' -> "\u007f"
            else -> null
        }
    }

    private fun send(bytes: String) = add(bytes, false)
    private fun add(text: String, paste: Boolean) {
        val last = waiting.lastOrNull()
        if (!paste && last != null && !last.paste) last.text.append(text) else waiting.addLast(Piece(StringBuilder(text), paste))
        if (sending) return
        sending = true
        scope.launch {
            try {
                while (true) {
                    val piece = waiting.removeFirstOrNull() ?: break
                    write(piece.text.toString(), piece.paste)
                    failed = false
                }
            } catch (e: CancellationException) { throw e }
            // What waits was typed for what stood there before: it isn't sent after a gap.
            catch (_: Exception) { waiting.clear(); failed = true }
            finally { sending = false }
        }
    }

    companion object {
        /** The most one write or paste may be. */
        const val MOST = 64 * 1024

        private val KEYS = mapOf(
            KeyEvent.KEYCODE_ENTER to TerminalKey.Enter, KeyEvent.KEYCODE_NUMPAD_ENTER to TerminalKey.Enter, KeyEvent.KEYCODE_DEL to TerminalKey.Backspace,
            KeyEvent.KEYCODE_TAB to TerminalKey.Tab, KeyEvent.KEYCODE_ESCAPE to TerminalKey.Escape, KeyEvent.KEYCODE_DPAD_UP to TerminalKey.Up,
            KeyEvent.KEYCODE_DPAD_DOWN to TerminalKey.Down, KeyEvent.KEYCODE_DPAD_RIGHT to TerminalKey.Right, KeyEvent.KEYCODE_DPAD_LEFT to TerminalKey.Left,
            KeyEvent.KEYCODE_MOVE_HOME to TerminalKey.Home, KeyEvent.KEYCODE_MOVE_END to TerminalKey.End, KeyEvent.KEYCODE_PAGE_UP to TerminalKey.PageUp,
            KeyEvent.KEYCODE_PAGE_DOWN to TerminalKey.PageDown, KeyEvent.KEYCODE_FORWARD_DEL to TerminalKey.Delete, KeyEvent.KEYCODE_INSERT to TerminalKey.Insert)
        private val SIGNS = mapOf(KeyEvent.KEYCODE_SPACE to ' ', KeyEvent.KEYCODE_LEFT_BRACKET to '[', KeyEvent.KEYCODE_BACKSLASH to '\\',
            KeyEvent.KEYCODE_RIGHT_BRACKET to ']', KeyEvent.KEYCODE_MINUS to '-', KeyEvent.KEYCODE_SLASH to '/')

        fun bytes(key: TerminalKey, shift: Boolean = false, ctrl: Boolean = false, alt: Boolean = false, application: Boolean = false): String {
            // With a key held beside it, an arrow or the like says which.
            val held = 1 + (if (shift) 1 else 0) + (if (alt) 2 else 0) + (if (ctrl) 4 else 0)
            fun arrow(end: Char) = if (held > 1) "\u001b[1;$held$end" else if (application) "\u001bO$end" else "\u001b[$end"
            fun page(n: Int) = if (held > 1) "\u001b[$n;$held~" else "\u001b[$n~"
            val escape = if (alt) "\u001b" else ""
            return when (key) {
                TerminalKey.Enter -> "$escape\r"
                TerminalKey.Backspace -> escape + if (ctrl) "\b" else "\u007f"
                TerminalKey.Tab -> if (shift) "\u001b[Z" else "$escape\t"
                TerminalKey.Escape -> "\u001b"
                TerminalKey.Up -> arrow('A'); TerminalKey.Down -> arrow('B'); TerminalKey.Right -> arrow('C'); TerminalKey.Left -> arrow('D')
                TerminalKey.Home -> arrow('H'); TerminalKey.End -> arrow('F')
                TerminalKey.Insert -> page(2); TerminalKey.Delete -> page(3); TerminalKey.PageUp -> page(5); TerminalKey.PageDown -> page(6)
            }
        }
    }
}
