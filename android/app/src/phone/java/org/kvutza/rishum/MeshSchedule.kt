package org.kvutza.rishum

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import org.kvutza.rishum.mesh.AlarmPlan
import org.kvutza.rishum.mesh.Mesh

/**
 * APK 1.7.0: the mesh's search starts by itself 15 minutes before every seder, also with the app closed and the screen off (the plan,
 * "ברקע ובמסך כבוי"). An exact alarm (setExactAndAllowWhileIdle, which fires in Doze too) at the start of the next search window;
 * Android lets an app start a foreground service from the background when its exact alarm fires. That needs "alarms & reminders"
 * (SCHEDULE_EXACT_ALARM), off by default from Android 14: the app asks once (MeshPermissions). Without it the alarm is inexact,
 * and starts the service only where Android allows it anyway ("unrestricted" battery). No REQUEST_IGNORE_BATTERY_OPTIMIZATIONS and
 * no Firebase (the user's decision 4).
 * The windows come from the server (GET /api/mesh/keys, kept by Mesh); a new answer, a reboot, an update, a change of the clock or
 * of the permission set the alarm again.
 */
object MeshSchedule {
    const val ACTION = "org.kvutza.rishum.MESH_WINDOW"
    private const val TAG = "RishumMesh"

    fun exactAllowed(ctx: Context): Boolean = Build.VERSION.SDK_INT < 31 ||
        try { ctx.getSystemService(AlarmManager::class.java)?.canScheduleExactAlarms() == true } catch (_: Exception) { false }

    private fun pending(ctx: Context, action: String, code: Int): PendingIntent = PendingIntent.getBroadcast(ctx, code,
        Intent(ctx, MeshAlarmReceiver::class.java).setAction(action), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    /**
     * Two alarms (AlarmPlan), both exact when allowed (setExactAndAllowWhileIdle: Android lets the app start a foreground service, or
     * change its type, right inside one): the next window's start (the service starts as connectedDevice), and when the radio must
     * stop: the end of the window the phone is in, or of the time it carries others' marks after one (the service moves to dataSync
     * while own marks wait, or stops). A Handler does not run while the CPU sleeps; without this the radio kept searching after the
     * window. Without "alarms & reminders" both are inexact (setAndAllowWhileIdle), and only an "unrestricted" battery lets the type
     * change from them (ServiceTypeRule.mayChange).
     */
    fun schedule(ctx: Context) {
        val app = ctx.applicationContext
        val am = app.getSystemService(AlarmManager::class.java) ?: return
        val now = System.currentTimeMillis()
        val plan = AlarmPlan.of(Mesh.windowsSaved(app), now)
        val start = pending(app, ACTION, 7401)
        val wake = pending(app, ACTION_END, 7402)
        val exact = exactAllowed(app)
        try {
            if (plan.start == null) am.cancel(start)
            else if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, plan.start, start)
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, plan.start, start)
            if (plan.wake == null) am.cancel(wake)
            else if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, plan.wake, wake)
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, plan.wake, wake)
            Log.i(TAG, "alarm: start ${plan.start?.let { "in ${(it - now) / 60_000} minutes" } ?: "none"}, " +
                "stop ${plan.wake?.let { "in ${(it - now) / 60_000} minutes" } ?: "none"}${if (exact) "" else " (inexact)"}")
        } catch (e: Exception) { Log.i(TAG, "alarm: ${e.javaClass.simpleName}") }
    }

    const val ACTION_END = "org.kvutza.rishum.MESH_WINDOW_END"
}

/**
 * The alarm before a seder: the mesh's service now (Android allows it from an exact alarm), and the alarms for the next window.
 * The alarm at a window's end (or at the end of the carrying after it): the mesh looks again (the radio goes off), and the service
 * leaves connectedDevice right there: dataSync while own marks wait, or it stops; then the next alarms.
 */
class MeshAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            MeshSchedule.ACTION -> {
                Mesh.init(context)
                // right here, while the exact alarm's exemption lasts: start the service, or move a running one (dataSync, for marks
                // waiting) to connectedDevice. Later (the minute tick) Android would refuse the change from the background. An inexact
                // alarm has no exemption: only where Android allows a start from the background anyway (an "unrestricted" battery).
                // By the clock, before the mesh looks again: with the process alive the mesh last looked before the window, and the
                // start it asks for once it looks has no exemption (ServiceWant; the bug of 25.11)
                val exempt = MeshSchedule.exactAllowed(context) || StatusService.unrestricted(context)
                val window = Mesh.windowNow(context)
                val wasRunning = StatusService.running
                if (window) {
                    if (wasRunning) StatusService.refresh(context, exempt) else StatusService.startIfNeeded(context, exempt = exempt)
                }
                Log.i("RishumMesh", "alarm: window start, ${if (!window) "no window now (paused, or no Bluetooth permission)"
                    else if (wasRunning) "service running: its type now" else "service asked to start${if (exempt) "" else " (no exemption)"}"}")
                Mesh.tick()
                MeshSchedule.schedule(context)
            }
            MeshSchedule.ACTION_END -> {
                // the phone is awake only while this receiver runs: it waits for the mesh to look (the radio goes off right there), and
                // then, still inside the exact alarm's exemption, the service changes its type (connectedDevice → dataSync) or stops
                val pending = goAsync()
                Mesh.init(context)
                val exempt = MeshSchedule.exactAllowed(context)
                MeshSchedule.schedule(context)
                Mesh.tick { Main.post { StatusService.refresh(context, exempt); pending.finish() } }
            }
        }
    }
}

/** Android's own news that changes when the alarm should be: the exact alarms permission, the clock, the time zone */
class MeshSystemReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED", Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED -> {
                Mesh.init(context)
                MeshSchedule.schedule(context)
                Mesh.tick()
            }
        }
    }
}
