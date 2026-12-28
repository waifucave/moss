package com.waifucave.moss.phone.ui

import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import com.waifucave.moss.phone.model.*

internal data class CodeAppearance(val theme: String, val font: FontFamily)
internal val LocalCodeAppearance = compositionLocalOf<CodeAppearance?> { null }

internal fun codeAppearance(host: SettingsComputerList?): CodeAppearance {
    fun value(id: String) = (host?.entries?.firstOrNull { it.id == id && it.shown(PhoneApp.code) }?.value as? SettingValue.Text)?.value
    val face = value("ui.codeFont")?.takeIf { it.isNotBlank() && it.length <= 60 }?.let {
        android.graphics.Typeface.create(it, android.graphics.Typeface.NORMAL).takeUnless { found -> found == android.graphics.Typeface.DEFAULT }
    }
    return CodeAppearance(value("ui.codeTheme") ?: "theme", if (face == null) FontFamily.Monospace else FontFamily(face))
}

/**
 * Colours for a block of code in a bot's answer: words, strings, numbers, calls, types and comments, told apart by one pass of one
 * expression per family of languages. The rules, the words and the colours are the desktop's (`highlight.tsx`), and the iPhone's
 * (`CodeColours.swift`) are the same; bubble-cases.json (`code`) is the table they are read against. An unknown language, or a very
 * long block, stays plain. The code itself is never changed.
 */
internal object CodeColours {
    enum class Kind { comment, string, number, keyword, call, type }
    class Piece(val kind: Kind, val start: Int, val end: Int)

    /** Past this many characters a block stays plain: a pasted log costs nothing. */
    const val MOST = 20_000

    private const val C_LIKE = "as async await break case catch class const continue default delete do else enum export extends false final finally for from function get if implements import in instanceof interface let new null of override package private protected public readonly return set static struct super switch this throw throws true try type typeof undefined using var void while with yield"
    private val WORDS = mapOf(
        "js" to C_LIKE,
        "swift" to "$C_LIKE actor associatedtype defer didSet extension fileprivate func guard init inout internal is lazy nil nonisolated open protocol repeat rethrows self some subscript throws typealias unowned weak where willSet",
        "rust" to "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while",
        "go" to "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var",
        "c" to "$C_LIKE auto bool char double extern float goto inline int long namespace nullptr operator register short signed sizeof template typedef union unsigned virtual volatile",
        "kotlin" to "$C_LIKE companion data fun is object sealed suspend val when",
        "python" to "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield",
        "ruby" to "and begin break case class def do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield",
        "shell" to "case do done elif else esac export fi for function if in local return select then until while",
        "sql" to "ADD ALTER AND AS ASC BY CASE CREATE DELETE DESC DISTINCT DROP ELSE END EXISTS FROM GROUP HAVING IN INDEX INNER INSERT INTO IS JOIN KEY LEFT LIKE LIMIT NOT NULL ON OR ORDER OUTER PRIMARY RIGHT SELECT SET TABLE THEN UNION UPDATE VALUES WHEN WHERE WITH",
        "data" to "true false null yes no",
    )

    private class Language(val family: String?, val name: String)
    /** A language's family, and its name as it is written over the block. */
    private val LANGUAGES: Map<String, Language> = buildMap {
        fun add(tags: String, family: String?, name: String) = tags.split(' ').forEach { put(it, Language(family, name)) }
        add("javascript js jsx mjs", "js", "JavaScript"); add("ts tsx typescript", "js", "TypeScript"); add("java", "js", "Java"); add("php", "js", "PHP"); add("dart", "js", "Dart")
        add("css", "js", "CSS"); add("scss", "js", "SCSS"); add("swift", "swift", "Swift"); add("rust rs", "rust", "Rust"); add("go golang", "go", "Go"); add("c h", "c", "C")
        add("cpp c++ cc", "c", "C++"); add("cs csharp", "c", "C#"); add("objc", "c", "Objective-C"); add("kotlin kt", "kotlin", "Kotlin"); add("python py", "python", "Python")
        add("ruby rb", "ruby", "Ruby"); add("bash sh shell zsh fish", "shell", "Shell"); add("powershell pwsh ps1", "shell", "PowerShell"); add("sql", "sql", "SQL"); add("json jsonc", "data", "JSON"); add("yaml yml", "data", "YAML")
        add("toml", "data", "TOML"); add("html", null, "HTML"); add("xml", null, "XML"); add("markdown md", null, "Markdown"); add("diff", null, "Diff"); add("text txt plain plaintext", null, "Text")
    }

    /** The language as a person writes it; one that isn't known as the bot wrote it, and none is just code. */
    fun name(language: String?): String = if (language.isNullOrBlank()) "Code" else LANGUAGES[language.lowercase()]?.name ?: language

    private fun kinds(family: String) = if (family == "shell") listOf(Kind.comment, Kind.string, Kind.type, Kind.number, Kind.keyword, Kind.call)
        else listOf(Kind.comment, Kind.string, Kind.number, Kind.keyword, Kind.type, Kind.call)

    private val built = java.util.concurrent.ConcurrentHashMap<String, Regex>()
    private fun expression(family: String): Regex = built.getOrPut(family) {
        val d = "\\$"
        val comment = when (family) { "sql" -> """--[^\n]*"""; "python", "ruby", "shell", "data" -> """(?<![^\s])#[^\n]*"""; else -> """//[^\n]*|/\*[\s\S]*?\*/""" }
        // In the order of `kinds`; a command's own word is the first of a line, or comes after what starts another command.
        val source = buildList {
            add("($comment)")
            add("""("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`)""")
            if (family == "shell") add("""($d\{[^}\n]*\}|$d\w+)""")
            add("""(\b(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b)""")
            add("""((?<![\w$d.\-])(?:${WORDS.getValue(family).replace(' ', '|')})(?![\w$d\-]))""")
            if (family == "shell") add("""((?<=^[ \t]{0,60}|[;|\&(][ \t]{0,9}|\b(?:do|then|else)[ \t]{1,9})[A-Za-z_./~][\w./~+\-]*(?![\w=]))""")
            else { add("""((?<![\w$d])[A-Z][A-Za-z\d]*[a-z][A-Za-z\d]*(?![\w$d]))"""); add("""((?<![\w$d])[a-z_$d][\w$d]*(?=\())""") }
        }.joinToString("|")
        Regex(source, if (family == "sql") setOf(RegexOption.MULTILINE, RegexOption.IGNORE_CASE) else setOf(RegexOption.MULTILINE))
    }

    /** What in the code is what, in its order; null when the language isn't one of ours. */
    fun pieces(code: String, language: String?): List<Piece>? {
        val family = language?.let { LANGUAGES[it.lowercase()]?.family } ?: return null
        if (code.length > MOST) return null
        val kinds = kinds(family)
        return expression(family).findAll(code).mapNotNull { m ->
            val at = kinds.indices.firstOrNull { m.groups[it + 1] != null }
            if (at == null || m.value.isEmpty()) return@mapNotNull null
            val end = m.range.last + 1
            // What a value is called is set apart from the value.
            val named = family == "data" && kinds[at] == Kind.string && code.indices.asSequence().drop(end).firstOrNull { code[it] != ' ' }?.let { code[it] == ':' } == true
            Piece(if (named) Kind.type else kinds[at], m.range.first, end)
        }.toList()
    }

    fun colour(kind: Kind, dark: Boolean, quiet: Color): Color = when (kind) {
        Kind.keyword -> if (dark) Color(0xFFB68ACD) else Color(0xFF7D3F98)
        Kind.string -> if (dark) Color(0xFFA9EA7B) else Color(0xFF376A14)
        Kind.number -> if (dark) Color(0xFF84D0D0) else Color(0xFF0B6B6B)
        Kind.call -> if (dark) Color(0xFF7CBCF8) else Color(0xFF1D5F9E)
        Kind.type -> if (dark) Color(0xFFDBB28B) else Color(0xFF8A5220)
        Kind.comment -> quiet
    }

    private fun palette(theme: String, kind: Kind, dark: Boolean, quiet: Color) = when (theme to kind) {
        "warm" to Kind.keyword -> if (dark) Color(0xFFF0957F) else Color(0xFFA03A2E)
        "warm" to Kind.string -> if (dark) Color(0xFFE2C46B) else Color(0xFF6E5B00)
        "warm" to Kind.number -> if (dark) Color(0xFFE0A0CC) else Color(0xFF8A3F74)
        "warm" to Kind.call -> if (dark) Color(0xFFF0B06E) else Color(0xFF8A4B12)
        "warm" to Kind.type -> if (dark) Color(0xFFC3CC7A) else Color(0xFF5B6416)
        "cool" to Kind.keyword -> if (dark) Color(0xFF93AEFF) else Color(0xFF3A55B8)
        "cool" to Kind.string -> if (dark) Color(0xFF7FD6C4) else Color(0xFF0A6A5C)
        "cool" to Kind.number -> if (dark) Color(0xFFC6A6F5) else Color(0xFF7044A8)
        "cool" to Kind.call -> if (dark) Color(0xFF86C8F2) else Color(0xFF1F6391)
        "cool" to Kind.type -> if (dark) Color(0xFFB0BEE6) else Color(0xFF4A5A86)
        "strong" to Kind.keyword -> if (dark) Color(0xFFFF7AC6) else Color(0xFFB0007A)
        "strong" to Kind.string -> if (dark) Color(0xFF7EE787) else Color(0xFF0A6B1F)
        "strong" to Kind.number -> if (dark) Color(0xFF79C0FF) else Color(0xFF0550C8)
        "strong" to Kind.call -> if (dark) Color(0xFFD2A8FF) else Color(0xFF6A32C9)
        "strong" to Kind.type -> if (dark) Color(0xFFFFB870) else Color(0xFF9A4600)
        else -> colour(kind, dark, quiet)
    }

    fun coloured(code: String, language: String?, dark: Boolean, quiet: Color, theme: String = "theme"): AnnotatedString =
        readPart(ReplyPart.Code, code) {
            buildAnnotatedString {
                append(code)
                if (theme != "plain") for (p in pieces(code, language).orEmpty()) addStyle(SpanStyle(color = palette(theme, p.kind, dark, quiet)), p.start, p.end)
            }
        } ?: AnnotatedString(code)
}
