package com.waifucave.moss.phone

import androidx.compose.ui.geometry.Rect
import com.waifucave.moss.phone.model.BotFaceSpec
import com.waifucave.moss.phone.ui.FaceGlow
import org.junit.Assert.*
import org.junit.Test

class FaceMaterialTest {
    @Test fun noMaterialDrawsFlat() {
        assertNull(FaceGlow.forMaterial(BotFaceSpec().material, Rect.Zero))
        assertNull(FaceGlow.forMaterial("flat", Rect.Zero))
    }

    @Test fun goldGlowUsesTheIconStops() {
        assertNotNull(FaceGlow.forMaterial("glow", Rect.Zero))
        assertArrayEquals(intArrayOf(0xFFDF8210.toInt(), 0xFFF6A217.toInt(), 0xFFFFCF55.toInt()), FaceGlow.stops("#F6A217"))
        assertArrayEquals(intArrayOf(0xFF4889D0.toInt(), 0xFF4A9CEC.toInt(), 0xFF89BFF3.toInt()), FaceGlow.stops("rgb(74,156,236)"))
    }
}
