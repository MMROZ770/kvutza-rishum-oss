package org.kvutza.rishum.kiosk

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.widget.Toast
import org.kvutza.rishum.FileRules
import org.kvutza.rishum.Main
import org.kvutza.rishum.R
import org.kvutza.rishum.WebHost

/**
 * APK 1.7.0: the print dialog in a locked tablet. The dialog belongs to another package (the print spooler), and it opens inside the
 * app's own locked task, so it needs no place in the lock task list (Kiosk.lockTaskPackages stays as it was): Android lets any
 * screen start inside a task that is already locked, and blocks only a new task of a package that is not on the list.
 * That is also the risk: from the dialog, "All printers" -> "Add printer" leads to Play (print services), and from there or from a
 * disabled print service to Settings, inside the same task. So while the dialog is open, every 300ms, the top screen of each of the
 * app's tasks is checked (FileRules.guard): the app, the dialog and a print service's own screen may be there; anything else
 * (Settings, Play, a browser, and the file picker that "Save as PDF" opens: no file stays on a locked tablet) closes at once: the app comes back up as the home
 * screen, which clears every screen above it, the dialog too, and says "not available in a locked tablet". A dialog still open after
 * the idle time of whoever is in without use (between 5 and 15 minutes) is closed the same way, and he is signed out; a sign-out or
 * the code screen (Signin.lockDown, e.g. the screen going off) closes it, trying every 2 seconds until it is gone. A top screen that cannot be read is not taken as done for a minute;
 * then the app's focus decides. The guard ends when the app is on top again, or when the dialog did not open (FileRules.guard).
 * Not locked (a phone, a released tablet): no guard. The packages of the installed print services are allowed whole (a printer's own
 * screens): one that also carries a browser or links is not blocked by this guard (to check on the tablets).
 */
object PrintGuard {
    private const val TICK_MS = 300L

    // all on the main thread
    private var run = 0
    private var job: Any? = null                 // the print being guarded (Printing.start), null: none
    private var startedAt = 0L
    private var usedAt = 0L                      // the dialog's last layout with other settings (FileRules.layoutIsUse): in use
    private var limitMs = FileRules.GUARD_LONGEST_MS
    private var seen = false
    private var dialogStarted = false
    private var finished = false
    private var unknownSince = 0L
    private var closed = false
    private var lastBringUp = 0L
    private var appUpSince = 0L                  // closing: since when the app is on top

    /**
     * The print dialog was asked to open for [job] (Printing.start, only after PrintManager.print took it). The limit is the idle time
     * of whoever is in, between 5 and 15 minutes of no use of the dialog (FileRules.guardLimitMs).
     */
    fun start(ctx: Context, job: Any) = Main.post {
        val app = ctx.applicationContext
        if (!Kiosk.isLocked(app)) return@post
        val mine = ++run
        this.job = job
        startedAt = System.currentTimeMillis()
        usedAt = startedAt
        limitMs = FileRules.guardLimitMs(org.kvutza.rishum.signin.Signin.idleMinutesNow(app))
        seen = false; dialogStarted = false; finished = false; unknownSince = 0L; closed = false; lastBringUp = 0L
        val allowed = allowed(app)
        Main.later(TICK_MS) { tick(app, mine, allowed) }
    }

    /** the dialog asked for the document (PrintDocumentAdapter.onStart): it opened */
    fun dialogStarted(job: Any) = Main.post { if (job === this.job) { dialogStarted = true; usedAt = System.currentTimeMillis() } }

    /** a layout with other settings (a setting changed in the dialog): it is in use, the time starts over (at most 30 minutes in all) */
    fun dialogUsed(job: Any) = Main.post {
        if (job !== this.job) return@post
        usedAt = System.currentTimeMillis()
        Main.lastTouch = usedAt              // a touch in the dialog counts for the idle time too (MainActivity sees only its own)
    }

    /** the dialog is done with the document (onFinish): printed or cancelled */
    fun dialogFinished(job: Any) = Main.post { if (job === this.job) finished = true }

    /**
     * Signin.lockDown (the screen went off, the idle time, "sign out") in a locked tablet: whoever was in leaves, and a print dialog
     * still open with his document must not stay over the code screen. The guard turns to closing it: the app is brought up (which
     * clears the dialog and cancels the print) every 2 seconds, until the app is on top and the dialog is done (FileRules.closing).
     * Not locked (a phone, a released tablet): no guard, as everywhere in this file.
     */
    fun onLockDown(ctx: Context) {
        val app = ctx.applicationContext
        Main.post {
            if (!Kiosk.isLocked(app)) return@post
            if (!org.kvutza.rishum.Printing.dialogOpen() && job == null) return@post
            val mine = ++run
            job = null
            appUpSince = 0L
            closeTick(app, mine)
        }
    }

    private fun closeTick(app: Context, mine: Int) {
        if (mine != run || !Kiosk.isLocked(app)) return             // a new print, or released
        val now = System.currentTimeMillis()
        val tops = tops(app)
        val onTop = appHasFocus()
        if (FileRules.appUp(tops, app.packageName, onTop)) { if (appUpSince == 0L) appUpSince = now } else appUpSince = 0L
        val step = FileRules.closing(tops, app.packageName, onTop, org.kvutza.rishum.Printing.dialogOpen(), if (appUpSince == 0L) 0L else now - appUpSince)
        if (step == FileRules.Guard.DONE) {
            // the dialog is gone: one whose print service never said so (onFinish) must not make every later sign-out close again
            org.kvutza.rishum.Printing.forgetDialogs()
            return
        }
        bringUp(app)                                                // at most every 2s (FileRules.CLOSING_RETRY_MS)
        Main.later(TICK_MS) { closeTick(app, mine) }
    }

    /** the app comes up as the home screen and clears every screen above it in its task (the dialog too); at most once per 2s */
    private fun bringUp(app: Context) {
        val now = System.currentTimeMillis()
        if (now - lastBringUp >= FileRules.CLOSING_RETRY_MS) { lastBringUp = now; Kiosk.bringUp(app, Intent.FLAG_ACTIVITY_CLEAR_TOP) }
    }

    /** the package of the top screen of each of the app's tasks (null: could not be read; a task that just went) */
    private fun tops(app: Context): List<String?> {
        val tasks = try { app.getSystemService(ActivityManager::class.java).appTasks } catch (_: Exception) { emptyList() }
        return tasks.map { t -> try { t.taskInfo?.topActivity?.packageName } catch (_: Exception) { null } }
    }

    private fun appHasFocus(): Boolean = WebHost.currentActivity()?.let { !it.isFinishing && it.hasWindowFocus() } == true

    private fun tick(app: Context, mine: Int, allowed: Set<String>) {
        if (mine != run) return                                   // a newer print took over, or a lockDown turned to closing
        if (!Kiosk.isLocked(app)) { job = null; return }          // released: nothing to guard
        val now = System.currentTimeMillis()
        val tops = tops(app)
        if (tops.all { it == null }) { if (unknownSince == 0L) unknownSince = now } else unknownSince = 0L
        val state = FileRules.GuardState(seen, dialogStarted, finished, now - startedAt, limitMs,
            if (unknownSince == 0L) 0L else now - unknownSince, appHasFocus(), unusedMs = now - usedAt)
        when (FileRules.guard(tops, app.packageName, allowed, state)) {
            FileRules.Guard.CLOSE -> {
                // the app comes up and clears what is above it; the guard goes on until the app is on top (DONE)
                bringUp(app)
                val foreign = tops.filterNotNull().any { it != app.packageName && it !in allowed }
                if (foreign && !closed) Toast.makeText(app, R.string.blocked_in_kiosk, Toast.LENGTH_LONG).show()
                closed = true
                seen = true
                // closed at the idle time: whoever was in leaves too, as the idle check would do (lockDown turns this guard to closing)
                if (org.kvutza.rishum.signin.Signin.idleExpired(app)) { org.kvutza.rishum.signin.Signin.lockDown(app); return }
            }
            FileRules.Guard.DONE -> { job = null; return }
            FileRules.Guard.SEEN -> seen = true
            FileRules.Guard.WAIT -> { }
        }
        Main.later(TICK_MS) { tick(app, mine, allowed) }
    }

    /**
     * What printing may show above the app (FileRules.guardAllowed): the system's own screens ("android"), the print dialog's package
     * and the installed print services (a printer's own options). Never Settings, Play, a browser or the file picker.
     */
    private fun allowed(app: Context): Set<String> {
        val pm = app.packageManager
        fun activities(i: Intent) = try { pm.queryIntentActivities(i, PackageManager.MATCH_DEFAULT_ONLY).map { it.activityInfo.packageName } } catch (_: Exception) { emptyList() }
        // the manifest's <queries> makes these visible (Android 11 and up); the usual name, in case the query comes back empty
        val dialogs = activities(Intent("android.print.PRINT_DIALOG").setData(Uri.parse("printjob:x"))) + "com.android.printspooler"
        val services = try { pm.queryIntentServices(Intent("android.printservice.PrintService"), 0).map { it.serviceInfo.packageName } } catch (_: Exception) { emptyList() }
        // never these, even when such a package also prints: Settings, Play, a browser, and the file picker ("Save as PDF" would leave a
        // file on the tablet, the manager's decision; FileRules.guardAllowed also leaves out its usual names)
        val notAllowed = activities(Intent(android.provider.Settings.ACTION_SETTINGS)) +
            activities(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=x"))) +
            activities(Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com")).addCategory(Intent.CATEGORY_BROWSABLE)) +
            activities(Intent(Intent.ACTION_GET_CONTENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE)) +
            activities(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/pdf"))
        return FileRules.guardAllowed(dialogs, services, notAllowed)
    }
}
