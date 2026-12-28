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
        val ink: Color? get() = when (this) { youtube -> Color(0xFFFF0033); reddit -> Color(0xFFFF4500); spotify -> Color(0xFF1DB954); wechat -> Color(0xFF07C160); github, x, wikipedia -> null }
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
private val SIGNS: Map<KnownSite.Site, Lazy<ImageVector>> = mapOf(
    KnownSite.Site.github to lazy { mark("site-github", "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12") },
    KnownSite.Site.youtube to lazy { mark("site-youtube", "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z") },
    KnownSite.Site.x to lazy { mark("site-x", "M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z") },
    KnownSite.Site.reddit to lazy { mark("site-reddit", "M12 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0zm5.01 4.744c.688 0 1.25.561 1.25 1.249a1.25 1.25 0 0 1-2.498.056l-2.597-.547-.8 3.747c1.824.07 3.48.632 4.674 1.488.308-.309.73-.491 1.207-.491.968 0 1.754.786 1.754 1.754 0 .716-.435 1.333-1.01 1.614a3.111 3.111 0 0 1 .042.52c0 2.694-3.13 4.87-7.004 4.87-3.874 0-7.004-2.176-7.004-4.87 0-.183.015-.366.043-.534A1.748 1.748 0 0 1 4.028 12c0-.968.786-1.754 1.754-1.754.463 0 .898.196 1.207.49 1.207-.883 2.878-1.43 4.744-1.487l.885-4.182a.342.342 0 0 1 .14-.197.35.35 0 0 1 .238-.042l2.906.617a1.214 1.214 0 0 1 1.108-.701zM9.25 12C8.561 12 8 12.562 8 13.25c0 .687.561 1.248 1.25 1.248.687 0 1.248-.561 1.248-1.249 0-.688-.561-1.249-1.249-1.249zm5.5 0c-.687 0-1.248.561-1.248 1.25 0 .687.561 1.248 1.249 1.248.688 0 1.249-.561 1.249-1.249 0-.687-.562-1.249-1.25-1.249zm-5.466 3.99a.327.327 0 0 0-.231.094.33.33 0 0 0 0 .463c.842.842 2.484.913 2.961.913.477 0 2.105-.056 2.961-.913a.361.361 0 0 0 .029-.463.33.33 0 0 0-.464 0c-.547.533-1.684.73-2.512.73-.828 0-1.979-.196-2.512-.73a.326.326 0 0 0-.232-.095z") },
    KnownSite.Site.spotify to lazy { mark("site-spotify", "M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z") },
    KnownSite.Site.wikipedia to lazy { mark("site-wikipedia", "M12.09 13.119c-.936 1.932-2.217 4.548-2.853 5.728-.616 1.074-1.127.931-1.532.029-1.406-3.321-4.293-9.144-5.651-12.409-.251-.601-.441-.987-.619-1.139-.181-.15-.554-.24-1.122-.271C.103 5.033 0 4.982 0 4.898v-.455l.052-.045c.924-.005 5.401 0 5.401 0l.051.045v.434c0 .119-.075.176-.225.176l-.564.031c-.485.029-.727.164-.727.436 0 .135.053.33.166.601 1.082 2.646 4.818 10.521 4.818 10.521l.136.046 2.411-4.81-.482-1.067-1.658-3.264s-.318-.654-.428-.872c-.728-1.443-.712-1.518-1.447-1.617-.207-.023-.313-.05-.313-.149v-.468l.06-.045h4.292l.113.037v.451c0 .105-.076.15-.227.15l-.308.047c-.792.061-.661.381-.136 1.422l1.582 3.252 1.758-3.504c.293-.64.233-.801.111-.947-.07-.084-.305-.22-.812-.24l-.201-.021c-.052 0-.098-.015-.145-.051-.045-.031-.067-.076-.067-.129v-.427l.061-.045c1.247-.008 4.043 0 4.043 0l.059.045v.436c0 .121-.059.178-.193.178-.646.03-.782.095-1.023.439-.12.186-.375.589-.646 1.039l-2.301 4.273-.065.135 2.792 5.712.17.048 4.396-10.438c.154-.422.129-.722-.064-.895-.197-.172-.346-.273-.857-.295l-.42-.016c-.061 0-.105-.014-.152-.045-.043-.029-.072-.075-.072-.119v-.436l.059-.045h4.961l.041.045v.437c0 .119-.074.18-.209.18-.648.03-1.127.18-1.443.421-.314.255-.557.616-.736 1.067 0 0-4.043 9.258-5.426 12.339-.525 1.007-1.053.917-1.503-.031-.571-1.171-1.773-3.786-2.646-5.71l.053-.036z") },
    KnownSite.Site.wechat to lazy { mark("site-wechat", "M8.691 2.188C3.891 2.188 0 5.476 0 9.53c0 2.212 1.17 4.203 3.002 5.55a.59.59 0 0 1 .213.665l-.39 1.48c-.019.07-.048.141-.048.213 0 .163.13.295.29.295a.326.326 0 0 0 .167-.054l1.903-1.114a.864.864 0 0 1 .717-.098 10.16 10.16 0 0 0 2.837.403c.276 0 .543-.027.811-.05-.857-2.578.157-4.972 1.932-6.446 1.703-1.415 3.882-1.98 5.853-1.838-.576-3.583-4.196-6.348-8.596-6.348zM5.785 5.991c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178A1.17 1.17 0 0 1 4.623 7.17c0-.651.52-1.18 1.162-1.18zm5.813 0c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178 1.17 1.17 0 0 1-1.162-1.178c0-.651.52-1.18 1.162-1.18zm5.34 2.867c-1.797-.052-3.746.512-5.28 1.786-1.72 1.428-2.687 3.72-1.78 6.22.942 2.453 3.666 4.229 6.884 4.229.826 0 1.622-.12 2.361-.336a.722.722 0 0 1 .598.082l1.584.926a.272.272 0 0 0 .14.047c.134 0 .24-.111.24-.247 0-.06-.023-.12-.038-.177l-.327-1.233a.582.582 0 0 1-.023-.156.49.49 0 0 1 .201-.398C23.024 18.48 24 16.82 24 14.98c0-3.21-2.931-5.837-6.656-6.088V8.89c-.135-.01-.27-.027-.407-.03zm-2.53 3.274c.535 0 .969.44.969.982a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.982.97-.982zm4.844 0c.535 0 .969.44.969.982a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.982.969-.982z") },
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
internal fun LinkedWords(words: AnnotatedString, style: TextStyle, modifier: Modifier = Modifier, /** In a bubble: no wider than its longest line. */ hugs: Boolean = false) =
    FormulaWords(words, style, share = if (hugs) .62f else .84f) { part, own, pictures -> LinkedLine(part, style, modifier.then(own), hugs, pictures) }

@Composable
private fun LinkedLine(words: AnnotatedString, style: TextStyle, modifier: Modifier, hugs: Boolean, pictures: Map<String, InlineTextContent>) {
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
    Text(words, if (linked) own.onGloballyPositioned { mine.place = it } else own, style = style, inlineContent = if (pictures.isEmpty()) signs else signs + pictures, onTextLayout = { mine.layout = it })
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
