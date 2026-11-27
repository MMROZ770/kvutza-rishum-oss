package org.kvutza.rishum

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.bluetooth.BluetoothAdapter
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.kvutza.rishum.mesh.Mesh
import org.kvutza.rishum.mesh.MeshText

/**
 * The notification that stays (the foreground service's), and the number on the app icon.
 *
 * "Stays": a foreground service's notification cannot be swiped away on Android 8 to 13. From Android 14 a user may swipe it,
 * except in a device-owner (kiosk) tablet; there the service simply posts it again at once (deleteIntent).
 * The number on the icon: while marks are waiting the same notification moves to a second channel whose badge is on, with the
 * count (setNumber); when nothing waits it is back on the channel without a badge, so the icon shows no dot. One notification
 * only: Android 16 bundles two notifications of an app (even in groups of their own), and a collapsed bundle hides the
 * progress bar (seen on a Galaxy Tab A11).
 */
object Notifier {
    const val CH_STATUS = "status"
    const val CH_WAITING = "status_waiting"
    const val CH_FILES = "files"
    const val ID_STATUS = 1
    private const val OLD_CH_PENDING = "pending"   // round 9: a second notification for the icon number
    private const val OLD_ID_PENDING = 2

    fun createChannels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_STATUS, ctx.getString(R.string.channel_status), NotificationManager.IMPORTANCE_LOW).apply {
            description = ctx.getString(R.string.channel_status_desc); setShowBadge(false); enableVibration(false); setSound(null, null)
        })
        nm.createNotificationChannel(NotificationChannel(CH_WAITING, ctx.getString(R.string.channel_pending), NotificationManager.IMPORTANCE_LOW).apply {
            description = ctx.getString(R.string.channel_pending_desc); setShowBadge(true); enableVibration(false); setSound(null, null)
        })
        try { nm.cancel(OLD_ID_PENDING); nm.deleteNotificationChannel(OLD_CH_PENDING) } catch (_: Exception) { }
        nm.createNotificationChannel(NotificationChannel(CH_FILES, ctx.getString(R.string.channel_files), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
    }

    private fun iconFor(tone: String) = when (tone) {
        "busy" -> R.drawable.ic_stat_busy
        "offline" -> R.drawable.ic_stat_offline
        "error" -> R.drawable.ic_stat_error
        else -> R.drawable.ic_stat_ok
    }

    fun openIntent(ctx: Context, path: String, code: Int): PendingIntent = PendingIntent.getActivity(ctx, code,
        Intent(ctx, MainActivity::class.java).setAction(Intent.ACTION_VIEW).setData(Uri.parse("rishum:$path"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun broadcast(ctx: Context, action: String, code: Int): PendingIntent = PendingIntent.getBroadcast(ctx, code,
        Intent(ctx, ActionReceiver::class.java).setAction(action), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    /** While syncing: "3 מתוך 10 רישומים סונכרנו · 30%" (the site's line, with the percentage the bar shows) */
    fun line(s: SyncStatus): String =
        if (s.tone == "busy" && s.total > 0) "${s.firstLine} · ${s.done * 100 / s.total}%" else s.firstLine

    fun build(ctx: Context, s: SyncStatus): Notification {
        val waiting = s.waiting > 0
        // APK 1.7.0, the phone's Bluetooth mesh (mesh/Mesh.kt): with nothing of its own waiting, the notification is the mesh's
        // ("מחפש מכשירים בקרבת מקום · עד 13:15", "נושא 3 רישומים · יישלחו כשיהיה חיבור"); with marks waiting the page's text stays,
        // and the mesh's short line goes under the app's name. A tablet has no mesh (null).
        val mesh = Mesh.note()
        val meshOnly = !waiting && mesh != null
        val b = NotificationCompat.Builder(ctx, if (waiting) CH_WAITING else CH_STATUS)
            .setSmallIcon(if (meshOnly && mesh?.action == MeshText.Action.BLUETOOTH) R.drawable.ic_stat_offline else iconFor(s.tone))
            .setContentTitle(if (meshOnly) mesh!!.title else s.title)
            .setContentText(if (meshOnly) mesh!!.text else line(s))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setLocalOnly(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openIntent(ctx, "/register", 1))
            .setDeleteIntent(broadcast(ctx, ActionReceiver.REPOST, 2))
        if (waiting) b.setNumber(s.waiting).setBadgeIconType(NotificationCompat.BADGE_ICON_SMALL)
            .setColor(0xFF334237.toInt())
        // The site's text has a bar of characters in its second line (a web notification can't draw one). The app draws a real
        // one instead: Android 16's progress style, one segment in the yeshiva's green whose filled part grows with the marks sent;
        // on older Android the same call falls back to the platform's thin progress bar.
        if (s.tone == "busy" && s.total > 0) {
            val green = ctx.getColor(R.color.progress)
            b.setStyle(NotificationCompat.ProgressStyle()
                .setProgressSegments(listOf(NotificationCompat.ProgressStyle.Segment(s.total).setColor(green)))
                .setStyledByProgress(true)
                .setProgress(s.done.coerceIn(0, s.total)))
            b.setColor(green)
        }
        if (s.waiting > 0 && s.online) b.addAction(0, ctx.getString(R.string.action_sync_now), broadcast(ctx, ActionReceiver.SYNC, 3))
        if (mesh != null) {
            if (waiting) b.setSubText(mesh.short)
            when (mesh.action) {
                // Play's rule for a connectedDevice service: the user can stop it. Until the next seder; marks waiting still go out.
                MeshText.Action.PAUSE -> b.addAction(0, MeshText.ACTION_PAUSE, broadcast(ctx, ActionReceiver.MESH_PAUSE, 4))
                // Android's own window that asks to turn Bluetooth on (the app never turns it on by itself)
                MeshText.Action.BLUETOOTH -> b.addAction(0, MeshText.ACTION_BLUETOOTH, bluetoothIntent(ctx))
                null -> { }
            }
        }
        return b.build().apply { flags = flags or Notification.FLAG_NO_CLEAR or Notification.FLAG_ONGOING_EVENT }
    }

    /** Android's "turn Bluetooth on?" window (from Android 12 it needs the Bluetooth permission), else the Bluetooth settings */
    private fun bluetoothIntent(ctx: Context): PendingIntent {
        val canAsk = Build.VERSION.SDK_INT < 31 ||
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
        val i = if (canAsk) Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE) else Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
        return PendingIntent.getActivity(ctx, 5, i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    /** what the notification shows: the queue's part (NoteKey) and the mesh's (a tablet: none) */
    private fun keyOf(s: SyncStatus): String = NoteKey.of(s, line(s)) + "|" + (Mesh.note()?.key ?: "")

    /** what the notification on screen shows now (NoteKey); null: none posted by update, or the service stopped */
    @Volatile private var shown: String? = null

    /**
     * Called on every status change: the permanent notification, with the icon number while marks wait (the service runs then).
     * APK 1.6.2: posted only when what it shows changed (NoteKey); the page reports every few seconds.
     */
    fun update(ctx: Context, s: SyncStatus) {
        val nm = NotificationManagerCompat.from(ctx)
        if (!nm.areNotificationsEnabled()) return
        if (!StatusService.running) {
            // the phone: a notification the service left on screen when it stopped (StatusService.stopKeepingNote) follows the queue,
            // also while HeartbeatJob's page sends it, and goes once nothing waits. Found by what is on screen, so it holds also
            // after Android ended the process meanwhile.
            when (if (BuildConfig.PHONE) LeftNote.of(running = false, onScreen = statusOnScreen(ctx), waiting = s.waiting) else LeftNote.Do.NOTHING) {
                LeftNote.Do.UPDATE -> { val key = keyOf(s); if (key != shown) try { nm.notify(ID_STATUS, build(ctx, s)); shown = key } catch (_: SecurityException) { } }
                LeftNote.Do.REMOVE -> { try { nm.cancel(ID_STATUS) } catch (_: Exception) { }; shown = null }
                LeftNote.Do.NOTHING -> shown = null
            }
            return
        }
        val key = keyOf(s)
        if (key == shown) return
        try {
            nm.notify(ID_STATUS, build(ctx, s))
            shown = key
        } catch (_: SecurityException) { /* notifications not allowed */ }
    }

    /** the service posted it itself (startForeground, also again after a swipe): the next change is compared with this one */
    fun posted(s: SyncStatus?) { shown = s?.let { keyOf(it) } }

    /** the status notification is on screen (the app's own active notifications) */
    private fun statusOnScreen(ctx: Context): Boolean = try {
        ctx.getSystemService(NotificationManager::class.java)?.activeNotifications?.any { it.id == ID_STATUS } == true
    } catch (_: Exception) { false }

    /** Notification channels on Android 8+; the app may also be blocked from notifying altogether */
    fun allowed(ctx: Context) = Build.VERSION.SDK_INT < 33 || NotificationManagerCompat.from(ctx).areNotificationsEnabled()
}

/**
 * The phone (APK 1.7.0, the manager's decision of 24.11): the status notification that the service left on screen as an ordinary one
 * when it stopped (StatusService.stopKeepingNote: connectedDevice with own marks only, which may not become dataSync). While the
 * service runs it is the service's own (NOTHING here). Otherwise, while marks wait it follows them (UPDATE); once nothing waits it
 * goes (REMOVE), so it is never left behind after HeartbeatJob sent them. Pure (JVM tests).
 */
internal object LeftNote {
    enum class Do { NOTHING, UPDATE, REMOVE }

    fun of(running: Boolean, onScreen: Boolean, waiting: Int): Do = when {
        running || !onScreen -> Do.NOTHING
        waiting > 0 -> Do.UPDATE
        else -> Do.REMOVE
    }
}
