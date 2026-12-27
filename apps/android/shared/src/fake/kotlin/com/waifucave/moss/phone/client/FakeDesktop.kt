package com.waifucave.moss.phone.client

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import java.io.ByteArrayOutputStream

/**
 * The desktop the fake's computer shows: a document in front of a terminal, files, a menu bar and a dock, so that the view is judged with what people have on
 * their screens. In the main display's points, back to front. The iPhone's fake draws the same list.
 */
internal object FakeDesktop {
    private sealed class Part
    private class Box(val x: Int, val y: Int, val w: Int, val h: Int, val r: Int, val c: Int, val a: Float = 1f) : Part()
    private class Words(val x: Float, val y: Int, val s: Int, val bold: Boolean, val c: Int, val t: String) : Part()

    /** The desktop as it is drawn, stretched to a display of another shape. */
    fun jpeg(width: Int = 1440, height: Int = 900): ByteArray {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.scale(width / 1440f, height / 900f)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        for (p in parts) {
            when (p) {
                is Box -> {
                    paint.color = p.c or ((p.a * 255).toInt() shl 24)
                    canvas.drawRoundRect(p.x.toFloat(), p.y.toFloat(), (p.x + p.w).toFloat(), (p.y + p.h).toFloat(), p.r.toFloat(), p.r.toFloat(), paint)
                }
                is Words -> {
                    paint.color = p.c or (255 shl 24)
                    paint.textSize = p.s.toFloat()
                    paint.typeface = if (p.bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                    canvas.drawText(p.t, p.x, p.y - paint.ascent(), paint)
                }
            }
        }
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out)
        return out.toByteArray()
    }

    private val parts: List<Part> = listOf(
        Box(0, 0, 1440, 30, 0, 0x5B7FA6),
        Box(0, 30, 1440, 30, 0, 0x6082A6),
        Box(0, 60, 1440, 30, 0, 0x6584A6),
        Box(0, 90, 1440, 30, 0, 0x6B87A5),
        Box(0, 120, 1440, 30, 0, 0x7089A5),
        Box(0, 150, 1440, 30, 0, 0x758CA5),
        Box(0, 180, 1440, 30, 0, 0x7A8EA5),
        Box(0, 210, 1440, 30, 0, 0x7F91A5),
        Box(0, 240, 1440, 30, 0, 0x8593A4),
        Box(0, 270, 1440, 30, 0, 0x8A96A4),
        Box(0, 300, 1440, 30, 0, 0x8F99A4),
        Box(0, 330, 1440, 30, 0, 0x949BA4),
        Box(0, 360, 1440, 30, 0, 0x999EA4),
        Box(0, 390, 1440, 30, 0, 0x9FA0A3),
        Box(0, 420, 1440, 30, 0, 0xA4A3A3),
        Box(0, 450, 1440, 30, 0, 0xA9A5A3),
        Box(0, 480, 1440, 30, 0, 0xAEA8A3),
        Box(0, 510, 1440, 30, 0, 0xB4AAA2),
        Box(0, 540, 1440, 30, 0, 0xB9ADA2),
        Box(0, 570, 1440, 30, 0, 0xBEAFA2),
        Box(0, 600, 1440, 30, 0, 0xC3B2A2),
        Box(0, 630, 1440, 30, 0, 0xC8B5A2),
        Box(0, 660, 1440, 30, 0, 0xCEB7A1),
        Box(0, 690, 1440, 30, 0, 0xD3BAA1),
        Box(0, 720, 1440, 30, 0, 0xD8BCA1),
        Box(0, 750, 1440, 30, 0, 0xDDBFA1),
        Box(0, 780, 1440, 30, 0, 0xE2C1A1),
        Box(0, 810, 1440, 30, 0, 0xE8C4A0),
        Box(0, 840, 1440, 30, 0, 0xEDC6A0),
        Box(0, 870, 1440, 30, 0, 0xF2C9A0),
        Box(980, 330, 150, 150, 75, 0xFFE9C2, 0.9f),
        Box(-260, 560, 1000, 900, 450, 0x8E8FA6),
        Box(480, 600, 1200, 900, 450, 0x7A7D98),
        Box(-200, 700, 900, 700, 350, 0x5E6480),
        Box(620, 720, 1100, 700, 350, 0x4C5270),
        Box(0, 0, 1440, 28, 0, 0xFFFFFF, 0.72f),
        Box(20, 8, 12, 12, 6, 0x1C1C1E),
        Words(52f, 6, 14, true, 0x1C1C1E, "Writer"),
        Words(116f, 6, 14, false, 0x1C1C1E, "File"),
        Words(158f, 6, 14, false, 0x1C1C1E, "Edit"),
        Words(202f, 6, 14, false, 0x1C1C1E, "Insert"),
        Words(258f, 6, 14, false, 0x1C1C1E, "Format"),
        Words(320f, 6, 14, false, 0x1C1C1E, "View"),
        Words(368f, 6, 14, false, 0x1C1C1E, "Window"),
        Words(438f, 6, 14, false, 0x1C1C1E, "Help"),
        Box(1262, 9, 18, 10, 3, 0x1C1C1E),
        Box(1238, 9, 14, 10, 5, 0x1C1C1E),
        Words(1296f, 6, 14, false, 0x1C1C1E, "Tue 22 Dec  9:41"),
        Box(1346, 60, 52, 10, 4, 0x6FB1E8),
        Box(1340, 66, 64, 44, 7, 0x8CC4F0),
        Words(1343.2f, 116, 13, false, 0xFFFFFF, "Invoices"),
        Box(1346, 164, 52, 10, 4, 0x6FB1E8),
        Box(1340, 170, 64, 44, 7, 0x8CC4F0),
        Words(1350.4f, 220, 13, false, 0xFFFFFF, "Photos"),
        Box(1346, 268, 52, 10, 4, 0x6FB1E8),
        Box(1340, 274, 64, 44, 7, 0x8CC4F0),
        Words(1350.4f, 324, 13, false, 0xFFFFFF, "Travel"),
        Box(824, 96, 470, 330, 12, 0x000000, 0.22f),
        Box(820, 92, 470, 330, 12, 0x1E1F24),
        Box(820, 92, 470, 30, 12, 0x2C2D33),
        Box(834, 101, 12, 12, 6, 0xFF5F57),
        Box(854, 101, 12, 12, 6, 0xFEBC2E),
        Box(874, 101, 12, 12, 6, 0x28C840),
        Words(1000f, 98, 13, true, 0xB8B9C0, "build — zsh"),
        Words(836f, 134, 14, false, 0xE6E6EA, "~/work/site % bun run build"),
        Words(836f, 158, 14, false, 0xA6A8B3, "Bundled 214 modules in 1.8 s"),
        Words(836f, 182, 14, false, 0xA6A8B3, "index.html          4.1 KB"),
        Words(836f, 206, 14, false, 0xA6A8B3, "assets/app.js     182.6 KB"),
        Words(836f, 230, 14, false, 0xA6A8B3, "assets/app.css     31.0 KB"),
        Words(836f, 254, 14, false, 0x7FD88F, "✓ done"),
        Words(836f, 278, 14, false, 0xE6E6EA, "~/work/site % ▌"),
        Box(136, 86, 800, 660, 14, 0x000000, 0.25f),
        Box(130, 80, 800, 660, 14, 0xFFFFFF),
        Box(130, 80, 190, 660, 14, 0xF1F1F3),
        Box(300, 80, 20, 660, 0, 0xF1F1F3),
        Box(319, 80, 1, 660, 0, 0xDDDDE0),
        Box(148, 96, 12, 12, 6, 0xFF5F57),
        Box(168, 96, 12, 12, 6, 0xFEBC2E),
        Box(188, 96, 12, 12, 6, 0x28C840),
        Words(344f, 94, 15, true, 0x1C1C1E, "Autumn report"),
        Box(320, 122, 610, 1, 0, 0xE4E4E8),
        Box(700, 94, 24, 18, 5, 0xECECF0),
        Box(736, 94, 24, 18, 5, 0xECECF0),
        Box(772, 94, 24, 18, 5, 0xECECF0),
        Box(808, 94, 24, 18, 5, 0xECECF0),
        Box(844, 94, 24, 18, 5, 0xECECF0),
        Box(880, 94, 24, 18, 5, 0xECECF0),
        Box(140, 132, 170, 30, 7, 0xD9E6F7),
        Words(154f, 138, 14, true, 0x1C1C1E, "Summary"),
        Words(154f, 172, 14, false, 0x55555A, "Visitors"),
        Words(154f, 206, 14, false, 0x55555A, "Sales"),
        Words(154f, 240, 14, false, 0x55555A, "Costs"),
        Words(154f, 274, 14, false, 0x55555A, "Next year"),
        Words(154f, 308, 14, false, 0x55555A, "Appendix"),
        Words(362f, 146, 28, true, 0x1C1C1E, "A calm autumn"),
        Words(362f, 194, 15, false, 0x3A3A3C, "Visits rose by a fifth over the summer, most of them from people who"),
        Words(362f, 218, 15, false, 0x3A3A3C, "came back. The new pages load in under a second on a slow phone."),
        Words(362f, 242, 15, false, 0x3A3A3C, "Two things are open: the search and the payment page."),
        Words(362f, 286, 17, true, 0x1C1C1E, "Visitors by month"),
        Box(362, 520, 500, 1, 0, 0xC9C9CE),
        Box(386, 430, 44, 90, 6, 0x4A7FB5),
        Words(394f, 528, 13, false, 0x6E6E73, "Jun"),
        Box(466, 408, 44, 112, 6, 0x4A7FB5),
        Words(474f, 528, 13, false, 0x6E6E73, "Jul"),
        Box(546, 382, 44, 138, 6, 0x4A7FB5),
        Words(554f, 528, 13, false, 0x6E6E73, "Aug"),
        Box(626, 394, 44, 126, 6, 0x4A7FB5),
        Words(634f, 528, 13, false, 0x6E6E73, "Sep"),
        Box(706, 352, 44, 168, 6, 0x4A7FB5),
        Words(714f, 528, 13, false, 0x6E6E73, "Oct"),
        Box(786, 330, 44, 190, 6, 0xE08A4B),
        Words(794f, 528, 13, false, 0x6E6E73, "Nov"),
        Box(362, 566, 500, 30, 6, 0xF4F4F6),
        Words(376f, 572, 14, true, 0x1C1C1E, "Page"),
        Words(566f, 572, 14, true, 0x1C1C1E, "Visits"),
        Words(756f, 572, 14, true, 0x1C1C1E, "Change"),
        Words(376f, 604, 14, false, 0x1C1C1E, "Home"),
        Words(566f, 604, 14, false, 0x55555A, "48,210"),
        Words(756f, 604, 14, false, 0x55555A, "+18 %"),
        Box(362, 630, 500, 1, 0, 0xE9E9ED),
        Words(376f, 636, 14, false, 0x1C1C1E, "Prices"),
        Words(566f, 636, 14, false, 0x55555A, "21,904"),
        Words(756f, 636, 14, false, 0x55555A, "+27 %"),
        Box(362, 662, 500, 1, 0, 0xE9E9ED),
        Words(376f, 668, 14, false, 0x1C1C1E, "Contact"),
        Words(566f, 668, 14, false, 0x55555A, "6,381"),
        Words(756f, 668, 14, false, 0x55555A, "+4 %"),
        Box(362, 694, 500, 1, 0, 0xE9E9ED),
        Box(916, 130, 8, 170, 4, 0xB5B5BA),
        Box(430, 816, 580, 68, 20, 0xFFFFFF, 0.38f),
        Box(446, 826, 48, 48, 12, 0x3E8EDE),
        Box(460, 840, 20, 20, 10, 0xFFFFFF, 0.9f),
        Box(508, 826, 48, 48, 12, 0xF2F2F4),
        Box(522, 840, 20, 20, 5, 0x8E8E93, 0.9f),
        Box(570, 826, 48, 48, 12, 0x35B36B),
        Box(584, 840, 20, 20, 10, 0xFFFFFF, 0.9f),
        Box(632, 826, 48, 48, 12, 0xF5B942),
        Box(646, 840, 20, 20, 5, 0xFFFFFF, 0.9f),
        Box(694, 826, 48, 48, 12, 0xE5604D),
        Box(708, 840, 20, 20, 10, 0xFFFFFF, 0.9f),
        Box(756, 826, 48, 48, 12, 0x8A63D2),
        Box(770, 840, 20, 20, 5, 0xFFFFFF, 0.9f),
        Box(818, 826, 48, 48, 12, 0x1E1F24),
        Box(832, 840, 20, 20, 10, 0xFFFFFF, 0.9f),
        Box(880, 826, 48, 48, 12, 0x48B8C9),
        Box(894, 840, 20, 20, 5, 0xFFFFFF, 0.9f),
        Box(942, 826, 48, 48, 12, 0xD9D9DE),
        Box(956, 840, 20, 20, 10, 0x8E8E93, 0.9f),
        Box(466, 877, 5, 5, 2, 0x1C1C1E),
        Box(838, 877, 5, 5, 2, 0x1C1C1E),
    )
}
