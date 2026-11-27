package org.kvutza.rishum.signin

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.text.Collator
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec

/**
 * A registrar on this tablet (round 11). Every registrar with a registrar code appears on every managed tablet: the server
 * gives each tablet its own long-lived session for him (bound to the tablet), and the hash of his code (never the code).
 * He picks his name and types his code, also offline; the app puts his session back and the page switches to him.
 */
data class SavedLogin(
    val id: String,                 // tablet_logins.id on the server
    val userId: String,
    var name: String,
    val sessionId: String,
    val cookieName: String,
    val cookie: String,             // the session key: secret, the whole file is encrypted with a key the Keystore never lets out
    var me: String?,                // /api/me as JSON (fetched with his session), to switch to him offline
    var code: JSONObject?,          // { salt, iterations, hash }: the server's hash of his registrar code
    var codeAt: String?,            // when the code was set (a newer one arrives with the next list)
    var idleMinutes: Int,
    var fails: Int = 0,
    var blockedUntil: Long = 0,
    var lastUnlockAt: Long = 0,
    var fetchedAt: Long = 0,        // when his details and student list were last fetched
) {
    fun toJson(): JSONObject = JSONObject().put("id", id).put("userId", userId).put("name", name).put("sessionId", sessionId)
        .put("cookieName", cookieName).put("cookie", cookie).put("me", me ?: JSONObject.NULL).put("code", code ?: JSONObject.NULL)
        .put("codeAt", codeAt ?: JSONObject.NULL).put("idleMinutes", idleMinutes).put("fails", fails).put("blockedUntil", blockedUntil)
        .put("lastUnlockAt", lastUnlockAt).put("fetchedAt", fetchedAt)

    companion object {
        private fun str(o: JSONObject, k: String) = if (o.isNull(k)) null else o.optString(k).takeIf { it.isNotEmpty() }
        fun fromJson(o: JSONObject) = SavedLogin(
            id = o.getString("id"), userId = o.getString("userId"), name = o.optString("name"), sessionId = o.getString("sessionId"),
            cookieName = o.getString("cookieName"), cookie = o.getString("cookie"), me = str(o, "me"), code = o.optJSONObject("code"),
            codeAt = str(o, "codeAt"), idleMinutes = o.optInt("idleMinutes"), fails = o.optInt("fails"), blockedUntil = o.optLong("blockedUntil"),
            lastUnlockAt = o.optLong("lastUnlockAt"), fetchedAt = o.optLong("fetchedAt"),
        )
    }
}

object Logins {
    private const val KEY_ALIAS = "rishum_saved_logins"
    private const val FILE = "tablet-registrars.bin"      // round 11, second form (the first form's file is dropped: forgetOld)
    @Volatile private var cache: MutableList<SavedLogin>? = null

    @Synchronized fun all(ctx: Context): List<SavedLogin> = load(ctx).toList()

    /**
     * Round 22 (APK 1.6.1, the user): the names in Hebrew alphabetical order, by the full name exactly as in the user's settings
     * (not split into first and family name). A Hebrew Collator, so final letters, spaces, quote marks and Latin letters sort the
     * same way every time. Wherever the list shows: the code screen (from the server, from the encrypted copy offline, after a
     * search) and "who" before a Wi-Fi password. Both editions.
     */
    fun sorted(list: List<SavedLogin>): List<SavedLogin> {
        val hebrew = Collator.getInstance(Locale.forLanguageTag("he"))
        return list.sortedWith(compareBy<SavedLogin, String>(hebrew) { it.name }.thenBy { it.id })
    }
    fun ids(ctx: Context): List<String> = all(ctx).map { it.id }
    fun byId(ctx: Context, id: String?): SavedLogin? = id?.let { i -> all(ctx).firstOrNull { it.id == i } }
    fun bySession(ctx: Context, sessionId: String?): SavedLogin? = sessionId?.let { s -> all(ctx).firstOrNull { it.sessionId == s } }

    @Synchronized fun put(ctx: Context, login: SavedLogin) {
        val l = load(ctx)
        l.removeAll { it.id == login.id || it.userId == login.userId }     // one login per registrar on a tablet
        l.add(login)
        save(ctx, l)
    }

    @Synchronized fun update(ctx: Context, id: String, change: (SavedLogin) -> Unit) {
        val l = load(ctx)
        l.firstOrNull { it.id == id }?.let(change) ?: return
        save(ctx, l)
    }

    @Synchronized fun remove(ctx: Context, id: String) {
        val l = load(ctx)
        if (l.removeAll { it.id == id }) save(ctx, l)
    }

    @Synchronized fun clear(ctx: Context) { save(ctx, mutableListOf()) }

    /** the first round-11 build kept registrars saved by hand (with their own codes or biometrics): that file is dropped */
    fun forgetOld(ctx: Context) { File(ctx.filesDir, "saved-logins.bin").delete() }

    // ===== the registrar code: the server's hash (PBKDF2-SHA256, the salt as text, the hash in hex), checked here offline =====

    fun check(code: JSONObject?, typed: String): Boolean {
        code ?: return false
        val salt = code.optString("salt").toByteArray(Charsets.UTF_8)
        val want = code.optString("hash").lowercase()
        if (salt.isEmpty() || want.isEmpty()) return false
        val got = pbkdf2(typed, salt, code.optInt("iterations", 120_000)).joinToString("") { "%02x".format(it) }
        return MessageDigest.isEqual(got.toByteArray(), want.toByteArray())
    }

    private fun pbkdf2(secret: String, salt: ByteArray, iterations: Int): ByteArray =
        SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(PBEKeySpec(secret.toCharArray(), salt, iterations, 256)).encoded

    // ===== storage: one file, AES-GCM with a Keystore key (hardware-backed where the tablet has it) =====

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return gen.generateKey()
    }

    private fun load(ctx: Context): MutableList<SavedLogin> {
        cache?.let { return it }
        val f = File(ctx.filesDir, FILE)
        val list = mutableListOf<SavedLogin>()
        if (f.exists()) try {
            val raw = f.readBytes()
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw.copyOfRange(0, 12))) }
            val arr = JSONArray(String(c.doFinal(raw.copyOfRange(12, raw.size)), Charsets.UTF_8))
            for (i in 0 until arr.length()) list += SavedLogin.fromJson(arr.getJSONObject(i))
        } catch (_: Exception) { /* unreadable (key gone after a restore): nothing saved; the registrars sign in again */ }
        cache = list
        return list
    }

    private fun save(ctx: Context, list: MutableList<SavedLogin>) {
        cache = list
        val arr = JSONArray().apply { list.forEach { put(it.toJson()) } }
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val body = c.doFinal(arr.toString().toByteArray(Charsets.UTF_8))
        val tmp = File(ctx.filesDir, "$FILE.tmp")
        tmp.writeBytes(c.iv + body)
        tmp.renameTo(File(ctx.filesDir, FILE))
    }
}
