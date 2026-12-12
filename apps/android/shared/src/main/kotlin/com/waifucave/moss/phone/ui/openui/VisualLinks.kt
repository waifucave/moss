package com.waifucave.moss.phone.ui.openui

import java.net.IDN

/**
 * The one rule for a link, on every surface: the desktop's `safeLink`, `targetOf` and `wordsShowTarget`
 * (plugins/moss/plugins/conversation/client/links.ts). Markdown's links and a reply's interface both go through it.
 *
 * * [safe]: the link starts with its scheme, the scheme is http, https or mailto, and an http or https link has `//` and a
 *   host (a mailto link needs none). Anything else (`javascript:`, `file:`, `ftp:`, `data:`, a relative link, `//host/x`,
 *   `https://`, `http:coast`) is refused. The link comes back as written, its scheme in lower case.
 * * [targetOf]: where a safe link goes, for the reader. A web link's host in its ASCII (punycode) form, in lower case, with
 *   its port unless that is the scheme's own (443 for https, 80 for http), an IPv6 host in brackets; a mail link's address.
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
        // A web address is `//` and a host. A backslash is read as `/` by browsers, so the host it names can't be told.
        if (!rest.startsWith("//") || rest.length < 3 || rest[2] == '/' || text.contains('\\')) return null
        val parts = webParts(scheme, rest.substring(2)) ?: return null
        if (parts.host.isEmpty()) return null
        return scheme + text.substring(scheme.length)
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
        return plain == bare(url) || (target != null && plain == target.lowercase())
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
            if (rawHost.length < 3 || rawHost.any { it !in "[]:.0123456789abcdefABCDEF%" }) return null
        } else {
            val colon = hostPort.lastIndexOf(':')
            rawHost = if (colon < 0) hostPort else hostPort.substring(0, colon)
            rawPort = if (colon < 0) "" else hostPort.substring(colon + 1)
            if (rawHost.isEmpty()) return null
        }
        if (rawPort.any { it !in '0'..'9' }) return null
        val number = if (rawPort.isEmpty()) null else rawPort.toIntOrNull() ?: return null
        if (number != null && number > 65_535) return null
        val host = if (rawHost.startsWith("[")) rawHost.lowercase() else asciiHost(rawHost) ?: return null
        val own = if (scheme == "https") 443 else 80
        return Web(host, if (number == null || number == own) null else number.toString())
    }

    /** A domain host as the system names it: percent escapes decoded, its Unicode labels in punycode, in lower case. */
    private fun asciiHost(raw: String): String? {
        val decoded = if (raw.contains('%')) decode(raw) ?: return null else raw
        if (decoded.isEmpty() || decoded.any { it <= ' ' || it in "#/:<>?@[\\]^|%" }) return null
        val ascii = try { IDN.toASCII(decoded) } catch (e: IllegalArgumentException) { return null }
        return if (ascii.isEmpty()) null else ascii.lowercase()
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
