package com.waifucave.moss.phone.ui.openui

import java.net.IDN

/**
 * The one rule for a link, on every surface: the desktop's `safeLink`, `targetOf` and `wordsShowTarget`
 * (plugins/moss/plugins/conversation/client/links.ts). Markdown's links and a reply's interface both go through it.
 *
 * * [safe]: the link starts with its scheme, the scheme is http, https or mailto, and an http or https link has a host
 *   (a mailto link needs none). Anything else (`javascript:`, `file:`, `ftp:`, `data:`, a relative link, `//host/x`,
 *   `https://`) is refused. A web link comes back as `scheme://` and what follows the slashes, its scheme in lower case.
 * * [targetOf]: where a safe link goes, for the reader. A web link's host in its ASCII (punycode) form, in lower case, with
 *   its port unless that is the scheme's own (443 for https, 80 for http), an IPv6 host in brackets, an IPv4 host as four
 *   decimal numbers (`0x7f.1` is `127.0.0.1`); a mail link's address.
 *
 * plugins/moss/plugins/conversation/link-cases.json is the table every surface keeps: the desktop's own outcome for each
 * link. Where this port is stricter than the desktop (a backslash, whitespace or a control character anywhere, an empty
 * mail address, a label whose ASCII form is over 63 characters) the row says `phonesStricter`.
 */
object VisualLinks {
    private val SCHEME = Regex("^([A-Za-z][A-Za-z0-9+.-]*):")

    /** The link's absolute URL when it may open (the scheme in lower case, the rest as written), else `null`. */
    fun safe(raw: String?): String? {
        val text = raw?.trim() ?: return null
        val scheme = SCHEME.find(text)?.groupValues?.get(1)?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https" && scheme != "mailto") return null
        if (text.any { it.isWhitespace() || it.isISOControl() }) return null
        val rest = text.substring(scheme.length + 1)
        if (scheme == "mailto") return if (rest.isEmpty()) null else scheme + text.substring(scheme.length)
        // After the scheme any run of slashes, even none, leads to the host (the desktop's address parser reads `https:example.com` so).
        // A backslash is read as `/` by browsers, so the host it names can't be told.
        if (text.contains('\\')) return null
        val afterSlashes = rest.trimStart('/')
        val parts = webParts(scheme, afterSlashes) ?: return null
        if (parts.host.isEmpty()) return null
        return "$scheme://$afterSlashes"
    }

    /** Where a safe link goes: a web link's host (with a port if it is not the scheme's own), a mail link's address. */
    fun targetOf(url: String): String? {
        val link = safe(url) ?: return null
        val scheme = link.substringBefore(':')
        val rest = link.substring(scheme.length + 1)
        if (scheme == "mailto") {
            val address = rest.takeWhile { it != '?' && it != '#' }
            return decode(address)
        }
        val parts = webParts(scheme, rest.substring(2)) ?: return null
        return if (parts.port == null) parts.host else "${parts.host}:${parts.port}"
    }

    /** True when the words already say the target (the URL itself, or just its host), so none is added beside them. */
    fun wordsShowTarget(words: String, url: String): Boolean {
        val plain = bare(words)
        if (plain.isEmpty()) return false
        val target = targetOf(url)
        return plain == bare(normalized(url)) || (target != null && plain == target.lowercase())
    }

    /** The link with its scheme and host as the browser's address parser writes them (lower case, punycode, an IPv4 host as four numbers, no default port). */
    private fun normalized(url: String): String {
        val link = safe(url) ?: return url
        val scheme = link.substringBefore(':')
        if (scheme == "mailto") return link
        val afterSlashes = link.substring(scheme.length + 3)
        val authority = afterSlashes.takeWhile { it != '/' && it != '?' && it != '#' }
        val parts = webParts(scheme, afterSlashes) ?: return link
        val user = if (authority.contains('@')) authority.substringBeforeLast('@') + "@" else ""
        return scheme + "://" + user + parts.host + (parts.port?.let { ":$it" } ?: "") + afterSlashes.substring(authority.length)
    }

    /** The first link of `urls` that may open, in order, or `null`: a press opens at most this one. */
    fun firstOpenable(urls: List<String>): String? = urls.firstNotNullOfOrNull { safe(it) }

    private fun bare(s: String): String {
        var t = s.trim().lowercase()
        for (prefix in listOf("https://", "http://", "mailto:")) if (t.startsWith(prefix)) { t = t.removePrefix(prefix); break }
        return t.trimEnd('/')
    }

    private class Web(val host: String, val port: String?)

    /** The host and the port to show of `//authority/path…` (the `//` already removed), or `null` when they are not a host. */
    private fun webParts(scheme: String, afterSlashes: String): Web? {
        val authority = afterSlashes.takeWhile { it != '/' && it != '?' && it != '#' }
        val hostPort = authority.substringAfterLast('@')
        val rawHost: String
        val rawPort: String
        if (hostPort.startsWith("[")) {
            val close = hostPort.indexOf(']')
            if (close < 0) return null
            rawHost = hostPort.substring(0, close + 1)
            val after = hostPort.substring(close + 1)
            if (after.isNotEmpty() && !after.startsWith(":")) return null
            rawPort = after.removePrefix(":")
        } else {
            val colon = hostPort.lastIndexOf(':')
            rawHost = if (colon < 0) hostPort else hostPort.substring(0, colon)
            rawPort = if (colon < 0) "" else hostPort.substring(colon + 1)
            if (rawHost.isEmpty()) return null
        }
        if (rawPort.any { it !in '0'..'9' }) return null
        val number = if (rawPort.isEmpty()) null else rawPort.toIntOrNull() ?: return null
        if (number != null && number > 65_535) return null
        val host = if (rawHost.startsWith("[")) ipv6(rawHost) ?: return null else ipv4(asciiHost(rawHost) ?: return null) ?: return null
        val own = if (scheme == "https") 443 else 80
        return Web(host, if (number == null || number == own) null else number.toString())
    }

    /** A domain host as the system names it: percent escapes decoded, its Unicode labels in punycode, in lower case. */
    private fun asciiHost(raw: String): String? {
        val decoded = if (raw.contains('%')) decode(raw) ?: return null else raw
        if (decoded.isEmpty() || decoded.any { it <= ' ' || it in "#/:<>?@[\\]^|%" }) return null
        val ascii = try { IDN.toASCII(decoded) } catch (e: IllegalArgumentException) { return null } catch (e: RuntimeException) { return null }
        return if (ascii.isEmpty()) null else ascii.lowercase()
    }

    /** An IPv6 host as the desktop's address parser writes it: eight groups, or `::` once for a run of zero groups, an IPv4 tail allowed, no zone; in brackets, lower case, the longest run of two or more zero groups (the first of equals) as `::`. */
    private fun ipv6(bracketed: String): String? {
        if (!bracketed.startsWith("[") || !bracketed.endsWith("]") || bracketed.length < 4) return null
        val body = bracketed.substring(1, bracketed.length - 1)
        fun dotted(s: String): List<Int>? {
            val parts = s.split('.')
            if (parts.size != 4) return null
            val n = parts.map { p ->
                if (p.isEmpty() || p.length > 3 || p.any { it !in '0'..'9' } || (p.length > 1 && p.startsWith("0"))) return null
                p.toInt().also { if (it > 255) return null }
            }
            return listOf(n[0] shl 8 or n[1], n[2] shl 8 or n[3])
        }
        fun groups(s: String, tail: Boolean): List<Int>? {
            if (s.isEmpty()) return emptyList()
            val parts = s.split(':')
            val out = ArrayList<Int>()
            for ((i, p) in parts.withIndex()) {
                if (p.contains('.')) {
                    if (!tail || i != parts.size - 1) return null
                    out += dotted(p) ?: return null
                } else {
                    if (p.length !in 1..4 || p.any { it !in '0'..'9' && it !in 'a'..'f' && it !in 'A'..'F' }) return null
                    out += p.toInt(16)
                }
            }
            return out
        }
        val all: List<Int>
        val gap = body.indexOf("::")
        if (gap >= 0) {
            val rightText = body.substring(gap + 2)
            if (rightText.contains("::")) return null
            val l = groups(body.substring(0, gap), false) ?: return null
            val r = groups(rightText, true) ?: return null
            if (l.size + r.size > 7) return null
            all = l + List(8 - l.size - r.size) { 0 } + r
        } else {
            all = groups(body, true) ?: return null
            if (all.size != 8) return null
        }
        var bestStart = -1
        var bestLength = 1
        var i = 0
        while (i < 8) {
            if (all[i] != 0) { i++; continue }
            var j = i
            while (j < 8 && all[j] == 0) j++
            if (j - i > bestLength) { bestStart = i; bestLength = j - i }
            i = j
        }
        fun hex(from: Int, to: Int) = all.subList(from, to).joinToString(":") { it.toString(16) }
        return if (bestStart < 0) "[" + hex(0, 8) + "]" else "[" + hex(0, bestStart) + "::" + hex(bestStart + bestLength, 8) + "]"
    }

    /** An IPv4 host as four decimal numbers (`0x7f.1`, `2130706433` and `0177.0.0.1` are all 127.x), the host itself when it does not end in a number, `null` when it ends in one that is not an address. */
    private fun ipv4(host: String): String? {
        var labels = host.split('.')
        if (labels.size > 1 && labels.last().isEmpty()) labels = labels.dropLast(1)
        val last = labels.last()
        if (last.isEmpty() || !(last.all { it in '0'..'9' } || (last.length >= 2 && last.startsWith("0x") && last.drop(2).all { it in '0'..'9' || it in 'a'..'f' }) || last == "0x")) return host
        if (labels.size > 4) return null
        val numbers = labels.map { number(it) ?: return null }
        for (n in numbers.dropLast(1)) if (n > 255L) return null
        var limit = 1L
        repeat(5 - numbers.size) { limit *= 256L }
        if (numbers.last() >= limit) return null
        var value = numbers.last()
        numbers.dropLast(1).forEachIndexed { i, n -> var m = n; repeat(3 - i) { m *= 256L }; value += m }
        return "${value shr 24 and 255}.${value shr 16 and 255}.${value shr 8 and 255}.${value and 255}"
    }

    /** One IPv4 number as the address parser reads it: `0x` hex, a leading `0` octal, else decimal; a huge one is capped, `null` when it is not one. */
    private fun number(label: String): Long? {
        if (label.isEmpty()) return null
        var digits = label
        var radix = 10
        if (digits.length >= 2 && digits.startsWith("0x")) { digits = digits.drop(2); radix = 16 }
        else if (digits.length >= 2 && digits.startsWith("0")) { digits = digits.drop(1); radix = 8 }
        if (digits.isEmpty()) return 0L
        var value = 0L
        for (c in digits) {
            val d = Character.digit(c, radix)
            if (d < 0) return null
            value = minOf(value * radix + d, 1L shl 40)
        }
        return value
    }

    /** JavaScript's `decodeURIComponent`: `%XX` escapes as UTF-8 bytes (a `+` stays a plus), `null` when one is malformed. */
    private fun decode(s: String): String? {
        if (!s.contains('%')) return s
        val out = java.io.ByteArrayOutputStream()
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (c == '%') {
                if (i + 2 >= s.length) return null
                val hex = s.substring(i + 1, i + 3)
                if (hex.any { it !in '0'..'9' && it !in 'a'..'f' && it !in 'A'..'F' }) return null
                out.write(hex.toInt(16))
                i += 3
            } else {
                out.write(c.toString().toByteArray(Charsets.UTF_8))
                i++
            }
        }
        val decoder = Charsets.UTF_8.newDecoder()
        return try { decoder.decode(java.nio.ByteBuffer.wrap(out.toByteArray())).toString() } catch (e: java.nio.charset.CharacterCodingException) { null }
    }
}
