package com.waifucave.moss.phone.engine

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import com.waifucave.moss.phonecore.SecretStorage
import com.waifucave.moss.phonecore.StorageException

private const val MOSS = "com.waifucave.moss.android"
private const val CODE = "com.waifucave.moss.code.android"
private const val ITEM = "phone-app-grant-v1"
private val environment = Regex("[a-z2-7]{32}")
private fun sibling(context: Context) = when (context.packageName) {
    MOSS -> CODE
    CODE -> MOSS
    else -> throw SecurityException()
}

interface PhoneInvitations {
    fun environments(): List<String>
    fun storage(id: String): SecretStorage
}

/** Separate wrapping key and directory. This store has no access to the private host slots. */
class LocalInvitations(context: Context) : PhoneInvitations {
    private val store = KeystoreStore(context, "phone-invitations-v1")
    override fun environments() = store.itemNames().mapNotNull { name ->
        val id = name.removePrefix("host:").removeSuffix(":$ITEM")
        id.takeIf { environment.matches(it) && name == "host:$it:$ITEM" }
    }
    override fun storage(id: String): SecretStorage {
        require(environment.matches(id))
        return PrefixedSecretStorage(store, "host:$id:")
    }
    fun withdraw(id: String) = storage(id).delete(ITEM)
}

/** ContentProvider.call requires an explicit permission check. Also pin the only allowed caller's
 * package and UID, so another app signed by the team cannot use this endpoint. */
class PhonePairingProvider : ContentProvider() {
    private val grants by lazy { LocalInvitations(requireNotNull(context)) }
    override fun onCreate() = true
    override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
        val ctx = requireNotNull(context)
        ctx.enforceCallingPermission(ctx.packageName + ".permission.PHONE_PAIRING", "Private phone pairing")
        val pm = ctx.packageManager
        val uid = Binder.getCallingUid()
        if (callingPackage != sibling(ctx) || pm.getPackagesForUid(uid)?.singleOrNull() != sibling(ctx) ||
            pm.checkSignatures(uid, android.os.Process.myUid()) != PackageManager.SIGNATURE_MATCH) throw SecurityException()
        val token = Binder.clearCallingIdentity()
        try {
            val result = Bundle()
            when (method) {
                "list" -> result.putStringArrayList("ids", ArrayList(grants.environments()))
                "read" -> result.putByteArray("item", grants.storage(requireNotNull(arg)).load(ITEM))
                "consume" -> grants.withdraw(requireNotNull(arg))
                else -> throw SecurityException()
            }
            return result
        } catch (_: Exception) {
            throw IllegalStateException("Phone pairing unavailable")
        } finally {
            Binder.restoreCallingIdentity(token)
        }
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
}

internal class SiblingInvitations(private val ctx: Context) : PhoneInvitations {
    private fun call(method: String, id: String? = null): Bundle? {
        val peer = sibling(ctx)
        val authority = "$peer.pairing"
        val pm = ctx.packageManager
        val provider = pm.resolveContentProvider(authority, 0) ?: return null
        if (provider.packageName != peer || pm.checkSignatures(ctx.packageName, peer) != PackageManager.SIGNATURE_MATCH) return null
        return ctx.contentResolver.call(Uri.parse("content://$authority"), method, id, null)
    }

    override fun environments() = call("list")?.getStringArrayList("ids")?.filter { environment.matches(it) }.orEmpty()
    override fun storage(id: String): SecretStorage = object : SecretStorage {
        override fun load(name: String): ByteArray? = try {
            if (name == ITEM) call("read", id)?.getByteArray("item") else null
        } catch (_: Exception) { throw StorageException.NotAvailable("Phone pairing unavailable") }
        override fun save(name: String, value: ByteArray): Unit = throw StorageException.Failed("Read only")
        override fun delete(name: String) {
            try {
                if (name == ITEM) call("consume", id)
            } catch (_: Exception) { throw StorageException.NotAvailable("Phone pairing unavailable") }
        }
    }
}
