package com.waifucave.moss.phone.ui

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.core.app.Person
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.waifucave.moss.phone.R
import com.waifucave.moss.phone.face.LivingBots
import com.waifucave.moss.phone.model.BotFaceSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** A bot or a session behind the app's icon. [bot]: it has a face, and stands in the share sheet too. */
internal data class ShortcutPlace(val id: String, val name: String, val bot: Boolean, val face: BotFaceSpec? = null, val portrait: String? = null)

/** The app icon's shortcuts (a long press): something new, then the last bots or sessions. The bots stand in the share sheet as well. */
internal object AppShortcuts {
    /** As in `res/xml/share_targets.xml`. */
    const val SHARE = "com.waifucave.moss.category.SHARE"
    /** A phone shows the first few; the share sheet some more. */
    const val PLACES = 6

    /** A shortcut names its environment too: one kept from another environment opens nothing wrong here. */
    fun key(host: String, id: String) = "$host/$id"
    fun idIn(key: String, host: String): String? = if (key.startsWith("$host/")) key.removePrefix("$host/").ifEmpty { null } else null

    suspend fun put(context: Context, host: String, newWords: String, places: List<ShortcutPlace>) = withContext(Dispatchers.Default) {
        // A phone that is still locked, or a launcher that takes none: then the icon has no shortcuts.
        runCatching {
            val room = ShortcutManagerCompat.getMaxShortcutCountPerActivity(context) - 1
            ShortcutManagerCompat.setDynamicShortcuts(context, listOf(fresh(context, newWords)) +
                places.take(room.coerceAtLeast(0)).mapIndexed { i, p -> shortcut(context, host, p, i + 1) })
        }
    }
    fun clear(context: Context) { runCatching { ShortcutManagerCompat.removeAllDynamicShortcuts(context) } }

    private fun door(context: Context, action: String) = Intent(action).setClass(context, DoorActivity::class.java)

    private fun fresh(context: Context, words: String) = ShortcutInfoCompat.Builder(context, "new").setShortLabel(words).setRank(0)
        .setIcon(IconCompat.createWithResource(context, R.drawable.ic_shortcut_new)).setIntent(door(context, DoorActivity.NEW)).build()

    private fun shortcut(context: Context, host: String, p: ShortcutPlace, rank: Int): ShortcutInfoCompat {
        val key = key(host, p.id)
        val name = p.name.trim().take(40).ifEmpty { if (p.bot) phoneText("Bot") else phoneText("Session") }
        val icon = if (p.bot) IconCompat.createWithAdaptiveBitmap(BotPortraits.picture(p.portrait)?.let(::portraitIcon) ?: faceIcon(p.name, p.face)) else IconCompat.createWithResource(context, R.drawable.ic_shortcut_session)
        val b = ShortcutInfoCompat.Builder(context, key).setShortLabel(name).setRank(rank).setIcon(icon)
            .setIntent(door(context, DoorActivity.OPEN).putExtra(DoorActivity.PLACE, key))
        if (p.bot) b.setLongLived(true).setCategories(setOf(SHARE)).setPerson(Person.Builder().setName(name).setIcon(icon).setKey(key).setBot(true).build())
        return b.build()
    }

    /** Its character's picture, in the middle the system shows of an icon. */
    internal fun portraitIcon(picture: Bitmap): Bitmap {
        val bitmap = Bitmap.createBitmap(324, 324, Bitmap.Config.ARGB_8888)
        android.graphics.Canvas(bitmap).apply { drawColor(android.graphics.Color.WHITE); drawBitmap(picture, null, android.graphics.Rect(54, 54, 270, 270), android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG)) }
        return bitmap
    }

    /** The bot's face at rest, as the system cuts an icon out of it: 108 dp, of which the middle 72 show, round: a square face fits with its corners. */
    internal fun faceIcon(name: String, face: BotFaceSpec?): Bitmap {
        val side = 324
        val bitmap = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        val bot = FaceLooks.get(name, face)
        val life = LivingBots.wake(bot, FaceMood.idle.name)
        repeat(12) { LivingBots.step(bot, life, .025, calm = true) }
        val drawing = FaceDrawing(bot, face?.material)
        CanvasDrawScope().draw(Density(3f), LayoutDirection.Ltr, Canvas(bitmap.asImageBitmap()), Size(side.toFloat(), side.toFloat())) {
            drawRect(Color.White)
            scale(.52f) { drawing.draw(this, life, 60.0, dark = false, onRail = true) }
        }
        return bitmap
    }
}
