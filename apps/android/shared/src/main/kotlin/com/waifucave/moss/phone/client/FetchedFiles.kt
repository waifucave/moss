package com.waifucave.moss.phone.client

import java.io.File
import java.io.IOException
import java.io.RandomAccessFile

/** What this phone got of the files the library keeps: each under its id there, whose content never changes, so it opens at once the next time, with its
 *  environment off too. In the caches, which the system may empty when it runs out of room. What came of a file that isn't whole yet stays beside, to go on from. */
class FetchedFiles(private val folder: File, private val now: () -> Long = System::currentTimeMillis, private val free: () -> Long = { generateSequence(folder) { it.parentFile }.first { it.exists() }.usableSpace }) {
    private fun place(id: String) = File(folder, safe(id))
    private fun part(id: String) = File(place(id), PART)
    private fun whole(id: String) = File(place(id), "whole")
    fun at(id: String): File? = whole(id).listFiles()?.firstOrNull { it.isFile }
    /** The small picture of one the person sent, beside the file itself: it goes with it. */
    fun small(id: String): ByteArray? = try { File(place(id), SMALL).takeIf { it.isFile }?.readBytes() } catch (_: IOException) { null }
    fun keepSmall(bytes: ByteArray, id: String) {
        val own = place(id); val coming = File(own, "$SMALL.part")
        try { if (own.isDirectory || own.mkdirs()) { coming.writeBytes(bytes); coming.renameTo(File(own, SMALL)) } } catch (_: IOException) { coming.delete() }
    }
    /** It was opened now. */
    fun touch(file: File) { file.setLastModified(now()) }

    /** How much of it came before. */
    fun begun(id: String): Long = part(id).length()
    fun restart(id: String) { part(id).delete() }
    fun add(bytes: ByteArray, id: String, offset: Long) {
        val own = place(id)
        if (!own.isDirectory && !own.mkdirs()) throw IOException("no room for a file")
        // A piece goes right after what is there: never past its end, which would leave a hole.
        RandomAccessFile(part(id), "rw").use { f -> if (f.length() < offset) throw IOException("what came before is gone"); f.setLength(offset); f.seek(offset); f.write(bytes) }
    }
    /** It is whole: only with every byte of its [size]. */
    fun whole(id: String, name: String, size: Long): File {
        if (begun(id) != size) { restart(id); throw IOException("bytes of a file are missing") }
        val home = whole(id)
        home.deleteRecursively()
        val file = File(home, safe(name))
        if (!home.mkdirs() || !part(id).renameTo(file)) throw IOException("a file couldn't be kept")
        touch(file)
        trim()
        return file
    }
    fun drop(id: String) { place(id).deleteRecursively() }
    /** Whether so much more fits, with something left for the phone. */
    fun fits(size: Long): Boolean = free() >= size + LEAVES

    private fun trim() {
        val all = folder.listFiles().orEmpty().map { own ->
            val files = own.walk().filter { it.isFile }.toList()
            Triple(own, files.sumOf { it.length() }, files.maxOfOrNull { it.lastModified() } ?: 0)
        }
        var held = all.sumOf { it.second }
        for ((own, size, opened) in all.sortedBy { it.third }) {
            if (held <= MOST || now() - opened <= FRESH_MS) return
            if (own.deleteRecursively()) held -= size
        }
    }

    companion object {
        /** Past so much the ones that weren't opened the longest go, but none that was opened within the last day. */
        const val MOST = 2L * 1024 * 1024 * 1024
        const val FRESH_MS = 24 * 3_600_000L
        const val LEAVES = 200L * 1024 * 1024
        private const val PART = "part"
        private const val SMALL = "small"
        /** The bytes a name may take: under the 255 a folder takes. */
        private const val NAME_BYTES = 200
        /** What would make a path, what another disk refuses, and what draws nothing but changes how a name reads (the two joiners stay: emoji and
         *  several scripts are written with them). */
        private val NOT_IN_A_NAME = Regex("""[/\\:*?"<>|\p{Cc}\p{Zl}\p{Zp}]|(?![\u200C\u200D])\p{Cf}""")
        /** A joiner at an end or beside a dot or a space means nothing, and one inside the ending would hide what a name ends in. */
        private val LOOSE_JOINERS = Regex("""(?<![^. ])[\u200C\u200D]+|[\u200C\u200D]+(?![^. ])""")
        private val JOINERS = Regex("""[\u200C\u200D]""")
        private val PLAIN_ENDING = Regex("""\.[A-Za-z0-9_-]+""")
        private fun heldJoiners(s: String): String {
            val out = s.replace(LOOSE_JOINERS, "")
            val dot = out.lastIndexOf('.')
            if (dot < 0) return out
            val ending = out.substring(dot).replace(JOINERS, "")
            return if (PLAIN_ENDING.matches(ending)) out.substring(0, dot) + ending else out
        }
        /** A file's name as one of a folder's, otherwise as it is written: it is the one the person opens, shares and saves. An engine's words never
         *  make a path. A long one loses the end of its stem, never its ending. */
        fun safe(name: String): String {
            val plain = heldJoiners(name.replace(NOT_IN_A_NAME, "_")).trim('.', ' ')
            val dot = plain.lastIndexOf('.')
            val ending = if (dot > 0 && plain.length - dot <= 20) plain.substring(dot) else ""
            var stem = plain.dropLast(ending.length)
            while ((stem + ending).toByteArray().size > NAME_BYTES) stem = stem.dropLast(if (stem.last().isLowSurrogate()) 2 else 1)
            // (A cut can leave a joiner at an end.)
            return heldJoiners(stem + ending).ifBlank { "file" }
        }
    }
}
