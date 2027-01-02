package com.waifucave.moss.phone.model

import java.text.Normalizer
import java.util.Locale

// Words as every search compares them, by the desktop's rules (`plain` of the plugin SDK, `plain-text.ts`), as the iPhone's `SearchWords.swift`.

private val ACCENTS = Regex("[\\p{M}&&[^\\u3099\\u309A]]+")
private val KANA_MARKED = Regex("[\\u3040-\\u30FF][\\u3099\\u309A]")
private val SPACES = Regex("[\\s\\p{Z}]+")
private val PARTS = Regex("「([^」]*)」?|『([^』]*)』?|(?<=^|[\\s」』])\"(.*?)(?:\"(?=\\s|$)|$)|[^\\s「『]+")
// (A half-width letter's voiced mark, ｶﾞ, is a letter of its own to Unicode.)
private val SIGNS = Regex("[\\s\\p{Z}]+|\\P{M}[\\p{M}\\uFF9E\\uFF9F]*|\\p{M}+")

/** Small letters, accents off ("Cafe" finds "café"), wide and narrow letters alike ("２０２６" is "2026"), a run of spaces or lines as one space. A kana
 *  keeps its voiced mark: か is not が. */
internal fun plainWords(text: String): String {
    val plain = if (text.all { it.code < 128 }) text else
        Normalizer.normalize(text, Normalizer.Form.NFKD).replace(ACCENTS, "").replace(KANA_MARKED) { Normalizer.normalize(it.value, Normalizer.Form.NFC) }
    return plain.lowercase(Locale.ROOT).replace(SPACES, " ")
}

/** What was typed, as the words that all have to be there. What stands between quotes is one word, spaces and all; while it is typed the closing one may
 *  still be missing. A quote inside a word (27") is a sign like any other; the Japanese 「…」 and 『…』 stand without spaces around them. */
internal fun searchWords(query: String): List<String> = PARTS.findAll(plainWords(query).replace(Regex("[“”„]"), "\""))
    .map { m -> ((1..3).firstNotNullOfOrNull { m.groups[it]?.value } ?: m.value).trim() }.filter { it.isNotEmpty() }.toList()

internal fun fits(text: String, words: List<String>) = words.isEmpty() || plainWords(text).let { plain -> words.all { it in plain } }

/** Where in the text as written the words stand together, else the first of them. */
internal fun placeOf(words: List<String>, text: String): IntRange? {
    val plain = plainWords(text)
    val whole = words.joinToString(" ")
    val word = whole.takeIf { it.isNotEmpty() && it in plain } ?: words.filter { it in plain }.minByOrNull { plain.indexOf(it) } ?: return null
    val at = plain.indexOf(word)
    /** Where in `text` the place `at` of its plain words is. */
    fun written(at: Int): Int {
        var passed = 0
        for (sign in SIGNS.findAll(text)) { passed += plainWords(sign.value).length; if (passed > at) return sign.range.first }
        return text.length
    }
    return written(at) until written(at + word.length)
}
