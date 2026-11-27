package org.kvutza.rishum

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.kvutza.rishum.kiosk.Kiosk

/** After a reboot or an update: the notification and the queue watcher come back; a kiosk tablet re-applies its lock. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        Kiosk.apply(context)
        StatusService.startIfNeeded(context)
        // APK 1.7.0, the phone: the alarm before the next seder again (a reboot clears it), and the mesh's service at once when this is
        // a search window (Android allows a connectedDevice service from the boot); a tablet: nothing
        Edition.onBoot(context)
        // marks may still wait from before the reboot: load the page in the background so it sends them
        if (Status.current.waiting > 0) WebHost.sync(context, loadIfMissing = true)
        // a kiosk tablet opens its (only) app. APK 1.6.2: as the home screen, not as a new ordinary task: an ordinary task dies
        // with the next update, and Android showed the task under it (Settings, recents) for a second or two (Kiosk.bringUp)
        if (Kiosk.isLocked(context)) Kiosk.bringUp(context)
    }
}

/** Buttons of the notification. */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            SYNC -> WebHost.sync(context, loadIfMissing = true)
            REPOST -> StatusService.send(context, REPOST)
            // APK 1.7.0, the phone: "עצירה עד הסדר הבא" (mesh/Mesh.kt); marks waiting still go out. A tap on the notification's button
            // lets the app change its service's type: once the pause is saved, it leaves connectedDevice (dataSync while own marks
            // wait, or it stops) right here, not hours later
            MESH_PAUSE -> {
                val pending = goAsync()
                org.kvutza.rishum.mesh.Mesh.init(context)
                org.kvutza.rishum.mesh.Mesh.pause { Main.post { StatusService.refresh(context, exempt = true); pending.finish() } }
            }
        }
    }

    companion object {
        const val SYNC = "org.kvutza.rishum.SYNC"
        const val REPOST = "org.kvutza.rishum.REPOST"
        const val MESH_PAUSE = "org.kvutza.rishum.MESH_PAUSE"
    }
}
