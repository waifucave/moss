package com.waifucave.moss.phone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.vm.Fetches

/** What a file is, by its name: its sign and its word. The iPhone's `AttachmentSymbol` and `FileSign`. */
internal object FileKind {
    private fun end(name: String) = name.substringAfterLast('.', "").lowercase()
    private val PICTURES = setOf("png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "svg", "avif")
    private val CODE = setOf("json", "js", "jsx", "ts", "tsx", "kt", "kts", "java", "py", "rb", "rs", "go", "swift", "c", "h", "cpp", "hpp", "cs", "php", "sh", "css", "sql", "yaml", "yml", "toml")
    fun sign(name: String): MossIcon = when (end(name)) {
        "xls", "xlsx", "numbers", "csv", "tsv" -> MossIcon.Sheet
        "ppt", "pptx", "key" -> MossIcon.Slides
        "md", "txt", "doc", "docx", "rtf", "log", "html", "htm", "xml" -> MossIcon.FileText
        "pdf" -> MossIcon.Pdf
        "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar" -> MossIcon.Zip
        in PICTURES -> MossIcon.Image
        "mov", "mp4", "m4v", "webm", "avi", "mkv", "mpg", "mpeg" -> MossIcon.Film
        "mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "aiff" -> MossIcon.Waveform
        in CODE -> MossIcon.Code
        else -> MossIcon.File
    }
    fun word(name: String): String = if (end(name) in PICTURES) "Image" else end(name).ifEmpty { "File" }.let { if (it == "File") it else it.uppercase() }
    /** The name without its type, for where the type stands under it. */
    fun short(name: String): String = if (end(name).isEmpty()) name else name.substringBeforeLast('.').ifEmpty { name }
}

/** A file's kind on its tinted square. */
@Composable
internal fun FileSign(name: String, quiet: Boolean = false, side: Dp = 40.dp) {
    val c = MossTheme.colors
    Box(Modifier.size(side).background(if (quiet) c.softButton else c.fileGround, RoundedCornerShape(13.dp)), contentAlignment = Alignment.Center) {
        Icon(FileKind.sign(name).vector, null, Modifier.size(22.dp), tint = if (quiet) c.quiet else c.fileInk)
    }
}

/**
 * A file in the conversation: its kind's sign on a tinted square, its name, and under it its type and how it stands ([line]: where it is, how
 * large, how far it has come), or why it can't be had now ([shut]). One line in every state, so nothing jumps while a file comes. [away]: it
 * isn't on this phone yet, a press gets it.
 */
@Composable
internal fun FileBlock(name: String, line: String?, modifier: Modifier = Modifier, shut: Boolean = false, coming: Fetches.Coming? = null, away: Boolean = false) {
    val c = MossTheme.colors
    val lines = if (largeText()) 2 else 1
    // (While it waits the line says for what: there is no room for the kind too.)
    val under = if (shut || coming?.waits == true) line ?: FileKind.word(name) else listOfNotNull(FileKind.word(name), line).joinToString(" · ")
    Row(modifier.widthIn(min = 220.dp).background(c.cardGround, BUBBLE_SHAPE).bubbleRim()
        .padding(start = 13.dp, end = if (coming != null || away) 13.dp else 18.dp, top = 12.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        FileSign(name, quiet = shut)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            FadingText(if (shut) name else FileKind.short(name), MossType.chat.copy(fontWeight = FontWeight.SemiBold), if (shut) c.quiet else c.text, maxLines = lines)
            FadingText(under, MossType.footnote, c.quiet, maxLines = lines)
        }
        if (coming != null) { Spacer(Modifier.width(12.dp)); FetchRing(coming) }
        else if (away) { Spacer(Modifier.width(12.dp)); Icon(MossIcon.DownCircle.vector, null, Modifier.size(24.dp), tint = c.quiet) }
    }
}
