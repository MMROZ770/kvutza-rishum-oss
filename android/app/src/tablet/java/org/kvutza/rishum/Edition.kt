package org.kvutza.rishum

import android.app.Application
import android.content.Context
import android.webkit.WebSettings
import android.widget.Toast
import org.json.JSONObject

/**
 * What only one edition does. This is the tablet's copy (src/tablet): nothing, so the managed tablets run exactly as before.
 * The phone's copy is in src/phone (passkeys in the WebView, the report every 15 minutes, Play Integrity, the report on return to
 * the screen, the wipe message's window, and from APK 1.7.0 the Bluetooth mesh).
 */
object Edition {
    /**
     * APK 1.7.0: the Bluetooth mesh (mesh/Mesh.kt) is off on a tablet: no scan or advertise permission in its manifest, the bridge
     * without meshOffer (so its page does not change), no alarm. The tablets join in a later version with the same shared code.
     * (Its manifest has BLUETOOTH_CONNECT only to keep Bluetooth on while locked: kiosk/KioskBluetooth.kt, src/tablet/AndroidManifest.xml.)
     */
    const val meshEnabled = false
    fun onAppCreate(app: Application) {}
    fun configureWebView(settings: WebSettings) {}
    fun afterReport(app: Context, answer: JSONObject, signed: Boolean) {}
    /** APK 1.7.0: nothing on a tablet (it reports every minute from its service) */
    fun onResume(act: MainActivity) {}
    /** APK 1.7.0: nothing on a tablet (its wipe message is a toast) */
    fun onDestroy(act: MainActivity) {}
    /** APK 1.7.0: a revoked tablet deleted its data (Revoked.kt): the toast, as in 1.6.2 */
    fun wiped(app: Context, text: String) { Toast.makeText(app, text, Toast.LENGTH_LONG).show() }
    /** APK 1.7.0: the page's bridge, as before (no mesh) */
    fun bridge(app: Context): Bridge = Bridge(app)
    /** APK 1.7.0: nothing more after a reboot (BootReceiver does the rest, as before) */
    fun onBoot(ctx: Context) {}
    fun meshWindowsChanged(ctx: Context) {}
    fun exactAlarmsAllowed(ctx: Context?): Boolean = true
}
