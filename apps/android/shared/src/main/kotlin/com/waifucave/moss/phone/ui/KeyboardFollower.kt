package com.waifucave.moss.phone.ui

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.graphics.Insets
import android.os.Build
import android.view.WindowInsets
import android.view.WindowInsetsAnimationControlListener
import android.view.WindowInsetsAnimationController
import android.view.animation.DecelerateInterpolator
import androidx.annotation.RequiresApi
import androidx.compose.animation.core.calculateTargetValue
import androidx.compose.animation.splineBasedDecay
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.Velocity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlinx.coroutines.delay
import kotlin.math.abs
import kotlin.math.roundToInt

/** What moves the conversation's keyboard under the finger, for its message box. */
internal val LocalKeyboardFollower = staticCompositionLocalOf<KeyboardFollower?> { null }

/** The keyboard follows a finger that pulls it down (Android 11 and newer), while it is up (`open`). */
@Composable
internal fun Modifier.keyboardFollowsFinger(open: Boolean, follower: KeyboardFollower? = rememberKeyboardFollower(open)): Modifier =
    if (follower == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) this else nestedScroll(follower)

/**
 * The box is pressed and the keyboard comes, also where it is just going. One that the app itself moves turns round. And one the system puts away may be late with that: on Android
 * 11 the going came after the press and was the last word, sometimes with the keyboard seen for a moment, and the box stood there with the focus ([focused]) and no keyboard until
 * it was tapped again. So it is looked after until it stands: where there is none for half a second, it is asked for once more.
 */
@Composable
internal fun Modifier.bringsKeyboardBack(focused: Boolean): Modifier {
    val follower = LocalKeyboardFollower.current
    val keyboard = LocalSoftwareKeyboardController.current
    val view = LocalView.current
    val has by rememberUpdatedState(focused)
    var presses by remember { mutableIntStateOf(0) }
    LaunchedEffect(presses) {
        // (What the window says now: Compose's own word comes only once the keyboard has stopped moving.)
        fun up() = ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) == true
        // (One that is up as the box is pressed is there. And what the person does next counts: a pull, or a touch that takes the box its focus.)
        if (presses == 0 || up()) return@LaunchedEffect
        val pulls = follower?.pulls
        var had = false; var stands = 0; var missing = 0
        repeat(40) {
            delay(50)
            if (follower?.pulls != pulls || had && !has) return@LaunchedEffect
            had = has
            if (!up()) { stands = 0; if (++missing % 10 == 0 && has) keyboard?.show() } else if (++stands == 6) return@LaunchedEffect else missing = 0
        }
    }
    return pointerInput(follower) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) follower?.wanted()
            presses++
        }
    }
}

@Composable
internal fun rememberKeyboardFollower(open: Boolean): KeyboardFollower? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
    val view = LocalView.current
    val density = LocalDensity.current
    val follower = remember(view, density) {
        val decay = splineBasedDecay<Float>(density)
        KeyboardFollower(
            ask = { listener -> view.windowInsetsController?.controlWindowInsetsAnimation(WindowInsets.Type.ime(), -1, null, null, listener) ?: listener.onCancelled(null) },
            // (Not at once: it is asked for as the system gives a question up, and it takes no other until it is through with that.)
            hide = { view.post { view.windowInsetsController?.hide(WindowInsets.Type.ime()) } },
            comesToRest = { from, speed -> decay.calculateTargetValue(from, speed) },
        )
    }
    SideEffect { follower.open = open }
    DisposableEffect(follower) { onDispose { follower.end() } }
    return follower
}

/**
 * What moves the keyboard under the finger. Compose has one of its own (`imeNestedScroll`), which ends the app when it is thrown away while it
 * waits to be given the keyboard: it answers a suspended wait as it goes, and once more when the system then gives its question up. Here nothing
 * is suspended, so whatever the system says and whenever, there is nothing to answer twice.
 *
 * A question is never taken back. Android 11 counts the keyboard as gone from the moment it is asked for, and where the question is taken back it stays so: nothing is seen
 * of the keyboard, but it is still there, takes every touch in the lower part of the screen, and neither a hide nor a tap on the box changes that. So a finger that leaves
 * before the answer leaves word of how the keyboard is to stand, and that is done as it is given.
 */
@RequiresApi(Build.VERSION_CODES.R)
internal class KeyboardFollower(
    /** Asks the system for the keyboard; the answer comes to the listener. */
    private val ask: (WindowInsetsAnimationControlListener) -> Unit,
    private val hide: () -> Unit,
    /** Where a height let go of at this speed (pixels a second, up is more) would come to rest. */
    private val comesToRest: (Float, Float) -> Float,
) : NestedScrollConnection, WindowInsetsAnimationControlListener {
    /** The keyboard is up. */
    var open = false
    /** How often a finger pulled at it. */
    var pulls = 0; private set
    private var held: WindowInsetsAnimationController? = null
    /** The system was asked and hasn't answered. */
    private var asked = false
    /** The finger left before the answer: whether the keyboard is to be up then. */
    private var left: Boolean? = null
    private var settling: ValueAnimator? = null
    /** What of the finger's way is less than a pixel. */
    private var rest = 0f

    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset =
        if (source == NestedScrollSource.UserInput && available.y > 0) move(available.y) else Offset.Zero

    /** The finger goes up again and the conversation is at its end: a keyboard it holds comes back up. */
    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset =
        if (source == NestedScrollSource.UserInput && available.y < 0 && held != null) move(available.y) else Offset.Zero

    /** [y]: downward is more. What the keyboard takes of it, the conversation doesn't. */
    private fun move(y: Float): Offset {
        stopSettling()
        val keyboard = held
        if (keyboard == null) {
            // (What another finger asked is still to be answered: this pull is the conversation's.)
            if (left != null) return Offset.Zero
            if (!asked) {
                if (!open) return Offset.Zero
                rest = 0f
                pulls++
                asked = true
                ask(this)
            }
            return Offset(0f, y)
        }
        if (!keyboard.isReady) return Offset.Zero
        val lowest = keyboard.hiddenStateInsets.bottom
        val highest = keyboard.shownStateInsets.bottom
        val at = keyboard.currentInsets.bottom
        if (at == if (y > 0) lowest else highest) { rest = 0f; return Offset.Zero }
        val to = at - y + rest
        rest = to - to.roundToInt()
        place(keyboard, to.roundToInt().coerceIn(lowest, highest))
        return Offset(0f, y)
    }

    private fun place(keyboard: WindowInsetsAnimationController, height: Int) {
        val now = keyboard.currentInsets
        if (now.bottom != height) keyboard.setInsetsAndAlpha(Insets.of(now.left, now.top, now.right, height), 1f, 0f)
    }

    /** The finger left: the keyboard goes all the way, down or up. */
    override suspend fun onPreFling(available: Velocity): Velocity {
        val down = available.y > 0
        if (asked) {
            if (left == null) left = !down
            return if (down) available else Velocity.Zero
        }
        val keyboard = held ?: return Velocity.Zero
        if (!keyboard.isReady) return Velocity.Zero
        val middle = (keyboard.hiddenStateInsets.bottom + keyboard.shownStateInsets.bottom) / 2f
        settle(keyboard, up = comesToRest(keyboard.currentInsets.bottom.toFloat(), -available.y) > middle)
        return if (down) available else Velocity.Zero
    }

    /** The person pressed the box while the keyboard goes: it turns round. (Android shows no keyboard that an app is moving, and says nothing of it: the press would be lost,
     *  and the keyboard gone a moment later.) */
    fun wanted() {
        if (left != null) left = true
        val keyboard = held
        if (settling != null && keyboard != null && keyboard.isReady) settle(keyboard, up = true)
    }

    private fun settle(keyboard: WindowInsetsAnimationController, up: Boolean) {
        stopSettling()
        val lowest = keyboard.hiddenStateInsets.bottom
        val highest = keyboard.shownStateInsets.bottom
        val at = keyboard.currentInsets.bottom
        val to = if (up) highest else lowest
        if (at == to) return letGo(keyboard, up)
        settling = ValueAnimator.ofInt(at, to).apply {
            duration = (SETTLES_MS * abs(to - at) / (highest - lowest).coerceAtLeast(1)).coerceIn(60L, SETTLES_MS)
            interpolator = DecelerateInterpolator()
            addUpdateListener { if (held === keyboard && keyboard.isReady) place(keyboard, it.animatedValue as Int) }
            addListener(object : AnimatorListenerAdapter() {
                private var stopped = false
                override fun onAnimationCancel(animation: Animator) { stopped = true }
                override fun onAnimationEnd(animation: Animator) { if (!stopped) letGo(keyboard, up) }
            })
            start()
        }
    }

    private fun stopSettling() { settling?.cancel(); settling = null }

    /** Gives the keyboard back to the system, as it is to stand from now on. */
    private fun letGo(keyboard: WindowInsetsAnimationController, up: Boolean) {
        settling = null
        if (held === keyboard) held = null
        if (keyboard.isReady) keyboard.finish(up)
    }

    override fun onReady(controller: WindowInsetsAnimationController, types: Int) {
        // (The conversation that asked has gone: the keyboard goes back as it stands.)
        if (!asked) { controller.finish(controller.currentInsets != controller.hiddenStateInsets); return }
        val up = left
        asked = false; left = null
        held = controller
        if (up != null) settle(controller, up)
    }

    override fun onFinished(controller: WindowInsetsAnimationController) { if (held === controller) lost() }
    override fun onCancelled(controller: WindowInsetsAnimationController?) {
        if (controller != null && held !== controller) return
        // (It won't be given: a pull that was to put it away does so the plain way.)
        val away = asked && left == false
        lost()
        if (away) hide()
    }
    private fun lost() { asked = false; left = null; held = null; stopSettling() }

    /** The conversation goes. */
    fun end() {
        open = false
        asked = false; left = null
        stopSettling()
        held?.let { letGo(it, it.isReady && it.currentInsets != it.hiddenStateInsets) }
    }

    private companion object { const val SETTLES_MS = 240L }
}
