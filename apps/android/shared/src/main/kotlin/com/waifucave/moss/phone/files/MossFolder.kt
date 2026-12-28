package com.waifucave.moss.phone.files

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.provider.DocumentsContract
import android.text.format.Formatter
import com.waifucave.moss.phone.ui.phoneText
import java.io.File

/**
 * The one folder of files on this phone that the person's bots and agents may use: MOSS. It is a folder of the app's own, and
 * [MossFolderProvider] shows it as a place in the phone's Files app, so no storage permission is asked for and nothing else on the phone is
 * reached. Only the MOSS app has one.
 */
object MossFolder {
    fun root(context: Context): File = File(context.filesDir, "MOSS").apply { mkdirs() }
    /** Files still arriving, until each is whole. */
    fun arriving(context: Context): File = File(context.noBackupFilesDir, "arriving")
    fun authority(context: Context): String = "${context.packageName}.folder"

    data class Holds(val files: Int, val bytes: Long) {
        fun words(context: Context): String {
            if (files == 0) return phoneText("Empty")
            val size = Formatter.formatShortFileSize(context, bytes)
            return if (files == 1) phoneText("1 file, {0}", size) else phoneText("{0} files, {1}", files, size)
        }
    }

    /** What is in it, however deep; read off the main thread. */
    fun holds(root: File): Holds {
        var files = 0
        var bytes = 0L
        for (f in root.walkTopDown()) if (f.isFile) { files++; bytes += f.length() }
        return Holds(files, bytes)
    }

    /** Opens the Files app at the folder; false where the phone has none that shows places. */
    fun openInFiles(context: Context): Boolean {
        val place = DocumentsContract.buildRootUri(authority(context), MossFolderProvider.ROOT)
        val open = Intent(Intent.ACTION_VIEW).setDataAndType(place, "vnd.android.document/root")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        return try { context.startActivity(open); true } catch (e: ActivityNotFoundException) { false } catch (e: SecurityException) { false }
    }
}
