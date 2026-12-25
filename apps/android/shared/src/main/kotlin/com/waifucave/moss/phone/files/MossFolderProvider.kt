package com.waifucave.moss.phone.files

import android.database.Cursor
import android.database.MatrixCursor
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract.Document
import android.provider.DocumentsContract.Root
import android.provider.DocumentsProvider
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException

/**
 * The MOSS folder as a place in the phone's Files app. The system alone may ask it (`MANAGE_DOCUMENTS` in the manifest); another app gets only
 * the document the person picks there. A document's id is its path in the folder, "/" the folder itself, and one that leaves it is refused.
 */
class MossFolderProvider : DocumentsProvider() {
    private val root: File by lazy { MossFolder.root(context!!).canonicalFile }

    override fun onCreate(): Boolean = true

    private fun file(id: String): File {
        val f = if (id == TOP) root else File(root, id).canonicalFile
        if (f != root && !f.path.startsWith(root.path + File.separator)) throw FileNotFoundException("not in the MOSS folder")
        return f
    }
    private fun id(f: File): String = f.canonicalFile.let { if (it == root) TOP else it.path.removePrefix(root.path + File.separator) }
    private fun there(id: String): File = file(id).also { if (!it.exists()) throw FileNotFoundException("it isn't there any more") }

    override fun queryRoots(projection: Array<out String>?): Cursor = MatrixCursor(projection ?: ROOTS).apply {
        newRow().add(Root.COLUMN_ROOT_ID, ROOT).add(Root.COLUMN_DOCUMENT_ID, TOP).add(Root.COLUMN_TITLE, "MOSS")
            .add(Root.COLUMN_SUMMARY, "Files for your bots").add(Root.COLUMN_ICON, context!!.applicationInfo.icon)
            .add(Root.COLUMN_FLAGS, Root.FLAG_SUPPORTS_CREATE or Root.FLAG_SUPPORTS_IS_CHILD or Root.FLAG_LOCAL_ONLY)
            .add(Root.COLUMN_AVAILABLE_BYTES, root.usableSpace)
    }

    override fun queryDocument(documentId: String, projection: Array<out String>?): Cursor =
        MatrixCursor(projection ?: DOCUMENTS).apply { row(there(documentId)) }

    override fun queryChildDocuments(parentDocumentId: String, projection: Array<out String>?, sortOrder: String?): Cursor =
        MatrixCursor(projection ?: DOCUMENTS).apply { for (f in there(parentDocumentId).listFiles().orEmpty().sortedBy { it.name }) if (id(f).isNotEmpty()) row(f) }

    private fun MatrixCursor.row(f: File) {
        val folder = f.isDirectory
        val flags = when {
            f == root -> Document.FLAG_DIR_SUPPORTS_CREATE
            folder -> Document.FLAG_DIR_SUPPORTS_CREATE or Document.FLAG_SUPPORTS_DELETE or Document.FLAG_SUPPORTS_RENAME
            else -> Document.FLAG_SUPPORTS_WRITE or Document.FLAG_SUPPORTS_DELETE or Document.FLAG_SUPPORTS_RENAME
        }
        newRow().add(Document.COLUMN_DOCUMENT_ID, id(f)).add(Document.COLUMN_DISPLAY_NAME, if (f == root) "MOSS" else f.name)
            .add(Document.COLUMN_MIME_TYPE, type(f)).add(Document.COLUMN_FLAGS, flags)
            .add(Document.COLUMN_SIZE, if (folder) null else f.length()).add(Document.COLUMN_LAST_MODIFIED, f.lastModified())
    }

    private fun type(f: File): String = if (f.isDirectory) Document.MIME_TYPE_DIR
        else MimeTypeMap.getSingleton().getMimeTypeFromExtension(f.extension.lowercase()) ?: "application/octet-stream"
    override fun getDocumentType(documentId: String): String = type(there(documentId))

    override fun openDocument(documentId: String, mode: String, signal: CancellationSignal?): ParcelFileDescriptor =
        ParcelFileDescriptor.open(there(documentId), ParcelFileDescriptor.parseMode(mode))

    override fun isChildDocument(parentDocumentId: String, documentId: String): Boolean =
        runCatching { file(documentId).path.startsWith(file(parentDocumentId).path + File.separator) }.getOrDefault(false)

    /** A name that is taken gets a number, as Files does elsewhere. */
    private fun free(parent: File, name: String): File {
        val plain = name.replace('/', '_').takeIf { it.isNotBlank() && it != "." && it != ".." } ?: throw FileNotFoundException("that isn't a name")
        val dot = plain.lastIndexOf('.').takeIf { it > 0 } ?: plain.length
        return generateSequence(1) { it + 1 }.map { n -> File(parent, if (n == 1) plain else "${plain.take(dot)} ($n)${plain.drop(dot)}") }.first { !it.exists() }
    }

    override fun createDocument(parentDocumentId: String, mimeType: String, displayName: String): String {
        val f = free(there(parentDocumentId), displayName)
        val made = try { if (mimeType == Document.MIME_TYPE_DIR) f.mkdir() else f.createNewFile() } catch (e: IOException) { false }
        if (!made) throw FileNotFoundException("it couldn't be made")
        return id(f)
    }

    override fun renameDocument(documentId: String, displayName: String): String {
        val f = there(documentId)
        if (f == root) throw FileNotFoundException("the MOSS folder keeps its name")
        if (f.name == displayName) return documentId
        val to = free(f.parentFile!!, displayName)
        if (!f.renameTo(to)) throw FileNotFoundException("it couldn't be renamed")
        return id(to)
    }

    override fun deleteDocument(documentId: String) {
        val f = there(documentId)
        if (f == root || !f.deleteRecursively()) throw FileNotFoundException("it couldn't be deleted")
    }

    companion object {
        const val ROOT = "moss"
        const val TOP = "/"
        private val ROOTS = arrayOf(Root.COLUMN_ROOT_ID, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_TITLE, Root.COLUMN_SUMMARY, Root.COLUMN_ICON, Root.COLUMN_FLAGS, Root.COLUMN_AVAILABLE_BYTES)
        private val DOCUMENTS = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_FLAGS, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED)
    }
}
