package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.BotFigure
import com.waifucave.moss.phone.model.FigurePiece
import com.waifucave.moss.phone.model.FigureUnreadable
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** The files of the bots' characters on this phone, each under its hash: what a character shares with its last version is there already. In the caches: not
 *  in a backup, and gone with the app's data and with an environment that leaves. Nothing is used whose bytes don't have the hash it is kept under. */
class FigureFiles(private val folder: File) {
    private val checked: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private fun hex(d: MessageDigest) = d.digest().joinToString("") { "%02x".format(it) }

    /** The file, when it is here whole. Read through once each time the app runs. */
    fun at(sha256: String): File? {
        if (!BotFigure.isHash(sha256)) return null
        val file = File(folder, sha256)
        if (!file.isFile) { checked.remove(sha256); return null }
        if (sha256 in checked) return file
        val sum = MessageDigest.getInstance("SHA-256")
        try { file.inputStream().use { s -> val piece = ByteArray(1 shl 16); while (true) { val n = s.read(piece); if (n < 0) break; sum.update(piece, 0, n) } } } catch (_: IOException) { return null }
        if (hex(sum) != sha256) { file.delete(); return null }
        checked.add(sha256)
        return file
    }

    /** One file from the environment, a piece at a time, kept once its bytes have its hash. */
    suspend fun fetch(file: BotFigure.File, came: (Int) -> Unit, piece: suspend (Long) -> FigurePiece) {
        if (at(file.sha256) != null) { came(file.size.toInt()); return }
        if (!folder.isDirectory && !folder.mkdirs()) throw IOException("no room for a file")
        val part = File(folder, "part-${UUID.randomUUID()}"); val sum = MessageDigest.getInstance("SHA-256")
        try {
            part.outputStream().use { out ->
                var next: Long? = 0L; var got = 0L
                while (next != null) {
                    val p = piece(next)
                    got += p.bytes.size
                    if (got > file.size) throw FigureUnreadable()
                    sum.update(p.bytes); out.write(p.bytes); came(p.bytes.size); next = p.next
                }
                if (got != file.size || hex(sum) != file.sha256) throw FigureUnreadable()
            }
            if (!part.renameTo(File(folder, file.sha256))) throw IOException("a file couldn't be kept")
            checked.add(file.sha256)
        } finally { part.delete() }
    }

    /** Those of [now] were used now; past [MOST], the ones not used the longest go. */
    fun keep(now: Set<String>) {
        for (sha in now) File(folder, sha).setLastModified(System.currentTimeMillis())
        val all = folder.listFiles().orEmpty().sortedBy { it.lastModified() }
        var held = all.sumOf { it.length() }
        for (f in all) { if (held <= MOST) return; if (f.name !in now) { held -= f.length(); f.delete() } }
    }
    companion object { const val MOST = 512L * 1024 * 1024 }
}
