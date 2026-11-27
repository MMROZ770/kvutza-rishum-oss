package org.kvutza.rishum

import android.annotation.SuppressLint
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import org.kvutza.rishum.kiosk.Kiosk
import org.kvutza.rishum.kiosk.Heartbeat
import org.kvutza.rishum.mesh.Mesh
import org.kvutza.rishum.mesh.ServiceTypeRule
import org.kvutza.rishum.widget.Widgets

/**
 * Keeps the notification up and the process alive, so the queue goes out the moment the connection returns, even when the
 * app is not on screen. Every minute: report to the server (and learn whether the kiosk tablet was released), end a release
 * whose time is up, and ask the page to send again while marks are waiting.
 *
 * The phone edition: no notification while it has nothing to do. It runs while marks wait to be sent, and (APK 1.7.0, the Bluetooth
 * mesh) in a search window: from 15 minutes before every seder until an hour after it (mesh/Mesh.kt), and while it carries other
 * devices' marks for a while after that. Type connectedDevice for the mesh's work (no daily limit; Android 14+ wants a Bluetooth
 * permission for it); dataSync for own marks alone (Android 15: 6 hours a day). The type changes only where Android allows a start
 * from the background (ServiceTypeRule.mayChange: on screen, inside the exact alarms at a window's start and end, a tap on the
 * notification's "עצירה עד הסדר הבא", an "unrestricted" battery, or before Android 12); elsewhere it stays, and a refused
 * startForeground never stops a service that runs. Out of the screen the mesh's radio works only while it is connectedDevice
 * (carriesRadio). The tablet keeps specialUse, always on. The phone's report every 15 minutes is HeartbeatJob.
 */
class StatusService : Service() {
    private val tick = object : Runnable {
        override fun run() {
            onTick()
            Main.later(TICK_MS, this)
        }
    }
    private val onStatus: (SyncStatus) -> Unit = { s -> if (s.waiting == 0 && !shouldRun(this)) stopSelf() }
    /** the type it runs as now (the phone may move between dataSync and connectedDevice) */
    private var fgType = -1

    override fun onCreate() {
        super.onCreate()
        running = true
        startInForeground()
        Status.listen(onStatus)
        Main.later(5_000, tick)
    }

    private fun wantedType(): Int = when {
        BuildConfig.PHONE -> when {
            Build.VERSION.SDK_INT < 29 -> 0
            Mesh.connectedDeviceNow(this) -> ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
            else -> ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        }
        Build.VERSION.SDK_INT >= 34 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        else -> 0
    }

    /**
     * The type for this startForeground: the wanted one at the first start; later (the phone moves between connectedDevice and
     * dataSync) only where Android allows a start from the background (ServiceTypeRule.mayChange: before Android 12, on screen,
     * exempt, or an "unrestricted" battery); otherwise the type it has (ServiceTypeRule.pick).
     */
    private fun typeNow(exempt: Boolean): Int = ServiceTypeRule.pick(fgType.takeIf { it != -1 }, wantedType(), mayChangeNow(exempt))

    private fun mayChangeNow(exempt: Boolean): Boolean =
        ServiceTypeRule.mayChange(Build.VERSION.SDK_INT, MainActivity.visible, exempt, unrestricted(this))

    private fun startInForeground(exempt: Boolean = false) {
        val n = Notifier.build(this, Status.current)
        val type = typeNow(exempt)
        try {
            ServiceCompat.startForeground(this, Notifier.ID_STATUS, n, type); typed(type)
        } catch (e: Exception) { refused(type, e) }
    }

    /**
     * Android refused startForeground(type) (e: its exception), or the phone's type may not change from here (e: null, refreshNow):
     * ServiceTypeRule.afterRefusal decides.
     */
    private fun refused(type: Int, e: Exception?) {
        val outcome = ServiceTypeRule.afterRefusal(fgType.takeIf { it != -1 }, type, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE, Status.current.waiting)
        // the phone: every refusal by Android, whatever follows (device-tester sees whether the exemption after onStop worked); a
        // change that was not even tried (no exemption here) only when it stops the service (a kept dataSync would log every minute)
        if (BuildConfig.PHONE && (e != null || outcome != ServiceTypeRule.Refused.KEEP))
            android.util.Log.w("RishumMesh", "${if (e != null) "startForeground refused (${e.javaClass.simpleName})" else "no exemption to change the type"}: " +
                "wanted ${typeName(type)}, running as ${typeName(fgType)}, waiting ${Status.current.waiting} -> $outcome")
        when (outcome) {
            // already in the foreground (a change of type, or the notification posted again): it goes on as it was, with its marks
            ServiceTypeRule.Refused.KEEP -> { }
            // the first start: connectedDevice refused (a Bluetooth permission taken away meanwhile), and own marks wait
            ServiceTypeRule.Refused.DATA_SYNC -> try {
                ServiceCompat.startForeground(this, Notifier.ID_STATUS, Notifier.build(this, Status.current), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
                typed(ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } catch (_: Exception) { stopSelf() }
            // connectedDevice with only own marks left, and it may not become dataSync: it stops, its notification stays
            ServiceTypeRule.Refused.STOP_KEEP_NOTE -> stopKeepingNote()
            ServiceTypeRule.Refused.STOP -> stopSelf()
        }
    }

    /**
     * The manager's decision (24.11): a connectedDevice service with only the phone's own marks left, that may not become dataSync
     * (Android 12+ without "alarms & reminders" and without an "unrestricted" battery, or Android refused dataSync), does not stay
     * connectedDevice: it stops, and its notification stays as an ordinary one while the marks wait (the decision of 23.11: the
     * notification shows while marks wait). The same when dataSync's daily limit ends it (onTimeout, ServiceTypeRule.afterTimeout).
     * HeartbeatJob sends them; Notifier.update keeps that
     * notification in step and removes it once nothing waits (LeftNote). The next start (the app on screen) takes it over.
     */
    private fun stopKeepingNote() {
        try { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH) } catch (_: Exception) { }
        android.util.Log.i("RishumMesh", "the service stops with own marks waiting (connectedDevice that may not become dataSync, or dataSync's time is up): its notification stays")
        stopSelf()
    }

    /** a foreground service type for the log */
    private fun typeName(type: Int): String = when (type) {
        -1 -> "nothing yet"
        0 -> "no type"
        ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE -> "connectedDevice"
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC -> "dataSync"
        else -> "type $type"
    }

    /** startForeground took this type: the notification is up; the phone's mesh learns whether its radio may work in the background */
    private fun typed(type: Int) {
        val was = fgType
        fgType = type
        Notifier.posted(Status.current)
        if (!BuildConfig.PHONE) return
        carriesRadio = type == ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE || Build.VERSION.SDK_INT < 29
        if (was != type) Mesh.tick()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ActionReceiver.REPOST -> startInForeground()      // swiped away (Android 14+ on a phone): back at once
            ActionReceiver.SYNC -> WebHost.sync(this)
            REFRESH -> refreshNow(exempt = intent.getBooleanExtra(EXEMPT, false))
        }
        return START_STICKY
    }

    /**
     * The phone: stop when nothing is left to do; move to the type the mesh wants now (a window began, or ended) only where a type may
     * change (typeNow): on screen, or with exempt (the exact alarms at a window's start and end, and the pause button, call it right
     * away). Stopping is always allowed.
     */
    private fun refreshNow(exempt: Boolean = false) {
        if (!shouldRun(this)) { stopSelf(); return }
        if (!BuildConfig.PHONE || fgType == -1) return
        val wanted = wantedType()
        if (wanted == fgType) return
        // where it may not change, as if Android refused: dataSync wanted from connectedDevice stops it with its notification
        // (stopKeepingNote); connectedDevice wanted from dataSync keeps it as it is, the radio off out of the screen
        if (mayChangeNow(exempt)) startInForeground(exempt) else refused(wanted, null)
    }

    private var ticks = 0L
    private fun onTick() {
        ticks++
        Kiosk.checkExpiry(this)
        val s = Status.current
        // the page retries by itself; this covers a page that went to sleep or was never loaded since the process started
        if (s.waiting > 0 && Net.online) WebHost.sync(this, loadIfMissing = true)
        // kiosk tablets report every minute (that is how a release from the devices screen arrives); other devices every 15 minutes
        if (Kiosk.isOwner(this) || ticks % 15 == 1L) Heartbeat.report(this)
        if (ticks % 30 == 1L) Widgets.refreshDashboard(this)
        if (BuildConfig.PHONE) { Mesh.tick(); refreshNow() }
    }

    /**
     * Android 15+: a dataSync service (the phone edition) has 6 hours a day; when they are used up it must stop at once. With marks
     * waiting its notification stays (ServiceTypeRule.afterTimeout, as stopKeepingNote), and HeartbeatJob sends them.
     */
    override fun onTimeout(startId: Int, fgsType: Int) {
        if (BuildConfig.PHONE && ServiceTypeRule.afterTimeout(Status.current.waiting) == ServiceTypeRule.Refused.STOP_KEEP_NOTE) stopKeepingNote()
        else stopSelf()
    }

    override fun onDestroy() {
        running = false
        Notifier.posted(null)
        // the phone: no service, no radio out of the screen (the mesh looks again)
        if (BuildConfig.PHONE && carriesRadio) { carriesRadio = false; Mesh.tick() }
        Status.unlisten(onStatus)
        Main.handler.removeCallbacks(tick)
        // the phone edition shows no notification while nothing waits: removed here once nothing waits, also one posted again in the
        // last moment (a status between stopKeepingNote and here). While marks wait it stays, whoever posted it (stopKeepingNote, or
        // a new service whose first startForeground was refused and left the one on screen), and Notifier.update follows the queue
        // and removes it once they are sent (LeftNote: the same rule)
        if (BuildConfig.PHONE && LeftNote.of(running = false, onScreen = true, waiting = Status.current.waiting) == LeftNote.Do.REMOVE)
            try { androidx.core.app.NotificationManagerCompat.from(this).cancel(Notifier.ID_STATUS) } catch (_: Exception) { }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val TICK_MS = 60_000L
        const val REFRESH = "org.kvutza.rishum.REFRESH"
        @Volatile var running = false

        /**
         * The phone: the service runs as connectedDevice (or before Android 10, where a service has no type): the mesh's radio may
         * work out of the screen only then (MeshMode.of, serviceRadio; Play's declaration of the connectedDevice service).
         */
        @Volatile var carriesRadio = false
            private set

        /** the battery is "unrestricted" for the app: Android lets it start a service from the background. Only read (decision 4). */
        fun unrestricted(ctx: Context): Boolean = try {
            ctx.getSystemService(android.os.PowerManager::class.java)?.isIgnoringBatteryOptimizations(ctx.packageName) == true
        } catch (_: Exception) { false }

        /**
         * Who gets the permanent notification: a kiosk tablet always; otherwise whoever registers attendance, or while marks wait.
         * The phone edition: while marks wait, and while the mesh wants it (a search window, or marks of others it carries).
         */
        fun shouldRun(ctx: Context): Boolean {
            if (BuildConfig.PHONE) return PhoneStart.shouldRun(Status.current.waiting, Mesh.serviceNow(ctx))
            if (Kiosk.isOwner(ctx)) return true
            if (Status.current.waiting > 0) return true
            val user = Prefs.of(ctx).getString("user", null) ?: return false
            return try { JSONObject(user).optBoolean("canMark") } catch (_: Exception) { false }
        }

        /**
         * now: the phone edition starts at once (its screen is going to the background, or the short wait is over).
         * exempt: the phone was woken where Android lets an app start a service from the background (its exact alarm before a seder, or
         * an "unrestricted" battery; the boot): the mesh's search window.
         */
        fun startIfNeeded(ctx: Context, now: Boolean = false, exempt: Boolean = false) {
            if (running) return
            if (BuildConfig.PHONE) { if (!phoneMayStart(ctx, now || exempt)) return }
            else if (!shouldRun(ctx)) return
            try { ContextCompat.startForegroundService(ctx, Intent(ctx, StatusService::class.java)) }
            catch (_: Exception) { /* not allowed from the background right now; the next time the app opens it starts */ }
        }

        /**
         * The phone: the running service looks again (stops when nothing is left; changes its type only where it may). exempt: called
         * right inside one of the app's exact alarms (a window's start or end) or a tap on the notification's button, where Android
         * allows the change.
         */
        fun refresh(ctx: Context, exempt: Boolean = false) {
            if (!running) return
            try { ctx.startService(Intent(ctx, StatusService::class.java).setAction(REFRESH).putExtra(EXEMPT, exempt)) } catch (_: Exception) { }
        }
        private const val EXEMPT = "exempt"

        /**
         * The phone edition starts its service only while its screen is shown (Android lets an app in the background start none,
         * and a dataSync service none from a reboot). Online, a mark normally goes out within a second: starting then would flash
         * the notification on and off for every mark. So online it starts only when marks are still waiting after a few seconds,
         * or the moment the user leaves the app with marks waiting. Offline it starts at once. A search window of the mesh starts it
         * at once too (it stays for the window).
         */
        private const val PHONE_DELAY_MS = 5_000L
        @SuppressLint("StaticFieldLeak") @Volatile private var phoneApp: Context? = null      // the application context
        private val phoneLater = Runnable { phoneApp?.let { if (MainActivity.visible) startIfNeeded(it, now = true) } }

        /** the phone: shouldRun, and whether it may start from here (PhoneStart); a short wait is set here when that is the answer */
        private fun phoneMayStart(ctx: Context, nowOrExempt: Boolean): Boolean =
            when (PhoneStart.of(Status.current.waiting, Mesh.serviceNow(ctx), nowOrExempt, MainActivity.visible,
                offline = !Net.online || !Status.current.online)) {
                PhoneStart.Do.START -> true
                PhoneStart.Do.NOTHING -> false
                PhoneStart.Do.LATER -> {
                    phoneApp = ctx.applicationContext
                    Main.handler.removeCallbacks(phoneLater)
                    Main.later(PHONE_DELAY_MS, phoneLater)
                    false
                }
            }

        fun send(ctx: Context, action: String) {
            try { ctx.startService(Intent(ctx, StatusService::class.java).setAction(action)) } catch (_: Exception) { }
        }
    }
}

/**
 * The phone edition: whether StatusService.startIfNeeded starts the service (StatusService.phoneMayStart). Pure (JVM tests).
 * meshWants: Mesh.serviceNow (ServiceWant.service: a search window by the clock counts at once). nowOrExempt: the screen is going to
 * the background or the short wait is over, or the caller was woken where Android lets an app start a service from the background
 * (the exact alarm at a window's start, the boot). Out of the screen nothing else may start it: the start the mesh asks for once it
 * looked again (Mesh.evaluate) has no exemption, so the alarm's receiver decides by the clock itself (the bug of 25.11).
 */
internal object PhoneStart {
    enum class Do { NOTHING, START, LATER }

    /** StatusService.shouldRun for the phone: own marks wait, or the mesh wants the service */
    fun shouldRun(waiting: Int, meshWants: Boolean): Boolean = waiting > 0 || meshWants

    /**
     * START at once; NOTHING; LATER: on screen and online with only own marks, a mark normally goes out within a second, so it starts
     * only if they still wait after a few seconds (no notification flashing on and off for every mark).
     */
    fun of(waiting: Int, meshWants: Boolean, nowOrExempt: Boolean, visible: Boolean, offline: Boolean): Do = when {
        !shouldRun(waiting, meshWants) -> Do.NOTHING
        nowOrExempt -> Do.START
        !visible -> Do.NOTHING
        offline || meshWants -> Do.START
        else -> Do.LATER
    }
}
