package org.kvutza.rishum

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import org.kvutza.rishum.kiosk.Kiosk

/**
 * Test hooks that only an adb shell can reach: the receiver is protected by android.permission.DUMP, which the shell holds and
 * no installed app can get (unless adb itself grants it). Whoever can send these already controls the device over adb.
 *
 *   adb shell am broadcast -n org.kvutza.rishum/.QaReceiver -a org.kvutza.rishum.QA_SERVER --es url http://localhost:4190
 *   adb shell am broadcast -n org.kvutza.rishum/.QaReceiver -a org.kvutza.rishum.QA_SERVER          (back to the real site)
 *   adb shell am broadcast -n org.kvutza.rishum/.QaReceiver -a org.kvutza.rishum.QA_KEEP_ADB --ez on true
 *
 * QA_SERVER: a loopback address only (the PC's demo server through `adb reverse`), so it can never point a tablet at another site.
 * QA_KEEP_ADB: a kiosk tablet keeps USB debugging while locked (normally blocked in a release build). Set before
 * `dpm set-device-owner` on a test tablet, so the test session is not cut off when the lock starts.
 */
class QaReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (BuildConfig.PHONE) return            // not in the phone edition's manifest; and never acts there
        val app = context.applicationContext
        when (intent.action) {
            ACTION_SERVER -> {
                val url = intent.getStringExtra("url")?.trim()?.trimEnd('/')
                val ok = url.isNullOrEmpty() || Uri.parse(url).let { (it.scheme == "http" || it.scheme == "https") && it.host in LOOPBACK }
                if (!ok) { resultData = "refused: loopback only"; return }
                org.kvutza.rishum.signin.Signin.forgetAll(app)          // the registrars' sessions belong to the old server (cleared there first)
                Prefs.of(app).edit().apply { if (url.isNullOrEmpty()) remove("server") else putString("server", url) }.remove("deviceId").apply()
                Main.post { WebHost.reload(app) }
                resultData = "server=${Config.baseUrl(app)}"
            }
            // round 13: the page's console from a computer (chrome://inspect over adb), for a release build on a test tablet
            ACTION_WEB_DEBUG -> {
                val on = intent.getBooleanExtra("on", true)
                Prefs.of(app).edit().putBoolean("qaWebDebug", on).apply()
                Main.post { android.webkit.WebView.setWebContentsDebuggingEnabled(on || BuildConfig.DEBUG) }
                resultData = "webDebug=$on"
            }
            // round 15: the install token. A tablet is installed only by us (adb, then device owner); with the token the page enrolls
            // the tablet by itself on the first start, approved for the registrars, without anybody signing in (POST /api/devices/auto-enroll)
            ACTION_ENROLL -> {
                val token = intent.getStringExtra("token")?.trim().orEmpty()
                if (!Regex("^[A-Za-z0-9_-]{20,80}$").matches(token)) { resultData = "refused: bad token"; return }
                // round 16: the tablet's name, chosen in the setup tool (optional; the server keeps "טאבלט רושמים N" without it)
                // the name may come Base64 (label64, UTF-8): a Hebrew name passes through adb on Windows without losing its letters
                val raw = intent.getStringExtra("label64")?.let { b ->
                    try { String(android.util.Base64.decode(b, android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP), Charsets.UTF_8) } catch (_: Exception) { null }
                } ?: intent.getStringExtra("label")
                val label = raw?.replace(Regex("[\\u0000-\\u001f<>]"), "")?.trim()?.take(40).orEmpty()
                Prefs.of(app).edit().putString("installToken", token).putString("installLabel", label).apply()
                Main.post { WebHost.reload(app) }
                resultData = "enroll=pending"
            }
            ACTION_KEEP_ADB -> {
                Prefs.of(app).edit().putBoolean("qaKeepAdb", intent.getBooleanExtra("on", true)).apply()
                Main.post { Kiosk.apply(app) }
                resultData = "keepAdb=${Prefs.of(app).getBoolean("qaKeepAdb", false)}"
            }
        }
    }

    companion object {
        const val ACTION_SERVER = "org.kvutza.rishum.QA_SERVER"
        const val ACTION_KEEP_ADB = "org.kvutza.rishum.QA_KEEP_ADB"
        const val ACTION_WEB_DEBUG = "org.kvutza.rishum.QA_WEB_DEBUG"
        const val ACTION_ENROLL = "org.kvutza.rishum.ENROLL"
        val LOOPBACK = setOf("localhost", "127.0.0.1")
    }
}
