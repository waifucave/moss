package com.waifucave.moss.phone.ui

import kotlin.math.floor
import kotlin.math.ceil
import androidx.compose.ui.layout.layout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em

/**
 * A bare web address of a site everybody knows is shown as the site's sign and a short name in its place: YouTube, a GitHub repository by
 * its own name, an account on X, a community on Reddit, an article of Wikipedia (the desktop's `knownSites.ts` holds the same rules). A link that has words of its own keeps them; what is copied is the address.
 */
internal data class KnownSite(val site: Site, val name: String) {
    enum class Site { youtube, github, x, reddit, spotify, wikipedia, wechat;
        /** A sign that has a colour of its own wears it on a bot's grey. */
        val ink: Color? get() = if (this == youtube) Color(0xFFFF0033) else null
        val vector: ImageVector get() = SIGNS.getValue(this).value
    }

    companion object {
        private val AHEAD = Regex("^(www|m|music)\\.")
        private val ACCOUNT = Regex("[A-Za-z0-9_]{1,15}")
        /** What stands first in an address on X and is no account. */
        private val NO_ACCOUNT = setOf("home", "i", "search", "explore", "settings", "notifications", "messages", "intent", "share", "hashtag", "compose", "login", "signup", "tos", "privacy")
        private val COMMIT = Regex("[0-9a-fA-F]{7,40}")
        fun of(address: String): KnownSite? {
            val uri = runCatching { java.net.URI(address) }.getOrNull() ?: return null
            if (uri.scheme?.lowercase() !in setOf("https", "http")) return null
            val host = uri.host?.lowercase()?.replace(AHEAD, "")
            if (host == "youtube.com" || host == "youtu.be") return KnownSite(Site.youtube, "YouTube")
            val path = uri.path.orEmpty().split('/').filter { it.isNotEmpty() }
            fun on(site: String) = host == site || host.orEmpty().endsWith(".$site")
            val first = path.firstOrNull()
            if (host in setOf("x.com", "twitter.com", "mobile.twitter.com")) return KnownSite(Site.x, first?.takeIf { ACCOUNT.matches(it) && it.lowercase() !in NO_ACCOUNT }?.let { "@$it" } ?: "X")
            if (on("reddit.com") || host == "redd.it") return KnownSite(Site.reddit, if (path.size > 1 && first in setOf("r", "u", "user")) (if (first == "r") "r/" else "u/") + path[1] else "Reddit")
            if (on("spotify.com") || host == "spotify.link") return KnownSite(Site.spotify, "Spotify")
            if (on("wikipedia.org")) return KnownSite(Site.wikipedia, if (path.size > 1 && first == "wiki") path.drop(1).joinToString("/").replace('_', ' ') else "Wikipedia")
            if (on("wechat.com") || on("weixin.qq.com")) return KnownSite(Site.wechat, "WeChat")
            if (host != "github.com") return null
            if (path.size < 2) return KnownSite(Site.github, path.firstOrNull() ?: "GitHub")
            val repo = path[1].removeSuffix(".git"); val what = path.getOrNull(2); val which = path.getOrNull(3)
            // A commit by the seven letters GitHub itself shortens it to, an issue or a pull request by its number.
            val commit = if (what == "commit") which else if (what == "pull" && path.getOrNull(4) == "commits") path.getOrNull(5) else null
            val end = when {
                commit != null && COMMIT.matches(commit) -> commit.take(7)
                (what == "pull" || what == "issues") && !which.isNullOrEmpty() && which.all { it in '0'..'9' } -> "#$which"
                else -> null
            }
            return KnownSite(Site.github, if (end == null) repo else "$repo\u00A0$end")
        }
        /** Whether a link's words are its own address, with or without what stands before the host. */
        fun bare(words: String, address: String): Boolean {
            fun plain(s: String) = s.trim().replace(Regex("^https?://", RegexOption.IGNORE_CASE), "").removeSuffix("/")
            return plain(words) == plain(address)
        }
    }
}

private fun mark(name: String, path: String) = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f)
    .addPath(PathParser().parsePathString(path).toNodes(), pathFillType = PathFillType.EvenOdd, fill = SolidColor(Color.Black)).build()
/** (Without its maker's leave for a sign this small a site has its first letter.) */
private val SIGNS: Map<KnownSite.Site, Lazy<ImageVector>> = mapOf(
    KnownSite.Site.github to lazy { mark("site-github", "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12") },
    KnownSite.Site.youtube to lazy { mark("site-youtube", "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z") },
    KnownSite.Site.x to lazy { mark("site-x", "M6.5 1h11A5.5 5.5 0 0 1 23 6.5v11a5.5 5.5 0 0 1-5.5 5.5h-11A5.5 5.5 0 0 1 1 17.5v-11A5.5 5.5 0 0 1 6.5 1Z M6.9 5.2 L9.6 5.2 L12 9.55 L14.4 5.2 L17.1 5.2 L13.5 11.9 L17.4 18.8 L14.7 18.8 L12 14.05 L9.3 18.8 L6.6 18.8 L10.5 11.9Z") },
    KnownSite.Site.reddit to lazy { mark("site-reddit", "M6.5 1h11A5.5 5.5 0 0 1 23 6.5v11a5.5 5.5 0 0 1-5.5 5.5h-11A5.5 5.5 0 0 1 1 17.5v-11A5.5 5.5 0 0 1 6.5 1Z M7.4 5.2h5.3a4.05 4.05 0 0 1 1.75 7.7L17.3 18.8h-2.7l-2.6-5.5H9.8v5.5H7.4Z M9.8 7.4v3.7h2.8a1.85 1.85 0 0 0 0-3.7Z") },
    KnownSite.Site.spotify to lazy { mark("site-spotify", "M6.5 1h11A5.5 5.5 0 0 1 23 6.5v11a5.5 5.5 0 0 1-5.5 5.5h-11A5.5 5.5 0 0 1 1 17.5v-11A5.5 5.5 0 0 1 6.5 1Z M15.63 7.41 A4 4 0 1 0 12 13.1 A1.8 1.8 0 1 1 10.37 15.66 L8.37 16.59 A4 4 0 1 0 12 10.9 A1.8 1.8 0 1 1 13.63 8.34Z") },
    KnownSite.Site.wikipedia to lazy { mark("site-wikipedia", "M6.5 1h11A5.5 5.5 0 0 1 23 6.5v11a5.5 5.5 0 0 1-5.5 5.5h-11A5.5 5.5 0 0 1 1 17.5v-11A5.5 5.5 0 0 1 6.5 1Z M3.9 5.6 L6.3 5.6 L8.1 14.4 L10.7 5.6 L13.3 5.6 L15.9 14.4 L17.7 5.6 L20.1 5.6 L17.2 18.4 L14.7 18.4 L12 9.5 L9.3 18.4 L6.8 18.4Z") },
    KnownSite.Site.wechat to lazy { mark("site-wechat", "M6.5 1h11A5.5 5.5 0 0 1 23 6.5v11a5.5 5.5 0 0 1-5.5 5.5h-11A5.5 5.5 0 0 1 1 17.5v-11A5.5 5.5 0 0 1 6.5 1Z M3.9 5.6 L6.3 5.6 L8.1 14.4 L10.7 5.6 L13.3 5.6 L15.9 14.4 L17.7 5.6 L20.1 5.6 L17.2 18.4 L14.7 18.4 L12 9.5 L9.3 18.4 L6.8 18.4Z") },
)

/** Where the links of a held piece stand: each text in it says so. */
internal class LinkPlaces {
    class Words(val text: AnnotatedString) { var layout: TextLayoutResult? = null; var place: LayoutCoordinates? = null }
    val all = mutableListOf<Words>()
    /** The address under a finger at [point] of [room], with a little room round it. */
    fun at(point: Offset, room: LayoutCoordinates): String? = all.firstNotNullOfOrNull { w ->
        val layout = w.layout ?: return@firstNotNullOfOrNull null; val place = w.place?.takeIf { it.isAttached } ?: return@firstNotNullOfOrNull null
        val here = place.localPositionOf(room, point)
        w.text.getLinkAnnotations(0, w.text.length).firstOrNull { link ->
            (link.start until link.end).any { layout.getBoundingBox(it).inflate(6f * layout.layoutInput.density.density).contains(here) }
        }?.let { (it.item as? LinkAnnotation.Url)?.url }
    }
}
internal val LocalLinkPlaces = staticCompositionLocalOf<LinkPlaces?> { null }

/** Words with links ([markdownText]): the known sites' signs drawn among them, and their links' places told to whoever holds the message. */
@Composable
internal fun LinkedWords(words: AnnotatedString, style: TextStyle, modifier: Modifier = Modifier, /** In a bubble: no wider than its longest line. */ hugs: Boolean = false) {
    val places = LocalLinkPlaces.current
    val linked = places != null && words.hasLinkAnnotations(0, words.length)
    val mine = remember(words) { LinkPlaces.Words(words) }
    if (linked) DisposableEffect(places, mine) { places!!.all += mine; onDispose { places.all -= mine } }
    val c = MossTheme.colors
    // A sign with a colour wears it on a bot's grey, the others the words' colour.
    val signs = remember(c) {
        val room = Placeholder(1.15.em, 1.em, PlaceholderVerticalAlign.TextCenter)
        KnownSite.Site.entries.associate { site -> "site-" + site.name to InlineTextContent(room) { Icon(site.vector, null, Modifier.fillMaxSize(), tint = site.ink ?: c.link) } }
    }
    val own = if (hugs) modifier.hugsLines { mine.layout } else modifier
    Text(words, if (linked) own.onGloballyPositioned { mine.place = it } else own, style = style, inlineContent = signs, onTextLayout = { mine.layout = it })
}
/** Words over several lines are laid out as wide as they may be: here they take the room of their longest line, so a bubble ends where its words do. */
internal fun Modifier.hugsLines(laid: () -> TextLayoutResult?): Modifier = layout { words, room ->
    val placed = words.measure(room)
    val lines = laid()
    if (lines == null || lines.lineCount < 2) layout(placed.width, placed.height) { placed.place(0, 0) }
    else {
        val left = floor((0 until lines.lineCount).minOf(lines::getLineLeft)).toInt().coerceAtLeast(0)
        val right = ceil((0 until lines.lineCount).maxOf(lines::getLineRight)).toInt()
        layout((right - left).coerceIn(room.minWidth, maxOf(room.minWidth, placed.width)), placed.height) { placed.place(-left, 0) }
    }
}
