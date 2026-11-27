package org.kvutza.rishum.kiosk

import android.content.Context
import org.json.JSONObject
import org.kvutza.rishum.Bridge
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.Config
import org.kvutza.rishum.Main
import org.kvutza.rishum.Net
import org.kvutza.rishum.Prefs
import org.kvutza.rishum.WebHost
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * The app's report to the server (POST /api/devices/native): version, model, kiosk state, marks waiting.
 * The answer says whether an admin released this tablet, and carries the hash of the local release code.
 * Identified by the device number the page registered (window.RishumNative.setDevice); without one there is nothing to report.
 *
 * Round 11: the report is signed with the app's own Keystore key (NativeKey.kt): { deviceId, ts, payload, signature }.
 * Once the page has bound that key to the device, the server answers only signed reports. "needKey" in an answer: the
 * server has no key for this tablet (or another one), so the app asks the page to bind its key.
 */
object Heartbeat {
    private val io = Executors.newSingleThreadExecutor()
    @Volatile private var lastBindAsk = 0L

    /** done: called once the report is over, whatever happened (the phone's HeartbeatJob waits for it) */
    fun report(ctx: Context, done: (() -> Unit)? = null) {
        val app = ctx.applicationContext
        // APK 1.6.2: a revoked device's wipe cut short (an exception, or the process died) goes on now, not only at the next start
        // (a kiosk tablet may run for weeks); nothing when none is open or one is running (Revoked.kt)
        org.kvutza.rishum.Revoked.resumeCutWipe(app)
        val own = Prefs.of(app).getString("deviceId", null)?.takeIf { it.isNotEmpty() }
        // APK 1.6.2: no number of its own, but the page dropped one (Revoked.checkLater): one report about it, only to hear whether
        // the server revoked it; nothing else in the answer is used
        val deviceId = own ?: org.kvutza.rishum.Revoked.pendingCheck(app) ?: run {
            if (BuildConfig.PHONE) android.util.Log.i("RishumJob", "report: no device number, nothing to report")
            // APK 1.7.0, the Bluetooth mesh: a phone nobody signed in on still carries members' marks to the server, through the
            // job's network while it holds one (mesh/Mesh.kt, afterReport); `done` waits for that too
            if (org.kvutza.rishum.mesh.Mesh.enabled && Net.usable) {
                io.execute { try { org.kvutza.rishum.mesh.Mesh.afterReport(app) } catch (_: Exception) { } finally { org.kvutza.rishum.Revoked.reportIncomplete(app, done) } }
                return
            }
            // APK 1.7.0: but a revoked device's wipe that ended unfinished may still have to be told to the server: `done` waits for it
            org.kvutza.rishum.Revoked.reportIncomplete(app, done); return
        }
        org.kvutza.rishum.Revoked.reportIncomplete(app)        // APK 1.7.0: the same, beside this report (nothing when none waits)
        val checkOnly = own == null
        // APK 1.7.0: also while the phone's job holds a network from Android, whatever the app's own (maybe old) view says (Net.kt)
        if (!Net.usable) {
            if (BuildConfig.PHONE) android.util.Log.i("RishumJob", "report: no network")
            done?.invoke(); return
        }
        // round 22: the network the tablet is on works, however it joined it: its "failed lately" mark in the picker goes
        if (!BuildConfig.PHONE && Kiosk.isOwner(app)) WifiFailures.joined(app, Wifi.currentSsid(app))
        val base = Config.baseUrl(app)
        val sessionHash = if (BuildConfig.PHONE && !checkOnly) org.kvutza.rishum.signin.Signin.sessionHash(app) else null
        // round 11: the registrars this tablet holds; the answer says which are still valid
        val payload = if (checkOnly) JSONObject().put("deviceId", deviceId).put("info", Bridge.deviceInfo(app)).apply { if (BuildConfig.PHONE) put("kind", "phone") }.toString()
        else JSONObject().put("deviceId", deviceId).put("info", Bridge.deviceInfo(app))
            .put("logins", org.json.JSONArray(org.kvutza.rishum.signin.Logins.ids(app)))
            // the phone edition says what it is (the server keeps a device without "kind" as a tablet)
            .apply { if (BuildConfig.PHONE) put("kind", "phone") }
            // round 21: Wi-Fi networks to share, and the shared one this tablet is on (kiosk/WifiPicker.kt, SharedWifi)
            .apply { if (Kiosk.isOwner(app)) SharedWifi.reportFields(app)?.let { put("wifi", it) } }
            // round 22 (APK 1.6.1): who was shown a Wi-Fi password, which network and when (kiosk/WifiVault.kt); none on a phone
            .apply { WifiVault.reportField(app)?.let { put("wifiReveals", it) } }
            // 1.7.0, the phone: sha256 of the session cookie in the WebView, inside the signed payload: the server binds that session
            // to this phone, so it goes by the phone's idle setting, not the site's hour (Signin.sessionHash)
            .apply { sessionHash?.let { put("session", it) } }.toString()
        io.execute {
            var handedDone = false      // APK 1.6.2: a revoked device's sending and wipe call `done` themselves, once they are over
            try {
                val ts = System.currentTimeMillis()
                val signature = NativeKey.sign("rishum-native|$deviceId|$ts|$payload")
                // the plain fields stay too, for a server from before round 11 (it ignores the signed copy)
                val body = if (signature == null) payload
                    else JSONObject(payload).put("ts", ts).put("payload", payload).put("signature", signature).toString()
                // APK 1.7.0: through the network Android gave the phone's job, while it holds one (otherwise the default, as before)
                val c = Net.open(URL("$base/api/devices/native")) as HttpURLConnection
                c.requestMethod = "POST"
                c.connectTimeout = 10_000
                c.readTimeout = 10_000
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.setRequestProperty("Origin", base)     // the server accepts writes only from its own origin
                c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                val code = c.responseCode
                if (BuildConfig.PHONE) android.util.Log.i("RishumJob", "report: HTTP $code${if (checkOnly) " (check only)" else ""}")
                if (code != 200) { c.disconnect(); return@execute }
                val text = c.inputStream.bufferedReader().use { it.readText() }
                c.disconnect()
                // APK 1.7.0: the phone reports again as it comes to the screen only 5 minutes after the last report the server took
                // (Edition.onResume, ResumeReport in src/phone)
                if (BuildConfig.PHONE) Prefs.of(app).edit().putLong("reportedAt", System.currentTimeMillis()).apply()
                org.kvutza.rishum.mesh.Mesh.serverAnswered()        // APK 1.7.0: the mesh's "I have internet" (nothing on a tablet)
                // APK 1.6.2: revoked, said by the server in so many words (HTTP 200, known and revoked: RevokeRule): what waits is sent
                // first, then what is still unsent is reported, then the local data goes (Revoked.kt). `done` waits for all of it (the
                // phone's job keeps its network until then). A network error or any other answer deletes nothing.
                if (org.kvutza.rishum.RevokeRule.isRevoked(200, text)) {
                    handedDone = true
                    org.kvutza.rishum.Revoked.onRevoked(app, deviceId) { done?.invoke() }
                    return@execute
                }
                if (checkOnly) { org.kvutza.rishum.Revoked.checked(app, deviceId); return@execute }
                val answer = JSONObject(text)
                // APK 1.6.2: an ordinary answer for its own number: a "revoked" heard before (an older registration) is over
                org.kvutza.rishum.Revoked.inUse(app)
                if (!answer.optBoolean("known")) return@execute
                val p = Prefs.of(app)
                // round 15: the name given in the tablets screen, for the gate's bottom line
                answer.optString("label").takeIf { it.isNotEmpty() }?.let { p.edit().putString("deviceLabel", it).apply() }
                val wasBound = p.getBoolean("nativeKeyBound", false)
                val signed = answer.optBoolean("signed")
                p.edit().putBoolean("nativeKeyBound", signed).apply()
                if (answer.optBoolean("needKey")) askBind()
                // a report the server did not accept (its key for this tablet is another one): nothing else in the answer
                if (!answer.has("kiosk")) return@execute
                // round 22: the reveal log entries the server keeps (their ids) leave the tablet; the rest go in the next report
                WifiVault.onAnswer(app, answer.optJSONArray("wifiRevealsReceived"))
                // APK 1.7.0, the Bluetooth mesh (only where it is on: the phone): the server's keys and this device's certificate
                org.kvutza.rishum.mesh.Mesh.onReport(answer.optJSONObject("mesh"), signed)
                // the phone edition has no kiosk, release code, self-update, shared Wi-Fi or screen timeout: its own part
                if (BuildConfig.PHONE) { onPhoneAnswer(app, answer, signed, wasBound, sessionHash); return@execute }
                p.edit().putString("pin", answer.optJSONObject("pin")?.toString()).putLong("reportedAt", System.currentTimeMillis()).apply()
                if (answer.optBoolean("revoked")) return@execute
                val kiosk = answer.optString("kiosk", "locked")
                val until = if (answer.isNull("releasedUntil")) null else answer.optString("releasedUntil")
                val latest = answer.optJSONObject("latest")
                val logins = answer.optJSONArray("logins") ?: org.json.JSONArray()
                val registrars = answer.optString("registrars").takeIf { it.isNotEmpty() }
                // round 21: the shared Wi-Fi networks (only an approved managed tablet gets them)
                if (answer.has("wifi") && !answer.isNull("wifi") && Kiosk.isOwner(app)) SharedWifi.onAnswer(app, answer.optJSONArray("wifi"))
                // round 16: the screen timeout of the tablets (minutes without a touch); applied at once when it changes
                if (answer.has("screenOffMinutes")) {
                    val m = answer.optInt("screenOffMinutes", 15).coerceIn(0, 240)
                    if (m != p.getInt("screenOffMinutes", 15) || !p.contains("screenOffMinutes")) { p.edit().putInt("screenOffMinutes", m).apply(); Main.post { Kiosk.apply(app) } }
                }
                Main.post {
                    Kiosk.fromServer(app, kiosk, until); Updater.maybeUpdate(app, latest)
                    if (org.kvutza.rishum.signin.Signin.enabled(app)) {
                        org.kvutza.rishum.signin.Signin.onStates(app, logins, registrars)
                        // the first signed report: the tablet may now get its registrars (the server wants a signed "managed")
                        if (signed && !wasBound) org.kvutza.rishum.signin.Signin.askForList()
                    }
                }
            } catch (e: Exception) {    // no connection: the next minute tries again
                if (BuildConfig.PHONE) android.util.Log.i("RishumJob", "report: no answer (${e.javaClass.simpleName})")
            }
            finally { if (!handedDone) done?.invoke() }
        }
    }

    /**
     * The phone edition's part of the answer. Its personal codes (signin/Signin.kt) work as a tablet's: the states of the ones it
     * holds, and a new list when "registrars" changed. The server gives a phone the list only while it trusts it (Play Integrity,
     * or "trusted device" by hand); "not-approved" (not trusted any more): the whole list leaves the phone now. (Revoked: all the
     * local data goes, before this is reached: Revoked.kt.) Then Play Integrity, when it is due (Edition.afterReport, src/phone).
     */
    private fun onPhoneAnswer(app: Context, answer: JSONObject, signed: Boolean, wasBound: Boolean, sessionHash: String?) {
        // 1.7.0: the session it sent is bound to this phone now (the page takes its new idle time)
        if (sessionHash != null && answer.optBoolean("sessionBound")) org.kvutza.rishum.signin.Signin.onSessionBound(app, sessionHash)
        val registrars = answer.optString("registrars").takeIf { it.isNotEmpty() }
        if (registrars == "not-approved") Main.post { org.kvutza.rishum.signin.Signin.dropList(app) }
        else {
            val logins = answer.optJSONArray("logins") ?: org.json.JSONArray()
            // 24.11: "חזרה למסך הקוד בטלפון" for the device, also for whoever is in through the site (Signin.idleExpired); -1: none
            val phoneIdle = answer.optInt("phoneIdleMinutes", -1)
            Main.post {
                org.kvutza.rishum.signin.Signin.onStates(app, logins, registrars, phoneIdle)
                if (signed && !wasBound) org.kvutza.rishum.signin.Signin.askForList()
            }
        }
        org.kvutza.rishum.Edition.afterReport(app, answer, signed)
    }

    /** the page holds the device key: it signs the app's public key and sends it (at most every two minutes) */
    private fun askBind() {
        val now = System.currentTimeMillis()
        if (now - lastBindAsk < 120_000) return
        lastBindAsk = now
        Main.post { if (WebHost.ownPage.get()) WebHost.js("window.rishumApp&&window.rishumApp.bindKey&&window.rishumApp.bindKey()") }
    }
}
