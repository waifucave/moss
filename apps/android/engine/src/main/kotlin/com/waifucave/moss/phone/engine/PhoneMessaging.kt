package com.waifucave.moss.phone.engine

import android.Manifest
import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.util.Base64
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.waifucave.moss.phone.model.PhoneApp
import com.waifucave.moss.phone.ui.AlertDestination
import com.waifucave.moss.phone.ui.ReplyNotification
import com.waifucave.moss.phone.ui.alertBody
import com.waifucave.moss.phone.ui.alertTitle
import com.waifucave.moss.phonecore.Connection
import org.json.JSONObject
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

// The real build's optional, per-app Firebase client configuration. No server credential goes on a phone.
class PushApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        runCatching {
            val root = assets.open("google-services.json").bufferedReader().use { JSONObject(it.readText()) }
            val project = root.getJSONObject("project_info")
            val clients = root.getJSONArray("client")
            val client = (0 until clients.length()).map { clients.getJSONObject(it) }.first {
                it.getJSONObject("client_info").optJSONObject("android_client_info")?.optString("package_name") == packageName
            }
            FirebaseApp.initializeApp(this, FirebaseOptions.Builder()
                .setApplicationId(client.getJSONObject("client_info").getString("mobilesdk_app_id"))
                .setProjectId(project.getString("project_id"))
                .setGcmSenderId(project.getString("project_number"))
                .setApiKey(client.getJSONArray("api_key").getJSONObject(0).getString("current_key")).build())
        }
    }
}

internal object PhonePush {
    private const val signing = "registration"
    private const val channel = "moss-replies"
    private const val flags = Base64.NO_WRAP or Base64.URL_SAFE or Base64.NO_PADDING
    private fun store(ctx: Context) = KeystoreStore(ctx, "moss-push")
    private var revision = 0L
    fun gateway(): FirebaseMessaging? = runCatching { FirebaseMessaging.getInstance() }.getOrNull()

    suspend fun register(ctx: Context, host: String, link: Connection, token: String) {
        val storage = store(ctx)
        val (seed, before) = synchronized(this) {
            val key = storage.load(signing) ?: ByteArray(32).also { SecureRandom().nextBytes(it); storage.save(signing, it) }
            key to revision
        }
        val pair = try { link.registerPush(seed, token, "fcm") } finally { seed.fill(0) }
        synchronized(this) {
            if (before != revision) return
            val record = JSONObject().put("host", host).put("key", Base64.encodeToString(pair.key, flags))
            storage.save(pair.kid, record.toString().toByteArray())
            clear(storage, host, pair.kid)
        }
    }

    private fun clear(storage: KeystoreStore, host: String, keep: String?) {
        for (kid in storage.itemNames()) {
            if (kid == signing || kid == keep) continue
            val record = storage.load(kid) ?: continue
            if (JSONObject(String(record)).getString("host") == host) storage.delete(kid)
        }
    }

    @Synchronized fun remove(ctx: Context, host: String, last: Boolean) {
        revision++
        val storage = store(ctx)
        if (last) {
            storage.wipe()
            gateway()?.deleteToken()
        } else clear(storage, host, null)
    }

    class Opened(val host: String, val text: JSONObject)

    @Synchronized fun open(ctx: Context, data: Map<String, String>): Opened? = runCatching {
        val kid = data.getValue("kid")
        require(kid.matches(Regex("[A-Za-z0-9_-]{22}")))
        val record = JSONObject(String(store(ctx).load(kid) ?: return null))
        val key = SecretKeySpec(Base64.decode(record.getString("key"), flags), "AES")
        val nonce = Base64.decode(data.getValue("nonce"), flags)
        require(nonce.size == 12 && data.getValue("ciphertext").length <= 3000)
        val aes = Cipher.getInstance("AES/GCM/NoPadding")
        aes.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, nonce))
        Opened(record.getString("host"), JSONObject(String(aes.doFinal(Base64.decode(data.getValue("ciphertext"), flags)))))
    }.getOrNull()

    fun post(ctx: Context, data: Map<String, String>) {
        if (Build.VERSION.SDK_INT >= 33 && ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val alert = open(ctx, data) ?: return
        val manager = ctx.getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(NotificationChannel(channel, "Replies and requests", NotificationManager.IMPORTANCE_HIGH))
        val intent = Intent(ctx, OpenAlert::class.java)
        for (name in listOf("kid", "nonce", "ciphertext")) intent.putExtra(name, data.getValue(name))
        val id = data.getValue("nonce").hashCode()
        val tap = PendingIntent.getActivity(ctx, id, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = ReplyNotification.builder(ctx, channel)
            .setContentTitle(alertTitle(ctx, alert.text.getString("title"),
                alert.text.has("card") && !alert.text.has("bot") && !alert.text.has("session")))
            .setContentText(alertBody(ctx, alert.text.optJSONObject("told")?.optString("key"), alert.text.getString("body"))).setContentIntent(tap)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).build()
        val about = about(alert.text.optString("bot"), alert.text.optString("session"), alert.text.optString("card"))
        manager.notify(tag(alert.host, about), place(about, id), notification)
    }

    /** A bot or a session has one notification in the tray, its newest: the next takes its place. One about neither has its own. */
    fun place(about: String, own: Int): Int = if (about.isEmpty()) own else 0

    /** What a notification is about, as the engine names what still waits: a bot's id, else a session's, else a card's that is neither's. */
    fun about(bot: String, session: String, card: String): String = bot.ifEmpty { session }.ifEmpty { if (card.isEmpty()) "" else "card:$card" }

    private fun tag(host: String, about: String) = "moss-alert\n$host\n$about"

    /** Of the notifications in the tray, by their tag: those of this environment about nothing that still waits. (The icon's number is theirs: Android counts
     *  what is in the tray.) */
    fun over(tags: List<String?>, host: String, waits: Collection<String>): List<String> {
        val still = waits.mapTo(HashSet()) { tag(host, it) }
        return tags.filterNotNull().filter { it.startsWith(tag(host, "")) && it !in still }.distinct()
    }

    /** Something is over: it was answered or read, here or on another device, or it was deleted. What the tray says of it goes. */
    fun takeAway(ctx: Context, host: String, waits: Collection<String>) {
        val manager = ctx.getSystemService(NotificationManager::class.java) ?: return
        val shown = manager.activeNotifications
        val gone = over(shown.map { it.tag }, host, waits)
        for (one in shown) if (one.tag in gone) manager.cancel(one.tag, one.id)
    }

    /** A quiet push says what still waits, and nothing is shown. */
    fun quiet(ctx: Context, data: Map<String, String>) {
        val said = open(ctx, data) ?: return
        val waits = said.text.optJSONArray("waits") ?: return
        takeAway(ctx, said.host, (0 until waits.length()).map { waits.getString(it) })
    }
}

class PhoneMessaging : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) { runCatching { if (message.data["quiet"] == "1") PhonePush.quiet(this, message.data) else PhonePush.post(this, message.data) } }
    override fun onNewToken(token: String) {
        val app = if (packageName.endsWith(".code.android")) PhoneApp.code else PhoneApp.moss
        Engines.client(this, app).refreshPush(token)
    }
}

// Re-open the envelope on tap. Removing a pairing also retires taps already in the tray.
class OpenAlert : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val data = listOf("kid", "nonce", "ciphertext").associateWith { intent.getStringExtra(it).orEmpty() }
        PhonePush.open(this, data)?.let {
            AlertDestination.route = AlertDestination.Route(it.host, it.text.optString("bot"), it.text.optString("session"), it.text.optString("card").ifEmpty { null })
            packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
                startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
            }
        }
        finish()
    }
}
