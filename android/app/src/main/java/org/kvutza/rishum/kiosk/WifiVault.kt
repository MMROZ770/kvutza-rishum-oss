package org.kvutza.rishum.kiosk

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.signin.SavedLogin
import java.io.File
import java.security.KeyStore
import java.time.Instant
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Round 22, deploy 7 (APK 1.6.1): the Wi-Fi passwords this tablet knows, and the log of who was shown one.
 *
 * - Known passwords: a network typed into the app's picker that the tablet joined (so the password works), and every network of
 *   the shared list from the server (SharedWifi.onAnswer). Android lets no app read a network saved in its own settings, so such
 *   a network has no password here. Kept in a file encrypted with a Keystore key of its own (as signin/Logins.kt).
 * - "פרטים" beside a saved network in the picker shows its password after the personal code of anyone on this tablet's code
 *   screen, checked here, also offline (Logins.check). Every time a password is shown it is logged: who, which network, when.
 * - The log goes to the server in the next signed report (report.wifiReveals, at most REPORT_BATCH a time, the oldest first)
 *   and an entry leaves the tablet only once the server lists its id in the answer (wifiRevealsReceived). A server that does
 *   not know the field yet answers without it: the log stays (at most MAX_LOG entries, the oldest dropped first).
 * - The tablets screen on the site and the AI tools never show a password; nothing here sends one.
 * The phone edition has no Wi-Fi picker: everything here does nothing there.
 */
object WifiVault {
    private val knownFile = Sealed("wifi-known.bin", "rishum-wifi-vault")
    private val logFile = Sealed("wifi-reveals.bin", "rishum-wifi-vault")

    /** what the app knows of a network: its password (null for an open network) and where it came from */
    class Known(val ssid: String, val password: String?, val sec: String, val fromServer: Boolean, val hidden: Boolean = false)

    @Synchronized fun known(ctx: Context, ssid: String): Known? {
        if (BuildConfig.PHONE) return null
        val e = loadKnown(ctx).optJSONObject(ssid) ?: return null
        return Known(ssid, if (e.isNull("password")) null else e.optString("password"), e.optString("sec"), e.optString("from") == WifiKnown.SERVER,
            e.optBoolean("hidden"))
    }

    /** a network typed into the picker that the tablet just joined (its password works) */
    @Synchronized internal fun typed(ctx: Context, ssid: String, sec: Sec, password: String?, hidden: Boolean) {
        if (BuildConfig.PHONE || sec == Sec.EAP) return
        saveKnown(ctx, WifiKnown.typed(loadKnown(ctx), ssid, sec.name.lowercase(), password, hidden, System.currentTimeMillis()))
    }

    /** the shared list from the server's answer (with the passwords): kept as the server has it; a network removed there goes */
    @Synchronized fun fromServer(ctx: Context, list: JSONArray) {
        if (BuildConfig.PHONE) return
        val before = loadKnown(ctx)
        val after = WifiKnown.mergeServer(before, list, System.currentTimeMillis())
        if (!WifiKnown.sameAll(before, after)) saveKnown(ctx, after)
    }

    /**
     * a password is about to be shown to this person: logged first, for the next report. false when the log could not be
     * written (the Keystore refused): then the password is not shown either.
     */
    @Synchronized fun revealed(ctx: Context, who: SavedLogin, ssid: String): Boolean {
        if (BuildConfig.PHONE) return false
        val entry = RevealLog.entry(UUID.randomUUID().toString(), ssid, who.userId, who.id, who.name, System.currentTimeMillis())
        return logFile.write(ctx, RevealLog.add(loadLog(ctx), entry).toString())
    }

    /** report.wifiReveals: the oldest entries not yet taken by the server; null when there are none */
    @Synchronized fun reportField(ctx: Context): JSONArray? {
        if (BuildConfig.PHONE) return null
        return RevealLog.batch(loadLog(ctx)).takeIf { it.length() > 0 }
    }

    /** the answer's wifiRevealsReceived (the ids the server keeps): those entries leave the tablet */
    @Synchronized fun onAnswer(ctx: Context, received: JSONArray?) {
        if (BuildConfig.PHONE || received == null || received.length() == 0) return
        val before = loadLog(ctx)
        val after = RevealLog.without(before, received)
        if (after.length() != before.length()) saveLog(ctx, after)
    }

    /**
     * APK 1.6.2: the device was revoked (Revoked.kt): the passwords the app knows and the reveal log leave it. The log cannot be
     * sent any more (the server answers a revoked device nothing else), and the entries name who saw which network.
     */
    @Synchronized fun clear(ctx: Context) { knownFile.write(ctx, null); logFile.write(ctx, null) }

    private fun loadKnown(ctx: Context) = try { JSONObject(knownFile.read(ctx) ?: "{}") } catch (_: Exception) { JSONObject() }
    private fun saveKnown(ctx: Context, o: JSONObject) = knownFile.write(ctx, if (o.length() == 0) null else o.toString())
    private fun loadLog(ctx: Context) = try { JSONArray(logFile.read(ctx) ?: "[]") } catch (_: Exception) { JSONArray() }
    private fun saveLog(ctx: Context, a: JSONArray) = logFile.write(ctx, if (a.length() == 0) null else a.toString())
}

/** The known passwords as JSON: { "<ssid>": { password, sec, hidden, from: "typed" | "server", at } }. Pure (JVM tests). */
internal object WifiKnown {
    const val TYPED = "typed"
    const val SERVER = "server"
    const val MAX = 60

    fun typed(known: JSONObject, ssid: String, sec: String, password: String?, hidden: Boolean, now: Long): JSONObject {
        val out = copy(known)
        out.remove(ssid)
        out.put(ssid, JSONObject().put("password", password ?: JSONObject.NULL).put("sec", sec).put("hidden", hidden).put("from", TYPED).put("at", now))
        return capped(out)
    }

    /**
     * The server's list replaces every network that came from it before. A network typed on this tablet stays as typed: the
     * tablet keeps using that password (SharedWifi never replaces a network typed here), so that is the one to show.
     */
    fun mergeServer(known: JSONObject, list: JSONArray, now: Long): JSONObject {
        val out = JSONObject()
        for (ssid in known.keys()) known.optJSONObject(ssid)?.takeIf { it.optString("from") == TYPED }?.let { out.put(ssid, it) }
        for (i in 0 until list.length()) {
            val n = list.optJSONObject(i) ?: continue
            val ssid = n.optString("ssid").takeIf { it.isNotEmpty() } ?: continue
            if (out.has(ssid)) continue
            val password = if (n.isNull("password")) null else n.optString("password").takeIf { it.isNotEmpty() }
            val fresh = JSONObject().put("password", password ?: JSONObject.NULL).put("sec", n.optString("sec")).put("hidden", n.optBoolean("hidden"))
                .put("from", SERVER).put("at", now)
            // the same as before: the entry as it was (so an unchanged list writes nothing: the answer comes every minute)
            val old = known.optJSONObject(ssid)
            out.put(ssid, if (old != null && same(old, fresh)) old else fresh)
        }
        return capped(out)
    }

    /** the same network as far as showing it goes: password, security, hidden, and where it came from */
    fun same(a: JSONObject, b: JSONObject) =
        listOf("password", "sec", "hidden", "from").all { k -> a.isNull(k) == b.isNull(k) && a.opt(k)?.toString() == b.opt(k)?.toString() }

    /** two copies with the same networks, each the same */
    fun sameAll(a: JSONObject, b: JSONObject): Boolean =
        a.length() == b.length() && a.keys().asSequence().all { k -> b.optJSONObject(k)?.let { e -> a.optJSONObject(k)?.let { same(it, e) } } == true }

    private fun copy(o: JSONObject) = JSONObject(o.toString())

    /** at most MAX networks, the newest kept */
    private fun capped(o: JSONObject): JSONObject {
        if (o.length() <= MAX) return o
        val keep = o.keys().asSequence().toList().sortedByDescending { o.optJSONObject(it)?.optLong("at") ?: 0 }.take(MAX).toSet()
        val out = JSONObject()
        for (k in keep) out.put(k, o.get(k))
        return out
    }
}

/**
 * The reveal log, as it goes to the server. Pure (JVM tests). Each entry, exactly:
 *   { "id": "<UUID>", "ssid": "<network>", "userId": "<users.id>", "loginId": "<tablet_logins.id>", "name": "<name shown>",
 *     "at": "<ISO-8601 UTC, e.g. 2026-11-23T05:12:34.567Z>" }
 */
internal object RevealLog {
    const val MAX_LOG = 200
    const val REPORT_BATCH = 50

    fun entry(id: String, ssid: String, userId: String, loginId: String, name: String, at: Long): JSONObject = JSONObject()
        .put("id", id).put("ssid", ssid).put("userId", userId).put("loginId", loginId).put("name", name).put("at", Instant.ofEpochMilli(at).toString())

    /** a new entry at the end; beyond MAX_LOG the oldest go */
    fun add(log: JSONArray, entry: JSONObject): JSONArray {
        val all = (0 until log.length()).mapNotNull { log.optJSONObject(it) } + entry
        return JSONArray().apply { all.takeLast(MAX_LOG).forEach { put(it) } }
    }

    /** what one report carries: the oldest REPORT_BATCH */
    fun batch(log: JSONArray): JSONArray = JSONArray().apply { for (i in 0 until minOf(log.length(), REPORT_BATCH)) log.optJSONObject(i)?.let { put(it) } }

    /** the entries whose ids the server did not list */
    fun without(log: JSONArray, received: JSONArray): JSONArray {
        val ids = (0 until received.length()).map { received.optString(it) }.filter { it.isNotEmpty() }.toSet()
        return JSONArray().apply { for (i in 0 until log.length()) log.optJSONObject(i)?.takeIf { it.optString("id") !in ids }?.let { put(it) } }
    }
}

/** A small file encrypted with AES-GCM under a Keystore key that never leaves the tablet (as signin/Logins.kt) */
internal class Sealed(private val name: String, private val alias: String) {
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(alias, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return gen.generateKey()
    }

    /** the text, or null when there is none or it cannot be read (the key gone after a restore) */
    fun read(ctx: Context): String? {
        val f = File(ctx.filesDir, name)
        if (!f.exists()) return null
        return try {
            val raw = f.readBytes()
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw.copyOfRange(0, 12))) }
            String(c.doFinal(raw.copyOfRange(12, raw.size)), Charsets.UTF_8)
        } catch (_: Exception) { null }
    }

    /** null deletes the file. false when it could not be written (the Keystore refused, rare) */
    fun write(ctx: Context, text: String?): Boolean {
        val f = File(ctx.filesDir, name)
        if (text == null) { f.delete(); return true }
        return try {
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
            val body = c.doFinal(text.toByteArray(Charsets.UTF_8))
            val tmp = File(ctx.filesDir, "$name.tmp")
            tmp.writeBytes(c.iv + body)
            tmp.renameTo(f) || (f.delete() && tmp.renameTo(f))
        } catch (_: Exception) { false }
    }
}
