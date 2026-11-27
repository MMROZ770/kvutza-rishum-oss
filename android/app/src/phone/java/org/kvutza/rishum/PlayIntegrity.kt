package org.kvutza.rishum

import android.content.Context
import android.util.Base64
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.IntegrityTokenRequest
import org.json.JSONObject
import org.kvutza.rishum.kiosk.NativeKey
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * Play Integrity (the phone edition only). The server hands a phone the list of personal codes (signin/Signin.kt) only while it
 * trusts it: a Play Integrity verdict that the app is ours and the phone is not tampered with, or "trusted device" set by hand
 * on the tablets screen (an install through adb gets no verdict, so a test phone is marked by hand).
 *
 * After a signed report, when it is due: once a day while trusted, and every few hours while the server says the phone is not
 * trusted ("registrars": "not-approved", or "integrity": "needed"). The phone asks Google for a token and sends it, signed with
 * the app's report key (kiosk/NativeKey.kt), to PATH:
 *   { deviceId, ts, nonce, token, signature }
 *   nonce     = base64url, with padding, of SHA-256("rishum-integrity|<deviceId>|<ts>")  (the token carries it back)
 *   signature = SHA256withECDSA over "rishum-integrity|<deviceId>|<ts>|<nonce>", DER, base64
 * The server decodes the token with Google, checks the nonce, the package and the verdicts, and answers 200. After that the
 * page is asked for a new list at once.
 */
object PlayIntegrity {
    /** The server's address for the verdict. The server side defines it; this is the one place the app names it. */
    const val PATH = "/api/devices/integrity"

    /** The Google Cloud project linked in Play Console. Not needed while the app comes only from Google Play (0: not sent). */
    private const val CLOUD_PROJECT_NUMBER = 0L

    private const val TRUSTED_EVERY_MS = 24 * 60 * 60_000L
    private const val RETRY_MS = 3 * 60 * 60_000L
    private val io = Executors.newSingleThreadExecutor()
    @Volatile private var busy = false

    fun maybeCheck(ctx: Context, answer: JSONObject, signed: Boolean) {
        val app = ctx.applicationContext
        if (!signed || busy || !Net.online) return
        val p = Prefs.of(app)
        val deviceId = p.getString("deviceId", null)?.takeIf { it.isNotEmpty() } ?: return
        val now = System.currentTimeMillis()
        val notTrusted = answer.optString("registrars") == "not-approved" || answer.optString("integrity") == "needed"
        val sinceOk = now - p.getLong("integrityOkAt", 0)
        val due = sinceOk > TRUSTED_EVERY_MS || (notTrusted && sinceOk > RETRY_MS)
        if (!due || now - p.getLong("integrityTriedAt", 0) < RETRY_MS) return
        p.edit().putLong("integrityTriedAt", now).apply()
        busy = true
        val nonce = nonceFor(deviceId, now)
        try {
            val request = IntegrityTokenRequest.builder().setNonce(nonce)
                .apply { if (CLOUD_PROJECT_NUMBER > 0) setCloudProjectNumber(CLOUD_PROJECT_NUMBER) }.build()
            IntegrityManagerFactory.create(app).requestIntegrityToken(request)
                .addOnSuccessListener { r -> send(app, deviceId, now, nonce, r.token()) }
                .addOnFailureListener { busy = false }        // no Play services, not from Play, no network: the next time
        } catch (_: Exception) { busy = false }
    }

    private fun nonceFor(deviceId: String, ts: Long): String {
        val digest = MessageDigest.getInstance("SHA-256").digest("rishum-integrity|$deviceId|$ts".toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP)
    }

    private fun send(app: Context, deviceId: String, ts: Long, nonce: String, token: String) = io.execute {
        try {
            val signature = NativeKey.sign("rishum-integrity|$deviceId|$ts|$nonce") ?: return@execute
            val body = JSONObject().put("deviceId", deviceId).put("ts", ts).put("nonce", nonce).put("token", token)
                .put("signature", signature).toString()
            val base = Config.baseUrl(app)
            val c = URL(base + PATH).openConnection() as HttpURLConnection
            c.requestMethod = "POST"
            c.connectTimeout = 10_000
            c.readTimeout = 20_000
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.setRequestProperty("Origin", base)     // the server accepts writes only from its own origin
            c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val ok = c.responseCode == 200
            c.disconnect()
            if (ok) {
                Prefs.of(app).edit().putLong("integrityOkAt", System.currentTimeMillis()).apply()
                org.kvutza.rishum.signin.Signin.askForList()
            }
        } catch (_: Exception) { /* the next report tries again, after RETRY_MS */ }
        finally { busy = false }
    }
}
