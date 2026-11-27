package org.kvutza.rishum

import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import android.os.Handler
import android.os.Looper
import org.kvutza.rishum.kiosk.Kiosk
import org.kvutza.rishum.widget.Widgets

/**
 * The app: one WebView with the site (https://rishum.school.example), plus what a site cannot do by itself:
 * a notification that stays, a number on the icon, instant network detection, widgets, shortcuts and the kiosk lock.
 */
class RishumApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Prefs.init(this)
        Status.load(this)
        Notifier.createChannels(this)
        // round 11: a short break (the power button turns the screen off): back to "who is registering now?" when a registrar
        // of this tablet was signed in (so the tablet is not left open in his name), or nobody was
        org.kvutza.rishum.signin.Logins.forgetOld(this)
        registerReceiver(object : android.content.BroadcastReceiver() {
            override fun onReceive(c: android.content.Context, i: android.content.Intent) {
                org.kvutza.rishum.signin.Signin.onScreenOff(c)
            }
        }, android.content.IntentFilter(android.content.Intent.ACTION_SCREEN_OFF))
        Status.listen { s ->
            Notifier.update(this, s)
            Widgets.updateStatus(this, s)
        }
        Net.start(this)
        Kiosk.apply(this)
        StatusService.startIfNeeded(this)
        Edition.onAppCreate(this)       // the phone edition: the report every 15 minutes (the tablet's copy does nothing)
        Revoked.resumeCutWipe(this)     // APK 1.6.2: a revoked device's wipe that the process died in the middle of starts again
    }
}

/** Settings kept on the device (plain SharedPreferences; nothing secret is stored here). */
object Prefs {
    private lateinit var sp: SharedPreferences
    fun init(ctx: Context) { if (!::sp.isInitialized) sp = ctx.applicationContext.getSharedPreferences("rishum", Context.MODE_PRIVATE) }
    fun of(ctx: Context): SharedPreferences { init(ctx); return sp }
}

object Config {
    /**
     * The site. A test build may point at the local demo server (adb: am start ... --es server http://localhost:4180); a release
     * build only at a loopback address, and only when an adb shell set it (QaReceiver), for a test against the PC's demo server.
     */
    fun baseUrl(ctx: Context): String {
        val override = Prefs.of(ctx).getString("server", null) ?: return BuildConfig.BASE_URL
        if (BuildConfig.DEBUG) return override
        return if (Uri.parse(override).host in QaReceiver.LOOPBACK) override else BuildConfig.BASE_URL
    }

    /** Only the site itself opens inside the app; every other link opens outside it (or is blocked in a locked tablet). */
    fun isOwn(ctx: Context, url: Uri?): Boolean {
        if (url == null) return false
        val base = Uri.parse(baseUrl(ctx))
        return url.scheme == base.scheme && url.host == base.host && portOf(url) == portOf(base)
    }

    private fun portOf(u: Uri) = if (u.port != -1) u.port else if (u.scheme == "https") 443 else 80

    fun versionName(ctx: Context): String =
        try { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName ?: "" } catch (_: Exception) { "" }
}

/** Runs a block on the main thread (bridge calls arrive on a WebView thread). */
object Main {
    val handler = Handler(Looper.getMainLooper())
    /** when someone last touched the screen (MainActivity) */
    @Volatile var lastTouch: Long = 0
    fun post(block: () -> Unit) { if (Looper.myLooper() == Looper.getMainLooper()) block() else handler.post(block) }
    fun later(ms: Long, block: () -> Unit) = handler.postDelayed(block, ms)
    fun later(ms: Long, task: Runnable) = handler.postDelayed(task, ms)
}
