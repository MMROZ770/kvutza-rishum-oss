package org.kvutza.rishum

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.util.Log
import org.kvutza.rishum.kiosk.Heartbeat

/**
 * The phone edition's report to the server (kiosk/Heartbeat.kt) every 15 minutes, when there is a network. A tablet reports
 * from its service, which always runs there; a phone has a service only while marks wait (StatusService.shouldRun), so the
 * system's job scheduler wakes the app instead. It is kept across a reboot.
 *
 * Marks still waiting (after a reboot, or after Android stopped the service at its daily limit): the page is asked to send
 * them, and the job waits up to a minute for the count to reach 0. Android does not allow the service to start from here.
 *
 * APK 1.6.2: the job ends only once the report is over (JobPlan.finish). A report that hears "revoked" is over only after the
 * queue was sent (up to a minute), the wipe report went and the data was deleted (Revoked.kt): the job keeps its network for all
 * of it (on Android 15 an app in the background has a network only while a job of it runs). Before, the minute ended the job
 * whether the report was over or not.
 *
 * APK 1.7.0 (the S24 test, Android 15): whether there is a network is what Android says to this job (JobParameters.getNetwork),
 * not Net.online. The process was in memory with an old "offline", so the job ended within some 12ms, at the very moment Android
 * opened the network to it, and nothing was reported. Now the job's network is handed to Net (Net.jobStarted): the report, the
 * wipe report and the page's sending go through it, and Net.online becomes true; at the end (or when Android stops the job) it
 * is handed back (Net.jobEnded). Logcat tag "RishumJob" says what each run decided.
 */
class HeartbeatJob : JobService() {
    private var params: JobParameters? = null
    private var reported = false
    private var timeUp = false
    private val onStatus: (SyncStatus) -> Unit = { s -> if (s.waiting == 0) finishIfDone() }
    private val giveUp = Runnable { timeUp = true; finishIfDone() }

    /** the network Android gives this job (Android 9+); before Android 9 there is no such thing: the default network then */
    private fun networkOf(p: JobParameters): android.net.Network? =
        if (android.os.Build.VERSION.SDK_INT >= 28) p.network
        else try { getSystemService(android.net.ConnectivityManager::class.java)?.activeNetwork } catch (_: Exception) { null }

    override fun onStartJob(p: JobParameters): Boolean {
        val network = networkOf(p)
        val plan = JobPlan.plan(Status.current.waiting, hasNetwork = network != null)
        Log.i(TAG, "job ${p.jobId}: plan=$plan network=${network != null} appOnline=${Net.online} waiting=${Status.current.waiting}")
        // round 22 (APK 1.6.1): no network for this job. Before, with marks waiting the job neither listened nor set a time limit,
        // and nothing finished it until Android stopped it some ten minutes later. Now it ends at once; with marks waiting a one-off
        // run follows once there is a network (retry), besides the periodic one.
        if (network == null || plan == JobPlan.Plan.NONE_OFFLINE || plan == JobPlan.Plan.RETRY_OFFLINE) {
            if (plan == JobPlan.Plan.RETRY_OFFLINE) scheduleRetry(this)
            return false            // done: nothing keeps running (the same as jobFinished(p, false))
        }
        // the retry and the periodic run at the same moment (one service, one params): the run in progress covers both
        if (params != null) return false
        params = p
        reported = false
        Net.jobStarted(this, network)
        // nothing waited when the job started: it waits for its report only (a mark made meanwhile kept it running with no limit)
        timeUp = plan != JobPlan.Plan.SEND_AND_REPORT
        if (plan == JobPlan.Plan.SEND_AND_REPORT) {
            Status.listen(onStatus)
            WebHost.sync(this, loadIfMissing = true)
            Main.later(SEND_MS, giveUp)
        }
        // APK 1.7.0 (review): only this run's report counts. A run Android stopped (onStopJob) may still have its report in flight;
        // when it ends, a later run must not take it as its own (it would end before its own report was over)
        Heartbeat.report(this) { Main.post { if (JobPlan.sameRun(params, p)) { reported = true; finishIfDone() } } }
        return true
    }

    private fun finishIfDone() { if (JobPlan.finish(reported, Status.current.waiting, timeUp)) finish() }

    private fun finish() {
        val p = params ?: return
        Log.i(TAG, "job ${p.jobId}: done, waiting=${Status.current.waiting}")
        clear()
        jobFinished(p, false)
    }

    private fun clear() {
        if (params != null) Net.jobEnded(this)
        params = null
        Status.unlisten(onStatus)
        Main.handler.removeCallbacks(giveUp)
    }

    override fun onStopJob(p: JobParameters): Boolean {
        Log.i(TAG, "job ${p.jobId}: stopped by Android (reason ${if (android.os.Build.VERSION.SDK_INT >= 31) p.stopReason.toString() else "?"})")
        clear()
        return false
    }

    companion object {
        private const val TAG = "RishumJob"
        private const val ID = 7701
        private const val RETRY_ID = 7702
        private const val EVERY_MS = 15 * 60_000L
        private const val SEND_MS = 60_000L
        private const val RETRY_MS = 2 * 60_000L

        /**
         * One run with a network, no sooner than RETRY_MS (Android may start a job and then find no network for it: the delay keeps
         * that from becoming a loop). Replaces a retry already waiting.
         */
        private fun scheduleRetry(ctx: Context) {
            val js = ctx.getSystemService(JobScheduler::class.java) ?: return
            try {
                js.schedule(JobInfo.Builder(RETRY_ID, ComponentName(ctx, HeartbeatJob::class.java))
                    .setMinimumLatency(RETRY_MS)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .build())
            } catch (_: Exception) { /* refused: the periodic run still comes */ }
        }

        fun schedule(ctx: Context) {
            val js = ctx.getSystemService(JobScheduler::class.java) ?: return
            if (js.getPendingJob(ID) != null) return
            try {
                js.schedule(JobInfo.Builder(ID, ComponentName(ctx, HeartbeatJob::class.java))
                    .setPeriodic(EVERY_MS)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true)
                    .build())
            } catch (_: Exception) { /* the scheduler refused: the next start of the app tries again */ }
        }
    }
}

/**
 * Round 22 (APK 1.6.1): what one run of the job does, from the marks waiting and whether there is a network. Pure (JVM tests).
 * APK 1.7.0: the network is the one Android gives the job (JobParameters.getNetwork), not the app's own view (Net.online).
 */
internal object JobPlan {
    enum class Plan {
        REPORT,             // a network, nothing waits: the report, then done
        SEND_AND_REPORT,    // a network, marks wait: the page sends them (up to a minute) and the report goes
        NONE_OFFLINE,       // no network, nothing waits: done at once (the periodic run comes back with a network)
        RETRY_OFFLINE,      // no network, marks wait: done at once, and one more run once there is a network
    }

    fun plan(waiting: Int, hasNetwork: Boolean): Plan = when {
        !hasNetwork && waiting > 0 -> Plan.RETRY_OFFLINE
        !hasNetwork -> Plan.NONE_OFFLINE
        waiting > 0 -> Plan.SEND_AND_REPORT
        else -> Plan.REPORT
    }

    /**
     * APK 1.6.2: may the run end now. Never before its report is over (a report that hears "revoked" lasts until the queue was sent
     * and the data deleted: Revoked.kt); then once nothing waits, or once the minute for sending is up (timeUp; from the start when
     * nothing waited then).
     */
    fun finish(reported: Boolean, waiting: Int, timeUp: Boolean): Boolean = reported && (waiting == 0 || timeUp)

    /**
     * APK 1.7.0 (review): a report that ends belongs to the run in progress only when that run is the one that sent it (the same
     * params object); a run that was stopped meanwhile, or none in progress: it is not counted.
     */
    fun <T : Any> sameRun(current: T?, sentBy: T): Boolean = current != null && current === sentBy
}
