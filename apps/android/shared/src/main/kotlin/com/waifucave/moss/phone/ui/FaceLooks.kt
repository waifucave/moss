package com.waifucave.moss.phone.ui

import com.waifucave.moss.phone.face.LivingBots
import com.waifucave.moss.phone.model.BotFaceSpec

/** Share immutable outlines and traits. Every visible instance keeps its own motion state. */
internal object FaceLooks {
    private val cache = LinkedHashMap<Pair<String?, BotFaceSpec?>, LivingBots.Bot>(64, .75f, true)
    fun get(name: String?, face: BotFaceSpec?): LivingBots.Bot {
        val key = name to face
        synchronized(cache) { cache[key]?.let { return it } }
        val bot = LivingBots.makeBot(name, face?.shape, face?.color, face?.eyes, face?.temper, face?.seed)
        synchronized(cache) {
            cache[key] = bot
            if (cache.size > 128) cache.remove(cache.keys.first())
        }
        return bot
    }
}
