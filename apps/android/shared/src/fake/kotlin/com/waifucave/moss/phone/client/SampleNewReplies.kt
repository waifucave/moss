package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.client.SampleData.ago
import com.waifucave.moss.phone.model.*

/** A coding session that went on while the person was away: they had seen it up to [SEEN], two answers came since. */
object SampleNewReplies {
    const val SEEN = 9L
    /** The sample's sessions, the first of them at work still or done. */
    fun sessions(works: Boolean): List<SessionRow> = SampleData.sessions.map {
        if (it.id != "c1") it.copy(needsYou = null)
        else it.copy(title = "Settings as forms", needsYou = null, seen = SEEN, status = if (works) SessionStatus.prompting else SessionStatus.idle)
    }
    val messages: List<ChatMessage> get() = listOf(
        ChatMessage("c1#2", MessageRole.user, "Split the settings page into one form per section, and keep its tests green.", ago(1800)),
        ChatMessage("c1#5", MessageRole.agent, "I read the page first. It draws every section itself, saves them all with one button, and its tests press that button.\n\nSo I'll go section by section: each gets its own form and saves by itself, and the tests follow the section they are about.\n\nThe order stays as it is now: appearance, notifications, keys, devices. Nothing a person set is lost on the way.", ago(1500)),
        ChatMessage("c1#7", MessageRole.agent, "Appearance holds the theme, the text size and the person's shard. The theme and the size apply as soon as they are picked, so that form needs no button; only the shard has one, since it is made in steps.\n\nNotifications is a list of switches. Each one saves by itself, and one that couldn't be saved goes back to where it was and says so under it.\n\nKeys keeps what it does today: a key is typed once, never shown again, and removing one asks first.\n\nDevices is mostly a list. Renaming saves when the field is left; removing keeps its card.", ago(1200)),
        ChatMessage("c1#9", MessageRole.agent, "Appearance and notifications are forms of their own now. Their 18 tests pass.\n\nKeys is next. It asks before it removes one, so its form keeps that question.\n\nWhat I left alone: the words on the page, the order of the sections, and where each setting is stored. The old page's tests now press the switch or the field they are about, so a section that breaks says so by its own name.\n\nDevices comes last, since its card is shared with the phones.", ago(900)),
        ChatMessage("c1#14", MessageRole.agent, "Keys and devices are done too. All 42 tests pass.\n\nThe old page file is no longer used by anything, so I removed it.", ago(300)),
        ChatMessage("c1#19", MessageRole.agent, "One thing to know: the old page saved a section even when nothing in it had changed. The new forms save only what you change.", ago(120)),
    )
}
