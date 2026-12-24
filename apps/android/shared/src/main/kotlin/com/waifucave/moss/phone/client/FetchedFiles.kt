package com.waifucave.moss.phone.client

import java.io.File

/** What this phone got of the files the library keeps: each under its id there, whose content never changes, so it opens at once the next time, with its
 *  environment off too. In the caches, which the system may empty; the oldest go past [MOST]. */
class FetchedFiles(private val folder: File) {
    private fun place(id: String) = File(folder, safe(id))
    fun at(id: String): File? = place(id).listFiles()?.firstOrNull { it.isFile && !it.name.endsWith(COMING) }

    fun keep(bytes: ByteArray, id: String, name: String): File {
        val own = place(id)
        if (!own.isDirectory && !own.mkdirs()) throw java.io.IOException("no room for a file")
        val coming = File(own, safe(name) + COMING)
        coming.writeBytes(bytes)
        val file = File(own, safe(name))
        if (!coming.renameTo(file)) { coming.delete(); throw java.io.IOException("a file couldn't be kept") }
        trim(own)
        return file
    }
    fun drop(id: String) { place(id).deleteRecursively() }

    private fun trim(keeping: File) {
        val all = folder.listFiles().orEmpty().map { own -> Triple(own, own.listFiles().orEmpty().sumOf { it.length() }, own.lastModified()) }
        var held = all.sumOf { it.second }
        for ((own, size, _) in all.sortedBy { it.third }) {
            if (held <= MOST) return
            if (own != keeping && own.deleteRecursively()) held -= size
        }
    }

    companion object {
        const val MOST = 512L * 1024 * 1024
        private const val COMING = ".coming"
        /** A file's name as one of a folder's: an engine's words never make a path. */
        fun safe(name: String): String = name.replace(Regex("[^A-Za-z0-9._-]"), "_").trim('.').takeLast(180).ifBlank { "file" }
    }
}
