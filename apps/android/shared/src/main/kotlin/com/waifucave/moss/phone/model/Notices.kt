package com.waifucave.moss.phone.model

import com.waifucave.moss.phone.ui.phoneText

/**
 * The words of the engine's notices list, the desktop's `NOTICE_WORDS` (`apps/moss/src/shared/view.ts`), in one place. A row of
 * `NoticesTest` reads that file, so a word cannot drift. `{}` is where a count goes.
 */
object NoticeWords {
    const val row = "Notices"
    const val title = "From MOSS"
    const val dismiss = "Dismiss"
    const val dismissAll = "Dismiss all"
    const val repeatsTemplate = "said {} times"
    const val moreTemplate = "and {} more"
    const val unseenTemplate = "{} unseen"

    fun repeats(n: Int) = phoneText(repeatsTemplate.replace("{}", "{0}"), n)
    fun more(n: Int) = phoneText(moreTemplate.replace("{}", "{0}"), n)
    fun unseen(n: Int) = phoneText(unseenTemplate.replace("{}", "{0}"), n)
}

/**
 * One notice the engine has for the person (`notices.list`, `notice_changed`), as the desktop draws it: the engine's sentence,
 * then the names it is about (`names`: each in quotes, cut in the middle at 40, joined by " · "; the core makes it).
 */
/** One of the engine's own sentences by its key and the names in it (`NoticeCatalog.told`). */
data class Told(val key: String, val names: Map<String, String> = emptyMap())

data class EngineNotice(
    val id: String,
    val text: String,
    val names: String? = null,
    /** How many more of the same kind from the same computer were folded into this one. */
    val more: Int? = null,
    val first: Long = 0,
    val at: Long = 0,
    /** How many times it was said (1 for once). */
    val count: Int = 1,
    val seen: Boolean = false,
    /** What a bot can't say itself, a card in its chat too: `text` is its few words, `said` the sentence under them. */
    val warning: Warning? = null,
    val said: String? = null,
    /** The keys of `text` and `said`, where the engine sends them. */
    val told: Told? = null,
    val toldSaid: Told? = null,
) {
    /** The small line under the sentence: the names, "said N times" when more than once, "and N more" when folded; null for none. */
    val detail: String?
        get() = listOfNotNull(names, if (count > 1) NoticeWords.repeats(count) else null, more?.takeIf { it > 0 }?.let { NoticeWords.more(it) })
            .joinToString(" · ").ifEmpty { null }
}

/** Warnings before what MOSS has to say otherwise. */
internal val List<EngineNotice>.warningsFirst: List<EngineNotice> get() = filter { it.warning != null } + filter { it.warning == null }

/** The list after a `notice_changed`: `gone` removes them by id; otherwise each replaces its own or is added. Newest first. */
fun List<EngineNotice>.applying(changed: List<EngineNotice>, gone: Boolean): List<EngineNotice> {
    val ids = changed.map { it.id }.toSet()
    val kept = filter { it.id !in ids }
    return if (gone) kept else (changed + kept).sortedByDescending { it.at }.take(NOTICES_MAX)
}

/** The most notices the engine keeps (`NOTICES_MAX`). */
const val NOTICES_MAX = 200
