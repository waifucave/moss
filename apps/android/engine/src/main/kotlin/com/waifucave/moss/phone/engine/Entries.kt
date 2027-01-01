package com.waifucave.moss.phone.engine

import com.waifucave.moss.phone.model.EntryTrouble
import com.waifucave.moss.phone.model.LinkReach
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phonecore.CoreException

/** When an entry of this phone is paired anew from its other app. */
internal object Entries {
    fun recent(at: Long?, now: Long): Boolean = at != null && now - at < 60_000

    /** What an error says of an entry. [EntryTrouble.Gone] alone is an entry that is no use any more; a locked phone, no network or anything else says
     *  nothing against it. */
    fun troubleOf(e: Exception): EntryTrouble? = when (e) {
        is CoreException.Storage -> if ("not available now" in e.reason) EntryTrouble.Locked else EntryTrouble.Gone
        is CoreException.Invalid -> EntryTrouble.Gone
        is CoreException.Offline -> EntryTrouble.Network
        else -> null
    }

    /** Whether the entry in use is asked for anew, by how it stands: true, and it is no use as it is; false, it may still come back by itself; null: it isn't.
     *  MOSS's own entry is never made again for silence: the person's way in hangs on it. */
    fun anew(app: PhoneApp, reach: LinkReach): Boolean? = when (reach) {
        LinkReach.CantOpenGone, LinkReach.NotPaired -> true
        LinkReach.CantReach -> if (app == PhoneApp.code) false else null
        LinkReach.Up, LinkReach.Trying, LinkReach.CantOpenLocked, LinkReach.CantOpenNetwork -> null
    }
}
