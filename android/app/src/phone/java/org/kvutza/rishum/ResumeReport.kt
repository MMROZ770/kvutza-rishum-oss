package org.kvutza.rishum

import org.kvutza.rishum.kiosk.Heartbeat

/**
 * APK 1.7.0 (the S24 test): the phone reports also as the app comes to the screen (MainActivity.onResume, through
 * Edition.onResume), when more than 5 minutes passed since the last report the server took ("reportedAt", written by
 * Heartbeat.report). The page asks the server about the device only when it loads, and a phone has no report every minute as a
 * tablet has, so a phone revoked on the site went on working for 12 minutes, until it was opened again. Now a revocation (and a
 * change of the personal codes, or of trust) arrives when the app is opened, without a report at every return to it.
 */
object ResumeReport {
    @Volatile private var triedAt = 0L

    fun maybe(act: MainActivity) {
        val now = System.currentTimeMillis()
        if (!ResumeReportRule.due(now, Prefs.of(act).getLong("reportedAt", 0L), triedAt)) return
        triedAt = now
        Heartbeat.report(act)
    }
}

/** APK 1.7.0: when the phone reports as it comes to the screen (ResumeReport). Pure (JVM tests). */
internal object ResumeReportRule {
    /** more than this since the last report the server took */
    const val AFTER_MS = 5 * 60_000L
    /** a try that got no answer (no server, a weak network) is not tried again on every return sooner than this */
    const val RETRY_MS = 60_000L

    /**
     * Report now: more than AFTER_MS since the last report the server took (or never; or a clock that went back), and no try in the
     * last RETRY_MS (or a clock that went back).
     */
    fun due(now: Long, reportedAt: Long, triedAt: Long): Boolean {
        val stale = reportedAt <= 0L || now < reportedAt || now - reportedAt > AFTER_MS
        val rested = triedAt <= 0L || now < triedAt || now - triedAt >= RETRY_MS
        return stale && rested
    }
}
