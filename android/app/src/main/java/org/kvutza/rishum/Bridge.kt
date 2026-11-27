package org.kvutza.rishum

import android.content.Context
import android.os.BatteryManager
import android.os.Build
import android.util.Base64
import android.webkit.JavascriptInterface
import org.json.JSONObject
import org.kvutza.rishum.kiosk.Heartbeat
import org.kvutza.rishum.kiosk.Kiosk
import org.kvutza.rishum.signin.Signin
import org.kvutza.rishum.widget.Widgets

/**
 * window.RishumNative: what the site may ask of the app. Every call is ignored unless the page shown is the site itself.
 * The site detects the bridge (public/native.mjs) and works the same without it.
 * APK 1.7.0: open, for the phone's PhoneBridge (src/phone), which adds the Bluetooth mesh (meshOffer, meshApplied, meshState,
 * meshOpen). The tablet registers this class itself, so its page sees no meshOffer and behaves exactly as before.
 */
open class Bridge(private val app: Context) {
    protected fun allowed() = WebHost.ownPage.get()

    /** The full state, in the site's own wording (status-note.mjs): { title, body, tone, waiting, pending, done, total, online, error } */
    @JavascriptInterface
    fun setStatus(json: String) {
        if (!allowed()) return
        try { Status.fromWeb(app, JSONObject(json)) } catch (_: Exception) { }
        Main.post { StatusService.startIfNeeded(app) }
    }

    /** The short form: how many wait, and how many of the current batch were sent */
    @JavascriptInterface
    fun setPending(waiting: Int, done: Int, total: Int) {
        if (!allowed()) return
        Status.fromCounts(app, waiting, done, total)
        Main.post { StatusService.startIfNeeded(app) }
    }

    /** The registered device (its number; the signing key never leaves the page). Empty when the device was revoked. */
    @JavascriptInterface
    fun setDevice(deviceId: String, label: String) {
        if (!allowed()) return
        val p = Prefs.of(app)
        // APK 1.6.2: an id this app already wiped (revoked) is not taken back from a page that still holds it (Revoked.kt)
        val id = if (Revoked.wasWiped(app, deviceId)) "" else deviceId
        val old = p.getString("deviceId", "") ?: ""
        val changed = old != id
        if (changed && old.isNotEmpty()) Signin.forgetAll(app)        // the registrars' sessions were bound to the old registration
        // APK 1.6.2: the page dropped its device (its /api/me said "revoked" or "unknown"): the next report asks the server about the
        // old id, and only an answer of "revoked" deletes the local data (Revoked.kt)
        if (changed && old.isNotEmpty() && id.isEmpty()) Revoked.checkLater(app, old)
        p.edit().putString("deviceId", id).putString("deviceLabel", if (id.isEmpty()) "" else label).apply()
        if (changed) Main.post { Heartbeat.report(app) }
    }

    /** Who is signed in: { name, role, canMark, staff }, or null after signing out */
    @JavascriptInterface
    fun setUser(json: String) {
        if (!allowed()) return
        val user = try { if (json == "null") null else JSONObject(json) } catch (_: Exception) { null }
        Prefs.of(app).edit().putString("user", user?.toString()).apply()
        if (user == null) Signin.onSignedOut(app)
        Main.post {
            if (user?.optBoolean("canMark") == true) StatusService.startIfNeeded(app)
            Widgets.refreshDashboard(app)
        }
    }

    @JavascriptInterface
    fun info(): String {
        if (!allowed()) return "null"
        return JSONObject().put("app", Config.versionName(app)).put("versionCode", versionCode()).put("kiosk", Kiosk.isOwner(app))
            .put("locked", Kiosk.isLocked(app)).put("deviceOwner", Kiosk.isOwner(app)).put("online", Net.online).put("wifi", true)
            .apply { if (BuildConfig.PHONE) put("kind", "phone") }.toString()
    }

    /**
     * The Wi-Fi button (the page's connection indicator): on a locked tablet the app's own network picker, which needs no
     * release code and opens nothing else; elsewhere the system's Wi-Fi panel.
     */
    @JavascriptInterface
    fun openWifi() {
        if (!allowed()) return
        Main.post { WebHost.currentActivity()?.let { org.kvutza.rishum.kiosk.Wifi.open(it) } }
    }

    // ===== round 11: the registrars of a managed tablet (signin/Signin.kt) =====

    /** a request for the list of registrars, signed by the page with the tablet's key: { deviceId, ts, signature } (the app sends it) */
    @JavascriptInterface
    fun provision(json: String) { if (allowed()) Signin.provision(app, json) }

    /** /api/me as the server sent it: kept for a registrar of this tablet, to switch to him offline */
    @JavascriptInterface
    fun setAccount(json: String) { if (allowed() && json != "null") Signin.onAccount(app, json) }

    /** { enabled, saved, count }: is the signed-in user a registrar of this tablet (then "sign out" goes back to the gate) */
    @JavascriptInterface
    fun signinState(): String = if (allowed()) Signin.stateJson(app) else "null"

    /**
     * the app's report key (kiosk/NativeKey.kt) as a JWK, for the page to bind to the device with the device key.
     * The phone edition adds kind: "phone", for the page to send along to /api/devices/native-key (no kind: a tablet).
     */
    @JavascriptInterface
    fun nativeKey(): String = if (!allowed()) "null" else
        org.kvutza.rishum.kiosk.NativeKey.jwk()?.apply { if (BuildConfig.PHONE) put("kind", "phone") }?.toString() ?: "null"

    /** has the server accepted a signed report from this app (then the page need not bind the key again) */
    /** round 15: the install token (QaReceiver ENROLL), only on a managed tablet; the page enrolls with it, then calls installDone */
    @JavascriptInterface
    fun installToken(): String = if (allowed() && Kiosk.isOwner(app)) (Prefs.of(app).getString("installToken", "") ?: "") else ""

    @JavascriptInterface
    fun installDone() { if (allowed()) Prefs.of(app).edit().remove("installToken").remove("installLabel").apply() }

    /** round 16: the name given to the tablet in the setup tool, for the first enrollment */
    @JavascriptInterface
    fun installLabel(): String = if (allowed() && Kiosk.isOwner(app)) (Prefs.of(app).getString("installLabel", "") ?: "") else ""

    @JavascriptInterface
    fun nativeKeyBound(): Boolean = allowed() && Prefs.of(app).getBoolean("nativeKeyBound", false)

    /** the page bound the key: report now, signed */
    @JavascriptInterface
    fun keyBound() { if (allowed()) Main.post { Heartbeat.report(app) } }

    /** round 13: the display window (brightness and rotation) of a managed tablet, from the site's top bar */
    @JavascriptInterface
    fun openDisplay() { if (allowed() && Kiosk.isOwner(app)) Main.post { WebHost.currentActivity()?.let { org.kvutza.rishum.kiosk.Display.open(it) } } }

    /** a registrar's "sign out": back to "who is registering now?" */
    @JavascriptInterface
    fun lock() { if (allowed()) Signin.lock(app) }

    /** A file built in the page (Excel, CSV): saved in Downloads, since a WebView cannot download a blob: link */
    @JavascriptInterface
    fun saveFile(name: String, mime: String, base64: String): Boolean {
        if (!allowed()) return false
        val bytes = try { Base64.decode(base64, Base64.DEFAULT) } catch (_: Exception) { return false }
        Downloads.save(app, name, mime, bytes)
        return true
    }

    // ===== APK 1.7.0: printing and files (assets/rishum-shim.js, Shim.kt). Every call carries the script's token: the bridge is also
    // visible in another site's iframe, and only the script in the site's own page knows it. =====

    private fun files(token: String?) = allowed() && Shim.tokenOk(token)

    /**
     * A file in parts: meta { purpose: "download"|"print", name, mime, size, base?, page? } (FileRules.meta). The id of the handover,
     * or "" when it is refused. The parts go into the app's cache, and nothing else is reachable through these calls.
     */
    @JavascriptInterface
    fun fileBegin(token: String?, meta: String?): String = if (files(token)) Transfers.begin(app, meta ?: "") else ""

    /** one part, base64; false: the handover was dropped */
    @JavascriptInterface
    fun fileChunk(token: String?, id: String?, base64: String?): Boolean = files(token) && Transfers.chunk(id ?: "", base64 ?: "")

    /** the last part came: the download is saved in Downloads, or the copy goes to the print dialog */
    @JavascriptInterface
    fun fileEnd(token: String?, id: String?): Boolean = files(token) && Transfers.end(app, id ?: "")

    @JavascriptInterface
    fun fileAbort(token: String?, id: String?) { if (files(token)) Transfers.abort(id ?: "") }

    /** window.print() of the page itself: the print dialog with this page and its print CSS; meta { title, page } */
    @JavascriptInterface
    fun printPage(token: String?, meta: String?): Boolean {
        if (!files(token)) return false
        Printing.printPage(meta)
        return true
    }

    private fun versionCode(): Long = try {
        val info = app.packageManager.getPackageInfo(app.packageName, 0)
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
    } catch (_: Exception) { 0 }

    companion object {
        /** What the app reports about itself to the server (devices screen) */
        fun deviceInfo(app: Context): JSONObject {
            val bm = app.getSystemService(BatteryManager::class.java)
            val info = try { app.packageManager.getPackageInfo(app.packageName, 0) } catch (_: Exception) { null }
            val code = if (info == null) 0 else if (Build.VERSION.SDK_INT >= 28) info.longVersionCode.toInt() else @Suppress("DEPRECATION") info.versionCode
            return JSONObject()
                .put("app", Config.versionName(app)).put("versionCode", code)
                .put("model", "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(60)).put("sdk", Build.VERSION.SDK_INT)
                .put("deviceOwner", Kiosk.isOwner(app)).put("kiosk", Kiosk.isOwner(app)).put("locked", Kiosk.isLocked(app))
                .put("pending", Status.current.waiting).put("online", Net.online)
                .put("battery", bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.takeIf { it in 0..100 } ?: JSONObject.NULL)
                .put("charging", bm?.isCharging ?: JSONObject.NULL)
                .put("wifi", org.kvutza.rishum.kiosk.Wifi.currentSsid(app)?.take(40) ?: JSONObject.NULL)
                .put("update", org.kvutza.rishum.kiosk.Updater.state(app, code.toLong()) ?: JSONObject.NULL)
                .put("adb", Prefs.of(app).getBoolean("qaKeepAdb", false))      // round 12: adb kept open while locked (QA hook)
                .apply { if (BuildConfig.PHONE) put("kind", "phone") }         // the phone edition (no kind: a tablet)
                // APK 1.7.0: the mesh's fields (bluetooth, meshPeers, meshRelayedToday, meshHeld), only where the mesh is on (the phone)
                .apply { org.kvutza.rishum.mesh.Mesh.reportInfo(this) }
        }
    }
}
