package org.kvutza.rishum

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.pm.PackageManager
import android.os.Bundle
import android.webkit.WebSettings
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import org.kvutza.rishum.mesh.Mesh

/**
 * What only the phone edition does (src/phone; the tablet's copy in src/tablet does nothing).
 * - The report to the server every 15 minutes (HeartbeatJob), since a phone has no service that stays.
 * - Passkeys on the site's sign-in page. A WebView refuses WebAuthn unless the app turns it on; "for the app" lets the page
 *   use the passkeys of the sites this app is linked to by Digital Asset Links (https://rishum.school.example/.well-known/assetlinks.json,
 *   with this package and its signing certificates). An older WebView without the feature: the one-time code still works.
 * - Play Integrity after a report, when it is due (PlayIntegrity.kt): the server trusts the phone with the personal codes' list.
 * - APK 1.7.0: as the app comes to the screen, the report when more than 5 minutes passed since the last one (ResumeReport), and
 *   the message of a revoked phone's wipe in a window that stays until "הבנתי" (WipeNotice).
 * - APK 1.7.0: the Bluetooth mesh (mesh/Mesh.kt, shared code): the bridge with meshOffer (PhoneBridge), the alarm before every seder
 *   (MeshSchedule), the permissions (MeshPermissions), the details window (MeshPanel). A phone without Bluetooth Low Energy gets the
 *   plain bridge and works as before, without the mesh.
 */
object Edition {
    const val meshEnabled = true

    fun onAppCreate(app: Application) {
        HeartbeatJob.schedule(app)
        Mesh.init(app)
        MeshSchedule.schedule(app)
        // the mesh scans from the background only where Android allows it: it hears when the screen goes away
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityStopped(a: Activity) { if (a is MainActivity) Mesh.onVisibility() }
            override fun onActivityCreated(a: Activity, b: Bundle?) {}
            override fun onActivityStarted(a: Activity) {}
            override fun onActivityResumed(a: Activity) {}
            override fun onActivityPaused(a: Activity) {}
            override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}
            override fun onActivityDestroyed(a: Activity) {}
        })
    }

    fun configureWebView(settings: WebSettings) {
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
                WebSettingsCompat.setWebAuthenticationSupport(settings, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP)
            }
        } catch (_: Exception) { /* not supported by this WebView: the one-time code */ }
    }

    /** the report's own thread, before the job may end: Play Integrity when due, then the mesh's keys and one delivery (Mesh.afterReport) */
    fun afterReport(app: Context, answer: JSONObject, signed: Boolean) {
        PlayIntegrity.maybeCheck(app, answer, signed)
        try { Mesh.afterReport(app) } catch (_: Exception) { }
    }

    /** APK 1.7.0, main thread (MainActivity.onResume) */
    fun onResume(act: MainActivity) {
        WipeNotice.showIfPending(act)
        Net.refreshOnScreen(act)        // an old "offline" of the process must not hold the report back (Net.kt)
        ResumeReport.maybe(act)
        Mesh.onAppOpened()              // the keys and windows again, a quick scan
        MeshPermissions.maybeAsk(act)   // "nearby devices", then "alarms & reminders": once each, one at a time
    }

    /** APK 1.7.0, main thread (MainActivity.onDestroy): the wipe message's window closes with its screen; the next screen shows it */
    fun onDestroy(act: MainActivity) = WipeNotice.closeFor(act)

    /** APK 1.7.0, main thread: a revoked phone deleted its data (Revoked.kt); text: the message, as it was worded */
    fun wiped(app: Context, text: String) = WipeNotice.post(app, text)

    /** APK 1.7.0: the page's bridge with the mesh, where the phone has Bluetooth Low Energy (else the plain one: no mesh at all) */
    fun bridge(app: Context): Bridge =
        if (app.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) PhoneBridge(app) else Bridge(app)

    /** APK 1.7.0: after a reboot or an update: the alarm again, and the mesh's service at once in a search window */
    fun onBoot(ctx: Context) {
        Mesh.init(ctx)
        MeshSchedule.schedule(ctx)
        if (Mesh.windowNow(ctx)) StatusService.startIfNeeded(ctx, exempt = true)
    }

    /** APK 1.7.0: the mesh kept new windows: the alarm for the next one */
    fun meshWindowsChanged(ctx: Context) = MeshSchedule.schedule(ctx)

    fun exactAlarmsAllowed(ctx: Context?): Boolean = ctx == null || MeshSchedule.exactAllowed(ctx)
}
